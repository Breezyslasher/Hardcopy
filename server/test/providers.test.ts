import { describe, expect, it } from 'vitest';
import { openDb, runMigrations } from '../src/db/index.js';
import { getAllSettings, updateSettings } from '../src/domain/settings.js';
import { discogs, discogsFormat } from '../src/providers/discogs.js';
import { googlebooks } from '../src/providers/googlebooks.js';
import { HttpClient } from '../src/providers/http.js';
import { igdb, resetIgdbTokens } from '../src/providers/igdb.js';
import { enabledProviders } from '../src/providers/index.js';
import { mbFormat, musicbrainz } from '../src/providers/musicbrainz.js';
import { openlibrary } from '../src/providers/openlibrary.js';
import { tmdb } from '../src/providers/tmdb.js';
import { providerCache } from '../src/db/schema.js';
import { fakeFetch, type Route } from './fake-fetch.js';
import { NO_RATE_LIMITS } from './helpers.js';

const KEYS = {
  tmdbApiKey: 'fake-tmdb-key',
  discogsToken: 'fake-discogs-token',
  igdbClientId: 'fake-client-id',
  igdbClientSecret: 'fake-client-secret',
};

function setup(routes: Route[], keys: Partial<typeof KEYS> = KEYS) {
  const db = openDb(':memory:');
  runMigrations(db);
  updateSettings(db, keys);
  const fake = fakeFetch(routes);
  const ctx = { settings: getAllSettings(db, {}), http: new HttpClient(db, fake.fetch, { rateLimits: NO_RATE_LIMITS, retryDelayMs: 0 }) };
  return { db, ctx, calls: fake.calls };
}

describe('http client', () => {
  it('retries a throttled request, then succeeds', async () => {
    let n = 0;
    const db = openDb(':memory:');
    runMigrations(db);
    const http = new HttpClient(db, async () => (++n < 3 ? new Response('', { status: 503 }) : Response.json({ ok: 1 })), {
      rateLimits: NO_RATE_LIMITS,
      retryDelayMs: 0,
    });
    expect(await http.json('musicbrainz', 'https://example.invalid/x')).toEqual({ ok: 1 });
    expect(n).toBe(3);
  });

  it('gives up after three attempts', async () => {
    const http = new HttpClient(null, async () => new Response('', { status: 429 }), {
      rateLimits: NO_RATE_LIMITS,
      retryDelayMs: 0,
    });
    await expect(http.json('discogs', 'https://example.invalid/x')).rejects.toThrow('discogs: HTTP 429');
  });
});

describe('provider registry', () => {
  it('hides providers without credentials', () => {
    const { ctx } = setup([], {});
    const ids = enabledProviders(ctx.settings).map((p) => p.id);
    expect(ids).toEqual(['musicbrainz', 'openlibrary', 'googlebooks', 'amiibo', 'pokemontcg', 'scryfall', 'ygoprodeck']);
    expect(enabledProviders(ctx.settings, 'music').map((p) => p.id)).toEqual(['musicbrainz']);
  });
});

