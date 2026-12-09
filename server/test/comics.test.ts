import { afterEach, describe, expect, it } from 'vitest';
import { classify, looksLikeComic } from '../src/barcode/codes.js';
import { addonEditionName, addonParts } from '../src/providers/metron.js';
import { type Call, fakeFetch, type Route } from './fake-fetch.js';
import { type Client, makeClient } from './helpers.js';

let c: Client;
let calls: Call[];
afterEach(async () => {
  await c?.app.close();
});

const UPC = '761941000008'; // fake, valid check digit, DC prefix
const FULL = `${UPC}00711`;
const ONE: Route = { match: ['metron.cloud/api/issue/?', `upc=${FULL}`], fixture: 'metron-issue-list-one.json' };
const DETAIL: Route = { match: ['metron.cloud/api/issue/900007/'], fixture: 'metron-issue-900007.json' };
const SERIES_7: Route = { match: ['metron.cloud/api/issue/?', `upc_starts_with=${UPC}`, 'number=7'], fixture: 'metron-issue-list-one.json' };
const SERIES: Route = { match: ['metron.cloud/api/issue/?', `upc_starts_with=${UPC}`], fixture: 'metron-issue-list-series.json' };

async function start(routes: Route[], settings: Record<string, unknown> = { metronToken: 'fake-token' }) {
  const fake = fakeFetch(routes);
  calls = fake.calls;
  c = await makeClient({ fetch: fake.fetch });
  if (Object.keys(settings).length) expect((await c.req('PATCH', '/settings', settings)).statusCode).toBe(200);
}
async function scan(code: string, query = '') {
  const res = await c.req('GET', `/barcode/${code}${query}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

describe('comic barcodes', () => {
  it('classifies a UPC with its 5-digit add-on', () => {
    const info = classify(FULL);
    expect(info).toMatchObject({ kind: 'upca', addon: '00711', valid: true });
    expect(looksLikeComic(info)).toBe(true);
    expect(looksLikeComic(classify(UPC))).toBe(true); // DC prefix
    expect(looksLikeComic(classify('000000000017'))).toBe(false);
    expect(addonParts('00711')).toEqual({ issue: '7', cover: 1, printing: 1 });
    expect(addonEditionName('00711')).toBeNull();
    expect(addonEditionName('01223')).toBe('Cover B, 3rd printing');
  });

  it('finds the exact issue from the full code, with details', async () => {
    await start([ONE, DETAIL]);
    const r = await scan(FULL);
    expect(r).toMatchObject({ status: 'confident', addon: '00711', issueNeeded: false });
    expect(r.matches).toHaveLength(1);
    expect(r.matches[0]).toMatchObject({
      source: 'metron',
      confidence: 0.95,
      candidate: {
        work: { type: 'comic', title: 'Fake Hero (2005) #7', year: 2007, creators: ['Fake Writer', 'Fake Penciller'], externalIds: { metron_issue: '900007' } },
        edition: {
          format: 'single_issue',
          barcode: FULL,
          publisher: 'Fake Comics',
          releaseDate: '2007-08-15',
          details: { series: 'Fake Hero', issueNumber: '7', volume: '1', pageCount: 32 },
        },
      },
    });
    const list = calls.find((x) => x.url.includes(`upc=${FULL}`))!;
    expect(list.headers.Authorization).toBe('Bearer fake-token');
  });

  it('uses the variant cover when the full code is a variant', async () => {
    const variant = `${UPC}00721`;
    await start([{ match: ['metron.cloud/api/issue/?', `upc=${variant}`], fixture: 'metron-issue-list-one.json' }, DETAIL]);
    const r = await scan(variant);
    expect(r.matches[0].candidate.edition).toMatchObject({
      editionName: 'Variant Cover',
      coverUrl: 'https://static.metron.cloud/media/variants/fake/900007b.jpg',
    });
  });

  it('falls back to the series and the add-on issue number when the full code is unknown', async () => {
    await start([{ match: ['metron.cloud/api/issue/?', `upc=${FULL}`], body: { count: 0, results: [] } }, SERIES_7, DETAIL]);
    const r = await scan(FULL);
    expect(r.status).toBe('confident');
    expect(r.matches[0]).toMatchObject({ confidence: 0.88, candidate: { work: { title: 'Fake Hero (2005) #7' } } });
    expect(r.matches[0].candidate.edition.barcode).toBeNull();
  });

  it('lists the series for a 12-digit scan and asks for the issue number', async () => {
    await start([SERIES_7, SERIES, DETAIL]);
    const r = await scan(UPC);
    expect(r).toMatchObject({ status: 'ambiguous', issueNeeded: true, addon: null });
    expect(r.matches.map((m: { candidate: { work: { title: string } } }) => m.candidate.work.title)).toEqual([
      'Fake Hero (2005) #1',
      'Fake Hero (2005) #2',
      'Fake Hero (2005) #10',
    ]);
    expect(calls.some((x) => x.url.includes('/issue/9000'))).toBe(false); // no detail requests for a list

    const picked = await scan(UPC, '?issue=7');
    expect(picked).toMatchObject({ status: 'confident', issueNeeded: false });
    expect(picked.matches[0].candidate.work.title).toBe('Fake Hero (2005) #7');
  });

  it('does not trust a saved series barcode for a different issue', async () => {
    await start([SERIES]);
    const w = (await c.req('POST', '/works', { type: 'comic', title: 'Fake Hero #1' })).json();
    const e = (await c.req('POST', '/editions', { workId: w.id, format: 'single_issue', barcode: UPC })).json();
    const r = await scan(UPC);
    expect(r.status).toBe('ambiguous');
    expect(r.matches.find((m: { editionId: number | null }) => m.editionId === e.id).confidence).toBe(0.6);
    expect(r.issueNeeded).toBe(true);
  });

  it('does not ask for an issue when the product name shows a trade paperback', async () => {
    await start([
      { match: ['metron.cloud/api/issue/?', `upc_starts_with=${UPC}`], body: { count: 0, results: [] } },
      { match: ['upcitemdb.com'], body: { code: 'OK', total: 1, items: [{ upc: UPC, title: 'Fake Hero The Long Night Sc 20% Off Writer Artist 1st Printing' }] } },
    ]);
    const r = await scan(UPC);
    expect(r).toMatchObject({ issueNeeded: false, parsedTitle: { type: 'comic', format: 'trade_paperback' } });
    expect(r.matches[0].candidate).toMatchObject({
      work: { type: 'comic', title: 'Fake Hero The Long Night Writer Artist' },
      edition: { format: 'trade_paperback', editionName: '1st Printing', barcode: UPC },
    });
  });

  it('finds a trade paperback by title when the product name mixes in creators and stray words', async () => {
    await start([
      { match: ['metron.cloud/api/issue/?'], body: { count: 0, results: [] } },
      { match: ['upcitemdb.com'], body: { code: 'OK', total: 1, items: [{ upc: UPC, title: 'Fake Hero Shop The Long Night Sc Ann Writer 1st Printing' }] } },
      {
        match: ['openlibrary.org/search.json', 'q=Fake+Hero+The+Long+Night+Ann+Writer&'],
        body: {
          docs: [
            { key: '/works/OL900001W', title: 'The Long Night', author_name: ['Ann Writer', 'Bo Artist'], first_publish_year: 1999, cover_i: 900001 },
            { key: '/works/OL900002W', title: 'Fake Hero', author_name: ['Other Person'], first_publish_year: 1996 },
          ],
        },
      },
      { match: ['openlibrary.org/search.json'], body: { docs: [] } },
    ]);
    const r = await scan(UPC);
    expect(r.issueNeeded).toBe(false);
    expect(r.matches).toHaveLength(1);
    expect(r.matches[0]).toMatchObject({
      source: 'openlibrary',
      candidate: {
        work: { type: 'comic', title: 'The Long Night', creators: ['Ann Writer', 'Bo Artist'], year: 1999 },
        edition: { format: 'trade_paperback', barcode: UPC, editionName: '1st Printing', coverUrl: expect.stringContaining('900001') },
      },
    });
    expect(r.matches[0].confidence).toBeLessThan(0.85);
    // Full name, then without "Fake", "Hero", "Shop": stops at the first query that fits.
    expect(calls.filter((x) => x.url.includes('openlibrary.org/search.json'))).toHaveLength(4);
  });

  it('trusts a saved barcode for a collected edition', async () => {
    await start([SERIES]);
    const w = (await c.req('POST', '/works', { type: 'comic', title: 'Fake Hero Vol. 1' })).json();
    const e = (await c.req('POST', '/editions', { workId: w.id, format: 'trade_paperback', barcode: UPC })).json();
    const r = await scan(UPC);
    expect(r).toMatchObject({ status: 'confident', issueNeeded: false });
    expect(r.matches[0]).toMatchObject({ editionId: e.id, source: 'local' });
    expect(calls.some((x) => x.url.includes('metron'))).toBe(false);
  });

  it('is skipped without a Metron token', async () => {
    await start([], {});
    const r = await scan(FULL).catch(() => null);
    expect(calls.some((x) => x.url.includes('metron'))).toBe(false);
    expect(r?.matches ?? []).toEqual([]);
  });
});
