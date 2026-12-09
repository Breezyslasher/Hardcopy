import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { BarcodeResolution, resolveBarcode } from '../barcode/resolver.js';
import { normalize } from '../barcode/codes.js';
import { barcodeMatches, editions } from '../db/schema.js';
import { MediaType } from '../domain/media.js';
import { getAllSettings } from '../domain/settings.js';
import { requireUser } from '../lib/auth.js';
import { badRequest, notFound } from '../lib/errors.js';
import { ErrorResponse } from '../lib/schemas.js';
import { rememberBarcode } from './editions.js';

export const barcodeRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', requireUser);

  app.get(
    '/barcode/:code',
    {
      schema: {
        tags: ['barcode'],
        summary: 'Resolve a scanned barcode to editions',
        description:
          'Checks the local barcode cache first (instant, no network), then the chain for the media type: ' +
          'ISBN -> Open Library -> Google Books; music -> Discogs -> MusicBrainz; movies, TV and games -> ' +
          'generic UPC lookup -> title parser -> TMDB / IGDB. Without `type`, ISBNs use the book chain and ' +
          'other codes try music and then the UPC lookup. Each match carries a confidence and its source.',
        params: z.object({ code: z.string() }),
        querystring: z.object({
          type: MediaType.optional(),
          issue: z.string().trim().min(1).max(10).optional().describe('Comic issue number, when issueNeeded was true'),
        }),
        response: { 200: BarcodeResolution, 400: ErrorResponse },
      },
    },
    async (request) => {
      if (normalize(request.params.code).length < 8) throw badRequest('Not a barcode');
      return resolveBarcode(
        {
          db: app.db,
          ctx: { settings: getAllSettings(app.db), http: app.http },
          log: (msg) => request.log.warn(msg),
        },
        request.params.code,
        { type: request.query.type, issue: request.query.issue },
      );
    },
  );

  app.post(
    '/barcode/confirm',
    {
      schema: {
        tags: ['barcode'],
        summary: 'Confirm that a barcode belongs to an existing edition',
        description: 'Writes a user-confirmed entry to the local barcode cache so the next scan is instant.',
        body: z.object({
          barcode: z.string(),
          editionId: z.number().int().positive(),
          source: z.string().max(50).default('manual'),
        }),
        response: { 204: z.null(), 400: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (request, reply) => {
      const code = normalize(request.body.barcode);
      if (code.length < 8) throw badRequest('Not a barcode');
      const ed = app.db.select().from(editions).where(eq(editions.id, request.body.editionId)).get();
      if (!ed) throw notFound('Edition');
      rememberBarcode(app.db, code, ed.id, request.body.source);
      return reply.code(204).send(null);
    },
  );

  app.delete(
    '/barcode/:code/editions/:editionId',
    {
      schema: {
        tags: ['barcode'],
        summary: 'Forget a barcode -> edition match from the local cache',
        params: z.object({ code: z.string(), editionId: z.coerce.number().int().positive() }),
        response: { 204: z.null(), 404: ErrorResponse },
      },
    },
    async (request, reply) => {
      const res = app.db
        .delete(barcodeMatches)
        .where(
          and(
            eq(barcodeMatches.barcode, normalize(request.params.code)),
            eq(barcodeMatches.editionId, request.params.editionId),
          ),
        )
        .run();
      if (res.changes === 0) throw notFound('Barcode match');
      return reply.code(204).send(null);
    },
  );
};
