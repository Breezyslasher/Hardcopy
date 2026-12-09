import { afterEach, describe, expect, it } from 'vitest';
import { resetIgdbTokens } from '../src/providers/igdb.js';
import { type Call, fakeFetch, type Route } from './fake-fetch.js';
import { type Client, makeClient } from './helpers.js';

let c: Client;
let calls: Call[];
afterEach(async () => {
  await c?.app.close();
});

async function start(routes: Route[], settings: Record<string, string> = {}) {
  const fake = fakeFetch(routes);
  calls = fake.calls;
  c = await makeClient({ fetch: fake.fetch });
  if (Object.keys(settings).length) {
    const res = await c.req('PATCH', '/settings', settings);
    expect(res.statusCode, res.body).toBe(200);
  }
}

const resolve = async (code: string, type?: string) => {
  const res = await c.req('GET', `/barcode/${code}${type ? `?type=${type}` : ''}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
};

/** Sends a match's candidate through the confirm step, as the scan UI would. */
const save = async (code: string, match: { source: string; candidate: { work: object; edition: object | null } }, copy?: object) => {
  const res = await c.req('POST', '/catalog/add', {
    work: match.candidate.work,
    edition: match.candidate.edition,
    barcode: code,
    source: match.source,
    ...(copy ? { copy } : {}),
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
};

describe('ISBN chain', () => {
  it('resolves through Open Library with high confidence, then instantly from the local cache', async () => {
    await start([{ match: ['openlibrary.org/api/books'], fixture: 'openlibrary-isbn.json' }]);
    const r = await resolve('978-0-00-000001-9');
    expect(r).toMatchObject({ barcode: '9780000000019', kind: 'isbn13', status: 'confident' });
    expect(r.matches[0]).toMatchObject({ source: 'openlibrary', confidence: 0.95, editionId: null });

    const saved = await save(r.barcode, r.matches[0], { conditionMedia: 'near_mint', completeness: 'complete' });
    expect(saved).toMatchObject({ createdWork: true, createdEdition: true, work: { title: 'Test Book: A Fake Story' } });
    expect(saved.copy.edition.format).toBe('hardcover');

    const before = calls.length;
    const again = await resolve('9780000000019');
    expect(calls.length).toBe(before); // no network
    expect(again).toMatchObject({ status: 'confident', sourcesTried: ['local'] });
    expect(again.matches[0]).toMatchObject({ source: 'local', confidence: 1, editionId: saved.edition.id });
  });

  it('falls through to Google Books when Open Library has nothing', async () => {
    await start([
      { match: ['openlibrary.org/api/books'], body: {} },
      { match: ['googleapis.com/books'], fixture: 'googlebooks-isbn.json' },
    ]);
    const r = await resolve('9780000000026', 'manga');
    expect(r.sourcesTried).toEqual(['local', 'openlibrary', 'googlebooks']);
    expect(r.matches[0].candidate.work.type).toBe('manga');
    const saved = await save(r.barcode, {
      ...r.matches[0],
      candidate: { ...r.matches[0].candidate, edition: { ...r.matches[0].candidate.edition, format: 'tankobon' } },
    });
    expect(saved.edition.format).toBe('tankobon');
  });
});

describe('music chain', () => {
  it('keeps the pick list when no pressing is from the home region', async () => {
    await start([{ match: ['api.discogs.com/database/search'], fixture: 'discogs-barcode-two-pressings.json' }], {
      discogsToken: 'fake-token',
      language: 'de-DE',
    });
    const r = await resolve('000000000017');
    expect(r.status).toBe('ambiguous');
    expect(r.matches.every((m: { confidence: number }) => m.confidence === 0.7)).toBe(true);
  });

  it('orders scanned pressings home region first, neighbors next and bootlegs last', async () => {
    const row = (id: number, country: string, format: string[]) => ({
      id,
      type: 'release',
      title: 'Test Artist - Test Album',
      country,
      format,
      label: ['Fake Records'],
      barcode: ['000000000017'],
      year: '2007',
    });
    await start(
      [
        {
          match: ['api.discogs.com/database/search'],
          body: {
            results: [
              row(1, 'Russia', ['CD', 'Album', 'Unofficial Release']),
              row(2, 'Philippines', ['CD']),
              row(3, 'Canada', ['CD']),
              row(4, 'US', ['CD']),
            ],
          },
        },
      ],
      { discogsToken: 'fake-token' },
    );
    const r = await resolve('000000000017');
    const countries = r.matches.map((m: { candidate: { edition: { details: { country: string } } } }) => m.candidate.edition.details.country);
    expect(countries).toEqual(['US', 'Canada', 'Philippines', 'Russia']);
    expect(r.status).toBe('confident');
  });

  it('returns a pick list when pressings share a barcode', async () => {
    await start([{ match: ['api.discogs.com/database/search'], fixture: 'discogs-barcode-two-pressings.json' }], {
      discogsToken: 'fake-token',
    });
    const r = await resolve('000000000017');
    // The only US pressing is picked for a US user; the UK one stays on the list.
    expect(r.status).toBe('confident');
    expect(r.matches.map((m: { confidence: number }) => m.confidence)).toEqual([0.86, 0.7]);
    expect(r.matches).toHaveLength(2);
    expect(r.matches.map((m: { candidate: { edition: { details: { country: string } } } }) => m.candidate.edition.details.country)).toEqual(['US', 'UK']);

    // Saving both pressings reuses the work (same Discogs master) but makes two editions.
    const a = await save(r.barcode, r.matches[0]);
    const b = await save(r.barcode, r.matches[1]);
    expect(b.work.id).toBe(a.work.id);
    expect(b.createdWork).toBe(false);
    expect(b.edition.id).not.toBe(a.edition.id);

    const again = await resolve('000000000017');
    expect(again.matches.map((m: { source: string }) => m.source)).toEqual(['local', 'local']);
    expect(again.status).toBe('ambiguous');
  });

  it('fails soft: a Discogs error falls through to MusicBrainz', async () => {
    await start(
      [
        { match: ['api.discogs.com'], status: 500, body: { message: 'oops' } },
        { match: ['musicbrainz.org'], fixture: 'musicbrainz-barcode-one.json' },
      ],
      { discogsToken: 'fake-token' },
    );
    const r = await resolve('000000000024', 'music');
    expect(r.errors).toEqual([{ source: 'discogs', message: 'discogs: HTTP 500' }]);
    expect(r.matches).toHaveLength(1);
    expect(r.matches[0]).toMatchObject({ source: 'musicbrainz', confidence: 0.85 });
    expect(r.status).toBe('confident');
  });

  it('skips Discogs when no token is configured', async () => {
    await start([{ match: ['musicbrainz.org'], fixture: 'musicbrainz-barcode-one.json' }]);
    const r = await resolve('000000000024', 'music');
    expect(r.sourcesTried).toEqual(['local', 'musicbrainz']);
  });
});

describe('UPC fallback chain', () => {
  it('movie: UPC name -> parser -> TMDB, with the edition pre-filled', async () => {
    await start(
      [
        { match: ['upcitemdb.com', 'upc=000000000031'], fixture: 'upcitemdb-movie.json' },
        { match: ['/search/movie', 'query=Test+Movie'], fixture: 'tmdb-search-movie.json' },
      ],
      { tmdbApiKey: 'fake-key' },
    );
    const r = await resolve('000000000031', 'movie');
    expect(r.parsedTitle).toMatchObject({ title: 'Test Movie', year: 1999, format: '4k_uhd', markers: ['Steelbook'] });
    // Exactly one result has the exact title and year, so it opens directly.
    expect(r.status).toBe('confident');
    expect(r.matches[0]).toMatchObject({
      source: 'tmdb',
      confidence: 0.85,
      candidate: {
        sourceId: 'movie/900001',
        edition: { format: '4k_uhd', barcode: '000000000031', editionName: 'Steelbook', details: { steelbook: true } },
      },
    });
    // Exact title + year beats the sequel; the unrelated title is dropped.
    expect(r.matches.map((m: { candidate: { work: { title: string } } }) => m.candidate.work.title)).toEqual([
      'Test Movie',
      'Test Movie Returns',
    ]);
    expect(r.matches[0].confidence).toBeGreaterThan(r.matches[1].confidence);

    const saved = await save(r.barcode, r.matches[0], { completeness: 'sealed' });
    expect(saved.edition.details).toEqual({ steelbook: true });
    const again = await resolve('0000000000031', 'movie'); // EAN-13 spelling of the same UPC
    expect(again.matches[0]).toMatchObject({ source: 'local', editionId: saved.edition.id });
  });

  it('movie: keeps the pick list when a remake shares the exact title', async () => {
    const movie = (id: number, title: string, date: string) => ({ id, title, release_date: date, overview: '', poster_path: null });
    await start(
      [
        {
          match: ['upcitemdb.com'],
          body: { code: 'OK', total: 1, items: [{ upc: '000000000048', title: 'Test Remake [Blu-ray]' }] },
        },
        { match: ['/search/movie'], body: { results: [movie(900010, 'Test Remake', '1980-01-01'), movie(900011, 'Test Remake', '2012-01-01')] } },
      ],
      { tmdbApiKey: 'fake-key' },
    );
    const r = await resolve('000000000048', 'movie');
    expect(r.status).toBe('ambiguous');
    expect(r.matches).toHaveLength(2);
  });

  it('game: platform, physical format and region come from the barcode and name', async () => {
    resetIgdbTokens();
    await start(
      [
        { match: ['upcitemdb.com'], fixture: 'upcitemdb-game.json' },
        { match: ['id.twitch.tv'], fixture: 'twitch-token.json' },
        { match: ['api.igdb.com/v4/games'], fixture: 'igdb-search.json' },
      ],
      { igdbClientId: 'fake-id', igdbClientSecret: 'fake-secret' },
    );
    const r = await resolve('5000000000012', 'game');
    expect(r.matches[0]).toMatchObject({
      source: 'igdb',
      candidate: {
        work: { title: 'Test Racer Deluxe' },
        edition: { format: 'card', region: 'PAL', details: { platform: 'Nintendo Switch' }, publisher: 'Fake Publisher' },
      },
    });
    const saved = await save(r.barcode, r.matches[0]);
    expect(saved.edition).toMatchObject({ region: 'PAL', details: { platform: 'Nintendo Switch' } });
  });

  it('drops a format from the product name that does not fit the chosen type', async () => {
    const body = { code: 'OK', total: 1, offset: 0, items: [{ ean: '0000000000031', upc: '000000000031', title: 'Test Album (CD)', images: [] }] };
    await start([{ match: ['upcitemdb.com'], body }]);
    const r = await resolve('000000000031', 'tv');
    expect(r.matches[0].candidate.work.type).toBe('tv');
    expect(r.matches[0].candidate.edition.format ?? null).toBeNull();
    // The user picks a fitting format in the form before saving.
    const m = r.matches[0];
    const saved = await save(r.barcode, { ...m, candidate: { ...m.candidate, edition: { ...m.candidate.edition, format: 'dvd' } } }, {});
    expect(saved.work.type).toBe('tv');
  });

  it('without a metadata key, offers the parsed product name at low confidence', async () => {
    await start([{ match: ['upcitemdb.com'], fixture: 'upcitemdb-movie.json' }]);
    const r = await resolve('000000000031', 'movie');
    expect(r.matches).toHaveLength(1);
    expect(r.matches[0]).toMatchObject({
      source: 'upcitemdb',
      confidence: 0.3,
      candidate: { work: { type: 'movie', title: 'Test Movie', year: 1999 }, edition: { format: '4k_uhd' } },
    });
  });

  it('unknown type: tries music first, then the UPC lookup', async () => {
    await start([
      { match: ['musicbrainz.org'], body: { releases: [] } },
      { match: ['upcitemdb.com'], fixture: 'upcitemdb-unknown.json' },
    ]);
    const r = await resolve('000000000055');
    expect(r.sourcesTried).toEqual(['local', 'musicbrainz', 'upcitemdb']);
    expect(r.matches[0].candidate.work).toMatchObject({ type: 'other', title: 'Fake Trinket Figure' });
  });
});

describe('no match', () => {
  it('returns status none; manual entry with the barcode makes the next scan instant', async () => {
    await start([{ match: ['upcitemdb.com'], fixture: 'upcitemdb-empty.json' }]);
    const r = await resolve('000000000048', 'movie');
    expect(r).toMatchObject({ status: 'none', matches: [] });

    const res = await c.req('POST', '/catalog/add', {
      work: { type: 'movie', title: 'Obscure Fake Film' },
      edition: { format: 'vhs' },
      barcode: '000000000048',
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().edition.barcode).toBe('000000000048');

    const before = calls.length;
    const again = await resolve('000000000048', 'movie');
    expect(calls.length).toBe(before);
    expect(again.status).toBe('confident');
  });

  it('a network failure never breaks the scan', async () => {
    await start([]);
    c.app.http['fetchImpl' as never]; // default fake returns 404 for everything
    const r = await resolve('000000000048', 'movie');
    expect(r.status).toBe('none');
  });

  it('rejects input that is not a barcode', async () => {
    await start([]);
    expect((await c.req('GET', '/barcode/12ab')).statusCode).toBe(400);
  });
});

describe('barcode confirm / forget', () => {
  it('confirms a barcode for an existing edition and forgets it again', async () => {
    await start([]);
    const w = (await c.req('POST', '/works', { type: 'movie', title: 'Test Movie' })).json();
    const e = (await c.req('POST', '/editions', { workId: w.id, format: 'dvd' })).json();
    expect((await c.req('POST', '/barcode/confirm', { barcode: '000000000017', editionId: e.id })).statusCode).toBe(204);
    expect((await resolve('000000000017')).matches[0].editionId).toBe(e.id);
    expect((await c.req('DELETE', `/barcode/000000000017/editions/${e.id}`)).statusCode).toBe(204);
  });
});

describe('catalog/add', () => {
  it('reuses an existing work by external id and an existing edition by external id', async () => {
    await start([]);
    const body = {
      work: { type: 'movie', title: 'Test Movie', externalIds: { tmdb: 'movie/900001' } },
      edition: { format: 'bluray', externalIds: { fake_edition: '1' } },
    };
    const first = (await c.req('POST', '/catalog/add', body)).json();
    const second = (await c.req('POST', '/catalog/add', { ...body, copy: { completeness: 'complete' } })).json();
    expect(second).toMatchObject({ createdWork: false, createdEdition: false });
    expect(second.edition.id).toBe(first.edition.id);
    expect(second.copy.editionId).toBe(first.edition.id);
  });

  it('keeps volumes apart when a source gives them one work id', async () => {
    await start([]);
    const add = (title: string, isbn: string) =>
      c.req('POST', '/catalog/add', {
        work: { type: 'manga', title, externalIds: { openlibrary_work: 'OL900001W' } },
        edition: { format: 'tankobon', barcode: isbn, externalIds: { isbn } },
      });
    const v2 = (await add('Test Manga, Vol. 2', '9780000000002')).json();
    const v1 = (await add('Test Manga, Vol. 1', '9780000000001')).json();
    expect(v1.createdWork).toBe(true);
    expect(v1.work.title).toBe('Test Manga, Vol. 1');
    expect(v1.work.id).not.toBe(v2.work.id);
    const again = (await add('Test Manga, Volume 1', '9780000000001')).json();
    expect(again).toMatchObject({ createdWork: false, createdEdition: false });
    expect(again.work.id).toBe(v1.work.id);
  });

  it('validates the edition against the work type', async () => {
    await start([]);
    const res = await c.req('POST', '/catalog/add', { work: { type: 'game', title: 'Test Game' }, edition: { format: 'disc' } });
    expect(res.statusCode).toBe(400);
    // Nothing was written: the transaction rolled back.
    expect((await c.req('GET', '/works')).json().total).toBe(0);
  });
});

describe('lookup endpoints', () => {
  it('lists providers and searches across those enabled', async () => {
    await start(
      [
        { match: ['/search/movie'], fixture: 'tmdb-search-movie.json' },
        { match: ['/movie/900001'], fixture: 'tmdb-movie-900001.json' },
      ],
      { tmdbApiKey: 'fake-key' },
    );
    const providers = (await c.req('GET', '/lookup/providers')).json();
    expect(providers.find((p: { id: string }) => p.id === 'tmdb').enabled).toBe(true);
    expect(providers.find((p: { id: string }) => p.id === 'igdb').enabled).toBe(false);

    const s = (await c.req('GET', '/lookup/search?q=Test%20Movie&type=movie&limit=2')).json();
    expect(s.results.map((r: { sourceId: string }) => r.sourceId)).toEqual(['movie/900001', 'movie/900002']);

    const d = await c.req('GET', '/lookup/tmdb/movie/900001');
    expect(d.statusCode, d.body).toBe(200);
    expect(d.json().work.creators).toEqual(['Fake Director']);

    expect((await c.req('GET', '/lookup/igdb/1')).statusCode).toBe(404);
    expect((await c.req('GET', '/lookup/search?q=x&provider=igdb')).statusCode).toBe(404);
  });

  it('opens a pasted source link directly instead of searching', async () => {
    const release = {
      id: '00000000-0000-4000-8000-000000000009',
      title: 'Test Album Nine',
      date: '2025-04-10',
      'artist-credit': [{ name: 'Fake Singer', artist: { id: '00000000-0000-4000-8000-0000000000aa', name: 'Fake Singer' } }],
      media: [{ format: 'Digital Media', 'track-count': 1 }],
    };
    await start([{ match: ['/ws/2/release/00000000-0000-4000-8000-000000000009'], body: release }]);
    const url = encodeURIComponent('https://musicbrainz.org/release/00000000-0000-4000-8000-000000000009');
    const s = (await c.req('GET', `/lookup/search?q=${url}&type=music`)).json();
    expect(s.errors).toEqual([]);
    expect(s.results).toHaveLength(1);
    expect(s.results[0]).toMatchObject({ source: 'musicbrainz', work: { title: 'Test Album Nine', creators: ['Fake Singer'] } });
    // Only the release itself was fetched: no title search ran.
    expect(calls.filter((x) => x.url.includes('musicbrainz')).every((x) => x.url.includes('/release/00000000'))).toBe(true);
    // A link to a source with no key says so rather than searching.
    const d = (await c.req('GET', `/lookup/search?q=${encodeURIComponent('https://www.discogs.com/release/123-Test')}`)).json();
    expect(d.results).toEqual([]);
    expect(d.errors[0].source).toBe('discogs');
  });

  it('reports a failing provider in errors without failing the search', async () => {
    await start([
      { match: ['openlibrary.org'], status: 503, body: {} },
      { match: ['googleapis.com/books'], fixture: 'googlebooks-isbn.json' },
    ]);
    const s = (await c.req('GET', '/lookup/search?q=Test&type=book')).json();
    expect(s.errors).toEqual([{ source: 'openlibrary', message: 'openlibrary: HTTP 503' }]);
    expect(s.results).toHaveLength(1);
  });
});
