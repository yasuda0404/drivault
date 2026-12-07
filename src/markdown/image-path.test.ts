import { describe, expect, it } from 'vitest';
import { findImageRefs } from './image-path';

describe('findImageRefs', () => {
  it('finds wiki and markdown images in order, with sizes', () => {
    expect(findImageRefs('a ![[cat.png|200]] b ![説明|120](attachments/a%20b.png) ![](https://example.com/x)')).toEqual([
      { target: 'cat.png', markdown: false, external: false, alt: null, width: 200 },
      { target: 'attachments/a%20b.png', markdown: true, external: false, alt: '説明', width: 120 },
      { target: 'https://example.com/x', markdown: true, external: true, alt: null },
    ]);
  });

  it('ignores links, note embeds, non-images and other schemes', () => {
    expect(findImageRefs('[[cat.png]] ![[会議メモ]] ![[spec.pdf]] ![x](notes.md) ![x](javascript:alert(1)) ![x](data:image/png;base64,AA)')).toEqual([]);
  });
});
