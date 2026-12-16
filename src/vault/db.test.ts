import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearVaultCache, countUnsynced, db, getVaultSetting, setSetting, setVaultSetting } from './db';

beforeEach(async () => {
  await db.delete();
  await db.open();
});

describe('clearVaultCache', () => {
  it('Vault の中身と同期の位置を消し、選んでいる Vault だけ残す', async () => {
    await setVaultSetting({ folderId: 'root', name: 'V' });
    await setSetting('changesToken:root', 't1');
    await setSetting('attachmentConfig:root', { revision: 'r' });
    await db.entries.put({ id: 'n', vaultId: 'root', parentId: 'root', name: 'a.md', path: 'a.md', kind: 'note', mimeType: 'text/markdown' });
    await db.contents.put({ id: 'n', text: 'secret', revision: 'r', fetchedAt: 1, dirty: 1 });
    await db.blobs.put({ id: 'b', revision: 'r', mimeType: 'image/png', data: new ArrayBuffer(1), size: 1, usedAt: 1 });
    await db.uploads.put({ id: 'u', vaultId: 'root', folderPath: '', name: 'x.png', mimeType: 'image/png', size: 1, createdAt: 1 });
    await db.uploadData.put({ id: 'u', data: new ArrayBuffer(1) });

    expect(await countUnsynced()).toEqual({ edits: 1, uploads: 1 });
    await clearVaultCache();

    expect(await db.entries.count()).toBe(0);
    expect(await db.contents.count()).toBe(0);
    expect(await db.blobs.count()).toBe(0);
    expect(await db.uploads.count()).toBe(0);
    expect(await db.uploadData.count()).toBe(0);
    expect(await db.settings.toCollection().primaryKeys()).toEqual(['vault']);
    expect(await getVaultSetting()).toEqual({ folderId: 'root', name: 'V' });
    expect(await countUnsynced()).toEqual({ edits: 0, uploads: 0 });
  });
});
