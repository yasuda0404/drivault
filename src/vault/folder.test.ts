import { describe, expect, it } from 'vitest';
import { normalizeFolderInput, parseFolderId } from './folder';

const ID = '1AbC-dEf_gHiJkLmNoPqRsTuVwXyZ0123';

describe('parseFolderId', () => {
  it('extracts the ID from folder URLs', () => {
    expect(parseFolderId(`https://drive.google.com/drive/folders/${ID}`)).toBe(ID);
    expect(parseFolderId(`https://drive.google.com/drive/u/0/folders/${ID}?usp=sharing`)).toBe(ID);
    expect(parseFolderId(`https://drive.google.com/open?id=${ID}`)).toBe(ID);
  });

  it('returns a bare ID as is, trimmed', () => {
    expect(parseFolderId(`  ${ID}\n`)).toBe(ID);
  });
});

describe('normalizeFolderInput', () => {
  it('replaces a pasted URL with the ID', () => {
    expect(normalizeFolderInput(`https://drive.google.com/drive/folders/${ID}?usp=drive_link`)).toBe(ID);
  });

  it('leaves other input untouched while typing', () => {
    expect(normalizeFolderInput('1AbC ')).toBe('1AbC ');
    expect(normalizeFolderInput('https://drive.goo')).toBe('https://drive.goo');
  });
});
