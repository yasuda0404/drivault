/** 表示できる画像の拡張子(Obsidian と同じもの+avif・heic)。描画の仕組みを読み込まずに使えるよう分けておく */
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif|heic|heif)$/i;

export function isImagePath(path: string): boolean {
  return IMAGE_EXT.test(path.trim());
}

export interface ImageAlias {
  alt: string | null;
  width?: number;
  height?: number;
}

/**
 * 画像の別名部分を読む(Obsidian と同じ)。
 * "300" → 幅 300、"300x200" → 幅と高さ、"説明|300" → 代替テキストと幅、それ以外は代替テキスト
 */
export function parseImageAlias(alias: string | null | undefined): ImageAlias {
  const raw = alias?.trim() ?? '';
  const m = /^(?:(.*)\|)?\s*(\d+)(?:\s*x\s*(\d+))?\s*$/.exec(raw);
  if (!m) return { alt: raw || null };
  return {
    alt: m[1]?.trim() || null,
    width: Number(m[2]),
    ...(m[3] ? { height: Number(m[3]) } : {}),
  };
}

export interface ImageRef {
  /** ![[ ]] ならリンク先の名前・パス、![]( ) なら URL(エンコードされたまま) */
  target: string;
  /** ![]( ) の形式 */
  markdown: boolean;
  /** https:// の画像 */
  external: boolean;
  alt: string | null;
  width?: number;
  height?: number;
}

const WIKI_IMAGE = /!\[\[([^[\]|#\n]+?)(?:#[^[\]|\n]*)?(?:\|([^[\]\n]*))?\]\]/g;
const MD_IMAGE = /!\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;

/** 1 行の中の画像の参照(![[a.png|300]]・![説明|300](a.png)・![](https://…))を、出てくる順に */
export function findImageRefs(line: string): ImageRef[] {
  const found: { index: number; ref: ImageRef }[] = [];
  for (const m of line.matchAll(WIKI_IMAGE)) {
    const target = (m[1] ?? '').trim();
    if (!isImagePath(target)) continue;
    found.push({ index: m.index, ref: { target, markdown: false, external: false, ...parseImageAlias(m[2]) } });
  }
  for (const m of line.matchAll(MD_IMAGE)) {
    const url = m[2] ?? '';
    const external = /^https?:\/\//i.test(url);
    if (!external && (/^[a-z][a-z\d+.-]*:/i.test(url) || !isImagePath(decode(url)))) continue;
    found.push({ index: m.index, ref: { target: url, markdown: true, external, ...parseImageAlias(m[1]) } });
  }
  return found.sort((a, b) => a.index - b.index).map((f) => f.ref);
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
