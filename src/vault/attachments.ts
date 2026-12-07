/**
 * 添付ファイル(画像)の置き場所・ファイル名・ノートに書くリンクを決める。
 *
 * Vault に Obsidian の設定(.obsidian/app.json)があればそれに従う。無ければ既定
 * (Vault 直下の attachments/、![[名前]] 形式)にする。
 */
import type { DriveClient } from '../drive';
import { db, getSetting, setSetting } from './db';
import { joinPath } from './links';

export interface AttachmentConfig {
  /**
   * Obsidian の attachmentFolderPath と同じ書き方。
   * "/" = Vault 直下、"./" = ノートと同じフォルダ、"./sub" = ノートのフォルダの下の sub、"a/b" = Vault 内の a/b
   */
  folder: string;
  /** true なら ![](path)、false なら ![[name]](Obsidian の useMarkdownLinks) */
  markdownLinks: boolean;
  /** リンクに書くパス(Obsidian の newLinkFormat) */
  linkFormat: 'shortest' | 'relative' | 'absolute';
}

/** Obsidian の設定が無い Vault での既定 */
export const DEFAULT_CONFIG: AttachmentConfig = { folder: 'attachments', markdownLinks: false, linkFormat: 'shortest' };

export const OBSIDIAN_APP_JSON = '.obsidian/app.json';

/** .obsidian/app.json を読む。書かれていない項目は Obsidian の既定(Vault 直下、![[ ]]、最短) */
export function parseObsidianAppJson(text: string): AttachmentConfig {
  let json: Record<string, unknown> = {};
  try {
    const v: unknown = JSON.parse(text);
    if (v && typeof v === 'object') json = v as Record<string, unknown>;
  } catch {
    // 読めなければ既定のまま
  }
  const format = json['newLinkFormat'];
  return {
    folder: typeof json['attachmentFolderPath'] === 'string' ? json['attachmentFolderPath'] : '/',
    markdownLinks: json['useMarkdownLinks'] === true,
    linkFormat: format === 'relative' || format === 'absolute' ? format : 'shortest',
  };
}

const dirOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** 添付を置くフォルダ(Vault のルートからのパス。'' はルート) */
export function attachmentFolderFor(config: AttachmentConfig, notePath: string): string {
  const raw = config.folder.trim();
  if (raw === '' || raw === '/') return '';
  if (raw === '.' || raw.startsWith('./')) {
    return joinPath(dirOf(notePath) ? `${dirOf(notePath)}/` : '', raw) ?? '';
  }
  return joinPath('', raw) ?? '';
}

/** Obsidian と同じく、ファイル名に使えない文字 */
const FORBIDDEN = /[\\/:*?"<>|#^[\]]/g;

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'image/heif': 'heif',
};

export function extensionFor(mimeType: string, name = ''): string {
  const fromName = /\.([a-z0-9]+)$/i.exec(name)?.[1];
  return (fromName ?? EXT_BY_MIME[mimeType] ?? 'png').toLowerCase();
}

/** 使えない文字を「-」にし、先頭の「.」を除き、拡張子を付ける */
export function sanitizeFileName(name: string, mimeType: string): string {
  const n = name.normalize('NFC').replace(FORBIDDEN, '-').trim().replace(/^\.+/, '').trim() || 'image';
  return /\.[a-z0-9]+$/i.test(n) ? n : `${n}.${extensionFor(mimeType)}`;
}

/** Obsidian と同じ「Pasted image 20261207153012.png」 */
export function pastedImageName(now: Date, mimeType: string): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `Pasted image ${stamp}.${extensionFor(mimeType)}`;
}

const nameKey = (n: string) => n.normalize('NFC').toLowerCase();

/** 「a.png」が使われていれば「a 1.png」「a 2.png」… */
export function uniqueFileName(name: string, taken: Iterable<string>): string {
  const names = new Set([...taken].map(nameKey));
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 0; ; i++) {
    const candidate = i ? `${base} ${i}${ext}` : name;
    if (!names.has(nameKey(candidate))) return candidate;
  }
}

/** from フォルダから to への相対パス */
function relativePath(fromDir: string, to: string): string {
  const from = fromDir ? fromDir.split('/') : [];
  const parts = to.split('/');
  let i = 0;
  while (i < from.length && i < parts.length - 1 && from[i] === parts[i]) i++;
  return [...from.slice(i).map(() => '..'), ...parts.slice(i)].join('/');
}

