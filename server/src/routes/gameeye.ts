import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getAllSettings } from '../domain/settings.js';
import { requireAdmin, requireUser } from '../lib/auth.js';
import { badRequest } from '../lib/errors.js';

const GameEyeStatus = z
  .object({
    enabled: z.boolean().describe('The gameeyeEnabled setting'),
    state: z
      .enum(['missing', 'downloading', 'ready', 'error'])
      .describe('missing: not downloaded yet; error: the last download or update failed (see error)'),
    version: z.number().int().nullable().describe("GameEye's database version installed locally"),
    items: z.number().int().nullable().describe('Games, systems, accessories and toys in the local copy'),
    barcodes: z.number().int().nullable().describe('Barcodes in the local copy'),
    downloadedAt: z.string().nullable(),
    checkedAt: z.string().nullable().describe('Last check for a newer version'),
    progress: z.object({ receivedBytes: z.number().int(), totalBytes: z.number().int().nullable() }).nullable(),
    error: z.string().nullable(),
  })
  .meta({ id: 'GameEyeStatus' });

/**
 * The unofficial GameEye provider's local database: status, download / update and removal.
 * Lookups go through /barcode and /lookup like every other provider.
 */
export const gameeyeRoutes: FastifyPluginAsyncZod = async (app) => {
  const status = () => ({ enabled: getAllSettings(app.db).gameeyeEnabled === true, ...app.gameeye.status() });

  app.get(
    '/providers/gameeye',
    {
      onRequest: requireUser,
      schema: {
        tags: ['lookup'],
        summary: 'GameEye database status (unofficial provider)',
        description:
          'Unofficial — may break. GameEye has no public API; its app downloads an offline SQLite database of games, ' +
          'systems, controllers, accessories and toys-to-life with their barcodes. Hardcopy keeps a copy in the data volume ' +
          'and looks barcodes up locally.',
        response: { 200: GameEyeStatus },
      },
    },
    async () => status(),
  );

  app.post(
    '/providers/gameeye/update',
    {
      onRequest: requireAdmin,
      schema: {
        tags: ['lookup'],
        summary: 'Download or update the GameEye database now',
        description:
          'Starts in the background and returns at once; poll GET /providers/gameeye for progress. Checks the manifest ' +
          'and downloads only when GameEye has published a newer version, unless force is set. Needs gameeyeEnabled.',
        body: z.object({ force: z.boolean().optional() }).optional(),
        response: { 202: GameEyeStatus },
      },
    },
    async (request, reply) => {
      if (getAllSettings(app.db).gameeyeEnabled !== true) throw badRequest('Enable the GameEye provider in Settings first');
      app.gameeye.startUpdate({ force: request.body?.force === true });
      return reply.code(202).send(status());
    },
  );

  app.delete(
    '/providers/gameeye',
    {
      onRequest: requireAdmin,
      schema: {
        tags: ['lookup'],
        summary: 'Delete the local GameEye database',
        description: 'Frees the disk space. Barcodes already saved to your catalog keep working.',
        response: { 200: GameEyeStatus },
      },
    },
    async () => {
      if (app.gameeye.status().state === 'downloading') throw badRequest('A download is running');
      app.gameeye.remove();
      return status();
    },
  );
};
