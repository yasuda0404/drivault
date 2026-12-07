/**
 * Vault のノート・添付ファイルの一覧(アップロード待ちの画像を含む)と、リンクの解決に使う索引。
 * 閲覧表示とエディタの画像表示で使う。
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo } from 'react';
import { db, UPLOAD_PREFIX, type Entry } from '../vault/db';
import { LinkIndex } from '../vault/links';

export interface VaultFiles {
  /** ノートへのリンク([[ノート]])を探す */
  notes: LinkIndex;
  /** 添付ファイル(![[画像.png]])を探す */
  files: LinkIndex;
  entries: ReadonlyMap<string, Entry>;
}

export function useVaultFiles(vaultId: string): VaultFiles {
  const all = useLiveQuery(() => db.entries.where('vaultId').equals(vaultId).toArray(), [vaultId]);
  const uploads = useLiveQuery(() => db.uploads.where('vaultId').equals(vaultId).toArray(), [vaultId]);
  return useMemo(() => {
    // アップロード待ちの画像も、Vault にあるものとして扱う
    const pending = (uploads ?? []).map(
      (u): Entry => ({
        id: `${UPLOAD_PREFIX}${u.id}`,
        vaultId: u.vaultId,
        parentId: '',
        name: u.name,
        path: u.folderPath ? `${u.folderPath}/${u.name}` : u.name,
        kind: 'file',
        mimeType: u.mimeType,
        size: u.size,
      }),
    );
    const list = [...(all ?? []), ...pending];
    return {
      notes: new LinkIndex(list.filter((e) => e.kind === 'note')),
      files: new LinkIndex(list.filter((e) => e.kind === 'file')),
      entries: new Map(list.map((e) => [e.id, e])),
    };
  }, [all, uploads]);
}

export function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
