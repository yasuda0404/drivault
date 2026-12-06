import { describe, expect, it } from 'vitest';
import { quote, withAuth } from './drive';

describe('withAuth', () => {
  it('puts the token in the Authorization header by default', () => {
    const r = withAuth('https://example.com/a?x=1', { 'Content-Type': 'text/plain' }, 'tok', 'header');
    expect(r.url).toBe('https://example.com/a?x=1');
    expect(r.headers).toEqual({ 'Content-Type': 'text/plain', Authorization: 'Bearer tok' });
  });

  it('puts the token in the query string and adds no header in query mode', () => {
    const r = withAuth('https://example.com/a?x=1', {}, 't/k+n', 'query');
    expect(new URL(r.url).searchParams.get('access_token')).toBe('t/k+n');
    expect(new URL(r.url).searchParams.get('x')).toBe('1');
    expect(r.headers).toEqual({});
  });
});

describe('quote', () => {
  it('escapes quotes and backslashes for Drive queries', () => {
    expect(quote("it's a\\b")).toBe("'it\\'s a\\\\b'");
  });
});
