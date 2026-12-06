/**
 * Markdown → HAST(HTML の構文木)。React への変換は画面側で行う。
 *
 * 安全のため:
 * - 生 HTML は通さない(remark-rehype の既定で捨てられる)
 * - rehype-sanitize(GitHub と同じ許可リスト)で、javascript: などの危険な URL や属性を取り除く
 *
 * Obsidian の書き方のうち、[[wikilink]]・![[埋め込み]]・#タグ を扱う。フロントマターは本文から分けて返す。
 * 画像の埋め込み(![[a.png|300]])は <img class="embed-image" data-target> にし、中身は画面側で Drive から取る。
 */
import type { Element, Root as HastRoot } from 'hast';
import type { PhrasingContent, Root as MdastRoot } from 'mdast';
import { findAndReplace } from 'mdast-util-find-and-replace';
import rehypeSanitize, { defaultSchema, type Options as SanitizeSchema } from 'rehype-sanitize';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';

export interface WikiLink {
  /** ノート名またはパス(.md なし)。空なら同じノートの中 */
  target: string;
  heading: string | null;
  alias: string | null;
  embed: boolean;
}

/** [[target#heading|alias]]、先頭に ! があれば埋め込み */
const WIKILINK_SOURCE = String.raw`(!?)\[\[([^[\]|#\n]*)(?:#([^[\]|\n]+))?(?:\|([^[\]\n]+))?\]\]`;
/** 本文から探す用(g)。findAndReplace が lastIndex を使うので、ほかの用途と共用しない */
const WIKILINK = new RegExp(WIKILINK_SOURCE, 'g');
/** 1 つの [[...]] を解析する用 */
const WIKILINK_EXACT = new RegExp(`^${WIKILINK_SOURCE}$`);

/**
 * #タグ。直前が行頭か空白のときだけ。数字だけのもの(#123)はタグにしない(Obsidian と同じ)。
 * 使える文字: 文字・数字・_ - /
 */
const TAG = /(?<![^\s(])#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;

export function parseWikiLink(match: string): WikiLink | null {
  const m = WIKILINK_EXACT.exec(match);
  if (!m) return null;
  return {
    embed: m[1] === '!',
    target: (m[2] ?? '').trim(),
    heading: m[3]?.trim() || null,
    alias: m[4]?.trim() || null,
  };
}

/** 表示できる画像の拡張子(Obsidian と同じもの+avif・heic) */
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

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

export function wikiLinkLabel(link: WikiLink): string {
  if (link.alias) return link.alias;
  if (link.heading) return link.target ? `${link.target} > ${link.heading}` : link.heading;
  return link.target;
}

function remarkObsidian() {
  return (tree: MdastRoot) => {
    findAndReplace(
      tree,
      [
        [
          WIKILINK,
          (value: string): PhrasingContent | false => {
            const link = parseWikiLink(value);
            if (!link || (!link.target && !link.heading)) return false;
            if (link.embed && !link.heading && isImagePath(link.target)) {
              const { alt, width, height } = parseImageAlias(link.alias);
              return {
                type: 'emphasis',
                children: [],
                data: {
                  hName: 'img',
                  hProperties: {
                    className: ['embed-image'],
                    dataTarget: link.target,
                    alt: alt ?? baseName(link.target),
                    ...(width ? { width } : {}),
                    ...(height ? { height } : {}),
                  },
                },
              };
            }
            return {
              type: 'emphasis',
              children: [{ type: 'text', value: wikiLinkLabel(link) }],
              data: {
                hName: 'a',
                hProperties: {
                  href: '#',
                  className: link.embed ? ['wikilink', 'embed'] : ['wikilink'],
                  dataTarget: link.target,
                  ...(link.heading ? { dataHeading: link.heading } : {}),
                },
              },
            };
          },
        ],
        [
          TAG,
          (value: string, tag: string): PhrasingContent => ({
            type: 'emphasis',
            children: [{ type: 'text', value }],
            data: { hName: 'span', hProperties: { className: ['tag'], dataTag: tag } },
          }),
        ],
      ],
      { ignore: ['link', 'linkReference', 'inlineCode', 'code', 'yaml'] },
    );
  };
}

type AttributeDefs = NonNullable<SanitizeSchema['attributes']>[string];

/** 既定の許可リストから className の定義を除いて、こちらの定義を足す(同じ属性は先の定義が優先されるため) */
function withClasses(defs: AttributeDefs | undefined, classes: string[], extra: string[]): AttributeDefs {
  const kept = (defs ?? []).filter((d) => !(Array.isArray(d) ? d[0] === 'className' : d === 'className'));
  const original = (defs ?? []).find((d): d is [string, ...string[]] => Array.isArray(d) && d[0] === 'className');
  const allowed = [...(original ? (original.slice(1) as string[]) : []), ...classes];
  return [...kept, ['className', ...allowed], ...extra];
}

const schema: SanitizeSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    a: withClasses(defaultSchema.attributes?.['a'], ['wikilink', 'embed'], ['dataTarget', 'dataHeading']),
    span: withClasses(defaultSchema.attributes?.['span'], ['tag'], ['dataTag']),
    img: withClasses(defaultSchema.attributes?.['img'], ['embed-image'], ['dataTarget']),
  },
};

const processor = unified()
  .use(remarkParse)
  .use(remarkFrontmatter, ['yaml'])
  .use(remarkGfm)
  .use(remarkObsidian)
  .use(remarkRehype)
  .use(rehypeSanitize, schema);

export interface Rendered {
  hast: HastRoot;
  /** 先頭の YAML フロントマター(--- で囲まれた部分の中身)。無ければ null */
  frontmatter: string | null;
}

export function renderMarkdown(text: string): Rendered {
  const mdast = processor.parse(text);
  const first = mdast.children[0];
  const frontmatter = first?.type === 'yaml' ? first.value : null;
  const hast = processor.runSync(mdast) as HastRoot;
  return { hast, frontmatter };
}

export type { Element };
