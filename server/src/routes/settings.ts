import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  envOverriddenKeys,
  getAllSettings,
  PUBLIC_KEYS,
  SECRET_KEYS,
  SETTING_DEFS,
  SETTING_KEYS,
  SettingsPatch,
  updateSettings,
} from '../domain/settings.js';
import { requireAdmin, requireUser } from '../lib/auth.js';
import { conflict } from '../lib/errors.js';
import { ErrorResponse } from '../lib/schemas.js';

const SettingsResponse = z
  .object({
    values: z
      .record(z.string(), z.unknown())
      .describe('Non-secret settings and their effective values'),
    secrets: z
      .record(z.string(), z.boolean())
      .describe('Secret settings (API keys): true when a value is set. Values are never returned.'),
    envOverrides: z
      .array(z.string())
      .describe('Keys set by an environment variable; these cannot be changed here'),
    descriptions: z.record(z.string(), z.string()),
  })
  .meta({ id: 'Settings' });

export const settingsRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;

  const view = () => {
    const all = getAllSettings(db);
    return {
      values: Object.fromEntries(PUBLIC_KEYS.map((k) => [k, all[k]])),
      secrets: Object.fromEntries(SECRET_KEYS.map((k) => [k, all[k] !== null])),
      envOverrides: envOverriddenKeys(),
      descriptions: Object.fromEntries(SETTING_KEYS.map((k) => [k, SETTING_DEFS[k].description])),
    };
  };

  app.get(
    '/settings',
    {
      onRequest: requireUser,
      schema: { tags: ['settings'], summary: 'Get settings', response: { 200: SettingsResponse } },
    },
    async () => view(),
  );

  app.patch(
    '/settings',
    {
      onRequest: requireAdmin,
      schema: {
        tags: ['settings'],
        summary: 'Update settings (admin). Send null to reset a key to its default or clear a secret.',
        body: SettingsPatch,
        response: { 200: SettingsResponse, 409: ErrorResponse },
      },
    },
    async (request) => {
      const overridden = envOverriddenKeys().filter((k) => k in request.body);
      if (overridden.length) {
        throw conflict('These settings are set by environment variables', { keys: overridden });
      }
      updateSettings(db, request.body);
      return view();
    },
  );
};