/** Markdown のリンクの中で困る文字(空白・括弧など)だけを %xx にする(Obsidian と同じく日本語はそのまま) */
function encodeLinkPath(path: string): string {
  return path.replace(/[ %()<>[\]]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

/**
 * ノートに書く埋め込みリンク。
 * nameIsUnique: Vault 内に同じ名前のファイルがほかに無いか(最短形式で名前だけにできるか)
 */
export function attachmentLink(
  config: AttachmentConfig,
  filePath: string,
  notePath: string,
  nameIsUnique: boolean,
): string {
  return linkTo(config, filePath, notePath, nameIsUnique, true);
}

/**
 * ファイル(ノート・添付)へのリンク。embed なら先頭に !。
 * ノートへの [[ ]] は .md を書かず、[テキスト](パス) は .md まで書く(Obsidian と同じ)
 */
export function linkTo(
  config: AttachmentConfig,
  filePath: string,
  notePath: string,
  nameIsUnique: boolean,
  embed: boolean,
): string {
  const name = filePath.slice(filePath.lastIndexOf('/') + 1);
  const target =
    config.linkFormat === 'absolute'
      ? filePath
      : config.linkFormat === 'relative'
        ? relativePath(dirOf(notePath), filePath)
        : nameIsUnique
          ? name
          : filePath;
  const bang = embed ? '!' : '';
  if (config.markdownLinks) {
    const label = embed ? '' : name.replace(/\.md$/i, '');
    return `${bang}[${label}](${encodeLinkPath(target)})`;
  }
  return `${bang}[[${target.replace(/\.md$/i, '')}]]`;
}

export interface PlannedAttachment {
  name: string;
  folderPath: string;
  path: string;
  link: string;
}

/**
 * 入れるファイルの名前・置き場所・リンクをまとめて決める(副作用なし)。
 * folderNames: 置き場所のフォルダに既にある名前、vaultNames: Vault 内のすべての添付の名前
 */
export function planAttachments(
  files: readonly { name: string; mimeType: string; pasted: boolean }[],
  config: AttachmentConfig,
  notePath: string,
  folderNames: Iterable<string>,
  vaultNames: Iterable<string>,
  now: Date,
): PlannedAttachment[] {
  const folderPath = attachmentFolderFor(config, notePath);
  const taken = new Set([...folderNames].map(nameKey));
  const counts = new Map<string, number>();
  for (const n of vaultNames) counts.set(nameKey(n), (counts.get(nameKey(n)) ?? 0) + 1);

  const named = files.map((f) => {
    const wanted = f.pasted ? pastedImageName(now, f.mimeType) : sanitizeFileName(f.name, f.mimeType);
    const name = uniqueFileName(wanted, taken);
    taken.add(nameKey(name));
    counts.set(nameKey(name), (counts.get(nameKey(name)) ?? 0) + 1);
    return { name, folderPath, path: folderPath ? `${folderPath}/${name}` : name };
  });
  // 同じ名前がほかのフォルダにもあれば、最短形式でもパスを書く
  return named.map((a) => ({ ...a, link: attachmentLink(config, a.path, notePath, (counts.get(nameKey(a.name)) ?? 0) <= 1) }));
}

interface CachedConfig {
  revision: string;
  config: AttachmentConfig;
}

/**
 * Vault の添付の設定。.obsidian/app.json が無ければ既定、あれば読む(版が変わっていなければ前回読んだもの)。
 * 未サインインで読めなければ、前回読んだもの → Obsidian の既定 の順に使う
 */
export async function loadAttachmentConfig(
  vaultId: string,
  client: Pick<DriveClient, 'getContent'> | null,
): Promise<AttachmentConfig> {
  const entry = (await db.entries.where('path').equals(OBSIDIAN_APP_JSON).toArray()).find((e) => e.vaultId === vaultId);
  if (!entry) return DEFAULT_CONFIG;
  const key = `attachmentConfig:${vaultId}`;
  const cached = await getSetting<CachedConfig>(key);
  if (cached && cached.revision === (entry.revision ?? '')) return cached.config;
  if (client) {
    try {
      const config = parseObsidianAppJson(await client.getContent(entry.id));
      await setSetting(key, { revision: entry.revision ?? '', config } satisfies CachedConfig);
      return config;
    } catch {
      // 読めなければ下へ
    }
  }
  return cached?.config ?? parseObsidianAppJson('{}');
}
