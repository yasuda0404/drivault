import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { DriveFile } from '../drive';
import { db } from './db';
import { Saver, type SaverClient } from './saver';

/** Drive の代わり。本文と版を覚えておき、呼ばれた回数を数える */
class FakeDrive implements SaverClient {
  text = 'base';
  revision = 'r0';
  updates: string[] = [];
  failNext = false;
  /** updateContent の完了を手動で進めるための待ち */
  hold: Promise<void> | null = null;

  async getMetadata(id: string): Promise<DriveFile> {
    return { id, name: 'a.md', mimeType: 'text/markdown', md5Checksum: this.revision };
  }

  async updateContent(id: string, body: string): Promise<DriveFile> {
    if (this.hold) await this.hold;
    if (this.failNext) {
      this.failNext = false;
      throw new Error('network');
    }
    this.updates.push(body);
    this.text = body;
    this.revision = `r${this.updates.length}`;
    return { id, name: 'a.md', mimeType: 'text/markdown', md5Checksum: this.revision, modifiedTime: '2026-12-06T00:00:00Z' };
  }
}

async function seed(): Promise<void> {
  await db.contents.put({ id: 'n', text: 'base', revision: 'r0', fetchedAt: 0, dirty: 0 });
  await db.entries.put({ id: 'n', vaultId: 'v', parentId: 'v', name: 'a.md', path: 'a.md', kind: 'note', mimeType: 'text/markdown', revision: 'r0' });
}

describe('Saver', () => {
  let drive: FakeDrive;
  let signedIn: boolean;
  let saver: Saver;

  beforeEach(async () => {
    await db.contents.clear();
    await db.entries.clear();
    await seed();
    drive = new FakeDrive();
    signedIn = true;
    saver = new Saver(() => (signedIn ? drive : null), 10, 20);
  });

  it('debounces edits into one save and clears the dirty flag', async () => {
    await saver.edit('n', 'a');
    await saver.edit('n', 'ab');
    await saver.edit('n', 'abc');
    await saver.idle();
    expect(drive.updates).toEqual(['abc']);
    expect(await db.contents.get('n')).toMatchObject({ text: 'abc', dirty: 0, revision: 'r1' });
    expect((await db.entries.get('n'))?.revision).toBe('r1');
    expect(saver.state('n')?.kind).toBe('saved');
  });

  it('sends the latest text again when edited while a save is in flight', async () => {
    let release!: () => void;
    drive.hold = new Promise((r) => (release = r));
    await saver.edit('n', 'first');
    await new Promise((r) => setTimeout(r, 30)); // 1 本目が送信中になる
    expect(saver.state('n')?.kind).toBe('saving');
    await saver.edit('n', 'second');
    drive.hold = null;
    release();
    await saver.idle();
    expect(drive.updates).toEqual(['first', 'second']);
    expect(await db.contents.get('n')).toMatchObject({ text: 'second', dirty: 0 });
  });

  it('stops with a conflict instead of overwriting a newer Drive version', async () => {
    drive.revision = 'changed-elsewhere';
    await saver.edit('n', 'mine');
    await saver.idle();
    expect(drive.updates).toEqual([]);
    expect(saver.state('n')?.kind).toBe('conflict');
    expect((await db.contents.get('n'))?.dirty).toBe(1);

    await saver.overwrite('n');
    expect(drive.updates).toEqual(['mine']);
    expect((await db.contents.get('n'))?.dirty).toBe(0);
  });

  it('retries after a failure', async () => {
    drive.failNext = true;
    await saver.edit('n', 'x');
    await new Promise((r) => setTimeout(r, 15));
    await saver.idle();
    expect(drive.updates).toEqual(['x']);
    expect(saver.state('n')?.kind).toBe('saved');
  });

  it('waits while signed out and resumes afterwards', async () => {
    signedIn = false;
    await saver.edit('n', 'offline edit');
    await saver.idle();
    expect(saver.state('n')?.kind).toBe('waiting');
    expect((await db.contents.get('n'))?.dirty).toBe(1);

    signedIn = true;
    await saver.resumeAll();
    await saver.idle();
    expect(drive.updates).toEqual(['offline edit']);
  });
});

describe('Saver.replace', () => {
  it('updates text and fetchedAt, then saves', async () => {
    await db.contents.clear();
    await db.entries.clear();
    await seed();
    const drive = new FakeDrive();
    const saver = new Saver(() => drive, 10, 20);
    await saver.replace('n', 'renamed');
    const c = await db.contents.get('n');
    expect(c?.fetchedAt).toBeGreaterThan(0);
    await saver.idle();
    expect(drive.updates).toEqual(['renamed']);
  });
});
