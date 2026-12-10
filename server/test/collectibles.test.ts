import { afterEach, describe, expect, it } from 'vitest';
import { titleQuery } from '../src/pricing/ebay.js';
import { pokemonQuery } from '../src/providers/pokemontcg.js';
import { type Call, fakeFetch, type Route } from './fake-fetch.js';
import { type Client, makeClient } from './helpers.js';

// All names, ids and numbers below are made up; only the response shapes follow the real APIs.
let c: Client;
let calls: Call[];
afterEach(async () => {
  await c?.app.close();
});

async function start(routes: Route[], settings: Record<string, unknown> = {}) {
  const fake = fakeFetch(routes);
  calls = fake.calls;
  c = await makeClient({ fetch: fake.fetch });
  if (Object.keys(settings).length) expect((await c.req('PATCH', '/settings', settings)).statusCode).toBe(200);
}
async function search(q: string, type: string) {
  const res = await c.req('GET', `/lookup/search?q=${encodeURIComponent(q)}&type=${type}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}
async function save(candidate: { work: object; edition: object }, extra: object = {}) {
  return c.req('POST', '/catalog/add', { work: candidate.work, edition: candidate.edition, source: 'test', copy: {}, ...extra });
}

const AMIIBO = {
  amiiboSeries: 'Fake Bros.',
  character: 'Testo',
  gameSeries: 'Fake Quest',
  head: '0a0b0c0d',
  tail: '00010002',
  image: 'https://raw.githubusercontent.com/example/images/icon_0a0b0c0d-00010002.png',
  name: 'Testo',
  release: { au: '2015-01-01', eu: '2015-01-02', jp: '2015-01-03', na: '2014-12-31' },
  type: 'Figure',
};

describe('new types', () => {
  it('saves consoles, accessories, toys-to-life and cards with their own fields', async () => {
    await start([]);
    const ok = [
      { work: { type: 'hardware', title: 'Fake Station 9' }, edition: { format: 'console', details: { platform: 'Fake Station 9', model: 'FS-9001', color: 'Black', includes: ['1 controller'] } } },
      { work: { type: 'hardware', title: 'Fake Pad' }, edition: { format: 'controller', details: { platform: 'Fake Station 9' } } },
      { work: { type: 'toys', title: 'Testo' }, edition: { format: 'figure', details: { line: 'amiibo', series: 'Fake Bros.' } } },
      { work: { type: 'cards', title: 'Fakemon' }, edition: { format: 'graded', details: { game: 'Pokémon', set: 'Fake Set', number: '4/102', grader: 'PSA', grade: '9' } } },
      { work: { type: 'cards', title: 'Fake Slugger' }, edition: { format: 'single', details: { game: 'Baseball', player: 'Fake Slugger', team: 'Testers', manufacturer: 'Fakeps' } } },
      { work: { type: 'cards', title: 'Fake Set Booster Box' }, edition: { format: 'sealed', details: { game: 'Magic: The Gathering', sealedType: 'Booster box' } } },
    ];
    for (const item of ok) expect((await save(item)).statusCode).toBe(201);
    const bad = await save({ work: { type: 'cards', title: 'X' }, edition: { format: 'figure', details: {} } });
    expect(bad.statusCode).toBe(400);
    const badField = await save({ work: { type: 'hardware', title: 'X' }, edition: { format: 'console', details: { grade: '10' } } });
    expect(badField.statusCode).toBe(400);
  });

  it('keeps the platform when a game is changed to a console', async () => {
    await start([]);
    const r = (await save({ work: { type: 'game', title: 'Fake Station 9' }, edition: { format: 'disc', details: { platform: 'Fake Station 9' } } })).json();
    const res = await c.req('PATCH', `/works/${r.work.id}`, { type: 'hardware', editionFormat: 'console' });
    expect(res.statusCode, res.body).toBe(200);
    const e = (await c.req('GET', `/editions/${r.edition.id}`)).json();
    expect(e).toMatchObject({ format: 'console', details: { platform: 'Fake Station 9' } });
  });
});

describe('AmiiboAPI', () => {
  it('searches by name, then by character', async () => {
    await start([
      { match: ['amiiboapi.com', 'name=Testo'], status: 404, body: { code: 404, error: 'Not Found' } },
      { match: ['amiiboapi.com', 'character=Testo'], body: { amiibo: [AMIIBO, { ...AMIIBO, tail: '00010003', name: 'Testo (Gold)', type: 'Card' }] } },
    ]);
    const r = await search('Testo amiibo', 'toys');
    expect(r.results).toHaveLength(2);
    expect(r.results[0]).toMatchObject({
      source: 'amiibo',
      sourceId: '0a0b0c0d00010002',
      work: { type: 'toys', title: 'Testo', year: 2014, coverUrl: AMIIBO.image },
      edition: { format: 'figure', releaseDate: '2014-12-31', details: { line: 'amiibo', series: 'Fake Bros.', character: 'Testo', amiiboId: '0a0b0c0d00010002' } },
    });
    expect(r.results[1].edition.format).toBe('nfc_card');
    expect((await save(r.results[0])).statusCode).toBe(201);
  });

  it('turns a scanned amiibo box into that amiibo, keeping the barcode', async () => {
    await start([
      { match: ['upcitemdb.com'], body: { code: 'OK', total: 1, items: [{ upc: '000000000017', title: 'Testo amiibo - Fake Bros. Series' }] } },
      { match: ['amiiboapi.com', 'name=Testo'], body: { amiibo: [AMIIBO] } },
    ]);
    const r = (await c.req('GET', '/barcode/000000000017?type=toys')).json();
    expect(r.parsedTitle).toMatchObject({ type: 'toys', title: 'Testo' });
    expect(r.matches[0]).toMatchObject({
      source: 'amiibo',
      confidence: 0.85,
      candidate: { work: { title: 'Testo' }, edition: { barcode: '000000000017', format: 'figure', details: { line: 'amiibo', series: 'Fake Bros.' } } },
    });
  });
});

const YGO = {
          data: [
            {
              id: 90000001,
              name: 'Fake Magician',
              ygoprodeck_url: 'https://ygoprodeck.com/card/fake-magician-1',
              card_sets: [
                { set_name: 'Legend of Fakes', set_code: 'LOF-EN005', set_rarity: 'Ultra Rare' },
                { set_name: 'Fake Tin 2020', set_code: 'FT20-EN001', set_rarity: 'Secret Rare' },
              ],
              card_images: [{ image_url: 'https://images.ygoprodeck.com/images/cards/90000001.jpg' }],
            },
          ],
        };

describe('card databases', () => {
  it('Scryfall: one candidate per printing, with set and number', async () => {
    await start([
      {
        match: ['api.scryfall.com/cards/search', 'unique=prints'],
        body: {
          data: [
            {
              id: '00000000-0000-4000-8000-000000000001',
              name: 'Fake Bolt',
              set: 'fks',
              set_name: 'Fake Set',
              collector_number: '42',
              rarity: 'uncommon',
              released_at: '2020-02-02',
              lang: 'en',
              artist: 'Ann Artist',
              scryfall_uri: 'https://scryfall.com/card/fks/42/fake-bolt?utm_source=api',
              image_uris: { normal: 'https://cards.scryfall.io/normal/front/fake.jpg', large: 'https://cards.scryfall.io/large/front/fake.jpg' },
            },
          ],
        },
      },
    ]);
    const r = await search('Fake Bolt', 'cards');
    const m = r.results.find((x: { source: string }) => x.source === 'scryfall');
    expect(m).toMatchObject({
      url: 'https://scryfall.com/card/fks/42/fake-bolt',
      work: { type: 'cards', title: 'Fake Bolt', year: 2020, creators: ['Ann Artist'] },
      edition: { format: 'single', editionName: 'Fake Set #42', details: { game: 'Magic: The Gathering', set: 'Fake Set', setCode: 'FKS', number: '42', rarity: 'Uncommon', language: 'English' } },
    });
    expect((await save(m)).statusCode).toBe(201);
  });

  it('Pokémon TCG: narrows by card number and sends the key when set', async () => {
    expect(pokemonQuery('Fakemon')).toBe('name:Fakemon');
    expect(pokemonQuery('Mr. Fakemon 4/102')).toBe('name:"Mr. Fakemon" number:4');
    expect(pokemonQuery('Fakemon #12')).toBe('name:Fakemon number:12');
    await start(
      [
        {
          match: ['api.pokemontcg.io/v2/cards'],
          body: {
            data: [
              {
                id: 'fk1-4',
                name: 'Fakemon',
                number: '4',
                rarity: 'Rare Holo',
                artist: 'Bo Painter',
                set: { id: 'fk1', name: 'Fake Base', series: 'Fake', ptcgoCode: 'FB', releaseDate: '1999/01/09', printedTotal: 102 },
                images: { small: 'https://images.pokemontcg.io/fk1/4.png', large: 'https://images.pokemontcg.io/fk1/4_hires.png' },
                tcgplayer: { url: 'https://prices.pokemontcg.io/tcgplayer/fk1-4' },
              },
            ],
          },
        },
      ],
      { pokemonTcgApiKey: 'fake-key' },
    );
    const r = await search('Fakemon 4', 'cards');
    const m = r.results.find((x: { source: string }) => x.source === 'pokemontcg');
    expect(m).toMatchObject({
      work: { title: 'Fakemon', year: 1999, coverUrl: 'https://images.pokemontcg.io/fk1/4_hires.png' },
      edition: { format: 'single', releaseDate: '1999-01-09', details: { game: 'Pokémon', set: 'Fake Base', setCode: 'FB', number: '4/102', rarity: 'Rare Holo' } },
    });
    const call = calls.find((x) => x.url.includes('pokemontcg.io'))!;
    expect(decodeURIComponent(call.url)).toContain('q=name:Fakemon+number:4');
    expect(call.headers['X-Api-Key']).toBe('fake-key');
    expect((await save(m)).statusCode).toBe(201);
  });

  it('YGOPRODeck: each printing is its own candidate; no match is not an error', async () => {
    await start([
      {
        match: ['ygoprodeck.com', 'fname=Fake+Magician'],
        body: YGO,
      },
      { match: ['ygoprodeck.com', 'id=90000001'], body: YGO },
      { match: ['ygoprodeck.com'], status: 400, body: { error: 'No card matching your query was found in the database.' } },
    ]);
    const r = await search('Fake Magician', 'cards');
    const ygo = r.results.filter((x: { source: string }) => x.source === 'ygoprodeck');
    expect(ygo.map((x: { sourceId: string }) => x.sourceId)).toEqual(['90000001/LOF-EN005', '90000001/FT20-EN001']);
    expect(ygo[0].edition).toMatchObject({ catalogNumber: 'LOF-EN005', details: { game: 'Yu-Gi-Oh!', set: 'Legend of Fakes', setCode: 'LOF-EN005', number: 'EN005', rarity: 'Ultra Rare' } });
    const one = (await c.req('GET', '/lookup/ygoprodeck/90000001/FT20-EN001')).json();
    expect(one.edition.details.setCode).toBe('FT20-EN001');

    const none = await search('Nothing Here', 'cards');
    expect(none.errors.find((e: { source: string }) => e.source === 'ygoprodeck')).toBeUndefined();
  });
});

describe('eBay search text for the new types', () => {
  const base = { year: null, editionName: null, barcode: null, externalIds: {}, condition: 'near_mint' as const, currency: 'USD' };
  it('adds set, number and grade for cards, and the line for toys', () => {
    expect(
      titleQuery({ ...base, type: 'cards', title: 'Fakemon', format: 'graded', details: { set: 'Fake Base', number: '4/102', grader: 'PSA', grade: '9' } }),
    ).toBe('Fakemon Fake Base 4/102 PSA 9');
    expect(titleQuery({ ...base, type: 'cards', title: 'Fake Base', format: 'sealed', details: { sealedType: 'Booster box' } })).toBe('Fake Base Booster box');
    expect(titleQuery({ ...base, type: 'toys', title: 'Testo', format: 'nfc_card', details: { line: 'amiibo' } })).toBe('Testo amiibo card');
    expect(titleQuery({ ...base, type: 'hardware', title: 'Fake Station 9', format: 'console', editionName: 'Black', details: {} })).toBe('Fake Station 9 Black');
  });
});
