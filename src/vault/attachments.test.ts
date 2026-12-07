import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  attachmentFolderFor,
  attachmentLink,
  linkTo,
  DEFAULT_CONFIG,
  loadAttachmentConfig,
  parseObsidianAppJson,
  pastedImageName,
  planAttachments,
  sanitizeFileName,
  uniqueFileName,
  type AttachmentConfig,
} from './attachments';
import { db } from './db';

const cfg = (c: Partial<AttachmentConfig>): AttachmentConfig => ({ ...DEFAULT_CONFIG, ...c });

describe('parseObsidianAppJson', () => {
  it('reads the attachment settings', () => {
    expect(parseObsidianAppJson('{"attachmentFolderPath":"./assets","useMarkdownLinks":true,"newLinkFormat":"relative"}')).toEqual({
      folder: './assets',
      markdownLinks: true,
      linkFormat: 'relative',
    });
  });

  it("falls back to Obsidian's own defaults", () => {
    expect(parseObsidianAppJson('{}')).toEqual({ folder: '/', markdownLinks: false, linkFormat: 'shortest' });
    expect(parseObsidianAppJson('not json')).toEqual({ folder: '/', markdownLinks: false, linkFormat: 'shortest' });
  });
});

describe('attachmentFolderFor', () => {
  it('follows the Obsidian folder setting', () => {
    expect(attachmentFolderFor(cfg({ folder: '/' }), 'a/b/note.md')).toBe('');
    expect(attachmentFolderFor(cfg({ folder: './' }), 'a/b/note.md')).toBe('a/b');
    expect(attachmentFolderFor(cfg({ folder: './' }), 'note.md')).toBe('');
    expect(attachmentFolderFor(cfg({ folder: './assets' }), 'a/note.md')).toBe('a/assets');
    expect(attachmentFolderFor(cfg({ folder: 'files/img/' }), 'a/note.md')).toBe('files/img');
    expect(attachmentFolderFor(DEFAULT_CONFIG, 'a/note.md')).toBe('attachments');
  });
});

describe('file names', () => {
  it('names pasted images like Obsidian', () => {
    expect(pastedImageName(new Date(2026, 11, 7, 9, 5, 3), 'image/png')).toBe('Pasted image 20261207090503.png');
    expect(pastedImageName(new Date(2026, 0, 1), 'image/jpeg')).toBe('Pasted image 20260101000000.jpg');
  });

  it('removes characters Obsidian cannot use and adds an extension', () => {
    expect(sanitizeFileName('a:b#c[1].png', 'image/png')).toBe('a-b-c-1-.png');
    expect(sanitizeFileName('.hidden.png', 'image/png')).toBe('hidden.png');
    expect(sanitizeFileName('写真', 'image/jpeg')).toBe('写真.jpg');
    expect(sanitizeFileName('', 'image/webp')).toBe('image.webp');
  });

  it('adds a number when the name is taken', () => {
    expect(uniqueFileName('a.png', ['A.PNG', 'a 1.png'])).toBe('a 2.png');
    expect(uniqueFileName('b.png', ['a.png'])).toBe('b.png');
  });
});

describe('attachmentLink', () => {
  it('writes the shortest wikilink by default, with a path only when the name is not unique', () => {
    expect(attachmentLink(DEFAULT_CONFIG, 'attachments/a b.png', 'n.md', true)).toBe('![[a b.png]]');
    expect(attachmentLink(DEFAULT_CONFIG, 'attachments/a b.png', 'n.md', false)).toBe('![[attachments/a b.png]]');
  });

  it('writes markdown links with relative or absolute paths', () => {
    const md = cfg({ markdownLinks: true, linkFormat: 'relative' });
    expect(attachmentLink(md, 'attachments/a b (1).png', 'notes/x/n.md', true)).toBe('![](../../attachments/a%20b%20%281%29.png)');
    expect(attachmentLink(md, 'notes/x/img.png', 'notes/x/n.md', true)).toBe('![](img.png)');
    expect(attachmentLink(cfg({ markdownLinks: true, linkFormat: 'absolute' }), 'attachments/写真.png', 'n.md', true)).toBe(
      '![](attachments/写真.png)',
    );
  });
});

describe('planAttachments', () => {
  it('names, places and links several files at once', () => {
    const now = new Date(2026, 11, 7, 15, 30, 12);
    const plan = planAttachments(
      [
        { name: 'image.png', mimeType: 'image/png', pasted: true },
        { name: 'image.png', mimeType: 'image/png', pasted: true },
        { name: 'cat.jpg', mimeType: 'image/jpeg', pasted: false },
      ],
      DEFAULT_CONFIG,
      'daily/today.md',
      ['cat.jpg'],
      ['cat.jpg', 'cat 1.jpg'],
      now,
    );
    expect(plan.map((p) => p.path)).toEqual([
      'attachments/Pasted image 20261207153012.png',
      'attachments/Pasted image 20261207153012 1.png',
      'attachments/cat 1.jpg',
    ]);
    expect(plan[0]?.link).toBe('![[Pasted image 20261207153012.png]]');
    // cat 1.jpg はほかのフォルダにもあるのでパスを書く
    expect(plan[2]?.link).toBe('![[attachments/cat 1.jpg]]');
  });
});

describe('loadAttachmentConfig', () => {
  beforeEach(async () => {
    await db.entries.clear();
    await db.settings.clear();
  });

  const appJson = (revision: string) =>
    db.entries.put({
      id: 'cfg',
      vaultId: 'V',
      parentId: 'obs',
      name: 'app.json',
      path: '.obsidian/app.json',
      kind: 'file',
      mimeType: 'application/json',
      revision,
    });

  it('uses the default when the vault has no Obsidian settings', async () => {
    expect(await loadAttachmentConfig('V', null)).toEqual(DEFAULT_CONFIG);
  });

  it('reads app.json once per revision and remembers it for offline use', async () => {
    await appJson('r1');
    let reads = 0;
    const client = { getContent: async () => (reads++, '{"attachmentFolderPath":"./"}') };
    expect((await loadAttachmentConfig('V', client)).folder).toBe('./');
    expect((await loadAttachmentConfig('V', client)).folder).toBe('./');
    expect(reads).toBe(1);
    await appJson('r2');
    expect((await loadAttachmentConfig('V', null)).folder).toBe('./');
  });
});

describe('linkTo', () => {
  it('links notes without .md in wikilinks and with it in markdown links', () => {
    expect(linkTo(DEFAULT_CONFIG, 'daily/会議メモ.md', 'n.md', true, false)).toBe('[[会議メモ]]');
    expect(linkTo(DEFAULT_CONFIG, 'daily/会議メモ.md', 'n.md', false, false)).toBe('[[daily/会議メモ]]');
    expect(linkTo(cfg({ markdownLinks: true, linkFormat: 'relative' }), 'daily/会議 メモ.md', 'projects/n.md', true, false)).toBe(
      '[会議 メモ](../daily/会議%20メモ.md)',
    );
  });

  it('links other files without embedding them', () => {
    expect(linkTo(DEFAULT_CONFIG, 'docs/spec.pdf', 'n.md', true, false)).toBe('[[spec.pdf]]');
  });
});
