/**
 * フォルダごとの既定の設定(__init__.md)。
 *
 * - Vault の直下と各フォルダに __init__.md を置き、先頭の YAML(フロントマター)に設定を書く
 * - 項目ごとに、書かれていなければ上のフォルダの値を使う(__init__.md が無いフォルダは、すべて上と同じ)
 * - いちばん上はアプリの既定値(APP_DEFAULTS)
 *
 * 項目(YAML のキー):
 *   editor_font / editor_font_size    編集画面のフォント(CSS の font-family)と大きさ(px)
 *   preview_font / preview_font_size  閲覧画面のフォントと大きさ
 *   new_note_name                     新規ノートの名前。{{date:yyyy-mm-dd}}・{{time:HH-mm}} は作った日時になる
 *   tags                              新規ノートに付けるタグ([work, private] か、1 行に 1 つ「- work」)
 */

export const INIT_NAME = '__init__.md';

export interface FolderConfig {
  editorFont: string;
  editorFontSize: number;
  previewFont: string;
  previewFontSize: number;
  newNoteName: string;
  tags: string[];
}

const SYSTEM_FONT = "system-ui, -apple-system, 'Hiragino Sans', 'Noto Sans JP', sans-serif";

/** いちばん上(Vault の直下に __init__.md が無い・項目が書かれていない)ときの値 */
export const APP_DEFAULTS: FolderConfig = {
  editorFont: SYSTEM_FONT,
  editorFontSize: 15,
  previewFont: SYSTEM_FONT,
  previewFontSize: 15,
  newNoteName: '無題',
  tags: ['gdmemo'],
};

/** YAML のキーと FolderConfig の項目の対応 */
const KEYS = {
  editor_font: 'editorFont',
  editor_font_size: 'editorFontSize',
  preview_font: 'previewFont',
  preview_font_size: 'previewFontSize',
  new_note_name: 'newNoteName',
  tags: 'tags',
} as const satisfies Record<string, keyof FolderConfig>;

const FONT_SIZE_MIN = 8;
const FONT_SIZE_MAX = 48;

// ---- YAML(フロントマターで使う範囲だけ) ----

type YamlValue = string | number | boolean | null | YamlValue[];

/** 先頭の --- で囲まれた部分。無ければ null */
export function frontmatterOf(text: string): string | null {
  return /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] ?? null;
}

/**
 * 「key: 値」の並びを読む。値は文字列(引用符あり・なし)・数・true/false・[a, b]・続く行の「- a」。
 * 入れ子の対応表や複数行の文字列は読まない(設定には使わないため)
 */
export function parseSimpleYaml(src: string): Record<string, YamlValue> {
  const out: Record<string, YamlValue> = {};
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    const m = /^([A-Za-z_][\w-]*)\s*:(?:\s+(.*))?$/.exec(line);
    if (!m) continue;
    const key = m[1] as string;
    const raw = stripComment(m[2] ?? '').trim();
    if (raw) {
      out[key] = parseScalarOrList(raw);
      continue;
    }
    // 続く「- 値」の行をリストとして読む
    const items: YamlValue[] = [];
    while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1] as string)) {
      i++;
      items.push(parseScalar(stripComment((lines[i] as string).replace(/^\s*-\s+/, '')).trim()));
    }
    out[key] = items.length ? items : null;
  }
  return out;
}

/** 引用符の外の「 #」から後ろはコメント */
function stripComment(s: string): string {
  let quote: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '#' && (i === 0 || /\s/.test(s[i - 1] as string))) {
      return s.slice(0, i);
    }
  }
  return s;
}

function parseScalarOrList(raw: string): YamlValue {
  if (raw.startsWith('[') && raw.endsWith(']')) {
    const inner = raw.slice(1, -1).trim();
    return inner ? splitFlow(inner).map((s) => parseScalar(s.trim())) : [];
  }
  return parseScalar(raw);
}

/** [a, "b, c", d] のカンマで分ける(引用符の中は分けない) */
function splitFlow(s: string): string[] {
  const parts: string[] = [];
  let quote: string | null = null;
  let cur = '';
  for (const c of s) {
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === ',') {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  parts.push(cur);
  return parts;
}

function parseScalar(raw: string): YamlValue {
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    try {
      return JSON.parse(raw) as string;
    } catch {
      return raw.slice(1, -1);
    }
  }
  if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) return raw.slice(1, -1).replace(/''/g, "'");
  if (raw === '' || raw === '~' || raw === 'null') return null;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  return raw;
}

// ---- 設定 ----

/** __init__.md の本文から、書かれている項目だけを取り出す(おかしな値は無視) */
export function parseFolderConfig(text: string): Partial<FolderConfig> {
  const fm = frontmatterOf(text);
  if (fm === null) return {};
  const yaml = parseSimpleYaml(fm);
  const out: Partial<FolderConfig> = {};
  for (const [yamlKey, key] of Object.entries(KEYS)) {
    if (!(yamlKey in yaml)) continue;
    const v = yaml[yamlKey];
    switch (key) {
      case 'editorFont':
      case 'previewFont':
      case 'newNoteName':
        if (typeof v === 'string' && v.trim()) out[key] = v.trim();
        break;
      case 'editorFontSize':
      case 'previewFontSize': {
        const n = typeof v === 'number' ? v : typeof v === 'string' ? Number.parseFloat(v) : NaN;
        if (Number.isFinite(n)) out[key] = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, n));
        break;
      }
      case 'tags': {
        // 「tags:」だけ・[] は「タグなし」
        const list = Array.isArray(v) ? v : v === null ? [] : typeof v === 'string' ? v.split(/[,\s]+/) : null;
        if (list) out.tags = normalizeTags(list.map(String));
        break;
      }
    }
  }
  return out;
}