describe('tmdb', () => {
  it('searches movies and maps candidates', async () => {
    const { ctx, calls } = setup([{ match: ['/search/movie', 'query=Test+Movie'], fixture: 'tmdb-search-movie.json' }]);
    const res = await tmdb.search!(ctx, 'Test Movie', { type: 'movie', year: 1999 });
    expect(res).toHaveLength(3);
    expect(res[0]).toMatchObject({
      source: 'tmdb',
      sourceId: 'movie/900001',
      work: { type: 'movie', title: 'Test Movie', year: 1999, coverUrl: 'https://image.tmdb.org/t/p/w500/fakeposter1.jpg' },
      edition: null,
    });
    expect(calls[0]!.url).toContain('year=1999');
  });

  it('multi search drops people and keeps tv', async () => {
    const { ctx } = setup([{ match: ['/search/multi'], fixture: 'tmdb-search-multi.json' }]);
    const res = await tmdb.search!(ctx, 'Test', {});
    expect(res.map((r) => r.sourceId)).toEqual(['movie/900001', 'tv/800001']);
    expect(res[1]!.work.type).toBe('tv');
  });

  it('gets details with directors and IMDb id', async () => {
    const { ctx } = setup([{ match: ['/movie/900001'], fixture: 'tmdb-movie-900001.json' }]);
    const c = await tmdb.getById!(ctx, 'movie/900001');
    expect(c?.work.creators).toEqual(['Fake Director']);
    expect(c?.work.externalIds).toEqual({ tmdb: 'movie/900001', imdb: 'tt0000001' });
  });

  it('keeps the API key out of the cache key, and caches responses', async () => {
    const { ctx, db, calls } = setup([{ match: ['/search/movie'], fixture: 'tmdb-search-movie.json' }]);
    await tmdb.search!(ctx, 'Test Movie', { type: 'movie' });
    await tmdb.search!(ctx, 'Test Movie', { type: 'movie' });
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(db.select().from(providerCache).all())).not.toContain('fake-tmdb-key');
  });

  it('sends v4 read tokens as Bearer', async () => {
    const { ctx, calls } = setup([{ match: ['/search/movie'], fixture: 'tmdb-search-movie.json' }], {
      tmdbApiKey: 'x'.repeat(60),
    });
    await tmdb.search!(ctx, 'Test Movie', { type: 'movie' });
    expect(calls[0]!.headers.Authorization).toBe(`Bearer ${'x'.repeat(60)}`);
    expect(calls[0]!.url).not.toContain('api_key');
  });
});

