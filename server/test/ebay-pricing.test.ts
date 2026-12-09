import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetEbayTokens, titleQuery, medianPrice } from '../src/pricing/ebay.js';
import { refreshDueValues, resetPricingAttempts } from '../src/pricing/index.js';
import { type Call, fakeFetch, type Route } from './fake-fetch.js';
import { type Client, makeClient } from './helpers.js';

let c: Client;
let calls: Call[];
beforeEach(() => {
  resetPricingAttempts();
  resetEbayTokens();
});
afterEach(async () => {
  await c?.app.close();
});

const KEYS = { ebayClientId: 'fake-client-id', ebayClientSecret: 'fake-client-secret' };
const TOKEN: Route = { match: ['/identity/v1/oauth2/token'], fixture: 'ebay-token.json' };
const GTIN: Route = { match: ['/item_summary/search', 'gtin='], fixture: 'ebay-search-gtin.json' };
const TITLE: Route = { match: ['/item_summary/search', 'q='], fixture: 'ebay-search-title.json' };
const EMPTY_GTIN: Route = { match: ['/item_summary/search', 'gtin='], body: { total: 0 } };

async function start(routes: Route[], settings: Record<string, unknown> = KEYS) {
  const fake = fakeFetch(routes);
  calls = fake.calls;
  c = await makeClient({ fetch: fake.fetch });
  if (Object.keys(settings).length) expect((await c.req('PATCH', '/settings', settings)).statusCode).toBe(200);
}

async function ok(method: string, url: string, body?: unknown, status = 201) {
  const res = await c.req(method, url, body);
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}

async function movie(edition: object = { format: '4k_uhd', barcode: '000000000017' }, copy: object = { conditionMedia: 'near_mint' }) {
  const w = await ok('POST', '/works', { type: 'movie', title: 'Fake Movie', year: 2001 });
  const e = await ok('POST', '/editions', { workId: w.id, ...edition });
  return ok('POST', '/copies', { editionId: e.id, ...copy });
}

const searches = () => calls.filter((x) => x.url.includes('/item_summary/search')).map((x) => new URL(x.url).searchParams);

