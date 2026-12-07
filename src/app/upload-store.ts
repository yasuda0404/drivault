/**
 * アプリ全体で 1 つのアップロード係と、画像をノートに入れる処理。
 */
import { useSyncExternalStore } from 'react';
import { isImagePath } from '../markdown/image-path';
import { attachmentFolderFor, linkTo, loadAttachmentConfig, planAttachments } from '../vault/attachments';
import { db, UPLOAD_PREFIX } from '../vault/db';
import { Uploader, type UploadStatus } from '../vault/uploader';
import { authStatus, driveClient } from './auth-store';
import { getSettings } from './settings';
import { shrinkImage } from './shrink';

const signedInClient = () => (authStatus() === 'signed-in' ? driveClient() : null);

export const uploader = new Uploader(signedInClient);

const subscribe = (l: () => void) => uploader.subscribe(l);

export function useUploadStatus(): UploadStatus {
  return useSyncExternalStore(subscribe, () => uploader.status());
}

/** 1 ファイルの上限(ブラウザ内に一度持つので、大きすぎるものは断る) */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export type InsertSource = 'drop' | 'paste' | 'picker';

export interface InsertResult {
  /** ノートに書くリンク(1 ファイル 1 行)。入れるものが無ければ '' */
  text: string;
  /** 入れなかったファイルとその理由 */
  skipped: string[];
}

export function isImageFile(f: File): boolean {
  return f.type.startsWith('image/') || isImagePath(f.name);
}

/**
 * 画像をアップロード待ちに入れ、ノートに書くリンクを返す。
 * 画像以外と大きすぎるものは入れない。未サインインでも入れられる(サインイン後に送る)
 */
export async function prepareImages(vaultId: string, notePath: string, files: readonly File[], source: InsertSource): Promise<InsertResult> {
  const skipped: string[] = [];
  const images = files.filter((f) => {
    if (!isImageFile(f)) skipped.push(`「${f.name}」は画像ではありません`);
    else if (f.size > MAX_UPLOAD_BYTES) skipped.push(`「${f.name}」は大きすぎます(50MB まで)`);
    else return true;
    return false;
  });
  if (!images.length) return { text: '', skipped };

  const config = await loadAttachmentConfig(vaultId, signedInClient());
  const [entries, pending] = await Promise.all([
    db.entries.where('vaultId').equals(vaultId).toArray(),
    db.uploads.where('vaultId').equals(vaultId).toArray(),
  ]);
  const folderPath = attachmentFolderFor(config, notePath);
  const inFolder = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '') === folderPath;
  // 置き場所のフォルダにある名前と重ならないように。最短形式のリンクは Vault 内に同じ名前が無いときだけ名前だけにする
  const final = planAttachments(
    images.map((f) => ({
      name: f.name,
      mimeType: mimeOf(f),
      // 貼り付けた画像は「image.png」のような名前なので、Obsidian と同じ「Pasted image <日時>」にする
      pasted: source === 'paste',
    })),
    config,
    notePath,
    [...entries.filter((e) => inFolder(e.path)).map((e) => e.name), ...pending.filter((u) => u.folderPath === folderPath).map((u) => u.name)],
    [...entries.filter((e) => e.kind === 'file').map((e) => e.name), ...pending.map((u) => u.name)],
    new Date(),
  );

  // 設定で有効なら、大きな写真を縮めてから入れる
  const settings = getSettings();
  const data = await Promise.all(
    images.map(async (f) =>
      (settings.shrinkImages ? await shrinkImage(f, mimeOf(f), settings.shrinkMaxPx) : f).arrayBuffer(),
    ),
  );
  await uploader.enqueue(
    final.map((p, i) => ({ vaultId, folderPath: p.folderPath, name: p.name, mimeType: mimeOf(images[i] as File), data: data[i] as ArrayBuffer })),
  );
  return { text: final.map((p) => p.link).join('\n'), skipped };
}

export interface EntryLink {
  text: string;
  /** 画像の埋め込みは 1 行にする */
  block: boolean;
}

/**
 * ファイルツリーからエディタに落としたノート・ファイルへのリンク。
 * ノートは [[名前]]、画像は ![[名前.png]]、それ以外のファイルは [[名前.pdf]](Obsidian の設定があれば従う)
 */
export async function linkForEntry(vaultId: string, notePath: string, entryId: string): Promise<EntryLink | null> {
  const entry = await db.entries.get(entryId);
  if (!entry || entry.vaultId !== vaultId || entry.kind === 'folder') return null;
  const config = await loadAttachmentConfig(vaultId, signedInClient());
  const key = (n: string) => n.normalize('NFC').toLowerCase();
  const same = await db.entries
    .where('vaultId')
    .equals(vaultId)
    .filter((e) => e.kind === entry.kind && key(e.name) === key(entry.name))
    .count();
  const image = entry.kind === 'file' && isImagePath(entry.name);
  return { text: linkTo(config, entry.path, notePath, same <= 1, image), block: image };
}

function mimeOf(f: File): string {
  if (f.type) return f.type;
  const ext = /\.([a-z0-9]+)$/i.exec(f.name)?.[1]?.toLowerCase();
  return ext === 'jpg' ? 'image/jpeg' : ext === 'svg' ? 'image/svg+xml' : `image/${ext ?? 'png'}`;
}

export { UPLOAD_PREFIX };
