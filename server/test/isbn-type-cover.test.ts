import { afterEach, describe, expect, it } from 'vitest';
import { guessBookType } from '../src/providers/books-common.js';
import { type Call, fakeFetch, type Route } from './fake-fetch.js';
import { type Client, makeClient } from './helpers.js';

let c: Client;
let calls: Call[];
afterEach(async () => {
  await c?.app.close();
});

const ISBN = '9780000000057';
const olBody = (details: object) => ({ [`ISBN:${ISBN}`]: { details: { key: '/books/OL900001M', works: [{ key: '/works/OL900001W' }], ...details } } });
const gbBody = (info: object) => ({
  totalItems: 1,
  items: [{ id: 'fakeGB1', volumeInfo: { industryIdentifiers: [{ type: 'ISBN_13', identifier: ISBN }], ...info } }],
});

async function scan(routes: Route[], query = '') {
  const fake = fakeFetch(routes);
  calls = fake.calls;
  c = await makeClient({ fetch: fake.fetch });
  const res = await c.req('GET', `/barcode/${ISBN}${query}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

describe('ISBN scans of comics and manga', () => {
  it('files a DC collection as a comic and takes the cover from Google Books', async () => {
    const r = await scan([
      { match: ['openlibrary.org/api/books'], body: olBody({ title: 'Test Comic', subtitle: 'Compact Edition', publishers: ['DC Comics'], physical_format: 'Paperback' }) },
      {
        match: ['googleapis.com/books'],
        body: gbBody({ title: 'Test Comic', publisher: 'DC Comics', categories: ['Comics & Graphic Novels'], imageLinks: { thumbnail: 'http://books.google.com/fake-cover.jpg' } }),
      },
    ]);
    expect(r.status).toBe('confident');
    expect(r.matches[0]).toMatchObject({
      source: 'openlibrary',
      candidate: {
        work: { type: 'comic', title: 'Test Comic: Compact Edition', coverUrl: 'https://books.google.com/fake-cover.jpg' },
        edition: { format: 'trade_paperback', publisher: 'DC Comics', coverUrl: 'https://books.google.com/fake-cover.jpg', details: { isbn13: ISBN } },
      },
    });
  });

  it('takes the comic type from Google Books when Open Library has no hint of it', async () => {
    const r = await scan([
      { match: ['openlibrary.org/api/books'], body: olBody({ title: 'Test Comic', publishers: ['Unknown Press'] }) },
      { match: ['googleapis.com/books'], body: gbBody({ title: 'Test Comic', categories: ['Comics & Graphic Novels / Superheroes'], imageLinks: { thumbnail: 'https://books.google.com/c.jpg' } }) },
    ]);
    expect(r.matches[0].candidate.work.type).toBe('comic');
    expect(r.matches[0].candidate.edition.details).not.toHaveProperty('isbn10');
  });

  it('does not ask Google Books when Open Library already has a cover', async () => {
    const r = await scan([{ match: ['openlibrary.org/api/books'], body: olBody({ title: 'Test Manga 1', publishers: ['VIZ Media, LLC'], covers: [123] }) }]);
    expect(r.matches[0].candidate.work).toMatchObject({ type: 'manga', coverUrl: 'https://covers.openlibrary.org/b/id/123-L.jpg' });
    expect(calls.some((x) => x.url.includes('googleapis'))).toBe(false);
  });

  it('keeps the type chosen on the scan screen', async () => {
    const r = await scan([{ match: ['openlibrary.org/api/books'], body: olBody({ title: 'Test Comic', publishers: ['DC Comics'], covers: [5] }) }], '?type=book');
    expect(r.matches[0].candidate.work.type).toBe('book');
  });

  it('plain books stay books', async () => {
    const r = await scan([{ match: ['openlibrary.org/api/books'], body: olBody({ title: 'Test Novel', publishers: ['Fake House'], covers: [9] }) }]);
    expect(r.matches[0].candidate.work.type).toBe('book');
  });
});

describe('guessBookType', () => {
  it.each([
    [{ publishers: ['DC Comics'] }, 'comic'],
    [{ publishers: ['Marvel Worldwide, Inc.'] }, 'comic'],
    [{ publishers: ['Image Comics'] }, 'comic'],
    [{ publishers: ['Kodansha Comics'] }, 'manga'],
    [{ publishers: ['Yen Press'] }, 'manga'],
    [{ subjects: ['Graphic novels', 'Fiction'] }, 'comic'],
    [{ subjects: ['Comics & Graphic Novels / Manga / Shonen'] }, 'manga'],
    [{ publishers: ['Penguin Books'], subjects: ['Fiction'] }, 'book'],
    [{}, 'book'],
  ] as const)('%j -> %s', (info, expected) => {
    expect(guessBookType(undefined, info as never)).toBe(expected);
  });
});

describe('changing a printed work between book, comic and manga', () => {
  async function ok(method: string, url: string, body?: unknown, status = 200) {
    const res = await c.req(method, url, body);
    expect(res.statusCode, res.body).toBe(status);
    return res.json();
  }

  it('converts every edition and keeps shared details', async () => {
    c = await makeClient();
    const w = await ok('POST', '/works', { type: 'book', title: 'Test Comic' }, 201);
    const pb = await ok('POST', '/editions', { workId: w.id, format: 'paperback', details: { isbn13: ISBN, isbn10: '0000000051', pageCount: 200, language: 'en' } }, 201);
    const hc = await ok('POST', '/editions', { workId: w.id, format: 'hardcover' }, 201);

    expect((await ok('PATCH', `/works/${w.id}`, { type: 'comic' })).type).toBe('comic');
    // Book, comic and manga share their ISBN and language fields, so nothing is lost.
    expect(await ok('GET', `/editions/${pb.id}`)).toMatchObject({
      format: 'trade_paperback',
      details: { isbn13: ISBN, isbn10: '0000000051', pageCount: 200, language: 'en' },
    });
    expect((await ok('GET', `/editions/${hc.id}`)).format).toBe('hardcover');

    await ok('PATCH', `/works/${w.id}`, { type: 'manga' });
    expect((await ok('GET', `/editions/${hc.id}`)).format).toBe('tankobon');
    // The edited format is then valid for the new type.
    expect((await ok('PATCH', `/editions/${pb.id}`, { format: 'omnibus' })).format).toBe('omnibus');
  });

  it('still refuses other type changes while editions exist', async () => {
    c = await makeClient();
    const w = await ok('POST', '/works', { type: 'book', title: 'Test Book' }, 201);
    await ok('POST', '/editions', { workId: w.id, format: 'paperback' }, 201);
    expect((await c.req('PATCH', `/works/${w.id}`, { type: 'movie' })).statusCode).toBe(409);
    const bare = await ok('POST', '/works', { type: 'book', title: 'No Editions' }, 201);
    expect((await ok('PATCH', `/works/${bare.id}`, { type: 'movie' })).type).toBe('movie');
  });
});

describe('finding a missing cover', () => {
  async function saved(routes: Route[]) {
    const fake = fakeFetch(routes);
    calls = fake.calls;
    c = await makeClient({ fetch: fake.fetch });
    const w = (await c.req('POST', '/works', { type: 'comic', title: 'Test Comic' })).json();
    const e = (await c.req('POST', '/editions', { workId: w.id, format: 'trade_paperback', barcode: ISBN })).json();
    return { w, e };
  }

  it('looks the barcode up remotely and stores the cover on the edition and work', async () => {
    const { w, e } = await saved([
      { match: ['openlibrary.org/api/books'], body: olBody({ title: 'Test Comic' }) },
      { match: ['googleapis.com/books'], body: gbBody({ title: 'Test Comic', imageLinks: { thumbnail: 'http://books.google.com/fake-cover.jpg' } }) },
    ]);
    const res = await c.req('POST', `/editions/${e.id}/cover/find`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ found: true, edition: { coverUrl: 'https://books.google.com/fake-cover.jpg' } });
    expect((await c.req('GET', `/works/${w.id}`)).json().coverUrl).toBe('https://books.google.com/fake-cover.jpg');
    expect(calls.some((x) => x.url.includes('googleapis.com/books'))).toBe(true);
  });

  it('reports when no source has a cover, and needs a barcode', async () => {
    const { w, e } = await saved([{ match: ['openlibrary.org/api/books'], body: olBody({ title: 'Test Comic' }) }]);
    expect((await c.req('POST', `/editions/${e.id}/cover/find`)).json()).toMatchObject({ found: false, edition: { coverUrl: null } });
    const bare = (await c.req('POST', '/editions', { workId: w.id, format: 'trade_paperback' })).json();
    expect((await c.req('POST', `/editions/${bare.id}/cover/find`)).statusCode).toBe(400);
    expect((await c.req('POST', '/editions/9999/cover/find')).statusCode).toBe(404);
  });
});

describe('splitting volumes filed under one title', () => {
  const V = { '1': '9780000000019', '2': '9780000000026', '3': '9780000000033' } as const;
  const ol = (vol: string, isbn: string): Route => ({
    match: ['openlibrary.org/api/books', isbn],
    body: {
      [`ISBN:${isbn}`]: {
        details: { key: `/books/OL90000${vol}M`, works: [{ key: '/works/OL900001W' }], title: 'Test Manga', subtitle: `Vol. ${vol}`, covers: [] },
      },
    },
  });

  it('moves each volume to its own title and keeps the one the title names', async () => {
    const fake = fakeFetch(Object.entries(V).map(([v, isbn]) => ol(v, isbn)));
    calls = fake.calls;
    c = await makeClient({ fetch: fake.fetch });
    const w = (await c.req('POST', '/works', { type: 'manga', title: 'Test Manga: Vol. 2', externalIds: { openlibrary_work: 'OL900001W' } })).json();
    const ed: Record<string, { id: number }> = {};
    for (const [v, isbn] of Object.entries(V)) {
      ed[v] = (await c.req('POST', '/editions', { workId: w.id, format: 'tankobon', barcode: isbn })).json();
      await c.req('POST', '/copies', { editionId: ed[v]!.id });
    }

    const res = await c.req('POST', `/works/${w.id}/split-volumes`);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.work.title).toBe('Test Manga: Vol. 2');
    expect(body.moved.map((m: { title: string }) => m.title).sort()).toEqual(['Test Manga: Vol. 1', 'Test Manga: Vol. 3']);

    const titleOf = async (editionId: number) =>
      (await c.req('GET', `/copies?editionId=${editionId}`)).json().items[0].work.title;
    expect(await titleOf(ed['1']!.id)).toBe('Test Manga: Vol. 1');
    expect(await titleOf(ed['2']!.id)).toBe('Test Manga: Vol. 2');
    expect(await titleOf(ed['3']!.id)).toBe('Test Manga: Vol. 3');

    // Running it again changes nothing.
    expect((await c.req('POST', `/works/${w.id}/split-volumes`)).json().moved).toEqual([]);
  });

  it('renames a title no edition matches, and refuses other types', async () => {
    const fake = fakeFetch([ol('1', V['1']), ol('3', V['3'])]);
    calls = fake.calls;
    c = await makeClient({ fetch: fake.fetch });
    const w = (await c.req('POST', '/works', { type: 'manga', title: 'Test Manga, Vol. 2' })).json();
    for (const isbn of [V['1'], V['3']]) await c.req('POST', '/editions', { workId: w.id, format: 'tankobon', barcode: isbn });
    const body = (await c.req('POST', `/works/${w.id}/split-volumes`)).json();
    expect(body.work.title).toBe('Test Manga: Vol. 1');
    expect(body.moved).toHaveLength(1);
    expect(body.moved[0].title).toBe('Test Manga: Vol. 3');

    const movie = (await c.req('POST', '/works', { type: 'movie', title: 'Test Movie' })).json();
    expect((await c.req('POST', `/works/${movie.id}/split-volumes`)).statusCode).toBe(400);
  });
});

describe('ISBN source order with a Google Books key', () => {
  async function scanWithKey(routes: Route[]) {
    const fake = fakeFetch(routes);
    calls = fake.calls;
    c = await makeClient({ fetch: fake.fetch });
    expect((await c.req('PATCH', '/settings', { googleBooksApiKey: 'fake-key' })).statusCode).toBe(200);
    const res = await c.req('GET', `/barcode/${ISBN}`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  }

  it('asks Google Books first and skips Open Library when Google has a cover', async () => {
    const r = await scanWithKey([
      { match: ['googleapis.com/books'], body: gbBody({ title: 'Test Manga', subtitle: 'Vol. 1', publisher: 'VIZ Media', imageLinks: { thumbnail: 'https://books.google.com/v1.jpg' } }) },
      { match: ['openlibrary.org/api/books'], body: olBody({ title: 'Test Manga', subtitle: 'Vol. 1', covers: [7] }) },
    ]);
    expect(r.matches[0].source).toBe('googlebooks');
    expect(r.matches[0].candidate.work.coverUrl).toBe('https://books.google.com/v1.jpg');
    expect(calls.find((x) => x.url.includes('googleapis'))!.url).toContain('key=fake-key');
    expect(calls.some((x) => x.url.includes('openlibrary'))).toBe(false);
  });

  it('files manga as manga when Google Books only says "Comics & Graphic Novels"', async () => {
    // Google's answer lacks the publisher; Open Library's carries it and a manga tag.
    const r = await scanWithKey([
      {
        match: ['googleapis.com/books'],
        body: gbBody({ title: 'Test Saga 13', categories: ['Comics & Graphic Novels'], imageLinks: { thumbnail: 'https://books.google.com/s13.jpg' } }),
      },
      { match: ['openlibrary.org/api/books'], body: olBody({ title: 'Test Saga 13', publishers: ['Kodansha USA Publishing'], subjects: ['form:manga'] }) },
    ]);
    expect(r.matches[0].source).toBe('googlebooks');
    expect(r.matches[0].candidate.work).toMatchObject({ type: 'manga', coverUrl: 'https://books.google.com/s13.jpg' });
    expect(r.matches[0].candidate.edition.format).toBe('tankobon');
  });

  it('falls back to Open Library when Google Books has nothing', async () => {
    const r = await scanWithKey([
      { match: ['googleapis.com/books'], body: { totalItems: 0 } },
      { match: ['openlibrary.org/api/books'], body: olBody({ title: 'Test Novel', covers: [9] }) },
    ]);
    expect(r.matches[0].source).toBe('openlibrary');
  });

  it('borrows the Open Library cover when Google Books has none', async () => {
    const r = await scanWithKey([
      { match: ['googleapis.com/books'], body: gbBody({ title: 'Test Novel' }) },
      { match: ['openlibrary.org/api/books'], body: olBody({ title: 'Test Novel', covers: [9] }) },
    ]);
    expect(r.matches[0].source).toBe('googlebooks');
    expect(r.matches[0].candidate.work.coverUrl).toBe('https://covers.openlibrary.org/b/id/9-L.jpg');
  });
});
