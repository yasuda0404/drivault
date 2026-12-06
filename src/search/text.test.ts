import { describe, expect, it } from 'vitest';
import { filterByName, makeDoc, makeSnippet, nameScore, normalize, parseQuery, searchDocs } from './text';

const doc = (id: string, name: string, text: string, path = `${name}.md`, modifiedTime?: string) =>
  makeDoc({ id, name, path, text, ...(modifiedTime ? { modifiedTime } : {}) });

describe('normalize / parseQuery', () => {
  it('folds width, case and decomposed kana', () => {
    expect(normalize('ＧＤメモ')).toBe('gdメモ');
    expect(normalize('データ'.normalize('NFD'))).toBe('データ');
  });

  it('splits on spaces and keeps quoted phrases', () => {
    expect(parseQuery(' Drive  "google ドライブ" 同期 ')).toEqual(['drive', 'google ドライブ', '同期']);
  });
});

describe('quick switcher ranking', () => {
  const docs = [doc('1', 'drivault 開発', ''), doc('2', '開発メモ', ''), doc('3', 'Welcome', '', 'daily/Welcome.md'), doc('4', '用語集', '', 'drivault/用語集.md')];

  it('ranks exact > prefix > substring > path > fuzzy', () => {
    expect(nameScore(docs[1]!, '開発メモ')).toBeGreaterThan(nameScore(docs[1]!, '開発'));
    expect(filterByName(docs, '開発').map((d) => d.id)).toEqual(['2', '1']);
    expect(filterByName(docs, 'drivault').map((d) => d.id)).toEqual(['1', '4']);
    expect(filterByName(docs, 'dv開').map((d) => d.id)).toEqual(['1']);
  });

  it('returns everything for an empty query and nothing for no match', () => {
    expect(filterByName(docs, '')).toHaveLength(4);
    expect(filterByName(docs, 'zzz')).toEqual([]);
  });
});

describe('searchDocs', () => {
  const docs = [
    doc('a', '同期の設計', 'Drive との同期は changes.list を使う。', 'a.md', '2026-12-01'),
    doc('b', '会議メモ', '同期について話した。Ｄｒｉｖｅの速度も確認。同期は 30 秒ごと。', 'b.md', '2026-12-05'),
    doc('c', '買い物', '牛乳とパン', 'c.md'),
  ];

  it('matches Japanese substrings and full-width text', () => {
    expect(searchDocs(docs, '同期').map((h) => h.doc.id)).toEqual(['a', 'b']);
    expect(searchDocs(docs, 'drive').map((h) => h.doc.id).sort()).toEqual(['a', 'b']);
  });

  it('requires every term (AND)', () => {
    expect(searchDocs(docs, '同期 速度').map((h) => h.doc.id)).toEqual(['b']);
    expect(searchDocs(docs, '同期 牛乳')).toEqual([]);
  });

  it('finds single kanji', () => {
    expect(searchDocs(docs, '牛').map((h) => h.doc.id)).toEqual(['c']);
  });

  it('builds a snippet with highlighted ranges', () => {
    const hit = searchDocs(docs, '速度')[0]!;
    const s = hit.snippet!;
    expect(s.ranges).toHaveLength(1);
    const [from, to] = s.ranges[0]!;
    expect(s.text.slice(from, to)).toBe('速度');
  });
});

describe('makeSnippet', () => {
  it('maps positions back through normalization and newlines', () => {
    const text = 'まえ\nＡＢＣと\nデータ'.normalize('NFD');
    const s = makeSnippet(text, ['abc', 'データ'])!;
    expect(s.ranges.map(([a, b]) => s.text.slice(a, b).normalize('NFC'))).toEqual(['ＡＢＣ', 'データ']);
    expect(s.text).not.toContain('\n');
  });

  it('trims long text around the first match', () => {
    const s = makeSnippet(`${'あ'.repeat(200)}目印${'い'.repeat(200)}`, ['目印'])!;
    expect(s.head && s.tail).toBe(true);
    expect(s.text.length).toBeLessThan(120);
  });
});

describe('performance', () => {
  it('searches 5,000 notes of ~2KB in well under a second', () => {
    const body = '同期とキャッシュの設計について。Drive API の速さを測った。'.repeat(60);
    const many = Array.from({ length: 5000 }, (_, i) => doc(String(i), `note-${i}`, i % 500 === 0 ? `${body} 目印` : body));
    const t0 = performance.now();
    const hits = searchDocs(many, '目印 同期');
    const ms = performance.now() - t0;
    expect(hits).toHaveLength(10);
    expect(ms).toBeLessThan(1000);
  });
});
