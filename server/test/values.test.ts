import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { csvCell } from '../src/routes/export.js';
import { type Client, makeClient } from './helpers.js';

let c: Client;
beforeEach(async () => {
  c = await makeClient();
});
afterEach(async () => {
  await c.app.close();
});

async function ok(method: string, url: string, body?: unknown, status = 201) {
  const res = await c.req(method, url, body);
  expect(res.statusCode, res.body).toBe(status);
  return res.statusCode === 204 ? null : res.json();
}

async function seed() {
  const work = await ok('POST', '/works', { type: 'movie', title: 'Test Movie, "Quoted"', year: 2001 });
  const edition = await ok('POST', '/editions', { workId: work.id, format: 'bluray', barcode: '0000000000017' });
  const a = await ok('POST', '/copies', { editionId: edition.id, purchasePriceCents: 1500, purchaseCurrency: 'USD', tags: ['=cmd'] });
  const b = await ok('POST', '/copies', { editionId: edition.id });
  return { work, edition, a, b };
}

describe('manual values', () => {
  it('records copy and edition values; copy value wins, newest first', async () => {
    const { edition, a, b } = await seed();
    expect(a.currentValue).toBeNull();

    await ok('POST', `/editions/${edition.id}/values`, { valueCents: 1000, recordedAt: '2026-01-01' });
    let copyB = await ok('GET', `/copies/${b.id}`, undefined, 200);
    expect(copyB.currentValue.valueCents).toBe(1000);
    expect(copyB.currentValue.copyId).toBeNull();

    const v1 = await ok('POST', `/copies/${a.id}/values`, { valueCents: 2000, recordedAt: '2026-02-01', conditionBasis: 'near_mint' });
    expect(v1).toMatchObject({ copyId: a.id, source: 'manual', currency: 'USD', valueCents: 2000 });
    await ok('POST', `/copies/${a.id}/values`, { valueCents: 2500, recordedAt: '2026-03-01' });

    const hist = await ok('GET', `/copies/${a.id}/values`, undefined, 200);
    expect(hist.current.valueCents).toBe(2500);
    expect(hist.history.map((p: { valueCents: number }) => p.valueCents)).toEqual([2500, 2000, 1000]);

    // Edition values do not override a copy's own value
    await ok('POST', `/editions/${edition.id}/values`, { valueCents: 9999 });
    expect((await ok('GET', `/copies/${a.id}`, undefined, 200)).currentValue.valueCents).toBe(2500);
    expect((await ok('GET', `/copies/${b.id}`, undefined, 200)).currentValue.valueCents).toBe(9999);

    await ok('DELETE', `/values/${hist.current.id}`, undefined, 204);
    expect((await ok('GET', `/copies/${a.id}`, undefined, 200)).currentValue.valueCents).toBe(2000);
    expect((await c.req('DELETE', `/values/${hist.current.id}`)).statusCode).toBe(404);
  });

  it('validates input', async () => {
    const { a } = await seed();
    expect((await c.req('POST', `/copies/${a.id}/values`, { valueCents: -1 })).statusCode).toBe(400);
    expect((await c.req('POST', `/copies/${a.id}/values`, { valueCents: 1, currency: 'dollars' })).statusCode).toBe(400);
    expect((await c.req('POST', `/copies/999/values`, { valueCents: 1 })).statusCode).toBe(404);
    expect((await c.req('GET', `/copies/${a.id}/values`, undefined, null)).statusCode).toBe(401);
  });

  it('summarizes totals', async () => {
    const { a, b } = await seed();
    await ok('POST', `/copies/${a.id}/values`, { valueCents: 2000 });
    await ok('POST', `/copies/${b.id}/values`, { valueCents: 500 });
    const s = await ok('GET', '/stats/summary', undefined, 200);
    expect(s).toMatchObject({ currency: 'USD', copies: 2, works: 1, valuedCopies: 2 });
    expect(s.totals).toEqual([{ currency: 'USD', valueCents: 2500, copies: 2 }]);
    expect(s.purchaseTotals).toEqual([{ currency: 'USD', cents: 1500, copies: 1 }]);
    expect(s.byType).toEqual([{ type: 'movie', copies: 2, valueCents: 2500 }]);
  });
});

describe('export', () => {
  it('JSON export is complete and leaves out secrets', async () => {
    const { a } = await seed();
    await ok('POST', `/copies/${a.id}/values`, { valueCents: 2000 });
    await ok('PATCH', '/settings', { tmdbApiKey: 'fake-key-123' }, 200);
    const res = await c.req('GET', '/export/json');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="hardcopy-\d{4}-\d{2}-\d{2}\.json"/);
    const body = res.json();
    expect(body).toMatchObject({ format: 'hardcopy-export', version: 1 });
    expect(body.works).toHaveLength(1);
    expect(body.editions).toHaveLength(1);
    expect(body.copies).toHaveLength(2);
    expect(body.pricePoints).toHaveLength(1);
    expect(Array.isArray(body.barcodeMatches)).toBe(true);
    expect(res.body).not.toContain('fake-key-123');
    expect(res.body).not.toMatch(/passwordHash|tokenHash/);
  });

  it('CSV export has one escaped row per copy', async () => {
    const { a } = await seed();
    await ok('POST', `/copies/${a.id}/values`, { valueCents: 2000 });
    const res = await c.req('GET', '/export/csv');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    const lines = res.body.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^copy_id,type,title,/);
    expect(lines[1]).toContain('"Test Movie, ""Quoted"""');
    expect(lines[1]).toContain(",'=cmd,");
    expect(lines[1]).toContain(',15.00,USD,');
    expect(lines[1]).toContain(',20.00,USD,manual,');
  });

  it('csvCell guards formulas but keeps negative numbers', () => {
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell('@x')).toBe("'@x");
    expect(csvCell('-5')).toBe('-5');
    expect(csvCell('a\nb')).toBe('"a\nb"');
    expect(csvCell(null)).toBe('');
    expect(csvCell(['x', 'y'])).toBe('x; y');
  });
});
