import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { DriveFile } from '../drive';
import { db, type Entry } from './db';
import {
  createFolder,
  createNote,
  descendantIds,
  localDate,
  moveEntry,
  noteTemplate,
  renameNote,
  retitle,
  trashFolder,
  trashNote,
  uniqueNoteName,
  validateNoteName,
  type NotesClient,
} from './notes';

class FakeDrive implements NotesClient {
  created: { name: string; parentId: string; content: string }[] = [];
  renamed: [string, string][] = [];
  moved: [string, string, string][] = [];
  trashed: string[] = [];

  async createFile(name: string, parentId: string, content: string): Promise<DriveFile> {
    this.created.push({ name, parentId, content });
    return { id: `new-${this.created.length}`, name, mimeType: 'text/markdown', parents: [parentId], md5Checksum: 'empty' };
  }

  folders: { name: string; parentId: string }[] = [];

  async createFolder(name: string, parentId: string): Promise<DriveFile> {
    this.folders.push({ name, parentId });
    return { id: `folder-${this.folders.length}`, name, mimeType: 'application/vnd.google-apps.folder', parents: [parentId] };
  }

  async rename(id: string, name: string): Promise<DriveFile> {
    this.renamed.push([id, name]);
    return { id, name, mimeType: 'text/markdown', modifiedTime: '2026-12-06T09:00:00Z' };
  }

  async move(id: string, newParentId: string, oldParentId: string): Promise<DriveFile> {
    this.moved.push([id, newParentId, oldParentId]);
    return { id, name: 'x', mimeType: 'text/markdown', parents: [newParentId], modifiedTime: '2026-12-07T00:00:00Z' };
  }

  async trash(id: string): Promise<DriveFile> {
    this.trashed.push(id);
    return { id, name: 'x', mimeType: 'text/markdown', trashed: true };
  }
}

const entry = (id: string, name: string, parentId = 'v', path = name, kind: Entry['kind'] = 'note'): Entry => ({
  id,
  vaultId: 'v',
  parentId,
  name,
  path,
  kind,
  mimeType: 'text/markdown',
});

describe('names', () => {
  it('validates like Obsidian', () => {
    expect(validateNoteName('会議 メモ')).toBeNull();
    expect(validateNoteName(' ')).not.toBeNull();
    expect(validateNoteName('a/b')).not.toBeNull();
    expect(validateNoteName('.hidden')).not.toBeNull();
  });

  it('finds a free name, ignoring case', () => {
    expect(uniqueNoteName('無題', [])).toBe('無題.md');
    expect(uniqueNoteName('無題', ['無題.md', '無題 1.md'])).toBe('無題 2.md');
    expect(uniqueNoteName('Note', ['note.md'])).toBe('Note 1.md');
  });
});

