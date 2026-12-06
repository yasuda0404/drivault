import { describe, expect, it } from 'vitest';
import { dummyGroup, makeDummyNote } from './dummy';

describe('makeDummyNote', () => {
  it('is deterministic', () => {
    expect(makeDummyNote(7, 100)).toEqual(makeDummyNote(7, 100));
  });

  it('produces a realistic note', () => {
    const { name, body } = makeDummyNote(3, 1000);
    expect(name).toBe('bench-00003.md');
    expect(body.startsWith('---\ntags: [')).toBe(true);
    expect(body).toMatch(/\[\[bench-\d{5}\]\]/);
    const bytes = new TextEncoder().encode(body).length;
    expect(bytes).toBeGreaterThan(500);
    expect(bytes).toBeLessThan(8000);
  });

  it('only links to notes that exist', () => {
    for (let i = 0; i < 50; i++) {
      for (const m of makeDummyNote(i, 20).body.matchAll(/\[\[bench-(\d{5})\]\]/g)) {
        expect(Number(m[1])).toBeLessThan(20);
      }
    }
  });
});

describe('dummyGroup', () => {
  it('spreads notes over 10 folders', () => {
    expect(dummyGroup(0)).toBe('group-01');
    expect(dummyGroup(9)).toBe('group-10');
    expect(dummyGroup(10)).toBe('group-01');
  });
});
