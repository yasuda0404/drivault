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
