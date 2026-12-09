import path from 'node:path';
import { buildApp } from './app.js';
import { loadConfig, loadOrCreateSecret } from './config.js';
import { openDb, runMigrations } from './db/index.js';

const config = loadConfig();
const db = openDb(path.join(config.dataDir, 'hardcopy.db'));
runMigrations(db);

const app = await buildApp({
  db,
  config,
  sessionSecret: loadOrCreateSecret(config.dataDir),
  logger: { level: config.logLevel },
});

const shutdown = async (signal: string) => {
  app.log.info(`${signal} received, shutting down`);
  await app.close();
  db.$client.close();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: config.host, port: config.port });
app.log.info(`Data directory: ${config.dataDir}`);
