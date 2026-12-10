import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { MediaType } from '../domain/media.js';
import { applyTypeRepairs, findTypeRepairs } from '../domain/repair.js';
import { getAllSettings } from '../domain/settings.js';
import { requireUser } from '../lib/auth.js';

const TypeRepair = z
  .object({
    workId: z.number().int(),
    title: z.string(),
    from: MediaType,
    to: MediaType,
    newTitle: z.string().describe("The work's title after the fix (a season set takes the show's name)"),
    editionName: z.string().nullable().describe('Edition name taken from the old title, used when the edition has none'),
    seasons: z.array(z.number().int()),
    completeSeries: z.boolean(),
    reason: z.string(),
    editions: z.number().int(),
    copies: z.number().int(),
    joinsWorkId: z.number().int().nullable().describe('An existing work (or another fixed one) it is grouped onto'),
  })
  .meta({ id: 'TypeRepair' });

export const maintenanceRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireUser);

  app.get(
    '/maintenance/type-repairs',
    {
      schema: {
        tags: ['maintenance'],
        summary: 'List movies and TV shows filed under the wrong type',
        description:
          'Dry run. Finds season sets and numbered sets ("Set 17", "Box Set 3", "Episodes 1-26") saved as movies, ' +
          'and multi-film sets saved as TV, from their titles. Changes nothing and makes no remote calls.',
        response: { 200: z.object({ items: z.array(TypeRepair) }) },
      },
    },
    async () => ({ items: findTypeRepairs(db) }),
  );

  app.post(
    '/maintenance/type-repairs',
    {
      schema: {
        tags: ['maintenance'],
        summary: 'Fix the chosen works from the type-repair list',
        description:
          'Changes each work to its proper type. A season set is renamed to the show and its editions (with copies, ' +
          'values and barcode matches) move onto the show when it is already in the catalog; the set name becomes the ' +
          'edition name and the set cover stays on the edition. With TMDB set up, each fixed title is matched there ' +
          'once. Works no longer in the list are skipped.',
        body: z.object({ workIds: z.array(z.number().int().positive()).min(1).max(1000) }),
        response: {
          200: z.object({
            fixed: z.array(
              z.object({ workId: z.number().int(), targetWorkId: z.number().int(), title: z.string(), type: MediaType }),
            ),
          }),
        },
      },
    },
    async (request) => {
      const ctx = { settings: getAllSettings(db), http: app.http };
      return { fixed: await applyTypeRepairs(db, ctx, request.body.workIds) };
    },
  );
};
