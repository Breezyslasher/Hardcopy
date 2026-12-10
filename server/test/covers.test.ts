import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { largeGoogleCover } from '../src/providers/googlebooks.js';
import type { FetchLike } from '../src/providers/http.js';
import { type Client, makeClient } from './helpers.js';

let c: Client | undefined;
let dir: string;
afterEach(async () => {
  await c?.app.close();
  c = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

function fakeImages(routes: Record<string, () => Response>) {
  const calls: string[] = [];
  const fetch: FetchLike = async (url) => {
    calls.push(url);
    const hit = Object.entries(routes).find(([k]) => url.startsWith(k));
    return hit ? hit[1]() : new Response('nope', { status: 404 });
  };
  return { fetch, calls };
}

async function start(routes: Record<string, () => Response>) {
  dir = mkdtempSync(path.join(tmpdir(), 'hc-covers-'));
  const f = fakeImages(routes);
  c = await makeClient({ fetch: f.fetch, dataDir: dir });
  return f.calls;
}
const get = (url: string, token?: string | null) => c!.req('GET', `/covers?url=${encodeURIComponent(url)}`, undefined, token);

describe('cover cache', () => {
  it('downloads a cover once, follows redirects between cover hosts, and serves it from disk', async () => {
    const calls = await start({
      'https://covers.openlibrary.org/b/id/9-L.jpg': () => new Response(null, { status: 302, headers: { location: 'https://ia800.us.archive.org/9.jpg' } }),
      'https://ia800.us.archive.org/9.jpg': () => new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } }),
    });
    const first = await get('https://covers.openlibrary.org/b/id/9-L.jpg');
    expect(first.statusCode).toBe(200);
    expect(first.headers['content-type']).toBe('image/jpeg');
    expect(first.headers['cache-control']).toContain('immutable');
    expect(first.rawPayload.equals(JPEG)).toBe(true);
    expect(readdirSync(path.join(dir, 'covers'))).toHaveLength(1);

    const again = await get('https://covers.openlibrary.org/b/id/9-L.jpg');
    expect(again.rawPayload.equals(JPEG)).toBe(true);
    expect(calls).toHaveLength(2); // nothing fetched the second time
  });

  it('caches GameEye covers, which are labeled octet-stream, by their file signature', async () => {
    const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);
    const url = 'https://dt.gameye.app/data/streaming/images/items/v1/art_front/97/fake.webp';
    await start({
      [url]: () => new Response(WEBP, { headers: { 'content-type': 'application/octet-stream' } }),
      'https://dt.gameye.app/not-an-image': () => new Response('hello', { headers: { 'content-type': 'application/octet-stream' } }),
    });
    const res = await get(url);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.rawPayload.equals(WEBP)).toBe(true);
    // Octet-stream that is not an image is not cached: the browser is sent to the original.
    expect((await get('https://dt.gameye.app/not-an-image')).statusCode).toBe(302);
  });

  it('redirects to the original for other hosts, failures and non-images', async () => {
    const calls = await start({
      'https://image.tmdb.org/t/p/w500/missing.jpg': () => new Response('gone', { status: 404 }),
      'https://image.tmdb.org/t/p/w500/page.jpg': () => new Response('<html>', { headers: { 'content-type': 'text/html' } }),
      'https://covers.openlibrary.org/b/id/1-L.jpg': () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/secret' } }),
    });
    for (const url of [
      'https://example.com/my-cover.jpg',
      'http://localhost:8080/api/v1/settings',
      'https://image.tmdb.org/t/p/w500/missing.jpg',
      'https://image.tmdb.org/t/p/w500/page.jpg',
      'https://covers.openlibrary.org/b/id/1-L.jpg',
    ]) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(302);
      expect(res.headers.location).toBe(url);
    }
    // Other hosts are never fetched by the server, nor a redirect to one.
    expect(calls.some((u) => u.includes('example.com') || u.includes('localhost') || u.includes('127.0.0.1'))).toBe(false);
  });

  it('asks Google Books for its largest cover and needs a signed-in user', async () => {
    const calls = await start({
      'https://books.google.com/books/content': () => new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } }),
    });
    const url = 'http://books.google.com/books/content?id=fake1&printsec=frontcover&img=1&zoom=1&edge=curl&source=gbs_api';
    expect((await get(url)).statusCode).toBe(200);
    expect(calls[0]).toContain('fife=w800-h1200');
    expect(calls[0]).not.toContain('edge=curl');
    expect((await get(url, null)).statusCode).toBe(401);
  });
});

describe('largeGoogleCover', () => {
  it('only changes Google Books content images', () => {
    expect(largeGoogleCover('http://books.google.com/books/content?id=x&zoom=1')).toBe('https://books.google.com/books/content?id=x&zoom=1&fife=w800-h1200');
    expect(largeGoogleCover('https://covers.openlibrary.org/b/id/1-L.jpg')).toBe('https://covers.openlibrary.org/b/id/1-L.jpg');
    expect(largeGoogleCover(null)).toBeNull();
  });
});