describe('discogs', () => {
  it('looks up a barcode with the token and User-Agent', async () => {
    const { ctx, calls } = setup([{ match: ['/database/search', 'barcode=000000000017'], fixture: 'discogs-barcode-two-pressings.json' }]);
    const res = await discogs.lookupBarcode!(ctx, '000000000017', {});
    expect(calls[0]!.headers.Authorization).toBe('Discogs token=fake-discogs-token');
    expect(calls[0]!.headers['User-Agent']).toMatch(/^Hardcopy\//);
    expect(res).toHaveLength(2);
    expect(res[0]).toMatchObject({
      work: { type: 'music', title: 'Test Album', creators: ['Fake Band'], year: 1977 },
      edition: { format: 'vinyl_lp', catalogNumber: 'FR 1001', publisher: 'Fake Records', barcode: '000000000017', details: { country: 'US' } },
    });
    expect(res[1]!.edition?.editionName).toBe('Reissue');
  });

  it('maps a full release with tracks and colour', async () => {
    const { ctx } = setup([{ match: ['/releases/1000001'], fixture: 'discogs-release-1000001.json' }]);
    const c = await discogs.getById!(ctx, '1000001');
    expect(c?.edition).toMatchObject({
      format: 'vinyl_lp',
      releaseDate: '1977-02-04',
      discCount: 1,
      coverUrl: 'https://example.invalid/front.jpg',
      editionName: 'Gatefold, Clear Vinyl',
      details: { color: 'Clear Vinyl', tracks: [{ position: 'A1', title: 'Fake Song One', duration: '3:37' }, { position: 'B1', title: 'Fake Song Two' }] },
    });
  });
});

describe('musicbrainz', () => {
  it('filters barcode search results to exact barcodes', async () => {
    const { ctx } = setup([{ match: ['musicbrainz.org/ws/2/release', 'barcode%3A000000000024'], fixture: 'musicbrainz-barcode-one.json' }]);
    const res = await musicbrainz.lookupBarcode!(ctx, '000000000024', {});
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({
      work: { title: 'Test Album Two', year: 2001, creators: ['Fake Singer'] },
      edition: {
        format: 'cd',
        catalogNumber: 'FAKE CD 2',
        publisher: 'Fake Label',
        coverUrl: 'https://coverartarchive.org/release/00000000-0000-4000-8000-000000000001/front-500',
      },
    });
  });
});

describe('books', () => {
  it('open library ISBN lookup is edition-level', async () => {
    const { ctx } = setup([{ match: ['openlibrary.org/api/books', 'ISBN%3A9780000000019'], fixture: 'openlibrary-isbn.json' }]);
    const [c] = await openlibrary.lookupBarcode!(ctx, '9780000000019', {});
    expect(c).toMatchObject({
      work: { type: 'book', title: 'Test Book: A Fake Story', creators: ['Fake Author'], year: 2004, externalIds: { openlibrary_work: 'OL0000001W' } },
      edition: { format: 'hardcover', publisher: 'Fake Press', barcode: '9780000000019', details: { pageCount: 320, isbn13: '9780000000019' } },
    });
  });

  it('google books maps manga with the type hint', async () => {
    const { ctx } = setup([{ match: ['googleapis.com/books', 'isbn%3A9780000000026'], fixture: 'googlebooks-isbn.json' }]);
    const [c] = await googlebooks.lookupBarcode!(ctx, '9780000000026', { type: 'manga' });
    expect(c).toMatchObject({
      work: { type: 'manga', title: 'Test Manga: Volume 3', creators: ['Fake Mangaka'] },
      edition: { details: { isbn13: '9780000000026', pageCount: 192, language: 'en' } },
    });
    expect(c!.work.coverUrl).toMatch(/^https:/);
  });
});

describe('igdb', () => {
  it('gets a Twitch token once and searches games', async () => {
    resetIgdbTokens();
    const { ctx, calls } = setup([
      { match: ['id.twitch.tv/oauth2/token'], fixture: 'twitch-token.json' },
      { match: ['api.igdb.com/v4/games', 'search "Test Racer"'], fixture: 'igdb-search.json' },
    ]);
    const res = await igdb.search!(ctx, 'Test Racer', { platform: 'Nintendo Switch' });
    await igdb.search!(ctx, 'Test Racer Deluxe', {});
    expect(calls.filter((c) => c.url.includes('twitch'))).toHaveLength(1);
    expect(calls[1]!.headers.Authorization).toBe('Bearer fake-access-token');
    expect(res[0]).toMatchObject({
      work: { type: 'game', title: 'Test Racer Deluxe', year: 2017, creators: ['Fake Dev Studio'] },
      edition: { publisher: 'Fake Publisher', details: { platform: 'Nintendo Switch' } },
    });
  });
});

describe('Discogs pressing order', () => {
  it('puts home-region releases first and unofficial releases last', async () => {
    const { rankPressings, homeRegion } = await import('../src/providers/discogs.js');
    const rows = [
      { id: 1, country: 'Russia', format: ['CD', 'Album', 'Unofficial Release'] },
      { id: 2, country: 'Philippines', format: ['CD'] },
      { id: 3, country: 'Canada', format: ['CD'] },
      { id: 4, country: 'US', format: ['CD'] },
      { id: 5, country: 'Malaysia', format: ['CD'] },
    ];
    expect(rankPressings(rows, 'US').map((r) => r.id)).toEqual([4, 3, 2, 5, 1]);
    expect(rankPressings(rows, 'CA').map((r) => r.id)).toEqual([3, 4, 2, 5, 1]);
    expect(rankPressings(rows, 'DE').map((r) => r.id)).toEqual([2, 3, 4, 5, 1]);
    expect(homeRegion({ language: 'en-US' })).toBe('US');
    expect(homeRegion({ language: 'en-GB' })).toBe('GB');
    expect(homeRegion({ language: 'en', ebayMarketplace: 'EBAY_AU' })).toBe('AU');
    expect(homeRegion({})).toBe('US');
  });
});

describe('music formats', () => {
  it('maps concert DVDs and Blu-rays, and keeps a CD with a bonus DVD a CD', () => {
    expect(discogsFormat(['DVD'], ['DVD-Video', 'Multichannel', 'NTSC'])).toBe('dvd');
    expect(discogsFormat(['Blu-ray'], ['Concert Film'])).toBe('bluray');
    expect(discogsFormat(['CD', 'DVD'], ['Album'])).toBe('cd');
    expect(mbFormat(['DVD-Video'])).toBe('dvd');
    expect(mbFormat(['Blu-ray'])).toBe('bluray');
    expect(mbFormat(['CD', 'DVD-Video'])).toBe('cd');
  });
});
