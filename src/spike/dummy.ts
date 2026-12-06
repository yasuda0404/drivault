/**
 * 計測用のダミーノートを作る。
 * 実際のノートに近づけるため、フロントマター・見出し・wikilink・タグ・本文(約 1〜3 KB)を含める。
 */

const WORDS = [
  'Drive', '同期', 'ノート', 'リンク', '設計', '検索', 'キャッシュ', 'メモ', '計画', '会議',
  'アイデア', '読書', '振り返り', 'タスク', '実験', '仮説', '結果', '課題', '参考', '要約',
];
const TAGS = ['bench', 'idea', 'reading', 'meeting', 'project', 'log'];

export const DUMMY_GROUPS = 10;

/** 決定的な疑似乱数(同じ seed なら同じ列) */
function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x1_0000_0000;
  };
}

export function dummyName(index: number): string {
  return `bench-${String(index).padStart(5, '0')}`;
}

/** そのノートを入れるサブフォルダ(group-01〜) */
export function dummyGroup(index: number): string {
  return `group-${String((index % DUMMY_GROUPS) + 1).padStart(2, '0')}`;
}

export function makeDummyNote(index: number, total: number): { name: string; body: string } {
  const rand = rng(index + 1);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
  const name = dummyName(index);

  const links = Array.from({ length: 1 + Math.floor(rand() * 4) }, () => `[[${dummyName(Math.floor(rand() * total))}]]`);
  const tags = [...new Set(Array.from({ length: 1 + Math.floor(rand() * 2) }, () => pick(TAGS)))];

  const paragraphs = Array.from({ length: 3 + Math.floor(rand() * 6) }, () =>
    Array.from({ length: 20 + Math.floor(rand() * 40) }, () => pick(WORDS)).join(' ') + '。',
  );

  const body = [
    '---',
    `tags: [${tags.join(', ')}]`,
    `created: 2026-12-06`,
    '---',
    '',
    `# ${name}`,
    '',
    `関連: ${links.join(' ')}`,
    '',
    ...paragraphs.flatMap((p, i) => (i % 3 === 0 ? [`## 節 ${i / 3 + 1}`, '', p, ''] : [p, ''])),
    tags.map((t) => `#${t}`).join(' '),
    '',
  ].join('\n');

  return { name: `${name}.md`, body };
}
