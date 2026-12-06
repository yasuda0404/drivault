import { describe, expect, it } from 'vitest';
import { joinPath, LinkIndex } from './links';

const index = new LinkIndex([
  { id: 'welcome', path: 'Welcome.md' },
  { id: 'dev', path: 'projects/drivault 開発.md' },
  { id: 'a-root', path: 'Note.md' },
  { id: 'a-daily', path: 'daily/Note.md' },
  { id: 'a-deep', path: 'x/y/Note.md' },
  { id: 'jp', path: 'メモ/データベース.md' },
]);

describe('LinkIndex.resolve', () => {
  it('finds notes by name, ignoring case and .md', () => {
    expect(index.resolve('welcome')).toBe('welcome');
    expect(index.resolve('drivault 開発.md')).toBe('dev');
  });

  it('finds notes by full or partial path', () => {
    expect(index.resolve('projects/drivault 開発')).toBe('dev');
    expect(index.resolve('y/Note')).toBe('a-deep');
  });

  it('prefers the same folder, then the shortest path', () => {
    expect(index.resolve('Note', 'daily/2026-12-06.md')).toBe('a-daily');
    expect(index.resolve('Note', 'projects/x.md')).toBe('a-root');
  });

  it('matches names regardless of Unicode normalization', () => {
    // macOS のファイル名で使われる NFD(濁点が分かれた形)
    const nfd = 'データベース'.normalize('NFD');
    expect(nfd).not.toBe('データベース');
    expect(index.resolve(nfd)).toBe('jp');
  });

  it('returns null when nothing matches', () => {
    expect(index.resolve('missing')).toBeNull();
    expect(index.resolve('')).toBeNull();
  });
});

describe('LinkIndex.resolveRelative', () => {
  it('resolves paths relative to the linking note', () => {
    expect(index.resolveRelative('../Note.md', 'daily/2026-12-06.md')).toBe('a-root');
    expect(index.resolveRelative('Note.md', 'daily/2026-12-06.md')).toBe('a-daily');
    expect(index.resolveRelative('drivault%20開発.md'.replace('%20', ' '), 'projects/x.md')).toBe('dev');
  });
});

describe('joinPath', () => {
  it('normalizes . and ..', () => {
    expect(joinPath('a/b/', '../c.md')).toBe('a/c.md');
    expect(joinPath('', './x.md')).toBe('x.md');
    expect(joinPath('', '../x.md')).toBeNull();
  });
});
