import { and, count, desc, eq, isNull, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { copies, editions, pricePoints, works } from '../db/schema.js';
import { Condition } from '../domain/media.js';
import { getAllSettings, getSetting } from '../domain/settings.js';
import { currentValues, PricePoint, toPricePoint } from '../domain/values.js';
import { requireUser } from '../lib/auth.js';
import { refreshCopyValue } from '../pricing/index.js';
import { conflict, notFound } from '../lib/errors.js';
import { CurrencyCode, ErrorResponse, IdParam } from '../lib/schemas.js';

const ValueInput = z.object({
  valueCents: z.number().int().nonnegative().max(1_000_000_000),
  currency: CurrencyCode.optional().describe('Defaults to the currency setting'),
  conditionBasis: Condition.nullable().optional(),
  recordedAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2}))?$/, 'YYYY-MM-DD or an ISO-8601 timestamp')
    .optional()
    .describe('When the value applied; defaults to now'),
});

const ValueHistory = z
  .object({
    current: PricePoint.nullable(),
    history: z.array(PricePoint).describe('Newest first; includes edition-level values'),
  })
  .meta({ id: 'ValueHistory' });

const ValueRefresh = z
  .object({
    results: z
      .array(
        z.object({
          source: z.string().describe('Pricing source, e.g. "discogs"'),
          status: z.enum(['recorded', 'no_data', 'error']),
          message: z.string().optional().describe('What the value is based on, or the error'),
        }),
      )
      .describe('One entry per pricing source that applies to this copy; empty when none does'),
    current: PricePoint.nullable(),
    history: z.array(PricePoint),
  })
  .meta({ id: 'ValueRefresh' });

