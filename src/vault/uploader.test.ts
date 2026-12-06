import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { FOLDER_MIME, type DriveFile } from '../drive';
import { db } from './db';
import { Uploader, type UploaderClient } from './uploader';

class FakeDrive implements UploaderClient {
  uploads: { name: string; parentId: string; size: number }[] = [];
  folders: { name: string; parentId: string }[] = [];
  remoteFolders = new Map<string, DriveFile>();
  failNext = false;
  private n = 0;

  async uploadFile(name: string, parentId: string, data: Blob, mimeType: string): Promise<DriveFile> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('network');
    }
    this.uploads.push({ name, parentId, size: data.size });
    return { id: `file${++this.n}`, name, mimeType, parents: [parentId], md5Checksum: `md5-${this.n}`, size: String(data.size) };
  }

  async createFolder(name: string, parentId: string): Promise<DriveFile> {
    this.folders.push({ name, parentId });
    return { id: `folder${++this.n}`, name, mimeType: FOLDER_MIME, parents: [parentId] };
  }

  async findChild(parentId: string, name: string): Promise<DriveFile | null> {
    return this.remoteFolders.get(`${parentId}/${name}`) ?? null;
  }
}

const bytes = (n: number) => new Uint8Array(n).buffer;
const item = (name: string, folderPath = 'attachments') => ({ vaultId: 'V', folderPath, name, mimeType: 'image/png', data: bytes(10) });

describe('Uploader', () => {
  let drive: FakeDrive;
  let signedIn: boolean;
  let uploader: Uploader;

  beforeEach(async () => {
    await Promise.all([db.entries.clear(), db.blobs.clear(), db.uploads.clear(), db.uploadData.clear()]);
    drive = new FakeDrive();
    signedIn = true;
    uploader = new Uploader(() => (signedIn ? drive : null), 20);
  });

  it('creates the folder once, uploads in order, and moves the files into entries and the image cache', async () => {
    await uploader.enqueue([item('a.png'), item('b.png')]);
    await uploader.idle();
    expect(drive.folders).toEqual([{ name: 'attachments', parentId: 'V' }]);
    expect(drive.uploads.map((u) => [u.name, u.parentId, u.size])).toEqual([
      ['a.png', 'folder1', 10],
      ['b.png', 'folder1', 10],
    ]);
    expect(await db.uploads.count()).toBe(0);
    expect(await db.uploadData.count()).toBe(0);
    const a = (await db.entries.where('path').equals('attachments/a.png').toArray())[0];
    expect(a).toMatchObject({ kind: 'file', parentId: 'folder1', revision: 'md5-2' });
    expect((await db.blobs.get(a?.id ?? ''))?.size).toBe(10);
    expect(uploader.status()).toEqual({ current: null, waiting: false, error: null });
  });

  it('reuses a folder that exists on Drive but has not been synced yet', async () => {
    drive.remoteFolders.set('V/attachments', { id: 'remote', name: 'attachments', mimeType: FOLDER_MIME });
    await uploader.enqueue([item('a.png')]);
    await uploader.idle();
    expect(drive.folders).toEqual([]);
    expect(drive.uploads[0]?.parentId).toBe('remote');
  });

  it('uploads to the vault root without creating folders', async () => {
    await uploader.enqueue([item('a.png', '')]);
    await uploader.idle();
    expect(drive.uploads[0]?.parentId).toBe('V');
  });

  it('waits while signed out and resumes when kicked', async () => {
    signedIn = false;
    await uploader.enqueue([item('a.png')]);
    await uploader.idle();
    expect(uploader.status().waiting).toBe(true);
    expect(await db.uploads.count()).toBe(1);
    signedIn = true;
    uploader.kick();
    await uploader.idle();
    expect(drive.uploads).toHaveLength(1);
    expect(uploader.status().waiting).toBe(false);
  });

  it('reports a failure and retries later', async () => {
    drive.failNext = true;
    await uploader.enqueue([item('a.png')]);
    await uploader.idle();
    expect(uploader.status().error).toContain('a.png');
    await new Promise((r) => setTimeout(r, 40));
    await uploader.idle();
    expect(drive.uploads).toHaveLength(1);
    expect(uploader.status().error).toBeNull();
  });

  it('can discard a file that keeps failing', async () => {
    signedIn = false;
    await uploader.enqueue([item('a.png'), item('b.png')]);
    await uploader.discardFirst();
    expect((await db.uploads.toArray()).map((u) => u.name)).toEqual(['b.png']);
  });
});
