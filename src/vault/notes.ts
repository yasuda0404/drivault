/**
 * ノートの作成・名前変更・移動・削除(ゴミ箱へ)。Drive に反映してから、ローカル DB を同じ状態にする。
 * いずれもサインインが必要(Drive のファイル ID が要るため。オフラインでの作成はフェーズ 3)。
 */
import type { DriveClient } from '../drive';
import { db, type Entry } from './db';
import { toEntry } from './plan';

export type NotesClient = Pick<DriveClient, 'createFile' | 'createFolder' | 'rename' | 'move' | 'trash'>;

/** Obsidian と同じく、ファイル名に使えない文字 */
const FORBIDDEN = /[\\/:*?"<>|#^[\]]/;

/** ノート名(.md なし)を確かめる。問題があれば理由、無ければ null */
export function validateNoteName(name: string): string | null {
  const n = name.trim();
  if (!n) return '名前を入れてください';
  if (n.startsWith('.')) return '「.」で始まる名前は使えません';
  if (FORBIDDEN.test(n)) return '次の文字は使えません: \\ / : * ? " < > | # ^ [ ]';
  return null;
}

/** フォルダ名を確かめる。問題があれば理由、無ければ null */
export const validateFolderName = validateNoteName;

/** 同じフォルダにある名前と重ならない「base.md」「base 1.md」… */
export function uniqueNoteName(base: string, taken: Iterable<string>): string {
  const names = new Set([...taken].map((n) => n.normalize('NFC').toLowerCase()));
  for (let i = 0; ; i++) {
    const name = `${i ? `${base} ${i}` : base}.md`;
    if (!names.has(name.normalize('NFC').toLowerCase())) return name;
  }
}

async function siblingNames(vaultId: string, parentId: string, exceptId?: string): Promise<string[]> {
  return (await db.entries.where('parentId').equals(parentId).toArray())
    .filter((e) => e.vaultId === vaultId && e.id !== exceptId)
    .map((e) => e.name);
}

function folderPathOf(parentId: string, vaultId: string, parent: Entry | undefined): string {
  return parentId === vaultId ? '' : (parent?.path ?? '');
}

/** 端末の時刻での YYYY-MM-DD */
export function localDate(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** 新しいノートの本文(プロパティ・題名の見出し・本文・タグ)。タグはフォルダの設定(__init__.md)から */
export function noteTemplate(title: string, now: Date, tags: readonly string[] = ['gdmemo']): string {
  return [
    '---',
    `title: ${yamlString(title)}`,
    `tags: [${tags.map(yamlString).join(', ')}]`,
    `created: ${localDate(now)}`,
    '---',
    '',
    `# ${title}`,
    '',
    '本文です',
    '',
    ...(tags.length ? [tags.map((t) => `#${t}`).join(' '), ''] : []),
  ].join('\n');
}

/** YAML の値として安全に書く(記号で始まる・: を含むなどのときは引用符で囲む) */
function yamlString(s: string): string {
  return /^[\w\p{L}\p{N}][^:#\n]*$/u.test(s) && !/\s$/.test(s) ? s : JSON.stringify(s);
}

/**
 * 名前を変えたとき、テンプレートのままの題名(プロパティの title と最初の見出し)も新しい名前にする。
 * 書き換えていなければ(古い名前と一致しなければ)そのまま。変わらなければ null を返す。
 */
export function retitle(text: string, oldTitle: string, newTitle: string): string | null {
  // フロントマター(先頭の --- と --- の間)と本文に分ける
  const fm = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  const fmEnd = fm ? fm[0].length : 0;
  let front = fm ? text.slice(0, fmEnd) : '';
  let body = text.slice(fmEnd);

  if (fm) {
    front = front.replace(/^title:[ \t]*(.*)$/m, (line, value: string) => {
      const v = value.trim().replace(/^(["'])(.*)\1$/, '$2');
      return v === oldTitle ? `title: ${yamlString(newTitle)}` : line;
    });
  }
  // 本文の最初の「# 見出し」だけを見る
  body = body.replace(/^#[ \t]+(.+?)[ \t]*$/m, (line, h: string) => (h === oldTitle ? `# ${newTitle}` : line));

  const out = front + body;
  return out === text ? null : out;
}

/** 新しいノートをテンプレートつきで作る。作ったノートの ID を返す */
export async function createNote(
  client: NotesClient,
  vaultId: string,
  parentId: string,
  base = '無題',
  now = new Date(),
  tags?: readonly string[],
): Promise<string> {
  const name = uniqueNoteName(base, await siblingNames(vaultId, parentId));
  return createNoteWithText(client, vaultId, parentId, name, noteTemplate(name.replace(/\.md$/, ''), now, tags));
}

/** 決まった名前(.md 付き)と本文でノートを作る。作ったノートの ID を返す */
export async function createNoteWithText(
  client: NotesClient,
  vaultId: string,
  parentId: string,
  name: string,
  text: string,
): Promise<string> {
  const file = await client.createFile(name, parentId, text);
  const dir = folderPathOf(parentId, vaultId, await db.entries.get(parentId));
  const entry = toEntry({ ...file, path: dir ? `${dir}/${file.name}` : file.name }, vaultId);
  await db.transaction('rw', db.entries, db.contents, async () => {
    await db.entries.put(entry);
    await db.contents.put({ id: entry.id, text, revision: entry.revision ?? '', fetchedAt: Date.now(), dirty: 0 });
  });
  return entry.id;
}

/**
 * ファイル(ノート・添付)やフォルダを別のフォルダへ移す。newParentId は Vault のルートか、Vault 内のフォルダ。
 * フォルダを移すと、配下のパス(とアップロード待ちのファイルの置き場所)もすべて書き換える。
 */
export async function moveEntry(client: NotesClient, id: string, newParentId: string): Promise<void> {
  const entry = await db.entries.get(id);
  if (!entry) throw new Error('ファイルが見つかりません');
  if (entry.parentId === newParentId) return;
  const parent = newParentId === entry.vaultId ? undefined : await db.entries.get(newParentId);
  if (newParentId !== entry.vaultId && (parent?.kind !== 'folder' || parent.vaultId !== entry.vaultId)) {
    throw new Error('移動先のフォルダが見つかりません');
  }
  const descendants = entry.kind === 'folder' ? await descendantIds(id) : [id];
  if (descendants.includes(newParentId)) throw new Error('フォルダを自分自身の中へは移せません');
  const key = (n: string) => n.normalize('NFC').toLowerCase();
  if ((await siblingNames(entry.vaultId, newParentId)).some((n) => key(n) === key(entry.name))) {
    throw new Error(`移動先に同じ名前の${entry.kind === 'folder' ? 'フォルダ' : 'ファイル'}「${entry.name}」があります`);
  }

  const file = await client.move(id, newParentId, entry.parentId);
  const dir = folderPathOf(newParentId, entry.vaultId, parent);
  const newPath = dir ? `${dir}/${entry.name}` : entry.name;
  await db.transaction('rw', db.entries, db.uploads, async () => {
    await db.entries.update(id, {
      parentId: newParentId,
      path: newPath,
      ...(file.modifiedTime ? { modifiedTime: file.modifiedTime } : {}),
    });
    if (entry.kind !== 'folder') return;
    const oldPrefix = `${entry.path}/`;
    const rebase = (p: string) => (p === entry.path ? newPath : p.startsWith(oldPrefix) ? `${newPath}/${p.slice(oldPrefix.length)}` : p);
    const children = (await db.entries.bulkGet(descendants.slice(1))).filter((e): e is Entry => !!e);
    await db.entries.bulkPut(children.map((e) => ({ ...e, path: rebase(e.path) })));
    await db.uploads
      .where('vaultId')
      .equals(entry.vaultId)
      .modify((u) => {
        u.folderPath = rebase(u.folderPath);
      });
  });
}

/** ノートの名前を変える(newName は .md なし)。リンクの書き換えはフェーズ 2 */
export async function renameNote(client: NotesClient, id: string, newName: string): Promise<void> {
  const problem = validateNoteName(newName);
  if (problem) throw new Error(problem);
  const entry = await db.entries.get(id);
  if (!entry) throw new Error('ノートが見つかりません');
  const name = `${newName.trim()}.md`;
  if (name === entry.name) return;
  const taken = (await siblingNames(entry.vaultId, entry.parentId, id)).map((n) => n.normalize('NFC').toLowerCase());
  if (taken.includes(name.normalize('NFC').toLowerCase())) throw new Error(`同じフォルダに「${newName.trim()}」があります`);

  const file = await client.rename(id, name);
  const dir = entry.path.slice(0, entry.path.length - entry.name.length);
  await db.entries.update(id, {
    name: file.name,
    path: `${dir}${file.name}`,
    ...(file.modifiedTime ? { modifiedTime: file.modifiedTime } : {}),
  });
}

/** フォルダを作る。作ったフォルダの ID を返す */
export async function createFolder(client: NotesClient, vaultId: string, parentId: string, name: string): Promise<string> {
  const problem = validateFolderName(name);
  if (problem) throw new Error(problem);
  const n = name.trim();
  const key = (s: string) => s.normalize('NFC').toLowerCase();
  if ((await siblingNames(vaultId, parentId)).some((s) => key(s) === key(n))) throw new Error(`同じ場所に「${n}」があります`);

  const file = await client.createFolder(n, parentId);
  const dir = folderPathOf(parentId, vaultId, await db.entries.get(parentId));
  await db.entries.put(toEntry({ ...file, path: dir ? `${dir}/${file.name}` : file.name }, vaultId));
  return file.id;
}

/** フォルダとその中身すべての ID(フォルダ自身を含む、幅優先) */
export async function descendantIds(folderId: string): Promise<string[]> {
  const ids = [folderId];
  for (let i = 0; i < ids.length; i++) {
    const children = (await db.entries.where('parentId').equals(ids[i] as string).primaryKeys()) as string[];
    for (const c of children) if (!ids.includes(c)) ids.push(c);
  }
  return ids;
}

/**
 * フォルダを中身ごと Drive のゴミ箱へ移し、ローカルからも消す。消した ID(フォルダ自身を含む)を返す。
 * Drive ではフォルダをゴミ箱へ移すと中身も一緒に移り、まとめて戻せる。
 */
export async function trashFolder(client: NotesClient, id: string): Promise<string[]> {
  const entry = await db.entries.get(id);
  if (entry?.kind !== 'folder') throw new Error('フォルダが見つかりません');
  const ids = await descendantIds(id);
  await client.trash(id);
  await db.transaction('rw', db.entries, db.contents, async () => {
    await db.entries.bulkDelete(ids);
    await db.contents.bulkDelete(ids);
  });
  return ids;
}

/** ノートを Drive のゴミ箱へ移し、ローカルからも消す(Drive のゴミ箱から 30 日間は戻せる) */
export async function trashNote(client: NotesClient, id: string): Promise<void> {
  await client.trash(id);
  await db.transaction('rw', db.entries, db.contents, async () => {
    await db.entries.delete(id);
    await db.contents.delete(id);
  });
}