function toTimestamp(input?: string): string {
  if (!input) return new Date().toISOString();
  const d = new Date(input.length === 10 ? `${input}T00:00:00Z` : input);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

const ValueSummary = z
  .object({
    currency: z.string().describe('The currency setting'),
    copies: z.number().int(),
    works: z.number().int(),
    valuedCopies: z.number().int().describe('Copies with a current value'),
    totals: z.array(z.object({ currency: z.string(), valueCents: z.number().int(), copies: z.number().int() })).describe('Current value summed per currency'),
    purchaseTotals: z.array(z.object({ currency: z.string(), cents: z.number().int(), copies: z.number().int() })),
    byType: z.array(
      z.object({
        type: z.string(),
        copies: z.number().int(),
        valueCents: z.number().int().describe('Current value in the default currency'),
      }),
    ),
  })
  .meta({ id: 'ValueSummary' });

/** Manual values and value history (append-only price_points). */
export const valueRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireUser);

  const copyHistory = (copyId: number) => {
    const copy = db.select().from(copies).where(eq(copies.id, copyId)).get();
    if (!copy) throw notFound('Copy');
    const history = db
      .select()
      .from(pricePoints)
      .where(or(eq(pricePoints.copyId, copyId), and(eq(pricePoints.editionId, copy.editionId), isNull(pricePoints.copyId))))
      .orderBy(desc(pricePoints.recordedAt), desc(pricePoints.id))
      .all()
      .map(toPricePoint);
    return { current: currentValues(db, [copyId]).get(copyId) ?? null, history };
  };

  const editionHistory = (editionId: number) => {
    const ed = db.select().from(editions).where(eq(editions.id, editionId)).get();
    if (!ed) throw notFound('Edition');
    const history = db
      .select()
      .from(pricePoints)
      .where(and(eq(pricePoints.editionId, editionId), isNull(pricePoints.copyId)))
      .orderBy(desc(pricePoints.recordedAt), desc(pricePoints.id))
      .all()
      .map(toPricePoint);
    return { current: history[0] ?? null, history };
  };

  const insert = (target: { copyId?: number; editionId?: number }, body: z.infer<typeof ValueInput>) =>
    toPricePoint(
      db
        .insert(pricePoints)
        .values({
          ...target,
          source: 'manual',
          valueCents: body.valueCents,
          currency: body.currency ?? getSetting(db, 'currency') ?? 'USD',
          conditionBasis: body.conditionBasis ?? null,
          recordedAt: toTimestamp(body.recordedAt),
        })
        .returning()
        .get(),
    );

  app.get(
    '/copies/:id/values',
    {
      schema: {
        tags: ['values'],
        summary: 'Value history of a copy (copy-level and edition-level values)',
        params: IdParam,
        response: { 200: ValueHistory, 404: ErrorResponse },
      },
    },
    async (request) => copyHistory(request.params.id),
  );

  app.post(
    '/copies/:id/values',
    {
      schema: {
        tags: ['values'],
        summary: 'Record a manual value for a copy',
        params: IdParam,
        body: ValueInput,
        response: { 201: PricePoint, 404: ErrorResponse },
      },
    },
    async (request, reply) => {
      const copy = db.select().from(copies).where(eq(copies.id, request.params.id)).get();
      if (!copy) throw notFound('Copy');
      return reply.code(201).send(insert({ copyId: copy.id }, request.body));
    },
  );

  app.get(
    '/editions/:id/values',
    {
      schema: {
        tags: ['values'],
        summary: 'Edition-level value history (applies to every copy without its own value)',
        params: IdParam,
        response: { 200: ValueHistory, 404: ErrorResponse },
      },
    },
    async (request) => editionHistory(request.params.id),
  );

  app.post(
    '/editions/:id/values',
    {
      schema: {
        tags: ['values'],
        summary: 'Record a manual value for an edition',
        params: IdParam,
        body: ValueInput,
        response: { 201: PricePoint, 404: ErrorResponse },
      },
    },
    async (request, reply) => {
      const ed = db.select().from(editions).where(eq(editions.id, request.params.id)).get();
      if (!ed) throw notFound('Edition');
      return reply.code(201).send(insert({ editionId: ed.id }, request.body));
    },
  );

  app.post(
    '/copies/:id/values/refresh',
    {
      schema: {
        tags: ['values'],
        summary: 'Fetch current values from automatic pricing sources now',
        description:
          'Asks each enabled pricing source that can price this copy (e.g. Discogs, for editions with a Discogs release id) ' +
          'and appends what it returns to the value history. The value is for the copy\'s media condition; sealed copies are valued as mint.',
        params: IdParam,
        response: { 200: ValueRefresh, 404: ErrorResponse },
      },
    },
    async (request) => {
      const results = await refreshCopyValue(db, { settings: getAllSettings(db), http: app.http }, request.params.id);
      if (!results) throw notFound('Copy');
      return { results: results.map(({ pricePoint: _p, ...r }) => r), ...copyHistory(request.params.id) };
    },
  );

  app.delete(
    '/values/:id',
    {
      schema: {
        tags: ['values'],
        summary: 'Delete a manual value entered by mistake. Values from other sources are history and cannot be deleted.',
        params: IdParam,
        response: { 204: z.null(), 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (request, reply) => {
      const row = db.select().from(pricePoints).where(eq(pricePoints.id, request.params.id)).get();
      if (!row) throw notFound('Value');
      if (row.source !== 'manual') throw conflict('Only manual values can be deleted');
      db.delete(pricePoints).where(eq(pricePoints.id, row.id)).run();
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/stats/summary',
    {
      schema: {
        tags: ['stats'],
        summary: 'Collection totals: counts, current value and purchase totals',
        response: { 200: ValueSummary },
      },
    },
    async () => {
      const currency = getSetting(db, 'currency') ?? 'USD';
      const values = currentValues(db);
      const rows = db
        .select({ id: copies.id, type: works.type, price: copies.purchasePriceCents, priceCurrency: copies.purchaseCurrency })
        .from(copies)
        .innerJoin(editions, eq(editions.id, copies.editionId))
        .innerJoin(works, eq(works.id, editions.workId))
        .all();
      const totals = new Map<string, { valueCents: number; copies: number }>();
      const purchase = new Map<string, { cents: number; copies: number }>();
      const byType = new Map<string, { copies: number; valueCents: number }>();
      for (const r of rows) {
        const v = values.get(r.id);
        const t = byType.get(r.type) ?? { copies: 0, valueCents: 0 };
        t.copies++;
        if (v) {
          const tot = totals.get(v.currency) ?? { valueCents: 0, copies: 0 };
          tot.valueCents += v.valueCents;
          tot.copies++;
          totals.set(v.currency, tot);
          if (v.currency === currency) t.valueCents += v.valueCents;
        }
        byType.set(r.type, t);
        if (r.price !== null) {
          const cur = r.priceCurrency ?? currency;
          const p = purchase.get(cur) ?? { cents: 0, copies: 0 };
          p.cents += r.price;
          p.copies++;
          purchase.set(cur, p);
        }
      }
      const workCount = db.select({ n: count() }).from(works).where(sql`EXISTS (SELECT 1 FROM editions e JOIN copies c ON c.edition_id = e.id WHERE e.work_id = ${works.id})`).get()?.n ?? 0;
      const byCurrency = <T>(m: Map<string, T>) =>
        [...m.entries()]
          .sort(([a], [b]) => (a === currency ? -1 : b === currency ? 1 : a.localeCompare(b)))
          .map(([c, v]) => ({ currency: c, ...v }));
      return {
        currency,
        copies: rows.length,
        works: workCount,
        valuedCopies: values.size,
        totals: byCurrency(totals),
        purchaseTotals: byCurrency(purchase),
        byType: [...byType.entries()].map(([type, v]) => ({ type, ...v })).sort((a, b) => b.copies - a.copies),
      };
    },
  );
};