describe('note operations', () => {
  let drive: FakeDrive;

  beforeEach(async () => {
    await db.entries.clear();
    await db.contents.clear();
    await db.entries.bulkPut([
      entry('dir', 'daily', 'v', 'daily', 'folder'),
      entry('a', '無題.md', 'dir', 'daily/無題.md'),
      entry('b', 'Other.md', 'dir', 'daily/Other.md'),
    ]);
    await db.contents.put({ id: 'a', text: 'hello', revision: 'r', fetchedAt: 0, dirty: 0 });
    drive = new FakeDrive();
  });

  it('creates a note with a unique name and the template in the folder', async () => {
    const now = new Date(2026, 11, 7, 9, 30);
    const id = await createNote(drive, 'v', 'dir', '無題', now);
    const text = noteTemplate('無題 1', now);
    expect(drive.created).toEqual([{ name: '無題 1.md', parentId: 'dir', content: text }]);
    expect(await db.entries.get(id)).toMatchObject({ path: 'daily/無題 1.md', kind: 'note', revision: 'empty' });
    expect(await db.contents.get(id)).toMatchObject({ text, dirty: 0 });
  });

  it('creates notes at the vault root', async () => {
    const id = await createNote(drive, 'v', 'v');
    expect((await db.entries.get(id))?.path).toBe('無題.md');
  });

  it('renames a note and updates its path', async () => {
    await renameNote(drive, 'a', '会議メモ');
    expect(drive.renamed).toEqual([['a', '会議メモ.md']]);
    expect(await db.entries.get('a')).toMatchObject({ name: '会議メモ.md', path: 'daily/会議メモ.md' });
  });

  it('refuses names that clash or are invalid', async () => {
    await expect(renameNote(drive, 'a', 'other')).rejects.toThrow('同じフォルダ');
    await expect(renameNote(drive, 'a', 'a:b')).rejects.toThrow();
    expect(drive.renamed).toEqual([]);
  });

  it('does nothing when the name is unchanged', async () => {
    await renameNote(drive, 'a', '無題');
    expect(drive.renamed).toEqual([]);
  });

  it('moves a note into another folder and to the root', async () => {
    await db.entries.put(entry('dir2', 'projects', 'v', 'projects', 'folder'));
    await moveEntry(drive, 'a', 'dir2');
    expect(drive.moved).toEqual([['a', 'dir2', 'dir']]);
    expect(await db.entries.get('a')).toMatchObject({ parentId: 'dir2', path: 'projects/無題.md' });
    await moveEntry(drive, 'a', 'v');
    expect(await db.entries.get('a')).toMatchObject({ parentId: 'v', path: '無題.md' });
  });

  it('moves a folder with everything inside it', async () => {
    await db.entries.bulkPut([
      entry('dir2', 'projects', 'v', 'projects', 'folder'),
      entry('sub', 'img', 'dir', 'daily/img', 'folder'),
      entry('pic', 'p.png', 'sub', 'daily/img/p.png', 'file'),
    ]);
    await db.uploads.clear();
    await db.uploads.bulkPut([
      { id: 'u1', vaultId: 'v', folderPath: 'daily/img', name: 'x.png', mimeType: 'image/png', size: 1, createdAt: 0 },
      { id: 'u2', vaultId: 'v', folderPath: 'dailyX', name: 'y.png', mimeType: 'image/png', size: 1, createdAt: 0 },
    ]);
    await moveEntry(drive, 'dir', 'dir2');
    expect(drive.moved).toEqual([['dir', 'dir2', 'v']]);
    expect(await db.entries.get('dir')).toMatchObject({ parentId: 'dir2', path: 'projects/daily' });
    expect((await db.entries.get('a'))?.path).toBe('projects/daily/無題.md');
    expect((await db.entries.get('sub'))?.path).toBe('projects/daily/img');
    expect((await db.entries.get('pic'))?.path).toBe('projects/daily/img/p.png');
    expect((await db.uploads.get('u1'))?.folderPath).toBe('projects/daily/img');
    expect((await db.uploads.get('u2'))?.folderPath).toBe('dailyX');
    await moveEntry(drive, 'sub', 'v');
    expect((await db.entries.get('pic'))?.path).toBe('img/p.png');
  });

  it('refuses moves that would clash, go nowhere or loop', async () => {
    await db.entries.put(entry('dup', '無題.md', 'v', '無題.md'));
    await db.entries.put(entry('sub', 'sub', 'dir', 'daily/sub', 'folder'));
    await expect(moveEntry(drive, 'a', 'v')).rejects.toThrow('同じ名前');
    await expect(moveEntry(drive, 'a', 'missing')).rejects.toThrow('移動先');
    await expect(moveEntry(drive, 'dir', 'sub')).rejects.toThrow('自分自身');
    await expect(moveEntry(drive, 'dir', 'dir')).rejects.toThrow('自分自身');
    await moveEntry(drive, 'a', 'dir'); // 同じフォルダなら何もしない
    expect(drive.moved).toEqual([]);
  });

  it('creates folders inside folders and at the root', async () => {
    const id = await createFolder(drive, 'v', 'dir', '  会議  ');
    expect(drive.folders).toEqual([{ name: '会議', parentId: 'dir' }]);
    expect(await db.entries.get(id)).toMatchObject({ kind: 'folder', path: 'daily/会議', parentId: 'dir' });
    const root = await createFolder(drive, 'v', 'v', 'projects');
    expect((await db.entries.get(root))?.path).toBe('projects');
  });

  it('refuses folder names that clash or are invalid', async () => {
    await expect(createFolder(drive, 'v', 'dir', 'other.md')).rejects.toThrow('同じ場所');
    await expect(createFolder(drive, 'v', 'v', 'Daily')).rejects.toThrow('同じ場所');
    await expect(createFolder(drive, 'v', 'v', 'a/b')).rejects.toThrow();
    expect(drive.folders).toEqual([]);
  });

  it('trashes a folder with everything inside, locally too', async () => {
    await db.entries.bulkPut([entry('sub', 'sub', 'dir', 'daily/sub', 'folder'), entry('deep', 'deep.md', 'sub', 'daily/sub/deep.md')]);
    await db.contents.put({ id: 'deep', text: 'x', revision: 'r', fetchedAt: 0, dirty: 0 });
    expect((await descendantIds('dir')).sort()).toEqual(['a', 'b', 'deep', 'dir', 'sub']);
    const removed = await trashFolder(drive, 'dir');
    expect(drive.trashed).toEqual(['dir']);
    expect(removed).toHaveLength(5);
    expect(await db.entries.count()).toBe(0);
    expect(await db.contents.count()).toBe(0);
  });

  it('trashes a note and removes it locally', async () => {
    await trashNote(drive, 'a');
    expect(drive.trashed).toEqual(['a']);
    expect(await db.entries.get('a')).toBeUndefined();
    expect(await db.contents.get('a')).toBeUndefined();
  });
});

