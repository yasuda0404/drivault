import { describe, expect, it } from 'vitest';
import { DriveClient, quote, SIMPLE_UPLOAD_LIMIT, withAuth } from './drive';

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

describe('DriveClient.uploadFile', () => {
  const file = { id: 'new', name: 'a.png', mimeType: 'image/png' };

  async function capture(size: number) {
    const calls: { url: string; init: RequestInit }[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (String(url).includes('uploadType=resumable')) {
        return new Response('', { status: 200, headers: { Location: 'https://upload.example/session-1' } });
      }
      return new Response(JSON.stringify(file), { status: 200 });
    }) as typeof fetch;
    try {
      const client = new DriveClient(() => 'tok');
      const result = await client.uploadFile('a.png', 'parent', new Blob([new Uint8Array(size)]), 'image/png');
      return { calls, result };
    } finally {
      globalThis.fetch = original;
    }
  }

  it('sends small files as one multipart request with the bytes intact', async () => {
    const { calls, result } = await capture(1000);
    expect(result).toEqual(file);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain('uploadType=multipart');
    const body = calls[0]?.init.body as Blob;
    const text = await body.text();
    expect(text).toContain('"parents":["parent"]');
    expect(text).toContain('Content-Type: image/png');
    expect(body.size).toBeGreaterThan(1000);
    expect((calls[0]?.init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('uses a resumable session for files over the limit', async () => {
    const { calls, result } = await capture(SIMPLE_UPLOAD_LIMIT + 1);
    expect(result).toEqual(file);
    expect(calls.map((c) => c.init.method)).toEqual(['POST', 'PUT']);
    expect((calls[0]?.init.headers as Record<string, string>)['X-Upload-Content-Length']).toBe(String(SIMPLE_UPLOAD_LIMIT + 1));
    expect(calls[1]?.url).toBe('https://upload.example/session-1');
    expect((calls[1]?.init.body as Blob).size).toBe(SIMPLE_UPLOAD_LIMIT + 1);
  });
});
