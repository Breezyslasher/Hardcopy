import { afterEach, describe, expect, it } from 'vitest';
import { resetBluraySessions } from '../src/providers/unofficial/bluray-com/client.js';
import { releaseFromItem } from '../src/providers/unofficial/bluray-com/map.js';
import { loginProof } from '../src/providers/unofficial/bluray-com/sign.js';
import { fakeFetch, type Call, type Route } from './fake-fetch.js';
import { type Client, makeClient } from './helpers.js';

const SECRET = 'fake-signing-key-for-tests';
let c: Client;
let calls: Call[];
afterEach(async () => {
  await c?.app.close();
});

async function start(routes: Route[], settings: Record<string, unknown> = {}) {
  const fake = fakeFetch(routes);
  calls = fake.calls;
  c = await makeClient({ fetch: fake.fetch });
  const res = await c.req('PATCH', '/settings', settings);
  expect(res.statusCode, res.body).toBe(200);
}

describe('blu-ray.com provider', () => {
  it('is off by default and advertises itself as unofficial', async () => {
    await start([], {});
    const p = (await c.req('GET', '/lookup/providers')).json().find((x: { id: string }) => x.id === 'bluray_com');
    expect(p).toMatchObject({ enabled: false, unofficial: true });
    expect(p.note).toMatch(/Unofficial/);
  });

  it('stays disabled when enabled but no signing key is set', async () => {
    await start([], { blurayComEnabled: true });
    const p = (await c.req('GET', '/lookup/providers')).json().find((x: { id: string }) => x.id === 'bluray_com');
    expect(p.enabled).toBe(false);
    // A scan makes no request to the API.
    await c.req('GET', '/barcode/000000000031?type=movie');
    expect(calls.some((x) => x.url.includes('blu-ray.com'))).toBe(false);
  });

  it('enforces the 2 second floor on the request interval', async () => {
    await start([], {});
    expect((await c.req('PATCH', '/settings', { blurayComMinIntervalSeconds: 1 })).statusCode).toBe(400);
    expect((await c.req('PATCH', '/settings', { blurayComMinIntervalSeconds: 5 })).statusCode).toBe(200);
  });

  it('signs the request and never leaks the key in the URL', async () => {
    await start([{ match: ['querygtin.php'], fixture: 'bluray-querygtin.json' }], {
      blurayComEnabled: true,
      blurayComSecret: SECRET,
    });
    await c.req('GET', '/barcode/085391163926?type=movie');
    const call = calls.find((x) => x.url.includes('querygtin.php'))!;
    expect(call.url).toContain('gtin=00085391163926');
    expect(call.url).toMatch(/[?&]an=[0-9a-f]{32}&/); // md5 app id
    expect(call.url).toMatch(/[?&]ah=[0-9a-f]{64}&/); // sha256 signature
    expect(call.url).toMatch(/[?&]rs=[0-9a-f]{128}/); // sha512 signature
    expect(call.url).not.toContain(SECRET);
  });

  it('gives the exact edition, with the work enriched from TMDB', async () => {
    await start(
      [
        { match: ['querygtin.php'], fixture: 'bluray-querygtin.json' },
        { match: ['/search/movie'], fixture: 'tmdb-search-movie.json' },
      ],
      { blurayComEnabled: true, blurayComSecret: SECRET, tmdbApiKey: 'fake-key' },
    );
    const r = (await c.req('GET', '/barcode/085391163926?type=movie')).json();
    expect(r.status).toBe('confident');
    expect(r.sourcesTried).toEqual(['local', 'bluray_com', 'tmdb']);
    expect(calls.some((x) => x.url.includes('upcitemdb'))).toBe(false);
    expect(r.matches[0]).toMatchObject({
      source: 'bluray_com',
      confidence: 0.95,
      candidate: {
        url: 'https://www.blu-ray.com/movies/The-Test-Movie-4K-Blu-ray/9110/',
        work: { title: 'Test Movie', externalIds: { tmdb: 'movie/900001' } },
        edition: {
          format: '4k_uhd',
          barcode: '085391163926',
          region: 'A/B/C',
          publisher: 'Fake Studios',
          releaseDate: '2020-09-15',
          editionName: 'Steelbook',
          discCount: 2,
          externalIds: {
            bluray_com: '9110/1',
            bluray_com_url: 'https://www.blu-ray.com/movies/The-Test-Movie-4K-Blu-ray/9110/',
          },
          details: { steelbook: true, slipcover: true, country: 'US' },
        },
      },
    });
  });

  it('offers a pick list when a barcode has several pressings', async () => {
    await start([{ match: ['querygtin.php'], fixture: 'bluray-querygtin-multi.json' }], {
      blurayComEnabled: true,
      blurayComSecret: SECRET,
    });
    const r = (await c.req('GET', '/barcode/085391163926?type=movie')).json();
    expect(r.status).toBe('ambiguous');
    expect(r.matches.map((m: { candidate: { edition: { format: string } } }) => m.candidate.edition.format)).toEqual(['bluray', '4k_uhd']);
    expect(r.matches.every((m: { confidence: number }) => m.confidence === 0.75)).toBe(true);
  });

  it('opens the home-country listing when the others are from other countries', async () => {
    const item = (pid: number, countrycode: string) => ({
      pid,
      ctid: 1,
      title: 'Test Movie',
      url: `https://www.blu-ray.com/movies/Test-Movie-Blu-ray/${pid}/`,
      year: '1999',
      countrycode,
    });
    await start([{ match: ['querygtin.php'], body: { items: [item(200, 'CA'), item(201, 'US')] } }], {
      blurayComEnabled: true,
      blurayComSecret: SECRET,
    });
    const r = (await c.req('GET', '/barcode/085391163926?type=movie')).json();
    expect(r.status).toBe('confident');
    expect(r.matches.map((m: { confidence: number; candidate: { edition: { details: { country: string } } } }) => [m.candidate.edition.details.country, m.confidence])).toEqual([
      ['US', 0.9],
      ['CA', 0.75],
    ]);
  });

  it('is tried for Auto scans after the music sources', async () => {
    await start([{ match: ['querygtin.php'], fixture: 'bluray-querygtin.json' }], {
      blurayComEnabled: true,
      blurayComSecret: SECRET,
    });
    const r = (await c.req('GET', '/barcode/085391163926')).json();
    expect(r.status).toBe('confident');
    expect(r.matches[0].source).toBe('bluray_com');
    expect(calls.some((x) => x.url.includes('upcitemdb'))).toBe(false);
  });

  it("sends the app's User-Agent and keeps unknown error details in the message", async () => {
    let headers: Record<string, string> = {};
    const fetch = async (url: string, init?: RequestInit) => {
      if (url.includes('querygtin.php')) {
        headers = init?.headers as Record<string, string>;
        return new Response(JSON.stringify({ error: '8', detail: 'x' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{"message":"nf"}', { status: 404 });
    };
    c = await makeClient({ fetch });
    await c.req('PATCH', '/settings', { blurayComEnabled: true, blurayComSecret: SECRET });
    const r = (await c.req('GET', '/barcode/085391163926?type=movie')).json();
    expect(headers['User-Agent']).toBe('My Movies/2026.2.0 Android 14 (34)');
    expect(headers.Accept).not.toContain('application/json');
    expect(r.errors).toEqual([{ source: 'bluray_com', message: 'bluray_com: api error 8 {"detail":"x"}' }]);
  });

  it('logs in like the app, sends the session, and re-logs in once when it goes stale', async () => {
    const seen: { url: string; method: string; body?: string }[] = [];
    let logins = 0;
    let lookups = 0;
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
    const fetch = async (url: string, init?: RequestInit) => {
      seen.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : undefined });
      if (url.includes('userauth.php')) {
        logins++;
        return json({ result: 'userauth', session: `fake-session-${logins}`, userid: '12345' });
      }
      if (url.includes('querygtin.php')) {
        lookups++;
        if (lookups === 1) return json({ result: 'querygtin', error: '6' }); // session expired
        // The live API sends numbers as strings.
        return json({
          items: [
            {
              pid: '9110',
              categoryid: '7',
              title: 'Test Movie 4K',
              year: '2013',
              countrycode: 'US',
              ultrahd: '1',
              releasetimestamp: '1464667200',
              url: 'https://www.blu-ray.com/movies/Test-Movie-4K-Blu-ray/9110/',
            },
          ],
        });
      }
      return new Response('{"message":"nf"}', { status: 404 });
    };
    resetBluraySessions();
    c = await makeClient({ fetch });
    await c.req('PATCH', '/settings', {
      blurayComEnabled: true,
      blurayComSecret: SECRET,
      blurayComUsername: 'fake-user',
      blurayComPassword: 'fake-password',
    });
    const r = (await c.req('GET', '/barcode/085391163926?type=movie')).json();
    expect(logins).toBe(2);
    const login = seen.find((x) => x.url.includes('userauth.php'))!;
    expect(login.method).toBe('POST');
    expect(login.url).toBe('https://m.blu-ray.com/api2/userauth.php');
    const form = new URLSearchParams(login.body);
    expect(form.get('u')).toBe('fake-user');
    expect(form.get('eph')).toBe(loginProof(form.get('au')!, form.get('at')!, 'fake-password'));
    expect(login.body).not.toContain('fake-password');
    const lookupsSeen = seen.filter((x) => x.url.includes('querygtin.php')).map((x) => new URL(x.url).searchParams.get('session'));
    expect(lookupsSeen).toEqual(['fake-session-1', 'fake-session-2']);
    expect(r.status).toBe('confident');
    expect(r.matches[0].candidate.edition).toMatchObject({
      format: '4k_uhd',
      releaseDate: '2016-05-31',
      externalIds: { bluray_com: '9110/7' },
    });
    resetBluraySessions();
  }, 20_000); // four requests at the 2 s minimum spacing

  it('sends the barcode as a 14-digit GTIN and reads the format from the title', async () => {
    // Shape of a live querygtin.php answer: strings for numbers, no URL or 4K flag, "4K" in the title.
    await start(
      [
        {
          match: ['querygtin.php', 'gtin=00085391163926', 'othermedia=1'],
          body: {
            result: 'querygtin',
            version: '0.1',
            items: [{ categoryid: '7', pid: '9110', gpid: '9111', title: 'Test Movie 4K', studio: 'Fake Studios', countrycode: 'US', year: '2013' }],
          },
        },
      ],
      { blurayComEnabled: true, blurayComSecret: SECRET },
    );
    const r = (await c.req('GET', '/barcode/085391163926?type=movie')).json();
    expect(r.errors).toEqual([]);
    expect(r.status).toBe('confident');
    // The match saves as-is (its details carry the release country).
    const m = r.matches[0];
    const saved = await c.req('POST', '/catalog/add', {
      work: m.candidate.work,
      edition: m.candidate.edition,
      barcode: r.barcode,
      source: m.source,
      copy: { completeness: 'complete' },
    });
    expect(saved.statusCode, saved.body).toBe(201);
    expect(saved.json().edition.details).toEqual({ country: 'US' });
    expect(r.matches[0].candidate).toMatchObject({
      work: { title: 'Test Movie', year: 2013 },
      edition: { format: '4k_uhd', barcode: '085391163926', publisher: 'Fake Studios', externalIds: { bluray_com: '9110/7' } },
    });
  });

  it('files a season set as TV and reads DVD from the category', async () => {
    await start(
      [
        {
          match: ['querygtin.php'],
          body: {
            result: 'querygtin',
            version: '0.1',
            // Shape of a live answer for a TV season on DVD: no TV flag, a year range, a DVD cover.
            items: [
              {
                categoryid: '21',
                pid: '7700',
                gpid: '7701',
                title: 'Test Show: The Complete First Season',
                studio: 'Fake Studios',
                countrycode: 'US',
                year: '2009-2010',
                coverurl0: 'https://images.example.com/movies/dvdcovers/7700_medium.jpg',
              },
            ],
          },
        },
      ],
      { blurayComEnabled: true, blurayComSecret: SECRET },
    );
    const r = (await c.req('GET', '/barcode/085391163926')).json();
    expect(r.errors).toEqual([]);
    const m = r.matches[0];
    expect(m.candidate).toMatchObject({
      work: { type: 'tv', title: 'Test Show', year: 2009 },
      edition: {
        format: 'dvd',
        editionName: 'The Complete First Season',
        coverUrl: 'https://images.example.com/movies/dvdcovers/7700_front.jpg',
        details: { seasons: [1], country: 'US' },
      },
    });
    const saved = await c.req('POST', '/catalog/add', {
      work: m.candidate.work,
      edition: m.candidate.edition,
      barcode: r.barcode,
      source: m.source,
      copy: {},
    });
    expect(saved.statusCode, saved.body).toBe(201);
  });

  it('files a miniseries as TV when TMDB knows it only as a show', async () => {
    const item = { categoryid: '21', pid: '7800', title: 'Test Miniseries', studio: 'Fake Studios', countrycode: 'US', year: '2001' };
    await start(
      [
        { match: ['querygtin.php'], body: { result: 'querygtin', version: '0.1', items: [item] } },
        { match: ['/search/movie'], body: { results: [] } },
        {
          match: ['/search/tv'],
          body: { results: [{ id: 900020, name: 'Test Miniseries', first_air_date: '2001-09-09', poster_path: '/fake.jpg' }] },
        },
      ],
      { blurayComEnabled: true, blurayComSecret: SECRET, tmdbApiKey: 'fake-key' },
    );
    const r = (await c.req('GET', '/barcode/085391163933')).json();
    expect(r.matches[0].candidate.work).toMatchObject({ type: 'tv', title: 'Test Miniseries', year: 2001 });
    expect(r.matches[0].candidate.edition.format).toBe('dvd');
  });

  it('files "The Fifth and Final Season" as TV under the show name', async () => {
    const item = { categoryid: '7', pid: '7900', title: 'Test Show: The Fifth and Final Season', countrycode: 'US', year: '2019' };
    await start([{ match: ['querygtin.php'], body: { result: 'querygtin', version: '0.1', items: [item] } }], {
      blurayComEnabled: true,
      blurayComSecret: SECRET,
    });
    const r = (await c.req('GET', '/barcode/085391163940')).json();
    expect(r.matches[0].candidate).toMatchObject({
      work: { type: 'tv', title: 'Test Show' },
      edition: { format: 'bluray', details: { seasons: [5] } },
    });
  });

  it('files a numbered anime set ("Set 17") as TV under the show name', async () => {
    const item = { categoryid: '21', pid: '7950', title: 'Test Anime: Set 17', countrycode: 'US', year: '2011' };
    await start([{ match: ['querygtin.php'], body: { result: 'querygtin', version: '0.1', items: [item] } }], {
      blurayComEnabled: true,
      blurayComSecret: SECRET,
    });
    const r = (await c.req('GET', '/barcode/085391163957')).json();
    expect(r.matches[0].candidate).toMatchObject({
      work: { type: 'tv', title: 'Test Anime' },
      edition: { format: 'dvd', editionName: 'Set 17' },
    });
  });

  it('opens a pasted Blu-ray.com link through product detail', async () => {
    // Shape of a live products/get.php answer for a TV season on DVD (values made up).
    await start(
      [
        {
          match: ['products/get.php', 'productid=7700', 'categoryid=21'],
          body: {
            result: 'getproduct',
            version: '0.1',
            item: {
              categoryid: '21',
              pid: '7700',
              gpid: '7701',
              title: 'Test Show: The Complete First Season',
              studio: 'Fake Studios',
              countrycode: 'US',
              year: '2009-2010',
              releasetimestamp: '1285041600',
              url: 'https://www.blu-ray.com/link/mobile.php?t=1&url=https%3A%2F%2Fwww.blu-ray.com%2Fdvd%2FTest-Show-The-Complete-First-Season-DVD%2F7700%2F',
              coverurl0: 'https://images.example.com/movies/dvdcovers/7700_medium.jpg',
            },
          },
        },
      ],
      { blurayComEnabled: true, blurayComSecret: SECRET },
    );
    const url = encodeURIComponent('https://www.blu-ray.com/dvd/Test-Show-The-Complete-First-Season-DVD/7700/');
    const s = (await c.req('GET', `/lookup/search?q=${url}&type=movie`)).json();
    expect(s.errors).toEqual([]);
    expect(s.results).toHaveLength(1);
    expect(s.results[0]).toMatchObject({
      source: 'bluray_com',
      url: 'https://www.blu-ray.com/dvd/Test-Show-The-Complete-First-Season-DVD/7700/',
      work: { type: 'tv', title: 'Test Show', year: 2009 },
      edition: {
        format: 'dvd',
        editionName: 'The Complete First Season',
        releaseDate: '2010-09-21',
        coverUrl: 'https://images.example.com/movies/dvdcovers/7700_front.jpg',
        details: { seasons: [1] },
      },
    });
    // One request: no barcode lookup or search ran.
    expect(calls.filter((x) => x.url.includes('blu-ray.com'))).toHaveLength(1);
  });

  it('says in the error that the failing lookup was signed in', async () => {
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
    const fetch = async (url: string) => {
      if (url.includes('userauth.php')) return json({ session: 'fake-session', userid: '12345' });
      if (url.includes('querygtin.php')) return json({ result: 'querygtin', error: '8' });
      return new Response('{"message":"nf"}', { status: 404 });
    };
    resetBluraySessions();
    c = await makeClient({ fetch });
    await c.req('PATCH', '/settings', { blurayComEnabled: true, blurayComSecret: SECRET, blurayComUsername: 'fake-user', blurayComPassword: 'fake-password' });
    const r = (await c.req('GET', '/barcode/085391163926?type=movie')).json();
    expect(r.errors[0].message).toBe('bluray_com: api error 8 {"result":"querygtin"} [signed in as user 12345, session sent]');
    expect(r.errors[0].message).not.toContain('fake-session');
    resetBluraySessions();
  }, 10_000);

  it('falls through to the UPC chain when the API errors', async () => {
    await start(
      [
        { match: ['querygtin.php'], body: { error: '3', message: 'forbidden' } },
        { match: ['upcitemdb.com'], fixture: 'upcitemdb-movie.json' },
        { match: ['/search/movie'], fixture: 'tmdb-search-movie.json' },
      ],
      { blurayComEnabled: true, blurayComSecret: SECRET, tmdbApiKey: 'fake-key' },
    );
    const r = (await c.req('GET', '/barcode/000000000031?type=movie')).json();
    expect(r.errors).toEqual([{ source: 'bluray_com', message: 'bluray_com: api error 3: forbidden' }]);
    expect(r.matches[0].source).toBe('tmdb');
  });

  it('re-signs with the server timestamp on error 23', async () => {
    let n = 0;
    const fetch = async (url: string, init?: RequestInit) => {
      if (url.includes('querygtin.php')) {
        n++;
        const body = n === 1 ? { error: '23', ts: '1700000500' } : { items: [{ pid: 1, ctid: 1, title: 'Test Movie', url: 'https://www.blu-ray.com/movies/Test-Movie-Blu-ray/1/', year: '1999' }] };
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{"message":"nf"}', { status: 404 });
    };
    c = await makeClient({ fetch });
    await c.req('PATCH', '/settings', { blurayComEnabled: true, blurayComSecret: SECRET });
    const r = (await c.req('GET', '/barcode/085391163926?type=movie')).json();
    expect(n).toBe(2);
    expect(r.matches[0]?.source).toBe('bluray_com');
  });

  it('is skipped for music and games', async () => {
    await start([{ match: ['querygtin.php'], fixture: 'bluray-querygtin.json' }], {
      blurayComEnabled: true,
      blurayComSecret: SECRET,
    });
    await c.req('GET', '/barcode/000000000031?type=game');
    expect(calls.some((x) => x.url.includes('blu-ray.com'))).toBe(false);
  });

  it('files a release with a year range as TV even when the title names no season', () => {
    const r = releaseFromItem({ pid: 6, categoryid: '21', title: 'Test Miniseries', year: '2001-2001' }, '000000000048')!;
    expect(r).toMatchObject({ isTv: true, year: 2001, format: 'dvd' });
    expect(releaseFromItem({ pid: 7, categoryid: '7', title: 'Test Film', year: '2013' }, '000000000055')!.isTv).toBe(false);
  });

  it('keeps multi-film sets with a year range as movies', () => {
    for (const title of [
      'Test Film / Test Film: Returns',
      'Test Wars: The Skywalker Saga',
      'Test Film Trilogy',
      'Test Film Double Feature',
      'Test Film 4-Movie Collection',
      'Test Film: Two Movie Gift Set',
    ]) {
      expect(releaseFromItem({ pid: 8, categoryid: '7', title, year: '1984-2015' }, '000000000062')!.isTv, title).toBe(false);
    }
  });

  it('maps TV flags and multi-year ranges', () => {
    const r = releaseFromItem(
      { pid: 5, ctid: 1, title: 'Test Show', url: 'https://www.blu-ray.com/movies/Test-Show-Blu-ray/5/', year: '2005-2009', tvseries: 1, regions: 2 },
      '000000000031',
    )!;
    expect(r).toMatchObject({ isTv: true, year: 2005, region: 'B', format: 'bluray' });
  });
});
