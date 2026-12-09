import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface ServerConfig {
  host: string;
  port: number;
  dataDir: string;
  logLevel: string;
  /** Directory of the built web UI, served at `/` when present. */
  webDir: string | null;
  /** Set to true when served over HTTPS so cookies get the Secure flag. */
  secureCookies: boolean;
}

/**
 * Every value has a default: the app starts with zero configuration.
 * Environment variables are optional overrides (documented in docker-compose.yml).
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const dataDir = path.resolve(env.HARDCOPY_DATA_DIR ?? './data');
  const webDir = path.resolve(env.HARDCOPY_WEB_DIR ?? path.join(import.meta.dirname, '../../web/dist'));
  return {
    host: env.HOST ?? '0.0.0.0',
    port: Number(env.PORT ?? 8080),
    dataDir,
    logLevel: env.LOG_LEVEL ?? 'info',
    webDir: existsSync(path.join(webDir, 'index.html')) ? webDir : null,
    secureCookies: env.HARDCOPY_SECURE_COOKIES === 'true',
  };
}

/** Reads the session secret from the data volume, generating it on first boot. */
export function loadOrCreateSecret(dataDir: string): string {
  mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'session-secret');
  if (existsSync(file)) {
    const existing = readFileSync(file, 'utf8').trim();
    if (existing.length >= 32) return existing;
  }
  const secret = randomBytes(48).toString('base64url');
  writeFileSync(file, secret + '\n', { mode: 0o600 });
  return secret;
}
