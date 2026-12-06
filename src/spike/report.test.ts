import { describe, expect, it } from 'vitest';
import type { BenchResult } from './bench';
import { toMarkdown, toRows } from './report';

const result: BenchResult = {
  scenario: '本文取得',
  params: '並列 8',
  wallMs: 4321,
  note: 'md 2 件',
  kinds: [{ kind: 'get', count: 2, mean: 250, p50: 250, p95: 295, max: 300, errors: 0, retries: 1, bytes: 2048 }],
};

describe('report', () => {
  it('makes one row per request kind', () => {
    expect(toRows(result)).toEqual([
      ['本文取得', '並列 8', '本文', '2', '0', '1', '250', '295', '300', '2.0', '4.3s', 'md 2 件'],
    ]);
  });

  it('renders a markdown table and escapes pipes', () => {
    const md = toMarkdown([{ ...result, note: 'a|b' }], '## 計測結果');
    expect(md).toContain('| シナリオ | 条件 |');
    expect(md).toContain('a\\|b');
  });
});
