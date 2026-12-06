/**
 * ノートの絞り込み(クイックスイッチャー)と全文検索。副作用なし。
 *
 * 全文検索は、正規化した本文に対する部分一致で行う。
 * 日本語は単語の区切りが無いので、形態素解析や n-gram の索引よりも、部分一致の方が取りこぼしが無く正確。
 * 5,000 ノート(約 10MB)でも 1 回の検索は数十ミリ秒に収まる(search.test.ts で確認)。
 */

/** 全角英数を半角に、大文字を小文字に、濁点の分かれた形をまとめる */
export function normalize(s: string): string {
  return s.normalize('NFKC').toLowerCase();
}

export interface SearchDoc {
  id: string;
  /** 表示名(.md なし) */
  name: string;
  path: string;
  text: string;
  modifiedTime?: string;
  normName: string;
  normPath: string;
  normText: string;
}

export function makeDoc(d: { id: string; name: string; path: string; text: string; modifiedTime?: string }): SearchDoc {
  return { ...d, normName: normalize(d.name), normPath: normalize(d.path), normText: normalize(d.text) };
}

/** 検索語。空白で区切ると AND。"…" で囲むと空白を含む語 */
export function parseQuery(query: string): string[] {
  const terms: string[] = [];
  for (const m of normalize(query).matchAll(/"([^"]+)"|(\S+)/g)) {
    const t = (m[1] ?? m[2] ?? '').trim();
    if (t) terms.push(t);
  }
  return terms;
}

// ---- クイックスイッチャー ----

/** 名前・パスに対する一致の強さ。一致しなければ 0 */
export function nameScore(doc: Pick<SearchDoc, 'normName' | 'normPath'>, query: string): number {
  const q = normalize(query.trim());
  if (!q) return 1;
  const { normName: name, normPath: path } = doc;
  if (name === q) return 1000;
  if (name.startsWith(q)) return 800 - name.length;
  const i = name.indexOf(q);
  if (i >= 0) return 600 - i - name.length;
  if (path.includes(q)) return 400 - path.length;
  // 飛び飛びの一致(例: "dvt" → "drivault 開発" の d・v・t)。間が詰まっているほど高い
  const gaps = subsequenceGaps(name, q) ?? subsequenceGaps(path, q);
  return gaps === null ? 0 : Math.max(1, 200 - gaps * 5);
}

function subsequenceGaps(text: string, q: string): number | null {
  let pos = -1;
  let gaps = 0;
  for (const ch of q) {
    if (ch === ' ') continue;
    const next = text.indexOf(ch, pos + 1);
    if (next < 0) return null;
    if (pos >= 0) gaps += next - pos - 1;
    pos = next;
  }
  return gaps;
}

export function filterByName<T extends Pick<SearchDoc, 'normName' | 'normPath' | 'name'>>(docs: readonly T[], query: string, limit = 50): T[] {
  return docs
    .map((d) => ({ d, s: nameScore(d, query) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.d.name.length - b.d.name.length || a.d.name.localeCompare(b.d.name, 'ja'))
    .slice(0, limit)
    .map((x) => x.d);
}

// ---- 全文検索 ----

export interface SearchHit {
  doc: SearchDoc;
  score: number;
  /** 本文中の一致の数(各語の合計、上限あり) */
  matches: number;
  snippet: Snippet | null;
}

/** 前後を切り出した本文と、その中の一致箇所 */
export interface Snippet {
  text: string;
  ranges: [number, number][];
  /** 先頭・末尾を省略したか */
  head: boolean;
  tail: boolean;
}

const MAX_COUNT = 50;

function countOf(haystack: string, needle: string): number {
  let n = 0;
  for (let i = haystack.indexOf(needle); i >= 0 && n < MAX_COUNT; i = haystack.indexOf(needle, i + needle.length)) n++;
  return n;
}

export function searchDocs(docs: readonly SearchDoc[], query: string, limit = 100): SearchHit[] {
  const terms = parseQuery(query);
  if (!terms.length) return [];
  const hits: SearchHit[] = [];
  for (const doc of docs) {
    let score = 0;
    let matches = 0;
    let ok = true;
    for (const t of terms) {
      const inName = doc.normName.includes(t);
      const inPath = !inName && doc.normPath.includes(t);
      const count = countOf(doc.normText, t);
      if (!inName && !inPath && !count) {
        ok = false;
        break;
      }
      score += (inName ? 100 : inPath ? 30 : 0) + Math.min(count, 10) * 3;
      matches += count;
    }
    if (ok) hits.push({ doc, score, matches, snippet: null });
  }
  hits.sort(
    (a, b) => b.score - a.score || (b.doc.modifiedTime ?? '').localeCompare(a.doc.modifiedTime ?? '') || a.doc.name.localeCompare(b.doc.name, 'ja'),
  );
  return hits.slice(0, limit).map((h) => ({ ...h, snippet: makeSnippet(h.doc.text, terms) }));
}

/**
 * 最初の一致の前後を切り出す。一致箇所は元の本文の位置で返す。
 * NFKC で長さが変わる文字(合字など)があると位置がずれるので、元の本文を 1 文字ずつ正規化して対応を取る。
 */
export function makeSnippet(text: string, terms: readonly string[], before = 30, after = 70): Snippet | null {
  const { norm, map } = normalizeWithMap(text);
  let first = -1;
  for (const t of terms) {
    const i = norm.indexOf(t);
    if (i >= 0 && (first < 0 || i < first)) first = i;
  }
  if (first < 0) return null;
  const startOrig = map[first] ?? 0;
  const start = Math.max(0, startOrig - before);
  const end = Math.min(text.length, startOrig + after);
  const slice = text.slice(start, end);

  const ranges: [number, number][] = [];
  for (const t of terms) {
    for (let i = norm.indexOf(t); i >= 0; i = norm.indexOf(t, i + t.length)) {
      const s = map[i] ?? 0;
      const e = map[i + t.length] ?? text.length;
      if (s >= end) break;
      if (e > start) ranges.push([Math.max(s, start) - start, Math.min(e, end) - start]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  // 改行などは空白 1 文字に(長さを変えないので、一致箇所の位置はそのまま使える)
  return { text: slice.replace(/\s/g, ' '), ranges: merged, head: start > 0, tail: end < text.length };
}

/**
 * 正規化した文字列と、その各位置が元の文字列のどこに当たるか(末尾の 1 つ先も含む)。
 * 「テ」+「濁点」のような結合文字は、前の文字とまとめて正規化する。
 */
function normalizeWithMap(text: string): { norm: string; map: number[] } {
  let norm = '';
  const map: number[] = [];
  let i = 0;
  for (const m of text.matchAll(/\P{M}\p{M}*|\p{M}+/gsu)) {
    const unit = m[0];
    const n = normalize(unit);
    for (let k = 0; k < n.length; k++) map.push(i);
    norm += n;
    i += unit.length;
  }
  map.push(text.length);
  return { norm, map };
}
