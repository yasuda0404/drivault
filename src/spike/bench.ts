/**
 * Drive API のレイテンシー計測シナリオ。
 *
 * 書き込みを伴うシナリオ(保存・ダミー生成・削除)は、Vault 直下の `_bench/` フォルダの中だけを触る。
 * 既存のノートは読むだけで、書き換えない。
 */

import { DriveClient, FOLDER_MIME, type DriveFile, type RequestRecord } from '../drive';
import { DUMMY_GROUPS, dummyGroup, makeDummyNote } from './dummy';
import { runPool } from '../pool';
import { listVault, type VaultEntry } from '../vault/list';
import { summarize, type Summary } from './stats';

export type { VaultEntry };

export const BENCH_FOLDER = '_bench';
const WRITE_TEST_FILE = '_write-test.md';

export interface KindSummary extends Summary {
  kind: string;
  errors: number;
  retries: number;
  bytes: number;
}

export interface BenchResult {
  scenario: string;
  params: string;
  /** シナリオ全体の所要時間(ミリ秒) */
  wallMs: number;
  kinds: KindSummary[];
  note: string;
}

export type Progress = (done: number, total: number) => void;

/** 1 シナリオ分のリクエスト記録を集めて BenchResult にする */
export class Recorder {
  readonly records: RequestRecord[] = [];
  private readonly started = performance.now();

  readonly push = (r: RequestRecord): void => {
    this.records.push(r);
  };

  finish(scenario: string, params: string, note = ''): BenchResult {
    const wallMs = performance.now() - this.started;
    const kinds = [...new Set(this.records.map((r) => r.kind))].map((kind) => {
      const rs = this.records.filter((r) => r.kind === kind);
      return {
        kind,
        ...summarize(rs.map((r) => r.ms)),
        errors: rs.filter((r) => r.status < 200 || r.status >= 300).length,
        retries: rs.reduce((s, r) => s + r.retries, 0),
        bytes: rs.reduce((s, r) => s + r.bytes, 0),
      };
    });
    return { scenario, params, wallMs, kinds, note };
  }
}

const isMarkdown = (f: DriveFile) => f.mimeType !== FOLDER_MIME && f.name.toLowerCase().endsWith('.md');

export async function benchList(client: DriveClient, rec: Recorder, rootId: string, concurrency: number) {
  const { files: entries, folders } = await listVault(client, rootId, concurrency);
  const md = entries.filter(isMarkdown).length;
  return {
    entries,
    result: rec.finish('一覧取得', `並列 ${concurrency}`, `フォルダ ${folders.length} / ファイル ${entries.length}(md ${md})`),
  };
}

export async function benchFetch(
  client: DriveClient,
  rec: Recorder,
  entries: readonly VaultEntry[],
  concurrency: number,
  onProgress?: Progress,
): Promise<BenchResult> {
  const md = entries.filter(isMarkdown);
  let done = 0;
  const results = await runPool(md, concurrency, async (f) => {
    const text = await client.getContent(f.id);
    onProgress?.(++done, md.length);
    return text.length;
  });
  const failed = results.filter((r) => r.status === 'rejected').length;
  return rec.finish('本文取得', `並列 ${concurrency}`, `md ${md.length} 件${failed ? `、失敗 ${failed}` : ''}`);
}

/** Vault 直下の _bench フォルダを探し、無ければ作る */
async function ensureBenchFolder(client: DriveClient, rootId: string): Promise<DriveFile> {
  return (await client.findChild(rootId, BENCH_FOLDER, FOLDER_MIME)) ?? client.createFolder(BENCH_FOLDER, rootId);
}

/** 同じファイルへの保存を count 回、順番に行う(並列にはしない) */
export async function benchWrite(
  client: DriveClient,
  rec: Recorder,
  rootId: string,
  count: number,
  onProgress?: Progress,
): Promise<BenchResult> {
  const bench = await ensureBenchFolder(client, rootId);
  const file =
    (await client.findChild(bench.id, WRITE_TEST_FILE)) ??
    (await client.createFile(WRITE_TEST_FILE, bench.id, '# write test\n'));
  for (let i = 0; i < count; i++) {
    await client.updateContent(file.id, `# write test\n\n${new Date().toISOString()} (${i + 1}/${count})\n`);
    onProgress?.(i + 1, count);
  }
  return rec.finish('保存', `${count} 回・順番に`, `_bench/${WRITE_TEST_FILE} を上書き`);
}

/** 差分の確認(変更なしのときの往復時間)を count 回 */
export async function benchChanges(
  client: DriveClient,
  rec: Recorder,
  count: number,
  onProgress?: Progress,
): Promise<BenchResult> {
  const token = await client.getStartPageToken();
  for (let i = 0; i < count; i++) {
    await client.listChanges(token);
    onProgress?.(i + 1, count);
  }
  return rec.finish('差分確認', `${count} 回・順番に`, '変更なしの状態で changes.list');
}

/** _bench/group-XX/ にダミーノートを count 件そろえる(既にあるものは作らない) */
export async function generateDummies(
  client: DriveClient,
  rec: Recorder,
  rootId: string,
  count: number,
  concurrency: number,
  onProgress?: Progress,
): Promise<BenchResult> {
  const bench = await ensureBenchFolder(client, rootId);

  const groups = new Map<string, string>();
  const existing = new Set<string>();
  const groupNames = Array.from({ length: DUMMY_GROUPS }, (_, i) => dummyGroup(i));
  const found = await runPool(groupNames, concurrency, async (name) => {
    const folder = (await client.findChild(bench.id, name, FOLDER_MIME)) ?? (await client.createFolder(name, bench.id));
    groups.set(name, folder.id);
    let pageToken: string | undefined;
    do {
      const page = await client.listChildren(folder.id, pageToken);
      for (const f of page.files) existing.add(`${name}/${f.name}`);
      pageToken = page.nextPageToken;
    } while (pageToken);
  });
  const failed = found.find((r) => r.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;

  const todo = [...Array(count).keys()].filter((i) => !existing.has(`${dummyGroup(i)}/${makeDummyNote(i, count).name}`));
  let done = count - todo.length;
  onProgress?.(done, count);
  const results = await runPool(todo, concurrency, async (i) => {
    const { name, body } = makeDummyNote(i, count);
    await client.createFile(name, groups.get(dummyGroup(i)) as string, body);
    onProgress?.(++done, count);
  });
  const errors = results.filter((r) => r.status === 'rejected').length;
  return rec.finish(
    'ダミー生成',
    `並列 ${concurrency}`,
    `新規 ${todo.length - errors} 件(既存 ${count - todo.length})${errors ? `、失敗 ${errors}` : ''}`,
  );
}

/** _bench フォルダをゴミ箱へ移す(Drive のゴミ箱から 30 日間は戻せる) */
export async function trashBench(client: DriveClient, rootId: string): Promise<boolean> {
  const bench = await client.findChild(rootId, BENCH_FOLDER, FOLDER_MIME);
  if (!bench) return false;
  await client.trash(bench.id);
  return true;
}
