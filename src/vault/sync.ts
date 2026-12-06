/**
 * Drive → ローカル DB の同期。
 * - syncVault: Vault 全体の一覧を取り直す(起動時・手動・フォルダの変更があったとき)
 * - pollChanges: 前回からの変更だけを changes.list で取り込む(30 秒ごと・フォーカス時)
 */
import type { DriveClient } from '../drive';
import { runPool } from '../pool';
import { db, getSetting, setSetting, type Entry } from './db';
import { listVault } from './list';
import { planChanges, planSync, prioritize, toEntry, type RemoteChange } from './plan';

/** changes.list の続きの位置(Vault ごと) */
const tokenKey = (vaultId: string) => `changesToken:${vaultId}`;

/** フェーズ0の計測で、並列 16 まで比例して速くなることを確かめた */
const FETCH_CONCURRENCY = 16;
const LIST_CONCURRENCY = 8;

export type SyncProgress =
  | { phase: 'listing' }
  | { phase: 'fetching'; done: number; total: number }
  | { phase: 'done'; fetched: number; failed: number; at: number };

export async function syncVault(
  client: DriveClient,
  vaultId: string,
  options: { priority?: ReadonlySet<string>; onProgress?: (p: SyncProgress) => void } = {},
): Promise<void> {
  const { onProgress } = options;
  onProgress?.({ phase: 'listing' });
  // 一覧を取る「前」の位置を覚えておく。一覧を取っている間の変更も、次の pollChanges で拾える
  const token = await client.getStartPageToken();
  const { files, folders } = await listVault(client, vaultId, LIST_CONCURRENCY);
  const remote = [...folders, ...files].map((f) => toEntry(f, vaultId));

  const localIds = (await db.entries.where('vaultId').equals(vaultId).primaryKeys()) as string[];
  const contents = await db.contents.bulkGet(remote.filter((e) => e.kind === 'note').map((e) => e.id));
  const revisions = new Map(contents.flatMap((c) => (c ? [[c.id, c.revision] as const] : [])));
  const dirtyIds = new Set((await db.contents.where('dirty').equals(1).primaryKeys()) as string[]);
  const plan = planSync(remote, localIds, revisions, dirtyIds);

  await db.transaction('rw', db.entries, db.contents, async () => {
    await db.entries.bulkPut(plan.upserts);
    await db.entries.bulkDelete(plan.removals);
    await db.contents.bulkDelete(plan.removals);
  });

  const byId = new Map(remote.map((e) => [e.id, e]));
  const fetches = prioritize(plan.fetches, options.priority ?? new Set());
  const failed = await fetchMany(client, fetches.map((id) => byId.get(id) as Entry), onProgress);
  await setSetting(tokenKey(vaultId), token);
  onProgress?.({ phase: 'done', fetched: fetches.length - failed, failed, at: Date.now() });
}

/** 本文をまとめて取る。失敗した件数を返す */
async function fetchMany(client: DriveClient, entries: readonly Entry[], onProgress?: (p: SyncProgress) => void): Promise<number> {
  let done = 0;
  if (entries.length) onProgress?.({ phase: 'fetching', done, total: entries.length });
  const results = await runPool(entries, FETCH_CONCURRENCY, async (entry) => {
    await fetchContent(client, entry);
    onProgress?.({ phase: 'fetching', done: ++done, total: entries.length });
  });
  return results.filter((r) => r.status === 'rejected').length;
}

export interface PollResult {
  /** 反映した変更の件数(追加・更新・削除) */
  changed: number;
  /** フォルダの変更などで Vault 全体を取り直した */
  resynced: boolean;
}

/**
 * 前回からの変更を取り込む。まだ一度も syncVault していなければ、syncVault を行う。
 * 自分の保存も変更として返ってくるが、版が同じなので本文は取り直さない。
 */
export async function pollChanges(
  client: DriveClient,
  vaultId: string,
  onProgress?: (p: SyncProgress) => void,
): Promise<PollResult> {
  let token = await getSetting<string>(tokenKey(vaultId));
  if (!token) {
    await syncVault(client, vaultId, onProgress ? { onProgress } : {});
    return { changed: 0, resynced: true };
  }

  const changes: RemoteChange[] = [];
  for (;;) {
    const page = await client.listChanges(token);
    changes.push(...page.changes);
    if (page.newStartPageToken) {
      token = page.newStartPageToken;
      break;
    }
    if (!page.nextPageToken) break;
    token = page.nextPageToken;
  }
  if (!changes.length) {
    await setSetting(tokenKey(vaultId), token);
    return { changed: 0, resynced: false };
  }

  const local = new Map((await db.entries.where('vaultId').equals(vaultId).toArray()).map((e) => [e.id, e]));
  const dirtyIds = new Set((await db.contents.where('dirty').equals(1).primaryKeys()) as string[]);
  const plan = planChanges(changes, local, vaultId, dirtyIds);
  if (plan.fullResync) {
    await syncVault(client, vaultId, onProgress ? { onProgress } : {});
    return { changed: plan.upserts.length + plan.removals.length, resynced: true };
  }

  await db.transaction('rw', db.entries, db.contents, async () => {
    await db.entries.bulkPut(plan.upserts);
    await db.entries.bulkDelete(plan.removals);
    await db.contents.bulkDelete(plan.removals);
  });

  // 版が変わったノート(未保存の編集があるものは除く)の本文を取り直す
  const contents = await db.contents.bulkGet(plan.upserts.map((e) => e.id));
  const stale = plan.upserts.filter((e, i) => {
    const c = contents[i];
    return e.kind === 'note' && !c?.dirty && (e.revision === undefined || c?.revision !== e.revision);
  });
  await fetchMany(client, stale);
  await setSetting(tokenKey(vaultId), token);
  return { changed: plan.upserts.length + plan.removals.length, resynced: false };
}

/**
 * 1 件の本文を Drive から取ってローカル DB に保存する。
 * 取得中に編集が始まっていたら(未保存の編集があれば)上書きしない。
 * discard なら未保存の編集を捨てて上書きする。このときは entry が古い可能性があるので、Drive の版を改めて問い合わせる。
 */
export async function fetchContent(client: DriveClient, entry: Entry, options: { discard?: boolean } = {}): Promise<void> {
  const [text, meta] = await Promise.all([client.getContent(entry.id), options.discard ? client.getMetadata(entry.id) : null]);
  const revision = (meta ? (meta.md5Checksum ?? meta.version) : entry.revision) ?? '';
  await db.transaction('rw', db.contents, db.entries, async () => {
    const current = await db.contents.get(entry.id);
    if (current?.dirty && !options.discard) return;
    await db.contents.put({ id: entry.id, text, revision, fetchedAt: Date.now(), dirty: 0 });
    if (meta) await db.entries.update(entry.id, { revision });
  });
}
