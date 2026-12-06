import type { BenchResult } from './bench';

const KIND_LABELS: Record<string, string> = {
  list: '一覧',
  get: '本文',
  update: '保存',
  create: '作成',
  'create-folder': 'フォルダ作成',
  find: '検索',
  meta: 'メタデータ',
  changes: '差分',
  'changes-token': '差分トークン',
  trash: 'ゴミ箱',
};

export const kindLabel = (kind: string) => KIND_LABELS[kind] ?? kind;

export const ms = (v: number) => (Number.isFinite(v) ? `${Math.round(v)}` : '-');
export const sec = (v: number) => `${(v / 1000).toFixed(1)}s`;
export const kb = (v: number) => `${(v / 1024).toFixed(1)}`;

export const TABLE_HEADERS = ['シナリオ', '条件', '種類', '件数', '失敗', '再試行', 'p50(ms)', 'p95(ms)', '最大(ms)', '受信KB', '全体', '備考'];

/** 結果 1 件を表の行(種類ごとに 1 行)にする */
export function toRows(r: BenchResult): string[][] {
  const kinds = r.kinds.length ? r.kinds : [null];
  return kinds.map((k, i) => [
    i === 0 ? r.scenario : '',
    i === 0 ? r.params : '',
    k ? kindLabel(k.kind) : '-',
    k ? String(k.count) : '0',
    k ? String(k.errors) : '0',
    k ? String(k.retries) : '0',
    k ? ms(k.p50) : '-',
    k ? ms(k.p95) : '-',
    k ? ms(k.max) : '-',
    k ? kb(k.bytes) : '-',
    i === 0 ? sec(r.wallMs) : '',
    i === 0 ? r.note : '',
  ]);
}

export function toMarkdown(results: readonly BenchResult[], header: string): string {
  const rows = results.flatMap(toRows);
  const line = (cells: readonly string[]) => `| ${cells.map((c) => c.replace(/\|/g, '\\|')).join(' | ')} |`;
  return [
    header,
    '',
    line(TABLE_HEADERS),
    line(TABLE_HEADERS.map(() => '---')),
    ...rows.map(line),
    '',
  ].join('\n');
}