/** 「#」を外し、空白を「-」にし、重なりと空を除く */
export function normalizeTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  for (const t of tags) {
    const tag = t.trim().replace(/^#+/, '').replace(/\s+/g, '-');
    if (tag && tag !== 'null' && !out.includes(tag)) out.push(tag);
  }
  return out;
}

const parentDir = (dir: string) => (dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '');

/**
 * フォルダ(Vault のルートからのパス。'' はルート)で使う設定。
 * inits: フォルダのパス → そのフォルダの __init__.md の本文
 */
export function resolveFolderConfig(folderPath: string, inits: ReadonlyMap<string, string>): FolderConfig {
  const chain: string[] = [];
  for (let dir = folderPath; ; dir = parentDir(dir)) {
    chain.unshift(dir);
    if (!dir) break;
  }
  let config = APP_DEFAULTS;
  for (const dir of chain) {
    const text = inits.get(dir);
    if (text !== undefined) config = { ...config, ...parseFolderConfig(text) };
  }
  return config;
}

/** Obsidian と同じく、ファイル名に使えない文字 */
const FORBIDDEN = /[\\/:*?"<>|#^[\]]/g;

/**
 * 新規ノートの名前のひな形を、作った日時で埋める。
 * {{date}}・{{date:yyyy-mm-dd}} … 日付(yyyy/YYYY・yy・mm/MM・m/M・dd/DD・d/D)
 * {{time}}・{{time:HH-mm}}      … 時刻(HH・H・mm・m・ss・s)
 * date の中の mm は月、time の中の mm は分。使えない文字(: など)は「-」にする
 */
export function expandNoteName(template: string, now: Date): string {
  const p2 = (n: number) => String(n).padStart(2, '0');
  const dateTokens: Record<string, string> = {
    yyyy: String(now.getFullYear()),
    yy: String(now.getFullYear()).slice(-2),
    mm: p2(now.getMonth() + 1),
    m: String(now.getMonth() + 1),
    dd: p2(now.getDate()),
    d: String(now.getDate()),
  };
  const timeTokens: Record<string, string> = {
    hh: p2(now.getHours()),
    h: String(now.getHours()),
    mm: p2(now.getMinutes()),
    m: String(now.getMinutes()),
    ss: p2(now.getSeconds()),
    s: String(now.getSeconds()),
  };
  const format = (fmt: string, tokens: Record<string, string>) =>
    fmt.replace(/yyyy|yy|mm|m|dd|d|hh|h|ss|s/gi, (t) => tokens[t.toLowerCase()] ?? t);
  const expanded = template.replace(/\{\{\s*(date|time)\s*(?::([^}]*))?\}\}/gi, (_, kind: string, fmt?: string) =>
    kind.toLowerCase() === 'date' ? format(fmt?.trim() || 'yyyy-mm-dd', dateTokens) : format(fmt?.trim() || 'HH-mm', timeTokens),
  );
  return expanded.replace(FORBIDDEN, '-').trim().replace(/^\.+/, '') || '無題';
}

/** YAML の値として書く(必要なら引用符で囲む) */
function yamlValue(v: string): string {
  return /^[\w\p{L}\p{N}][^:#\n'"[\]{},]*$/u.test(v) && !/\s$/.test(v) ? v : JSON.stringify(v);
}

/** フォルダの設定を新しく作るときの __init__.md。今の値をコメントで示す(使う項目は # を外す) */
export function initTemplate(current: FolderConfig, folderLabel: string): string {
  return [
    '---',
    `# ${folderLabel} の設定(Drivault)。__init__.md の無い下のフォルダにも引き継がれます。`,
    '# 先頭の「# 」を外した項目だけが効きます。書かない項目は、上の階層の設定を使います。',
    '#',
    '# 編集画面のフォント(CSS の font-family の書き方)と大きさ(px)',
    `# editor_font: ${yamlValue(current.editorFont)}`,
    `# editor_font_size: ${current.editorFontSize}`,
    '#',
    '# 閲覧画面のフォントと大きさ(px)',
    `# preview_font: ${yamlValue(current.previewFont)}`,
    `# preview_font_size: ${current.previewFontSize}`,
    '#',
    '# 新規ノートの名前。{{date:yyyy-mm-dd}} は作った日付、{{time:HH-mm}} は時刻になる',
    '# 例: Daily{{date:yyyy-mm-dd}} → Daily2026-12-07',
    `# new_note_name: ${yamlValue(current.newNoteName)}`,
    '#',
    '# 新規ノートのタグ',
    `# tags: [${current.tags.map(yamlValue).join(', ')}]`,
    '---',
    '',
    'このフォルダの説明などを自由に書けます。',
    '',
  ].join('\n');
}
