import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { COMPLETENESS, CONDITIONS, FORMATS, MEDIA_TYPES } from '../domain/media.js';

export const metaRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/health',
    {
      schema: {
        tags: ['meta'],
        summary: 'Health check',
        security: [],
        response: { 200: z.object({ status: z.literal('ok'), version: z.string() }) },
      },
    },
    async () => ({ status: 'ok' as const, version: process.env.npm_package_version ?? '0.1.0' }),
  );

  app.get(
    '/enums',
    {
      schema: {
        tags: ['meta'],
        summary: 'Media types, formats, conditions and completeness values',
        security: [],
        response: {
          200: z.object({
            mediaTypes: z.array(z.string()),
            formats: z.record(z.string(), z.array(z.string()).nullable()),
            conditions: z.array(z.string()),
            completeness: z.array(z.string()),
          }),
        },
      },
    },
    async () => ({
      mediaTypes: [...MEDIA_TYPES],
      formats: Object.fromEntries(
        Object.entries(FORMATS).map(([k, v]) => [k, v ? [...v] : null]),
      ),
      conditions: [...CONDITIONS],
      completeness: [...COMPLETENESS],
    }),
  );
};
