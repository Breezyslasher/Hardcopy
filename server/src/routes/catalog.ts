import { and, eq, or, sql, type SQL } from 'drizzle-orm';
import { valueNewCopy } from '../pricing/index.js';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { editions, works } from '../db/schema.js';
import { requireUser } from '../lib/auth.js';
import { normalizeBarcode } from '../lib/barcode.js';
import { badRequest, notFound } from '../lib/errors.js';
import { ErrorResponse } from '../lib/schemas.js';
import { Copy, CopyFields, createCopy, getCopy } from './copies.js';
import { createEdition, Edition, EditionFields, rememberBarcode } from './editions.js';
import { toWork, Work, WorkInput } from './works.js';

const AddBody = z
  .object({
    workId: z.number().int().positive().optional().describe('Use an existing work'),
    work: WorkInput.optional().describe('Or create one (reused if a work of the same type shares an external ID)'),
    editionId: z.number().int().positive().optional().describe('Use an existing edition'),
    edition: EditionFields.optional().describe(
      'Or create one (reused if the work already has an edition with the same external ID, or barcode and format)',
    ),
    copy: CopyFields.optional().describe('Also add a copy you own'),
    barcode: z.string().optional().describe('The scanned barcode; remembered as a confirmed match'),
    source: z.string().max(50).default('manual').describe('Where the data came from, e.g. the candidate source'),
  })
  .refine((b) => b.editionId || b.workId || b.work, { message: 'Give editionId, workId or work' })
  .refine((b) => b.editionId || b.edition, { message: 'Give editionId or edition' });

/** Volume number in a title ("Vol. 2", "Volume 3", "Book 1", "#4"), or null. */
export function volumeOf(title: string): string | null {
  const m = /(?:\bvol(?:ume)?\.?|\bbook|\bpart|#)\s*(\d+)\b/i.exec(title);
  return m ? String(Number(m[1])) : null;
}

/**
 * Finds a work of the same type sharing any external ID. Some sources (Open
 * Library) group every volume of a series under one work id, so a work whose
 * title names a different volume is not a match.
 */
function findWorkByExternalIds(db: Db, type: string, ids: Record<string, string>, title: string) {
  const pairs = Object.entries(ids);
  if (!pairs.length) return undefined;
  const any = pairs.map(
    ([k, v]) => sql`EXISTS (SELECT 1 FROM json_each(${works.externalIds}) WHERE key = ${k} AND value = ${v})`,
  );
  const vol = volumeOf(title);
  return db
    .select()
    .from(works)
    .where(and(eq(works.type, type), or(...any)))
    .all()
    .find((w) => volumeOf(w.title) === vol);
}

/**
 * Finds an existing edition of the work for this input: by external ID when the
 * input has any (so distinct pressings sharing a barcode stay distinct), else by
 * barcode + format.
 */
function findEdition(db: Db, workId: number, input: z.infer<typeof EditionFields>) {
  const ext = Object.entries(input.externalIds ?? {});
  const barcode = input.barcode ? normalizeBarcode(input.barcode) : null;
  let cond: SQL | undefined;
  if (ext.length) {
    cond = or(
      ...ext.map(
        ([k, v]) => sql`EXISTS (SELECT 1 FROM json_each(${editions.externalIds}) WHERE key = ${k} AND value = ${v})`,
      ),
    );
  } else if (barcode) {
    cond = and(eq(editions.barcode, barcode), eq(editions.format, input.format));
  }
  if (!cond) return undefined;
  return db
    .select()
    .from(editions)
    .where(and(eq(editions.workId, workId), cond))
    .get();
}

export const catalogRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', requireUser);

  app.post(
    '/catalog/add',
    {
      schema: {
        tags: ['catalog'],
        summary: 'Save a scan or lookup result: work + edition (+ copy) in one step',
        description:
          'The confirm step of the scan flow. Send the (possibly edited) candidate from /barcode or ' +
          '/lookup as `work` and `edition`, and optionally a `copy`. Existing works and editions are reused ' +
          'when they match, and the barcode is written to the local cache as user-confirmed.',
        body: AddBody,
        response: {
          201: z.object({
            work: Work,
            edition: Edition,
            copy: Copy.nullable(),
            createdWork: z.boolean(),
            createdEdition: z.boolean(),
          }),
          400: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request, reply) => {
      const body = request.body;
      const db = app.db;
      const result = db.transaction((txRaw) => {
        const tx = txRaw as unknown as Db;
        let createdWork = false;
        let createdEdition = false;
        let edition: typeof editions.$inferSelect | undefined;
        let work: typeof works.$inferSelect | undefined;

        if (body.editionId) {
          edition = tx.select().from(editions).where(eq(editions.id, body.editionId)).get();
          if (!edition) throw notFound('Edition');
          work = tx.select().from(works).where(eq(works.id, edition.workId)).get()!;
        } else {
          if (body.workId) {
            work = tx.select().from(works).where(eq(works.id, body.workId)).get();
            if (!work) throw notFound('Work');
          } else {
            const w = body.work!;
            work = findWorkByExternalIds(tx, w.type, w.externalIds ?? {}, w.title);
            if (!work) {
              work = tx.insert(works).values(w).returning().get();
              createdWork = true;
            }
          }
          const input = { ...body.edition!, barcode: body.edition!.barcode ?? body.barcode ?? null };
          edition = createdWork ? undefined : findEdition(tx, work.id, input);
          if (!edition) {
            edition = createEdition(tx, work, input, body.source);
            createdEdition = true;
          }
        }

        if (body.barcode) {
          const code = normalizeBarcode(body.barcode);
          if (code.length < 8) throw badRequest('Not a barcode');
          rememberBarcode(tx, code, edition.id, body.source);
        }

        const copyId = body.copy ? createCopy(tx, edition.id, body.copy) : null;
        return { work, edition, copyId, createdWork, createdEdition };
      });

      // Value the new copy in the background (one request per enabled source).
      if (result.copyId) void valueNewCopy(db, app.http, result.copyId, request.log);

      return reply.code(201).send({
        work: toWork(result.work),
        edition: result.edition,
        copy: result.copyId ? getCopy(db, result.copyId) : null,
        createdWork: result.createdWork,
        createdEdition: result.createdEdition,
      });
    },
  );
};
