import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  jsonSchemaTransformObject,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { ServerConfig } from './config.js';
import type { Db } from './db/index.js';
import { authenticate } from './lib/auth.js';
import { HttpError } from './lib/errors.js';
import { authRoutes } from './routes/auth.js';
import { collectionRoutes } from './routes/collections.js';
import { copyRoutes } from './routes/copies.js';
import { editionRoutes } from './routes/editions.js';
import { metaRoutes } from './routes/meta.js';
import { settingsRoutes } from './routes/settings.js';
import { tokenRoutes } from './routes/tokens.js';
import { userRoutes } from './routes/users.js';
import { workRoutes } from './routes/works.js';
import { barcodeRoutes } from './routes/barcode.js';
import { catalogRoutes } from './routes/catalog.js';
import { lookupRoutes } from './routes/lookup.js';
import { valueRoutes } from './routes/values.js';
import { exportRoutes } from './routes/export.js';
import { coverRoutes } from './routes/covers.js';
import { maintenanceRoutes } from './routes/maintenance.js';
import { importRoutes } from './routes/imports.js';
import { type FetchLike, HttpClient } from './providers/http.js';
import { settlePricing } from './pricing/index.js';
import { GameEyeStore, useGameEyeStore } from './providers/unofficial/gameeye/store.js';
import { gameeyeRoutes } from './routes/gameeye.js';
import path from 'node:path';

export interface AppOptions {
  db: Db;
  config: ServerConfig;
  sessionSecret: string;
  logger?: boolean | object;
  /** Replaces global fetch for provider calls (tests use recorded fixtures). */
  fetch?: FetchLike;
  /** Per-provider minimum ms between requests; tests set these to 0. */
  rateLimits?: Record<string, number>;
  retryDelayMs?: number;
}

export type App = FastifyInstance;
export type TypedApp = ReturnType<FastifyInstance['withTypeProvider']> & {
  db: Db;
  config: ServerConfig;
};

declare module 'fastify' {
  interface FastifyInstance {
    db: Db;
    config: ServerConfig;
    http: HttpClient;
    gameeye: GameEyeStore;
  }
}

export const API_PREFIX = '/api/v1';

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? false,
    trustProxy: true,
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorate('db', opts.db);
  app.decorate('config', opts.config);
  app.decorate('http', new HttpClient(opts.db, opts.fetch, { rateLimits: opts.rateLimits, retryDelayMs: opts.retryDelayMs }));
  const gameeyeStore = new GameEyeStore(path.join(opts.config.dataDir, 'gameeye'), opts.fetch);
  useGameEyeStore(gameeyeStore);
  app.decorate('gameeye', gameeyeStore);
  app.addHook('onClose', async () => gameeyeStore.close());
  app.decorateRequest('user', null);
  // Let background valuations of new copies finish before the database goes away.
  app.addHook('onClose', async () => settlePricing());

  // Accept an empty body sent with `Content-Type: application/json` (common in
  // HTTP clients for body-less POSTs such as logout); keep Fastify's safe parser otherwise.
  const jsonParser = app.getDefaultJsonParser('error', 'error');
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    if (body === '') return done(null, undefined);
    return jsonParser(request, typeof body === 'string' ? body : body.toString('utf8'), done);
  });

  await app.register(fastifyCookie, { secret: opts.sessionSecret });

  await app.register(fastifySwagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Hardcopy API',
        description:
          'Catalog of physical media: works, editions, copies and their values. ' +
          'Authenticate with a session cookie (web UI) or `Authorization: Bearer <token>` using a personal API token.',
        version: '1.0.0',
      },
      components: {
        securitySchemes: {
          bearerAuth: { type: 'http', scheme: 'bearer' },
          cookieAuth: { type: 'apiKey', in: 'cookie', name: 'hardcopy_session' },
        },
      },
      security: [{ bearerAuth: [] }, { cookieAuth: [] }],
    },
    transform: jsonSchemaTransform,
    transformObject: jsonSchemaTransformObject,
  });
  await app.register(fastifySwaggerUi, { routePrefix: '/api/docs' });

  app.addHook('onRequest', async (request) => {
    if (request.url.startsWith('/api/')) request.user = authenticate(opts.db, request);
  });

  app.setErrorHandler((err, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send({
        error: 'validation_error',
        message: 'Request does not match the schema',
        details: err.validation.map((v) => ({
          path: [v.instancePath.replace(/^\//, '').replaceAll('/', '.')].filter(Boolean).join(''),
          message: v.message,
          in: err.validationContext,
        })),
      });
    }
    if (err instanceof HttpError) {
      return reply.code(err.statusCode).send({ error: err.code, message: err.message, details: err.details });
    }
    const e = err as { statusCode?: number; code?: string; message: string };
    if (e.statusCode && e.statusCode < 500) {
      return reply.code(e.statusCode).send({ error: (e.code ?? 'error').toLowerCase(), message: e.message });
    }
    request.log.error(err);
    return reply.code(500).send({ error: 'internal_error', message: 'Internal server error' });
  });

  await app.register(
    async (api) => {
      const typed = api.withTypeProvider<ZodTypeProvider>();
      await typed.register(metaRoutes);
      await typed.register(authRoutes);
      await typed.register(userRoutes);
      await typed.register(tokenRoutes);
      await typed.register(settingsRoutes);
      await typed.register(workRoutes);
      await typed.register(editionRoutes);
      await typed.register(copyRoutes);
      await typed.register(collectionRoutes);
      await typed.register(lookupRoutes);
      await typed.register(barcodeRoutes);
      await typed.register(catalogRoutes);
      await typed.register(valueRoutes);
      await typed.register(exportRoutes);
      await typed.register(coverRoutes);
      await typed.register(maintenanceRoutes);
      await typed.register(importRoutes);
      await typed.register(gameeyeRoutes);
      api.setNotFoundHandler((request, reply) =>
        reply.code(404).send({ error: 'not_found', message: `No route ${request.method} ${request.url}` }),
      );
    },
    { prefix: API_PREFIX },
  );

  if (opts.config.webDir) {
    await app.register(fastifyStatic, { root: opts.config.webDir, wildcard: false });
    // SPA fallback: unknown non-API GETs serve index.html.
    app.setNotFoundHandler((request, reply) => {
      if (request.method === 'GET' && !request.url.startsWith('/api/')) {
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ error: 'not_found', message: 'Not found' });
    });
  } else {
    app.get('/', { schema: { hide: true } }, async (_req, reply) =>
      reply.type('text/html').send(
        '<!doctype html><title>Hardcopy</title><p>Hardcopy API is running. The web UI is not built yet. ' +
          'See <a href="/api/docs">/api/docs</a>.</p>',
      ),
    );
  }

  return app;
}
