import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { MediaType } from '../domain/media.js';
import { getAllSettings } from '../domain/settings.js';
import { planGameEye } from '../import/gameeye.js';
import { getJob, importedCopies, startGameEyeImport } from '../import/jobs.js';
import { igdb } from '../providers/igdb.js';
import { gameeye } from '../providers/unofficial/gameeye/index.js';
import { requireUser } from '../lib/auth.js';
import { badRequest, notFound } from '../lib/errors.js';
import { ErrorResponse } from '../lib/schemas.js';

const MAX_CSV = 20 * 1024 * 1024;
const CsvBody = z.object({ csv: z.string().min(1).max(MAX_CSV).describe('The exported CSV file, as text') });

const PreviewItem = z.object({
  type: MediaType,
  title: z.string(),
  platform: z.string().nullable(),
  format: z.string(),
  editionName: z.string().nullable(),
  copies: z.number().int(),
  valueCents: z.number().int().describe('Sum of the export values of its copies'),
  alreadyImported: z.boolean(),
});

const ImportPreview = z
  .object({
    rows: z.number().int(),
    items: z.array(PreviewItem),
    copies: z.number().int().describe('Copies that will be added'),
    valueCents: z.number().int().describe('Sum of the export values of the copies to add'),
    byType: z.record(z.string(), z.number().int()).describe('Copies to add per media type'),
    skipped: z.array(z.object({ line: z.number().int(), title: z.string(), platform: z.string(), reason: z.string() })),
    alreadyImported: z.number().int().describe('Items imported before; only missing copies are added'),
    igdb: z.boolean().describe('Games will be matched on IGDB for covers and years'),
    gameeye: z.boolean().describe('Items will be matched in the downloaded GameEye database for covers, barcodes and release dates'),
  })
  .meta({ id: 'ImportPreview' });

const ImportJob = z
  .object({
    id: z.string(),
    source: z.literal('gameeye'),
    status: z.enum(['running', 'done', 'failed']),
    total: z.number().int(),
    done: z.number().int(),
    createdWorks: z.number().int(),
    createdEditions: z.number().int(),
    createdCopies: z.number().int(),
    matched: z.number().int().describe('Games matched on IGDB'),
    matchedGameEye: z.number().int().describe('Items found in the downloaded GameEye database'),
    updated: z.number().int().describe('Items imported before that got a missing cover, barcode, catalog number or release date'),
    unmatched: z.array(z.string()).describe('Items saved with the export details only (no GameEye or IGDB match)'),
    failed: z.array(z.object({ title: z.string(), error: z.string() })),
    alreadyImported: z.number().int(),
    error: z.string().nullable(),
    startedAt: z.string(),
    finishedAt: z.string().nullable(),
  })
  .meta({ id: 'ImportJob' });

function plan(csv: string) {
  try {
    return planGameEye(csv);
  } catch (e) {
    throw badRequest(e instanceof Error ? e.message : 'Could not read the file');
  }
}

export const importRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireUser);

  app.post(
    '/import/gameeye/preview',
    {
      bodyLimit: MAX_CSV + 1024,
      schema: {
        tags: ['import'],
        summary: 'Dry run of a GameEye collection import',
        description:
          'Reads a GameEye collection export (CSV) and shows what would be added: games, consoles and ' +
          'accessories, toys-to-life. Digital items are skipped. Items imported before are recognised and only ' +
          'their missing copies are added. Changes nothing.',
        body: CsvBody,
        response: { 200: ImportPreview, 400: ErrorResponse },
      },
    },
    async (request) => {
      const p = plan(request.body.csv);
      const have = importedCopies(db, p.items);
      const items = p.items.map((i) => {
        const before = have.get(i.key) ?? 0;
        const adding = i.copies.slice(before);
        return {
          type: i.type,
          title: i.title,
          platform: i.platform,
          format: i.format,
          editionName: i.editionName,
          copies: adding.length,
          valueCents: adding.reduce((n, c) => n + (c.valueCents ?? 0), 0),
          alreadyImported: adding.length === 0,
        };
      });
      const byType: Record<string, number> = {};
      for (const i of items) if (i.copies) byType[i.type] = (byType[i.type] ?? 0) + i.copies;
      return {
        rows: p.rows,
        items,
        copies: items.reduce((n, i) => n + i.copies, 0),
        valueCents: items.reduce((n, i) => n + i.valueCents, 0),
        byType,
        skipped: p.skipped,
        alreadyImported: items.filter((i) => i.alreadyImported).length,
        igdb: igdb.isEnabled(getAllSettings(db)),
        gameeye: gameeye.isEnabled(getAllSettings(db)),
      };
    },
  );

  app.post(
    '/import/gameeye',
    {
      bodyLimit: MAX_CSV + 1024,
      schema: {
        tags: ['import'],
        summary: 'Import a GameEye collection export',
        description:
          'Starts a background import and returns the job; poll GET /import/jobs/{id} for progress. Each row ' +
          'becomes a copy (with its ownership as completeness, price paid, notes, tags and the date it was added in ' +
          'GameEye) and gets one value from the export, source `gameeye`. Rows with the same title and platform ' +
          'share an edition. With the unofficial GameEye provider downloaded, every row (games, systems, ' +
          'controllers, accessories, toys) is found in its database for cover, barcode, catalog number and release ' +
          'date. With IGDB set up, each game is matched there once for cover, year and IGDB id. Running it again ' +
          'with the same file adds nothing twice, but fills in covers and barcodes missing from items imported before.',
        body: CsvBody,
        response: { 202: ImportJob, 400: ErrorResponse },
      },
    },
    async (request, reply) => {
      const p = plan(request.body.csv);
      const ctx = { settings: getAllSettings(db), http: app.http };
      const job = startGameEyeImport(db, ctx, p, (msg) => request.log.warn(msg));
      return reply.code(202).send(job);
    },
  );

  app.get(
    '/import/jobs/:id',
    {
      schema: {
        tags: ['import'],
        summary: 'Progress of an import job',
        description: 'Jobs are kept in memory until the server restarts.',
        params: z.object({ id: z.string() }),
        response: { 200: ImportJob, 404: ErrorResponse },
      },
    },
    async (request) => {
      const job = getJob(request.params.id);
      if (!job) throw notFound('Import job');
      return job;
    },
  );
};
