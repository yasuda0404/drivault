import { FOLDER_MIME, type DriveClient, type DriveFile } from '../drive';
import { runPool } from '../pool';

export interface VaultEntry extends DriveFile {
  /** Vault のルートからのパス(例: "projects/drivault 開発.md") */
  path: string;
}

/**
 * Vault 全体を幅優先でたどってメタデータを集める(同じ階層のフォルダは並列に取得)。
 * files はフォルダ以外、folders はフォルダ。どちらもパス順。
 */
export async function listVault(
  client: DriveClient,
  rootId: string,
  concurrency: number,
): Promise<{ files: VaultEntry[]; folders: VaultEntry[] }> {
  const files: VaultEntry[] = [];
  const folders: VaultEntry[] = [];
  let level: { id: string; path: string }[] = [{ id: rootId, path: '' }];
  while (level.length) {
    const nextLevel: { id: string; path: string }[] = [];
    const results = await runPool(level, concurrency, async (folder) => {
      let pageToken: string | undefined;
      do {
        const page = await client.listChildren(folder.id, pageToken);
        for (const f of page.files) {
          const entry = { ...f, path: folder.path ? `${folder.path}/${f.name}` : f.name };
          if (f.mimeType === FOLDER_MIME) {
            folders.push(entry);
            nextLevel.push({ id: f.id, path: entry.path });
          } else {
            files.push(entry);
          }
        }
        pageToken = page.nextPageToken;
      } while (pageToken);
    });
    const failed = results.find((r) => r.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
    level = nextLevel;
  }
  const byPath = (a: VaultEntry, b: VaultEntry) => a.path.localeCompare(b.path);
  return { files: files.sort(byPath), folders: folders.sort(byPath) };
}
