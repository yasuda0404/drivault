/**
 * 検索対象(Vault のノートの名前・パス・本文)をローカル DB から集める。
 * 正規化した本文はノートごとに覚えておき、変わったノートだけ作り直す。
 */
import { db } from '../vault/db';
import { displayName } from '../vault/tree';
import { makeDoc, type SearchDoc } from './text';

const cache = new Map<string, { key: string; doc: SearchDoc }>();

/** 本文はまだ取り込んでいなくても、名前では見つかるように空文字で入れる */
export async function loadSearchDocs(vaultId: string): Promise<SearchDoc[]> {
  const notes = (await db.entries.where('vaultId').equals(vaultId).toArray()).filter((e) => e.kind === 'note');
  const contents = await db.contents.bulkGet(notes.map((n) => n.id));
  const docs = notes.map((n, i) => {
    const c = contents[i];
    const key = `${n.path}|${n.modifiedTime ?? ''}|${c?.fetchedAt ?? 0}|${c?.editedAt ?? 0}|${c?.text.length ?? -1}`;
    const cached = cache.get(n.id);
    if (cached?.key === key) return cached.doc;
    const doc = makeDoc({
      id: n.id,
      name: displayName(n),
      path: n.path,
      text: c?.text ?? '',
      ...(n.modifiedTime ? { modifiedTime: n.modifiedTime } : {}),
    });
    cache.set(n.id, { key, doc });
    return doc;
  });
  // 消えたノートを忘れる
  const alive = new Set(notes.map((n) => n.id));
  for (const id of cache.keys()) if (!alive.has(id)) cache.delete(id);
  return docs;
}
