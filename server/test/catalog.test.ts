import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { barcodeMatches, editions, wishlistItems, works } from '../src/db/schema.js';
import { type Client, makeClient } from './helpers.js';

let c: Client;
beforeEach(async () => {
  c = await makeClient();
});
afterEach(async () => {
  await c.app.close();
});

async function createWork(body: object) {
  const res = await c.req('POST', '/works', body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}
async function createEdition(body: object) {
  const res = await c.req('POST', '/editions', body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

describe('works', () => {
  it('CRUD with pagination, filtering and sorting', async () => {
    await createWork({ type: 'movie', title: 'Test Movie B', year: 2001 });
    await createWork({ type: 'movie', title: 'Test Movie A', year: 1999 });
    await createWork({ type: 'music', title: 'Test Album', creators: ['Fake Band'] });

    const all = (await c.req('GET', '/works')).json();
    expect(all.total).toBe(3);
    expect(all.items.map((w: { title: string }) => w.title)).toEqual([
      'Test Album',
      'Test Movie A',
      'Test Movie B',
    ]);

    const movies = (await c.req('GET', '/works?type=movie&sort=year&order=desc&pageSize=1')).json();
    expect(movies.total).toBe(2);
    expect(movies.items).toHaveLength(1);
    expect(movies.items[0].title).toBe('Test Movie B');

    const q = (await c.req('GET', '/works?q=album')).json();
    expect(q.items[0].creators).toEqual(['Fake Band']);

    // LIKE wildcards in the query are literal
    expect((await c.req('GET', '/works?q=%25')).json().total).toBe(0);

    const id = q.items[0].id;
    const patched = await c.req('PATCH', `/works/${id}`, { year: 2010 });
    expect(patched.json().year).toBe(2010);
    expect((await c.req('DELETE', `/works/${id}`)).statusCode).toBe(204);
    expect((await c.req('GET', `/works/${id}`)).statusCode).toBe(404);
  });

  it('rejects invalid media types', async () => {
    expect((await c.req('POST', '/works', { type: 'laserbeam', title: 'x' })).statusCode).toBe(400);
  });
});

describe('editions', () => {
  it('validates format and details against the work type', async () => {
    const movie = await createWork({ type: 'movie', title: 'Test Movie' });
    const bad = await c.req('POST', '/editions', { workId: movie.id, format: 'vinyl_lp' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().details[0].path).toBe('format');

    const badDetails = await c.req('POST', '/editions', {
      workId: movie.id,
      format: '4k_uhd',
      details: { tracks: [] },
    });
    expect(badDetails.statusCode).toBe(400);

    const ok = await createEdition({
      workId: movie.id,
      format: '4k_uhd',
      editionName: 'Steelbook',
      region: 'A',
      barcode: '0 12345-67890 5',
      details: { steelbook: true, slipcover: true },
    });
    expect(ok.barcode).toBe('012345678905');
    expect(ok.details).toEqual({ steelbook: true, slipcover: true });
  });

  it('requires a platform for games', async () => {
    const game = await createWork({ type: 'game', title: 'Test Game' });
    expect((await c.req('POST', '/editions', { workId: game.id, format: 'cartridge' })).statusCode).toBe(400);
    await createEdition({ workId: game.id, format: 'cartridge', details: { platform: 'Fake Console' } });
  });

  it('accepts free-form formats for "other"', async () => {
    const w = await createWork({ type: 'other', title: 'Test Thing' });
    await createEdition({ workId: w.id, format: 'minidv tape', details: { anything: 1 } });
  });

  it('stores a confirmed barcode match on create and moves it on barcode change', async () => {
    const w = await createWork({ type: 'music', title: 'Test Album' });
    const e = await createEdition({ workId: w.id, format: 'vinyl_lp', barcode: '111111111111' });
    const db = c.app.db;
    expect(db.select().from(barcodeMatches).all()).toMatchObject([
      { barcode: '111111111111', editionId: e.id, confirmedByUser: true, source: 'manual' },
    ]);

    await c.req('PATCH', `/editions/${e.id}`, { barcode: '222222222222' });
    expect(db.select().from(barcodeMatches).all().map((m) => m.barcode)).toEqual(['222222222222']);

    const found = (await c.req('GET', '/editions?barcode=2222-2222-2222')).json();
    expect(found.items.map((x: { id: number }) => x.id)).toEqual([e.id]);
  });

  it('refuses to delete a work with editions, or an edition with copies', async () => {
    const w = await createWork({ type: 'book', title: 'Test Book' });
    const e = await createEdition({ workId: w.id, format: 'paperback' });
    await c.req('POST', '/copies', { editionId: e.id });
    expect((await c.req('DELETE', `/works/${w.id}`)).statusCode).toBe(409);
    expect((await c.req('DELETE', `/editions/${e.id}`)).statusCode).toBe(409);
    expect((await c.req('PATCH', `/works/${w.id}`, { type: 'movie' })).statusCode).toBe(409);
  });

  it('changes a work to another type, converting its editions', async () => {
    // A concert DVD filed as a movie: DVD is a music format too, so it carries over.
    const w = await createWork({ type: 'movie', title: 'Test Concert' });
    const dvd = await createEdition({ workId: w.id, format: 'dvd', details: { steelbook: true } });
    const r = await c.req('PATCH', `/works/${w.id}`, { type: 'music' });
    expect(r.statusCode, r.body).toBe(200);
    const ed = (await c.req('GET', `/editions/${dvd.id}`)).json();
    expect(ed).toMatchObject({ format: 'dvd' });
    expect(ed.details.steelbook).toBeUndefined();

    // A 4K disc has no music format: refused unless a format is given for it.
    const m = await createWork({ type: 'movie', title: 'Test Concert Two' });
    const uhd = await createEdition({ workId: m.id, format: '4k_uhd' });
    expect((await c.req('PATCH', `/works/${m.id}`, { type: 'music' })).statusCode).toBe(409);
    const ok = await c.req('PATCH', `/works/${m.id}`, { type: 'music', editionFormat: 'bluray' });
    expect(ok.statusCode, ok.body).toBe(200);
    expect((await c.req('GET', `/editions/${uhd.id}`)).json().format).toBe('bluray');
  });
});

describe('copies and collections', () => {
  async function seed() {
    const movie = await createWork({ type: 'movie', title: 'Test Movie' });
    const album = await createWork({ type: 'music', title: 'Test Album' });
    const uhd = await createEdition({ workId: movie.id, format: '4k_uhd' });
    const lp = await createEdition({ workId: album.id, format: 'vinyl_lp' });
    return { movie, album, uhd, lp };
  }

  it('creates copies with edition and work embedded, and filters them', async () => {
    const { uhd, lp } = await seed();
    const shelf = (await c.req('POST', '/collections', { name: '4K shelf' })).json();

    const created = await c.req('POST', '/copies', {
      editionId: uhd.id,
      conditionMedia: 'near_mint',
      conditionPackaging: 'very_good',
      completeness: 'incomplete',
      missingItems: ['slipcover'],
      purchasePriceCents: 2499,
      purchaseCurrency: 'USD',
      purchaseDate: '2024-05-01',
      tags: ['favorite'],
      collectionIds: [shelf.id],
    });
    expect(created.statusCode, created.body).toBe(201);
    const copy = created.json();
    expect(copy.work.title).toBe('Test Movie');
    expect(copy.edition.format).toBe('4k_uhd');
    expect(copy.collectionIds).toEqual([shelf.id]);

    await c.req('POST', '/copies', { editionId: lp.id, completeness: 'sealed' });

    const byType = (await c.req('GET', '/copies?type=music')).json();
    expect(byType.total).toBe(1);
    expect((await c.req('GET', '/copies?tag=favorite')).json().total).toBe(1);
    expect((await c.req('GET', `/copies?collectionId=${shelf.id}`)).json().total).toBe(1);
    expect((await c.req('GET', '/copies?completeness=sealed,complete')).json().total).toBe(1);
    expect((await c.req('GET', '/copies?format=4k_uhd')).json().items[0].id).toBe(copy.id);

    expect((await c.req('GET', `/collections/${shelf.id}`)).json().copyCount).toBe(1);
  });

  it('rejects invalid conditions and unknown editions', async () => {
    const { uhd } = await seed();
    expect((await c.req('POST', '/copies', { editionId: uhd.id, conditionMedia: 'shiny' })).statusCode).toBe(400);
    expect((await c.req('POST', '/copies', { editionId: 9999 })).statusCode).toBe(404);
  });

  it('manages collection membership', async () => {
    const { uhd, lp } = await seed();
    const a = (await c.req('POST', '/copies', { editionId: uhd.id })).json();
    const b = (await c.req('POST', '/copies', { editionId: lp.id })).json();
    const box = (await c.req('POST', '/collections', { name: 'Box 3' })).json();
    expect((await c.req('POST', '/collections', { name: 'Box 3' })).statusCode).toBe(409);

    const added = await c.req('POST', `/collections/${box.id}/copies`, { copyIds: [a.id, b.id, a.id] });
    expect(added.json().copyCount).toBe(2);

    expect((await c.req('DELETE', `/collections/${box.id}/copies/${a.id}`)).statusCode).toBe(204);
    expect((await c.req('GET', `/copies/${b.id}`)).json().collectionIds).toEqual([box.id]);

    // PATCH collectionIds replaces memberships
    const patched = (await c.req('PATCH', `/copies/${b.id}`, { collectionIds: [] })).json();
    expect(patched.collectionIds).toEqual([]);

    expect((await c.req('DELETE', `/collections/${box.id}`)).statusCode).toBe(204);
    expect((await c.req('GET', `/copies/${a.id}`)).statusCode).toBe(200);
  });
});

describe('api docs', () => {
  it('serves an OpenAPI document covering the routes', async () => {
    const res = await c.app.inject('/api/docs/json');
    expect(res.statusCode).toBe(200);
    const spec = res.json();
    expect(spec.openapi).toMatch(/^3\./);
    for (const p of ['/api/v1/works', '/api/v1/editions/{id}', '/api/v1/copies', '/api/v1/tokens']) {
      expect(spec.paths).toHaveProperty([p]);
    }
    expect(spec.components.schemas).toHaveProperty('Copy');
  });
});

describe('deleting the last copy', () => {
  it('removes the edition, its barcode match and the empty work, so a rescan starts afresh', async () => {
    const w = await createWork({ type: 'movie', title: 'Test Movie' });
    const e = await createEdition({ workId: w.id, format: 'dvd', barcode: '000000000031' });
    const one = (await c.req('POST', '/copies', { editionId: e.id })).json();
    const two = (await c.req('POST', '/copies', { editionId: e.id })).json();
    const db = c.app.db;

    expect((await c.req('DELETE', `/copies/${one.id}`)).statusCode).toBe(204);
    expect(db.select().from(editions).all()).toHaveLength(1); // another copy remains

    expect((await c.req('DELETE', `/copies/${two.id}`)).statusCode).toBe(204);
    expect(db.select().from(editions).all()).toHaveLength(0);
    expect(db.select().from(barcodeMatches).all()).toHaveLength(0);
    expect(db.select().from(works).all()).toHaveLength(0);
    const scan = (await c.req('GET', '/barcode/000000000031?type=movie')).json();
    expect(scan.matches.some((m: { source: string }) => m.source === 'local')).toBe(false);
  });

  it('keeps the edition when asked, or when it is on the wishlist', async () => {
    const w = await createWork({ type: 'movie', title: 'Test Movie' });
    const e = await createEdition({ workId: w.id, format: 'dvd', barcode: '000000000031' });
    const a = (await c.req('POST', '/copies', { editionId: e.id })).json();
    expect((await c.req('DELETE', `/copies/${a.id}?keepEdition=true`)).statusCode).toBe(204);
    expect(c.app.db.select().from(barcodeMatches).all()).toHaveLength(1);

    c.app.db.insert(wishlistItems).values({ editionId: e.id }).run();
    const b = (await c.req('POST', '/copies', { editionId: e.id })).json();
    expect((await c.req('DELETE', `/copies/${b.id}`)).statusCode).toBe(204);
    expect(c.app.db.select().from(editions).all()).toHaveLength(1);
  });
});
