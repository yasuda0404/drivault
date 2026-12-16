/**
 * ブラウザ内のローカル DB(IndexedDB)。画面はここだけを読む。
 */
import Dexie, { type EntityTable } from 'dexie';

export type EntryKind = 'folder' | 'note' | 'file';

/** Vault 内のフォルダ・ファイルのメタデータ */
export interface Entry {
  /** Drive のファイル ID */
  id: string;
  /** Vault のルートフォルダの ID */
  vaultId: string;
  parentId: string;
  name: string;
  /** Vault のルートからのパス */
  path: string;
  kind: EntryKind;
  mimeType: string;
  modifiedTime?: string;
  /** 本文の版。md5Checksum、無ければ version */
  revision?: string;
  size?: number;
}

/** ノート本文 */
export interface Content {
  id: string;
  /** 今の本文(未保存の編集を含む) */
  text: string;
  /** text の元になった Drive の版(最後に取得・保存したときの Entry.revision) */
  revision: string;
  /** Drive から取り直した(またはエディタの外から書き換えた)時刻。変わるとエディタが中身を差し替える */
  fetchedAt: number;
  /** 1: Drive にまだ保存していない編集がある(IndexedDB で索引を張るため数値) */
  dirty: 0 | 1;
  editedAt?: number;
}

/** 画像などの中身のキャッシュ(Drive から取ったもの) */
export interface CachedBlob {
  /** Drive のファイル ID */
  id: string;
  /** 取ったときの版(Entry.revision) */
  revision: string;
  mimeType: string;
  /** Blob は保存できないブラウザがあったので ArrayBuffer で持つ */
  data: ArrayBuffer;
  size: number;
  /** 最後に使った時刻。容量を超えたら古いものから消す */
  usedAt: number;
}

/** Drive へのアップロード待ちのファイル(ノートには先にリンクを書き、裏で送る) */
export interface PendingUpload {
  /** ローカルで付けた ID(Drive の ID はアップロード後に決まる) */
  id: string;
  vaultId: string;
  /** 置き場所のフォルダ(Vault のルートからのパス。'' はルート)。無ければアップロード時に作る */
  folderPath: string;
  name: string;
  mimeType: string;
  size: number;
  createdAt: number;
}

/** アップロード待ちのファイルの中身(一覧を読むたびに中身まで読まないよう、別の表にする) */
export interface PendingUploadData {
  id: string;
  data: ArrayBuffer;
}

export interface VaultSetting {
  folderId: string;
  name: string;
}

interface Setting {
  key: string;
  value: unknown;
}

export const db = new Dexie('drivault') as Dexie & {
  entries: EntityTable<Entry, 'id'>;
  contents: EntityTable<Content, 'id'>;
  settings: EntityTable<Setting, 'key'>;
  blobs: EntityTable<CachedBlob, 'id'>;
  uploads: EntityTable<PendingUpload, 'id'>;
  uploadData: EntityTable<PendingUploadData, 'id'>;
};

db.version(1).stores({
  entries: 'id, vaultId, parentId, path',
  contents: 'id',
  settings: 'key',
});

// v2: 未保存の編集を探せるように contents.dirty に索引を張る
db.version(2)
  .stores({ contents: 'id, dirty' })
  .upgrade((tx) =>
    tx
      .table('contents')
      .toCollection()
      .modify((c: { dirty?: 0 | 1 }) => {
        c.dirty ??= 0;
      }),
  );

// v3: 画像などの中身のキャッシュ
db.version(3).stores({ blobs: 'id, usedAt' });

// v4: 画像などのアップロード待ち
db.version(4).stores({ uploads: 'id, vaultId, createdAt', uploadData: 'id' });

/** アップロード待ちのファイルを、表示の中では「upload:<ローカル ID>」として扱う */
export const UPLOAD_PREFIX = 'upload:';

export async function getSetting<T>(key: string): Promise<T | null> {
  return ((await db.settings.get(key))?.value as T | undefined) ?? null;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  await db.settings.put({ key, value });
}

export async function getVaultSetting(): Promise<VaultSetting | null> {
  const s = await db.settings.get('vault');
  return (s?.value as VaultSetting | undefined) ?? null;
}

export async function setVaultSetting(vault: VaultSetting): Promise<void> {
  await db.settings.put({ key: 'vault', value: vault });
}

/** サインアウトで消すと失われるもの(Drive にまだ届いていない編集・画像)の件数 */
export async function countUnsynced(): Promise<{ edits: number; uploads: number }> {
  const [edits, uploads] = await Promise.all([db.contents.where('dirty').equals(1).count(), db.uploads.count()]);
  return { edits, uploads };
}

/**
 * Vault の中身のキャッシュ(ファイル一覧・本文・画像・アップロード待ち・同期の位置)を消す。
 * 選んでいる Vault(settings の 'vault')だけは残し、次にサインインしたら Drive から取り直す。
 */
export async function clearVaultCache(): Promise<void> {
  await db.transaction('rw', [db.entries, db.contents, db.blobs, db.uploads, db.uploadData, db.settings], async () => {
    await Promise.all([db.entries.clear(), db.contents.clear(), db.blobs.clear(), db.uploads.clear(), db.uploadData.clear()]);
    await db.settings.where('key').notEqual('vault').delete();
  });
}
