import { describe, expect, it } from 'vitest';
import {
  APP_DEFAULTS,
  expandNoteName,
  initTemplate,
  normalizeTags,
  parseFolderConfig,
  parseSimpleYaml,
  resolveFolderConfig,
} from './folder-config';

describe('parseSimpleYaml', () => {
  it('reads scalars, flow lists, block lists and skips comments', () => {
    expect(
      parseSimpleYaml(
        [
          '# comment',
          'a: hello # trailing',
          'b: "quoted # not a comment"',
          "c: 'it''s'",
          'd: 16',
          'e: [x, "y, z"]',
          'f:',
          '  - one',
          '  - two',
          'g:',
          'h: true',
        ].join('\n'),
      ),
    ).toEqual({ a: 'hello', b: 'quoted # not a comment', c: "it's", d: 16, e: ['x', 'y, z'], f: ['one', 'two'], g: null, h: true });
  });
});

describe('parseFolderConfig', () => {
  it('reads only the keys that are written', () => {
    const text = [
      '---',
      'editor_font: "Noto Serif JP", serif',
      'editor_font_size: 17',
      'preview_font_size: "18px"',
      'new_note_name: Daily{{date:yyyy-mm-dd}}',
      'tags: [work, "#private", work]',
      '# preview_font: ignored',
      '---',
      '',
      '本文',
    ].join('\n');
    expect(parseFolderConfig(text)).toEqual({
      editorFont: '"Noto Serif JP", serif',
      editorFontSize: 17,
      previewFontSize: 18,
      newNoteName: 'Daily{{date:yyyy-mm-dd}}',
      tags: ['work', 'private'],
    });
  });

  it('treats an empty tags key as no tags, and ignores bad values', () => {
    expect(parseFolderConfig('---\ntags:\neditor_font_size: big\n---\n')).toEqual({ tags: [] });
    expect(parseFolderConfig('---\neditor_font_size: 200\n---\n')).toEqual({ editorFontSize: 48 });
    expect(parseFolderConfig('no frontmatter')).toEqual({});
  });
});

describe('resolveFolderConfig', () => {
  const inits = new Map([
    ['', '---\neditor_font_size: 16\ntags: [base]\n---\n'],
    ['work', '---\ntags: [work]\nnew_note_name: Work{{date}}\n---\n'],
    ['work/2026/12', '---\npreview_font_size: 20\n---\n'],
  ]);

  it('uses the app defaults when there is no __init__.md', () => {
    expect(resolveFolderConfig('a/b', new Map())).toEqual(APP_DEFAULTS);
  });

  it('inherits each key from the nearest folder above that sets it', () => {
    expect(resolveFolderConfig('', inits)).toMatchObject({ editorFontSize: 16, tags: ['base'], newNoteName: '無題' });
    expect(resolveFolderConfig('private', inits)).toMatchObject({ editorFontSize: 16, tags: ['base'] });
    expect(resolveFolderConfig('work/2026', inits)).toMatchObject({ editorFontSize: 16, tags: ['work'], newNoteName: 'Work{{date}}' });
    expect(resolveFolderConfig('work/2026/12', inits)).toMatchObject({
      editorFontSize: 16,
      previewFontSize: 20,
      tags: ['work'],
      editorFont: APP_DEFAULTS.editorFont,
    });
  });
});

describe('expandNoteName', () => {
  const now = new Date(2026, 11, 7, 9, 5, 3);

  it('fills dates and times', () => {
    expect(expandNoteName('Daily{{date:yyyy-mm-dd}}', now)).toBe('Daily2026-12-07');
    expect(expandNoteName('Daily{{date:YYYY-MM-DD}}', now)).toBe('Daily2026-12-07');
    expect(expandNoteName('{{date}} 議事録', now)).toBe('2026-12-07 議事録');
    expect(expandNoteName('{{date:yyyy年m月d日}}', now)).toBe('2026年12月7日');
    expect(expandNoteName('メモ {{date:yymmdd}}-{{time}}', now)).toBe('メモ 261207-09-05');
  });

  it('replaces characters that cannot be used in file names', () => {
    expect(expandNoteName('{{time:HH:mm:ss}}', now)).toBe('09-05-03');
    expect(expandNoteName('   ', now)).toBe('無題');
  });
});

describe('normalizeTags', () => {
  it('strips #, joins spaces and removes duplicates', () => {
    expect(normalizeTags(['#work', 'my tag', 'work', ''])).toEqual(['work', 'my-tag']);
  });
});

describe('initTemplate', () => {
  it('lists the current values as comments, so the file changes nothing until edited', () => {
    const text = initTemplate(APP_DEFAULTS, 'daily');
    expect(parseFolderConfig(text)).toEqual({});
    expect(text).toContain('# new_note_name: 無題');
    expect(text).toContain('# tags: [gdmemo]');
    // コメントを外せば、そのまま設定として読める
    expect(parseFolderConfig(text.replace('# editor_font: ', 'editor_font: ')).editorFont).toBe(APP_DEFAULTS.editorFont);
  });
});
