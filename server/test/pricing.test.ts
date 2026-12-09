import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { refreshDueValues, resetPricingAttempts, settlePricing } from '../src/pricing/index.js';
import { type Call, fakeFetch, type Route } from './fake-fetch.js';
import { type Client, makeClient } from './helpers.js';

let c: Client;
let calls: Call[];
beforeEach(() => resetPricingAttempts());
afterEach(async () => {
  await c?.app.close();
});

const SUGGESTIONS: Route = { match: ['/marketplace/price_suggestions/'], fixture: 'discogs-price-suggestions.json' };
const STATS: Route = { match: ['/marketplace/stats/'], fixture: 'discogs-marketplace-stats.json' };

async function start(routes: Route[], settings: Record<string, unknown> = { discogsToken: 'fake-token' }) {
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

async function album(copy: object = { conditionMedia: 'near_mint' }, externalIds: Record<string, string> = { discogs_release: '900001' }) {
  const w = await ok('POST', '/works', { type: 'music', title: 'Test Album', creators: ['Fake Band'] });
  const e = await ok('POST', '/editions', { workId: w.id, format: 'vinyl_lp', externalIds });
  return ok('POST', '/copies', { editionId: e.id, ...copy });
}

describe('Discogs pricing', () => {
  it('matches a release by barcode when the edition has no Discogs id', async () => {
    const search = {
      match: ['/database/search', 'barcode=000000000024'],
      body: { results: [{ id: 900002, country: 'Germany', format: ['CD'] }, { id: 900001, country: 'US', format: ['CD'] }] },
    };
    await start([search, { match: ['/marketplace/price_suggestions/'], status: 404, body: {} }, { match: ['/marketplace/stats/900001'], fixture: 'discogs-marketplace-stats.json' }]);
    const w = await ok('POST', '/works', { type: 'music', title: 'Test Album', creators: ['Fake Band'] });
    const e = await ok('POST', '/editions', { workId: w.id, format: 'cd', barcode: '000000000024', externalIds: { musicbrainz_release: '00000000-0000-4000-8000-000000000001' } });
    const copy = await ok('POST', '/copies', { editionId: e.id });
    const r = await ok('POST', `/copies/${copy.id}/values/refresh`, undefined, 200);
    // The home-country pressing (US) is priced, not the first result.
    expect(r.results).toEqual([{ source: 'discogs', status: 'recorded', message: 'lowest listing (release matched by barcode)' }]);
    expect(r.current).toMatchObject({ source: 'discogs', valueCents: 2499 });
  });

  it("records the price suggestion for the copy's grade", async () => {
    await start([SUGGESTIONS, STATS]);
    const copy = await album({ conditionMedia: 'very_good_plus' });
    const r = await ok('POST', `/copies/${copy.id}/values/refresh`, undefined, 200);
    expect(r.results).toEqual([{ source: 'discogs', status: 'recorded', message: 'price suggestion' }]);
    expect(r.current).toMatchObject({ source: 'discogs', valueCents: 2873, currency: 'USD', conditionBasis: 'very_good_plus', copyId: copy.id });
    const call = calls.find((x) => x.url.includes('price_suggestions/900001'))!;
    expect(call.headers.Authorization).toBe('Discogs token=fake-token');
    expect(calls.some((x) => x.url.includes('/marketplace/stats/'))).toBe(false);
    expect((await ok('GET', `/copies/${copy.id}`, undefined, 200)).currentValue.valueCents).toBe(2873);
  });

  it('values sealed copies as mint and ungraded copies as near mint', async () => {
    await start([SUGGESTIONS]);
    const sealed = await album({ completeness: 'sealed', conditionMedia: 'good' });
    const ungraded = await album({});
    expect((await ok('POST', `/copies/${sealed.id}/values/refresh`, undefined, 200)).current).toMatchObject({ valueCents: 4250, conditionBasis: 'mint' });
    expect((await ok('POST', `/copies/${ungraded.id}/values/refresh`, undefined, 200)).current).toMatchObject({ valueCents: 3804, conditionBasis: 'near_mint' });
  });

  it('falls back to the lowest listing when suggestions are unavailable', async () => {
    await start([{ match: ['/marketplace/price_suggestions/'], status: 403, body: { message: 'You must fill out your seller settings' } }, STATS]);
    const copy = await album();
    const r = await ok('POST', `/copies/${copy.id}/values/refresh`, undefined, 200);
    expect(r.results[0]).toMatchObject({ status: 'recorded', message: 'lowest listing' });
    expect(r.current).toMatchObject({ source: 'discogs', valueCents: 2499, conditionBasis: null });
    expect(calls.find((x) => x.url.includes('/marketplace/stats/'))!.url).toContain('curr_abbr=USD');
  });

  it('records nothing when Discogs has no price', async () => {
    await start([
      { match: ['/marketplace/price_suggestions/'], body: {} },
      { match: ['/marketplace/stats/'], body: { lowest_price: null, num_for_sale: 0 } },
    ]);
    const copy = await album();
    const r = await ok('POST', `/copies/${copy.id}/values/refresh`, undefined, 200);
    expect(r.results).toEqual([{ source: 'discogs', status: 'no_data' }]);
    expect(r.current).toBeNull();
  });

  it('reports errors without failing the request', async () => {
    await start([{ match: ['/marketplace/'], status: 500, body: {} }]);
    const copy = await album();
    const r = await ok('POST', `/copies/${copy.id}/values/refresh`, undefined, 200);
    expect(r.results[0]).toMatchObject({ source: 'discogs', status: 'error' });
  });

  it('skips copies with no Discogs release, and everything without a token', async () => {
    await start([SUGGESTIONS]);
    const noId = await album({}, {});
    expect((await ok('POST', `/copies/${noId.id}/values/refresh`, undefined, 200)).results).toEqual([]);
    await c.app.close();

    await start([SUGGESTIONS], {});
    const copy = await album();
    expect((await ok('POST', `/copies/${copy.id}/values/refresh`, undefined, 200)).results).toEqual([]);
    expect(calls).toHaveLength(0);
    expect((await c.req('POST', '/copies/9999/values/refresh')).statusCode).toBe(404);
  });

  it('automatic values cannot be deleted like manual ones', async () => {
    await start([SUGGESTIONS]);
    const copy = await album();
    const r = await ok('POST', `/copies/${copy.id}/values/refresh`, undefined, 200);
    expect((await c.req('DELETE', `/values/${r.current.id}`)).statusCode).toBe(409);
  });
});

describe('scheduled refresh', () => {
  it('prices due copies once per interval', async () => {
    await start([SUGGESTIONS]);
    const a = await album();
    const b = await album({ conditionMedia: 'good' });
    await album({}, {}); // no Discogs id: never priced

    const first = await refreshDueValues(c.app.db, c.app.http);
    expect(first).toEqual({ checked: 2, recorded: 2, errors: 0 });
    expect((await ok('GET', `/copies/${a.id}`, undefined, 200)).currentValue.valueCents).toBe(3804);
    expect((await ok('GET', `/copies/${b.id}`, undefined, 200)).currentValue.valueCents).toBe(639);

    const before = calls.length;
    expect(await refreshDueValues(c.app.db, c.app.http)).toEqual({ checked: 0, recorded: 0, errors: 0 });
    expect(calls.length).toBe(before);

    // Eight days later both are due again (default interval: 7 days).
    const later = await refreshDueValues(c.app.db, c.app.http, 30, Date.now() + 8 * 86_400_000);
    expect(later.checked).toBe(2);
  });

  it('does not retry an unpriceable copy every run', async () => {
    await start([{ match: ['/marketplace/'], body: {} }]);
    await album();
    expect((await refreshDueValues(c.app.db, c.app.http)).checked).toBe(1);
    expect((await refreshDueValues(c.app.db, c.app.http)).checked).toBe(0);
  });

  it('does nothing when no pricing source is enabled', async () => {
    await start([SUGGESTIONS], {});
    await album();
    expect(await refreshDueValues(c.app.db, c.app.http)).toEqual({ checked: 0, recorded: 0, errors: 0 });
    expect(calls).toHaveLength(0);
  });
});

describe('valuing new copies', () => {
  it('values a copy added through the catalog in the background', async () => {
    await start([SUGGESTIONS]);
    const res = await c.req('POST', '/catalog/add', {
      work: { type: 'music', title: 'Test Album', creators: ['Fake Band'] },
      edition: { format: 'cd', externalIds: { discogs_release: '900001' } },
      copy: { conditionMedia: 'near_mint' },
    });
    expect(res.statusCode, res.body).toBe(201);
    await settlePricing();
    const copy = (await c.req('GET', `/copies/${res.json().copy.id}`)).json();
    expect(copy.currentValue).toMatchObject({ source: 'discogs', valueCents: 3804 });
  });

  it('makes no requests when no source applies', async () => {
    await start([SUGGESTIONS], {});
    await c.req('POST', '/catalog/add', { work: { type: 'music', title: 'Test Album' }, edition: { format: 'cd' }, copy: {} });
    await settlePricing();
    expect(calls).toHaveLength(0);
  });
});
