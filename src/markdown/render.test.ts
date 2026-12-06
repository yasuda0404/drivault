import { toHtml } from 'hast-util-to-html';
import { describe, expect, it } from 'vitest';
import { parseWikiLink, renderMarkdown, wikiLinkLabel } from './render';

const html = (md: string) => toHtml(renderMarkdown(md).hast);

describe('renderMarkdown: safety', () => {
  it('drops raw HTML', () => {
    const out = html('a <script>alert(1)</script> <img src=x onerror="alert(1)"> b');
    expect(out).not.toContain('<script');
    expect(out).not.toContain('onerror');
    expect(out).not.toContain('<img');
  });

  it('removes javascript: URLs', () => {
    expect(html('[x](javascript:alert(1))')).not.toContain('javascript:');
  });

  it('keeps normal links and GFM', () => {
    const out = html('[site](https://example.com)\n\n- [x] done\n\n| a |\n|---|\n| 1 |');
    expect(out).toContain('href="https://example.com"');
    expect(out).toContain('type="checkbox"');
    expect(out).toContain('<table>');
  });
});

describe('renderMarkdown: Obsidian syntax', () => {
  it('turns wikilinks into links with a target', () => {
    const out = html('see [[drivault 開発]] and [[用語集#Vault|vault]]');
    expect(out).toContain('<a href="#" class="wikilink" data-target="drivault 開発">drivault 開発</a>');
    expect(out).toContain('data-target="用語集" data-heading="Vault">vault</a>');
  });

  it('marks embeds', () => {
    expect(html('![[diagram.png]]')).toContain('class="wikilink embed"');
  });

  it('turns tags into spans but not headings, numbers or code', () => {
    const out = html('# Title\n\ntext #project/drivault #日本語 #123 `#code`');
    expect(out).toContain('<span class="tag" data-tag="project/drivault">#project/drivault</span>');
    expect(out).toContain('data-tag="日本語"');
    expect(out).not.toContain('data-tag="123"');
    expect(out).toContain('<code>#code</code>');
    expect(out).toContain('<h1>Title</h1>');
  });

  it('does not treat a hash inside a word or URL as a tag', () => {
    const out = html('a#b https://example.com/#frag');
    expect(out).not.toContain('class="tag"');
  });

  it('separates the frontmatter from the body', () => {
    const r = renderMarkdown('---\ntags: [a]\n---\n\n# Body');
    expect(r.frontmatter).toBe('tags: [a]');
    expect(toHtml(r.hast)).not.toContain('tags:');
  });
});

describe('parseWikiLink', () => {
  it('parses target, heading, alias and embed', () => {
    expect(parseWikiLink('![[a/b#h|x]]')).toEqual({ embed: true, target: 'a/b', heading: 'h', alias: 'x' });
    expect(parseWikiLink('[[#only heading]]')).toEqual({ embed: false, target: '', heading: 'only heading', alias: null });
  });

  it('builds labels like Obsidian', () => {
    expect(wikiLinkLabel({ embed: false, target: 'A', heading: 'h', alias: null })).toBe('A > h');
  });
});
