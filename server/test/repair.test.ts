import { afterEach, describe, expect, it } from 'vitest';
import { fakeFetch, type Route } from './fake-fetch.js';
import { type Client, makeClient } from './helpers.js';

let c: Client;
afterEach(async () => {
  await c?.app.close();
});

async function add(type: string, title: string, edition: Record<string, unknown> = {}, workExtra: Record<string, unknown> = {}) {
  const res = await c.req('POST', '/catalog/add', {
    work: { type, title, year: 2011, coverUrl: `https://example.com/${encodeURIComponent(title)}.jpg`, ...workExtra },
    edition: { format: 'dvd', ...edition },
    copy: { mediaCondition: 'near_mint' },
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { work: { id: number }; edition: { id: number }; copy: { id: number } };
}

async function start(routes: Route[] = [], settings: Record<string, unknown> = {}) {
  c = await makeClient({ fetch: fakeFetch(routes).fetch });
  if (Object.keys(settings).length) expect((await c.req('PATCH', '/settings', settings)).statusCode).toBe(200);
}

describe('type repairs', () => {
  it('lists misfiled movies and TV sets without changing anything', async () => {
    await start();
    const set17 = await add('movie', 'Test Anime: Set 17', { details: { digibook: true } });
    const season = await add('movie', 'Test Show: The Complete First Season');
    const saga = await add('tv', 'Test Hero 4-Film Collection');
    await add('movie', 'Test Film');
    await add('tv', 'Test Show 2');

    const items = (await c.req('GET', '/maintenance/type-repairs')).json().items;
    expect(items).toHaveLength(3);
    expect(items.find((r: { workId: number }) => r.workId === set17.work.id)).toMatchObject({
      from: 'movie', to: 'tv', newTitle: 'Test Anime', editionName: 'Set 17', copies: 1, joinsWorkId: null,
    });
    expect(items.find((r: { workId: number }) => r.workId === season.work.id)).toMatchObject({ to: 'tv', newTitle: 'Test Show', seasons: [1] });
    expect(items.find((r: { workId: number }) => r.workId === saga.work.id)).toMatchObject({ from: 'tv', to: 'movie' });
    // Dry run: nothing changed.
    expect((await c.req('GET', `/works/${set17.work.id}`)).json().type).toBe('movie');
  });

  it('fixes chosen works and groups numbered sets onto one show', async () => {
    await start();
    const show = await add('tv', 'Test Anime', {}, { externalIds: { tmdb: 'tv/1' } });
    const set17 = await add('movie', 'Test Anime: Set 17', { details: { digibook: true, slipcover: true } });
    const set18 = await add('movie', 'Test Anime: Set 18');
    const other = await add('movie', 'Other Anime: Set 2');

    const list = (await c.req('GET', '/maintenance/type-repairs')).json().items;
    expect(list.find((r: { workId: number }) => r.workId === set18.work.id).joinsWorkId).toBe(show.work.id);

    const res = await c.req('POST', '/maintenance/type-repairs', { workIds: [set17.work.id, set18.work.id] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().fixed).toHaveLength(2);

    const e17 = (await c.req('GET', `/editions/${set17.edition.id}`)).json();
    expect(e17).toMatchObject({ workId: show.work.id, editionName: 'Set 17', details: { slipcover: true } });
    expect(e17.details.digibook).toBeUndefined();
    expect(e17.coverUrl).toContain('Set%2017');
    expect((await c.req('GET', `/works/${set17.work.id}`)).statusCode).toBe(404);
    expect((await c.req('GET', `/copies/${set17.copy.id}`)).statusCode).toBe(200);
    // The one not chosen is left alone.
    expect((await c.req('GET', `/works/${other.work.id}`)).json().type).toBe('movie');
    expect((await c.req('GET', '/maintenance/type-repairs')).json().items).toHaveLength(1);
  });

  it('converts in place and takes the show from TMDB when set up', async () => {
    await start(
      [{ match: ['/search/tv', 'Test+Anime'], body: { results: [{ id: 31910, name: 'Test Animé', first_air_date: '2007-02-15', poster_path: '/p.jpg' }] } }],
      { tmdbApiKey: 'fake-key' },
    );
    const a = await add('movie', 'Test Anime: Set 1');
    const b = await add('movie', 'Test Anime: Set 2');
    await c.req('POST', '/maintenance/type-repairs', { workIds: [a.work.id, b.work.id] });
    const w = (await c.req('GET', `/works/${a.work.id}`)).json();
    expect(w).toMatchObject({ type: 'tv', title: 'Test Animé', year: 2007, externalIds: { tmdb: 'tv/31910' } });
    expect((await c.req('GET', `/editions/${b.edition.id}`)).json()).toMatchObject({ workId: a.work.id, editionName: 'Set 2' });
    expect((await c.req('GET', `/editions/${a.edition.id}`)).json().coverUrl).toContain('Set%201');
  });
});
