import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from './db';
import { loadImage, NotSignedInError, type ImageClient } from './images';

class FakeDrive implements ImageClient {
  calls: string[] = [];
  async getBlob(id: string): Promise<Blob> {
    this.calls.push(id);
    await new Promise((r) => setTimeout(r, 5));
    return new Blob([`data of ${id}`], { type: 'image/png' });
  }
}

const text = (b: Blob) => b.text();

describe('loadImage', () => {
  let drive: FakeDrive;
  beforeEach(async () => {
    await db.blobs.clear();
    drive = new FakeDrive();
  });

  it('fetches once and then serves the same revision from the cache', async () => {
    const entry = { id: 'a', revision: 'r1', mimeType: 'image/png' };
    expect(await text(await loadImage(drive, entry))).toBe('data of a');
    expect(await text(await loadImage(drive, entry))).toBe('data of a');
    expect(drive.calls).toEqual(['a']);
    expect((await loadImage(drive, entry)).type).toBe('image/png');
  });

  it('shares one request between simultaneous calls', async () => {
    const entry = { id: 'b', revision: 'r1', mimeType: 'image/png' };
    await Promise.all([loadImage(drive, entry), loadImage(drive, entry), loadImage(drive, entry)]);
    expect(drive.calls).toEqual(['b']);
  });

  it('fetches again when the revision changed', async () => {
    await loadImage(drive, { id: 'c', revision: 'r1', mimeType: 'image/png' });
    await loadImage(drive, { id: 'c', revision: 'r2', mimeType: 'image/png' });
    expect(drive.calls).toEqual(['c', 'c']);
    expect((await db.blobs.get('c'))?.revision).toBe('r2');
  });

  it('uses a stale copy while signed out, and fails without one', async () => {
    await loadImage(drive, { id: 'd', revision: 'r1', mimeType: 'image/png' });
    expect(await text(await loadImage(null, { id: 'd', revision: 'r2', mimeType: 'image/png' }))).toBe('data of d');
    await expect(loadImage(null, { id: 'e', revision: 'r1', mimeType: 'image/png' })).rejects.toBeInstanceOf(NotSignedInError);
  });

  it('evicts the least recently used images over the limit, keeping the newest', async () => {
    const size = new Blob(['data of x']).size;
    await loadImage(drive, { id: 'x', revision: '1', mimeType: 'image/png' }, size * 2);
    await new Promise((r) => setTimeout(r, 2));
    await loadImage(drive, { id: 'y', revision: '1', mimeType: 'image/png' }, size * 2);
    await new Promise((r) => setTimeout(r, 2));
    await loadImage(drive, { id: 'z', revision: '1', mimeType: 'image/png' }, size * 2);
    expect((await db.blobs.toCollection().primaryKeys()).sort()).toEqual(['y', 'z']);
  });
});

describe('loadImage: pending uploads', () => {
  it('serves images that are still waiting to be uploaded', async () => {
    await db.uploadData.put({ id: 'u1', data: new TextEncoder().encode('pending bytes').buffer });
    const blob = await loadImage(null, { id: 'upload:u1', mimeType: 'image/png' });
    expect(await blob.text()).toBe('pending bytes');
    expect(blob.type).toBe('image/png');
  });
});
