/**
 * フォルダの設定(__init__.md)を画面から使う。
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo } from 'react';
import { db } from '../vault/db';
import { INIT_NAME, resolveFolderConfig, type FolderConfig } from '../vault/folder-config';

const dirOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** Vault 内のすべての __init__.md(フォルダのパス → 本文) */
export async function loadInits(vaultId: string): Promise<Map<string, string>> {
  const inits = await db.entries
    .where('vaultId')
    .equals(vaultId)
    .filter((e) => e.kind === 'note' && e.name === INIT_NAME)
    .toArray();
  const contents = await db.contents.bulkGet(inits.map((e) => e.id));
  const map = new Map<string, string>();
  inits.forEach((e, i) => {
    const text = contents[i]?.text;
    if (text !== undefined) map.set(dirOf(e.path), text);
  });
  return map;
}

/** フォルダの設定(__init__.md を書き換えるとすぐ反映される) */
export function useFolderConfig(vaultId: string, folderPath: string): FolderConfig {
  const inits = useLiveQuery(() => loadInits(vaultId), [vaultId]);
  return useMemo(() => resolveFolderConfig(folderPath, inits ?? new Map()), [folderPath, inits]);
}

/** フォルダ(ID)の Vault のルートからのパス。ルートなら '' */
export async function folderPathOf(vaultId: string, folderId: string): Promise<string> {
  if (folderId === vaultId) return '';
  return (await db.entries.get(folderId))?.path ?? '';
}

export async function folderConfigFor(vaultId: string, folderId: string): Promise<FolderConfig> {
  return resolveFolderConfig(await folderPathOf(vaultId, folderId), await loadInits(vaultId));
}

/** 編集・閲覧画面のフォントを CSS の変数として渡す */
export function fontStyle(config: FolderConfig): Record<string, string> {
  return {
    '--editor-font': config.editorFont,
    '--editor-font-size': `${config.editorFontSize}px`,
    '--preview-font': config.previewFont,
    '--preview-font-size': `${config.previewFontSize}px`,
  };
}