describe('template', () => {
  it('has properties, a title heading, body text and a tag', () => {
    expect(noteTemplate('会議メモ', new Date(2026, 0, 5))).toBe(
      '---\ntitle: 会議メモ\ntags: [gdmemo]\ncreated: 2026-01-05\n---\n\n# 会議メモ\n\n本文です\n\n#gdmemo\n',
    );
  });

  it('quotes titles that would break YAML', () => {
    expect(noteTemplate('a: b', new Date(2026, 0, 5))).toContain('title: "a: b"');
    expect(noteTemplate('- list', new Date(2026, 0, 5))).toContain('title: "- list"');
  });

  it('formats the local date', () => {
    expect(localDate(new Date(2026, 11, 31, 23, 59))).toBe('2026-12-31');
  });
});

describe('retitle', () => {
  const now = new Date(2026, 11, 7);

  it('renames the title property and the first heading while they match the old name', () => {
    const out = retitle(noteTemplate('無題', now), '無題', '会議メモ');
    expect(out).toBe(noteTemplate('会議メモ', now));
  });

  it('leaves titles the user already changed', () => {
    const text = '---\ntitle: 自分で付けた題\n---\n\n# 別の見出し\n';
    expect(retitle(text, '無題', '会議メモ')).toBeNull();
  });

  it('handles quoted titles and notes without frontmatter', () => {
    expect(retitle('---\ntitle: "a: b"\n---\n', 'a: b', 'c')).toBe('---\ntitle: c\n---\n');
    expect(retitle('# 無題\n本文', '無題', '新')).toBe('# 新\n本文');
  });

  it('does not treat YAML comments as headings', () => {
    expect(retitle('---\n# 無題\ntitle: x\n---\n本文', '無題', '新')).toBeNull();
  });
});

describe('noteTemplate with folder tags', () => {
  it('writes the given tags in the properties and the body', () => {
    const text = noteTemplate('週報', new Date(2026, 11, 7), ['work', 'weekly-report']);
    expect(text).toContain('tags: [work, weekly-report]');
    expect(text).toContain('\n#work #weekly-report\n');
  });

  it('writes no tag line when there are no tags', () => {
    const text = noteTemplate('メモ', new Date(2026, 11, 7), []);
    expect(text).toContain('tags: []');
    expect(text.trimEnd().endsWith('本文です')).toBe(true);
  });
});
