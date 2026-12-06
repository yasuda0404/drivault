import { describe, expect, it } from 'vitest';
import type { Entry } from './db';
import { buildTree, displayName } from './tree';

const e = (id: string, parentId: string, name: string, kind: Entry['kind'] = 'note'): Entry => ({
  id,
  vaultId: 'root',
  parentId,
  name,
  path: name,
  kind,
  mimeType: kind === 'folder' ? 'application/vnd.google-apps.folder' : 'text/markdown',
});

describe('buildTree', () => {
  it('nests children, puts folders first and sorts names naturally', () => {
    const tree = buildTree(
      [
        e('n10', 'root', 'note10.md'),
        e('n2', 'root', 'note2.md'),
        e('d', 'root', 'daily', 'folder'),
        e('d1', 'd', '2026-12-06.md'),
        e('obs', 'root', '.obsidian', 'folder'),
      ],
      'root',
    );
    expect(tree.map((n) => n.entry.id)).toEqual(['d', 'n2', 'n10']);
    expect(tree[0]?.children.map((n) => n.entry.id)).toEqual(['d1']);
  });

  it('survives a parent cycle', () => {
    const tree = buildTree([e('a', 'root', 'a', 'folder'), e('b', 'a', 'b', 'folder'), e('a2', 'b', 'a', 'folder')], 'root');
    expect(tree).toHaveLength(1);
  });
});

describe('displayName', () => {
  it('drops the .md extension from notes only', () => {
    expect(displayName(e('x', 'root', 'Welcome.md'))).toBe('Welcome');
    expect(displayName(e('y', 'root', 'img.md.png', 'file'))).toBe('img.md.png');
  });
});