describe('eBay pricing', () => {
  it('prices by barcode: median of used fixed-price listings', async () => {
    await start([TOKEN, GTIN, TITLE]);
    const copy = await movie();
    const r = await ok('POST', `/copies/${copy.id}/values/refresh`, undefined, 200);
    expect(r.results).toEqual([{ source: 'ebay', status: 'recorded', message: 'median of 3 used listings (barcode)' }]);
    expect(r.current).toMatchObject({ source: 'ebay', valueCents: 2499, currency: 'USD', conditionBasis: null });

    const token = calls.find((x) => x.url.includes('oauth2/token'))!;
    expect(token.method).toBe('POST');
    expect(token.headers.Authorization).toBe(`Basic ${Buffer.from('fake-client-id:fake-client-secret').toString('base64')}`);
    expect(token.body).toContain('grant_type=client_credentials');
    const search = calls.find((x) => x.url.includes('/item_summary/search'))!;
    expect(search.headers.Authorization).toBe('Bearer fake-ebay-app-token');
    expect(search.headers['X-EBAY-C-MARKETPLACE-ID']).toBe('EBAY_US');
    const [p] = searches();
    expect(p!.get('gtin')).toBe('000000000017');
    expect(p!.get('filter')).toBe('buyingOptions:{FIXED_PRICE},conditions:{USED}');
    expect(searches()).toHaveLength(1);
  });

  it('values sealed copies from new listings, as mint', async () => {
    await start([TOKEN, GTIN]);
    const copy = await movie(undefined, { completeness: 'sealed' });
    const r = await ok('POST', `/copies/${copy.id}/values/refresh`, undefined, 200);
    expect(r.current).toMatchObject({ valueCents: 2499, conditionBasis: 'mint' });
    expect(r.results[0].message).toBe('median of 3 new listings (barcode)');
    expect(searches()[0]!.get('filter')).toContain('conditions:{NEW}');
  });

  it('falls back to a title search, keeping only listings that match the title', async () => {
    await start([TOKEN, EMPTY_GTIN, TITLE]);
    const copy = await movie({ format: 'bluray', barcode: '000000000017' });
    const r = await ok('POST', `/copies/${copy.id}/values/refresh`, undefined, 200);
    // 8, 10, 12, 15 match; the lot and the other film are dropped.
    expect(r.current).toMatchObject({ source: 'ebay', valueCents: 1100 });
    expect(r.results[0].message).toBe('median of 4 used listings (title search)');
    const [, q] = searches();
    expect(q!.get('q')).toBe('Fake Movie Blu-ray');
    expect(q!.get('category_ids')).toBe('11232');
  });

  it('records nothing when too few listings match', async () => {
    await start([TOKEN, EMPTY_GTIN, { match: ['/item_summary/search', 'q='], body: { total: 1, itemSummaries: [{ title: 'Fake Movie', price: { value: '5.00', currency: 'USD' } }] } }]);
    const copy = await movie();
    const r = await ok('POST', `/copies/${copy.id}/values/refresh`, undefined, 200);
    expect(r.results).toEqual([{ source: 'ebay', status: 'no_data' }]);
    expect(r.current).toBeNull();
  });

  it('reports bad credentials as an error', async () => {
    await start([{ match: ['/identity/v1/oauth2/token'], status: 401, body: { error: 'invalid_client' } }]);
    const copy = await movie();
    const r = await ok('POST', `/copies/${copy.id}/values/refresh`, undefined, 200);
    expect(r.results[0]).toMatchObject({ source: 'ebay', status: 'error' });
  });

  it('leaves music with a Discogs release to Discogs, and is off without keys', async () => {
    await start([TOKEN, GTIN]);
    const w = await ok('POST', '/works', { type: 'music', title: 'Fake Album' });
    const e = await ok('POST', '/editions', { workId: w.id, format: 'cd', externalIds: { discogs_release: '1' } });
    const cp = await ok('POST', '/copies', { editionId: e.id });
    expect((await ok('POST', `/copies/${cp.id}/values/refresh`, undefined, 200)).results).toEqual([]);
    await c.app.close();

    await start([TOKEN, GTIN], {});
    const copy = await movie();
    expect((await ok('POST', `/copies/${copy.id}/values/refresh`, undefined, 200)).results).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('reuses the access token and is part of the scheduled refresh', async () => {
    await start([TOKEN, GTIN]);
    await movie();
    await movie({ format: 'dvd', barcode: '000000000024' });
    expect(await refreshDueValues(c.app.db, c.app.http)).toEqual({ checked: 2, recorded: 2, errors: 0 });
    expect(calls.filter((x) => x.url.includes('oauth2/token'))).toHaveLength(1);
  });
});

describe('eBay helpers', () => {
  const base = { type: 'movie' as const, title: 'Fake Movie', year: null, format: 'bluray', editionName: null, barcode: null, details: {}, externalIds: {}, condition: 'near_mint' as const, currency: 'USD' };
  it('builds search text from title, format, edition and platform', () => {
    expect(titleQuery(base)).toBe('Fake Movie Blu-ray');
    expect(titleQuery({ ...base, format: '4k_uhd', editionName: 'Steelbook' })).toBe('Fake Movie 4K Steelbook');
    expect(titleQuery({ ...base, type: 'game', format: 'disc', details: { platform: 'PlayStation 2' } })).toBe('Fake Movie PlayStation 2');
  });
  it('takes the median in the most common currency', () => {
    const p = (value: string, currency = 'USD') => ({ price: { value, currency } });
    expect(medianPrice([p('1'), p('3'), p('2'), p('100', 'GBP')])).toEqual({ valueCents: 200, currency: 'USD', count: 3 });
    expect(medianPrice([p('1'), p('4')])).toEqual({ valueCents: 250, currency: 'USD', count: 2 });
    expect(medianPrice([{ price: { value: 'x', currency: 'USD' } }, {}])).toBeNull();
  });
});
