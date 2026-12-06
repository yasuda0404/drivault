import { describe, expect, it } from 'vitest';
import { FOLDER_MIME } from '../drive';
import type { Entry } from './db';
import { entryKind, planChanges, planSync, prioritize, toEntry } from './plan';

const note = (id: string, revision?: string): Entry => ({
  id,
  vaultId: 'v',
  parentId: 'v',
  name: `${id}.md`,
  path: `${id}.md`,
  kind: 'note',
  mimeType: 'text/markdown',
  ...(revision ? { revision } : {}),
});

describe('entryKind', () => {
  it('classifies folders, notes and other files', () => {
    expect(entryKind(FOLDER_MIME, 'daily')).toBe('folder');
    expect(entryKind('text/markdown', 'A.MD')).toBe('note');
    expect(entryKind('text/plain', 'memo.md')).toBe('note');
    expect(entryKind('image/png', 'a.png')).toBe('file');
  });
});

describe('toEntry', () => {
  it('uses md5Checksum as the revision and falls back to version', () => {
    const base = { id: 'f', name: 'a.md', mimeType: 'text/markdown', path: 'x/a.md', parents: ['p'] };
    expect(toEntry({ ...base, md5Checksum: 'm', version: '3' }, 'v').revision).toBe('m');
    expect(toEntry({ ...base, version: '3' }, 'v').revision).toBe('3');
    expect(toEntry({ ...base, size: '12' }, 'v')).toMatchObject({ parentId: 'p', path: 'x/a.md', size: 12, kind: 'note' });
  });
});

describe('planSync', () => {
  it('fetches new and changed notes, and removes vanished entries', () => {
    const plan = planSync(
      [note('same', 'r1'), note('changed', 'r2'), note('new', 'r3'), { ...note('dir'), kind: 'folder' }],
      ['same', 'changed', 'gone'],
      new Map([
        ['same', 'r1'],
        ['changed', 'old'],
      ]),
    );
    expect(plan.fetches).toEqual(['changed', 'new']);
    expect(plan.removals).toEqual(['gone']);
    expect(plan.upserts).toHaveLength(4);
  });

  it('never refetches or removes notes with unsaved edits', () => {
    const plan = planSync([note('edited', 'r2')], ['edited', 'local-only'], new Map([['edited', 'r1']]), new Set(['edited', 'local-only']));
    expect(plan.fetches).toEqual([]);
    expect(plan.removals).toEqual([]);
  });

  it('always fetches notes without a revision', () => {
    expect(planSync([note('x')], [], new Map([['x', 'anything']])).fetches).toEqual(['x']);
  });
});

describe('prioritize', () => {
  it('moves priority ids to the front and keeps the rest in order', () => {
    expect(prioritize(['a', 'b', 'c', 'd'], new Set(['c']))).toEqual(['c', 'a', 'b', 'd']);
  });
});

describe('planChanges', () => {
  const folder: Entry = { ...note('dir'), name: 'daily', path: 'daily', kind: 'folder', mimeType: FOLDER_MIME };
  const existing = { ...note('a', 'r1'), parentId: 'dir', path: 'daily/a.md' };
  const local = new Map<string, Entry>([
    ['dir', folder],
    ['a', existing],
  ]);
  const file = (id: string, parent: string, extra: object = {}) => ({
    id,
    name: `${id}.md`,
    mimeType: 'text/markdown',
    parents: [parent],
    md5Checksum: 'new',
    ...extra,
  });

  it('adds and updates notes inside the vault with their paths', () => {
    const plan = planChanges([{ file: file('a', 'dir') }, { file: file('b', 'v') }], local, 'v');
    expect(plan.upserts.map((e) => [e.id, e.path, e.revision])).toEqual([
      ['a', 'daily/a.md', 'new'],
      ['b', 'b.md', 'new'],
    ]);
    expect(plan.fullResync).toBe(false);
  });

  it('ignores files outside the vault', () => {
    expect(planChanges([{ file: file('x', 'elsewhere') }], local, 'v').upserts).toEqual([]);
  });

  it('removes notes that were trashed, deleted or moved out', () => {
    expect(planChanges([{ file: file('a', 'dir', { trashed: true }) }], local, 'v').removals).toEqual(['a']);
    expect(planChanges([{ fileId: 'a', removed: true }], local, 'v').removals).toEqual(['a']);
    expect(planChanges([{ file: file('a', 'elsewhere') }], local, 'v').removals).toEqual(['a']);
  });

  it('keeps notes with unsaved edits even if removed remotely', () => {
    expect(planChanges([{ fileId: 'a', removed: true }], local, 'v', new Set(['a'])).removals).toEqual([]);
  });

  it('asks for a full resync when folders change', () => {
    const renamed = { id: 'dir', name: 'journal', mimeType: FOLDER_MIME, parents: ['v'] };
    expect(planChanges([{ file: renamed }], local, 'v').fullResync).toBe(true);
    expect(planChanges([{ file: { ...renamed, id: 'new', name: 'new' } }], local, 'v').fullResync).toBe(true);
    expect(planChanges([{ fileId: 'dir', removed: true }], local, 'v').fullResync).toBe(true);
  });

  it('uses the last change when a file changes several times', () => {
    const plan = planChanges([{ file: file('b', 'v') }, { file: file('b', 'v', { trashed: true }) }], local, 'v');
    expect(plan.upserts).toEqual([]);
    expect(plan.removals).toEqual([]);
  });
});
