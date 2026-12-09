import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BlurayRelease } from '../src/providers/unofficial/bluray-com/types.js';
import { fakeFetch } from './fake-fetch.js';
import { type Client, makeClient } from './helpers.js';

// Pretend the client is implemented so the chain logic can be tested; the real
// HTTP calls do not exist until the app's traffic is captured and documented.
const release = (over: Partial<BlurayRelease> = {}): BlurayRelease => ({
  id: 'fake-1',
  url: 'https://www.blu-ray.com/movies/fake-1/',
  title: 'Test Movie',
  year: 1999,
  format: '4k_uhd',
  editionName: 'Steelbook',
  steelbook: true,
  digibook: false,
  slipcover: false,
  region: 'A',
  studio: 'Fake Studios',
  releaseDate: '2020-09-15',
  discCount: 2,
  upc: '000000000031',
  coverUrl: 'https://example.invalid/br.jpg',
  retailerExclusive: 'Fake Retailer',
  price: null,
  isTv: false,
  ...over,
});
const lookup = vi.fn<(ctx: unknown, upc: string) => Promise<BlurayRelease[]>>();
vi.mock('../src/providers/unofficial/bluray-com/client.js', () => ({
  IMPLEMENTED: true,
  requestOptions: () => ({ minIntervalMs: 2000 }),
  lookupBarcode: (ctx: unknown, upc: string) => lookup(ctx, upc),
  getRelease: async () => null,
}));

let c: Client;
afterEach(async () => {
  lookup.mockReset();
  await c?.app.close();
});

async function start(settings: Record<string, unknown>) {
  const fake = fakeFetch([
    { match: ['/search/movie'], fixture: 'tmdb-search-movie.json' },
    { match: ['upcitemdb.com'], fixture: 'upcitemdb-movie.json' },
  ]);
  c = await makeClient({ fetch: fake.fetch });
  const res = await c.req('PATCH', '/settings', settings);
  expect(res.statusCode, res.body).toBe(200);
  return fake.calls;
}

describe('blu-ray.com provider', () => {
  it('is off by default', async () => {
    await start({});
    const p = (await c.req('GET', '/lookup/providers')).json().find((x: { id: string }) => x.id === 'bluray_com');
    expect(p).toMatchObject({ enabled: false, unofficial: true });
    expect(p.note).toMatch(/Unofficial/);
  });

  it('enforces the 2 second floor on the request interval', async () => {
    await start({});
    expect((await c.req('PATCH', '/settings', { blurayComMinIntervalSeconds: 1 })).statusCode).toBe(400);
    expect((await c.req('PATCH', '/settings', { blurayComMinIntervalSeconds: 5 })).statusCode).toBe(200);
  });

  it('gives the exact edition, with the work enriched from TMDB', async () => {
    const calls = await start({ blurayComEnabled: true, tmdbApiKey: 'fake-key' });
    lookup.mockResolvedValue([release()]);
    const r = (await c.req('GET', '/barcode/000000000031?type=movie')).json();
    expect(r.status).toBe('confident');
    expect(r.sourcesTried).toEqual(['local', 'bluray_com', 'tmdb']);
    expect(calls.some((x) => x.url.includes('upcitemdb'))).toBe(false);
    expect(r.matches[0]).toMatchObject({
      source: 'bluray_com',
      confidence: 0.95,
      candidate: {
        url: 'https://www.blu-ray.com/movies/fake-1/',
        work: { title: 'Test Movie', externalIds: { tmdb: 'movie/900001' } },
        edition: {
          format: '4k_uhd',
          region: 'A',
          publisher: 'Fake Studios',
          discCount: 2,
          externalIds: { bluray_com: 'fake-1', bluray_com_url: 'https://www.blu-ray.com/movies/fake-1/' },
          details: { steelbook: true, retailerExclusive: 'Fake Retailer' },
        },
      },
    });
  });

  it('falls through to the UPC chain when Blu-ray.com fails', async () => {
    await start({ blurayComEnabled: true, tmdbApiKey: 'fake-key' });
    lookup.mockRejectedValue(new Error('bluray_com: HTTP 403'));
    const r = (await c.req('GET', '/barcode/000000000031?type=movie')).json();
    expect(r.errors).toEqual([{ source: 'bluray_com', message: 'bluray_com: HTTP 403' }]);
    expect(r.matches[0].source).toBe('tmdb');
  });

  it('is skipped for music and games', async () => {
    await start({ blurayComEnabled: true });
    await c.req('GET', '/barcode/000000000031?type=game');
    expect(lookup).not.toHaveBeenCalled();
  });
});
