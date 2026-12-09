import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import * as schema from './schema.js';

export type Db = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

export const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../drizzle');

/** Opens (or creates) the database. Pass ':memory:' for tests. */
export function openDb(file: string): Db {
  let sqlite: Database.Database;
  try {
    if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
    sqlite = new Database(file);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (file !== ':memory:' && (code === 'SQLITE_CANTOPEN' || code === 'EACCES' || code === 'EPERM')) {
      const uid = process.getuid ? process.getuid() : '?';
      throw new Error(
        `Cannot open the database at ${file}: the data directory ${path.dirname(file)} is not writable by this user (uid ${uid}). ` +
          'Fix the permissions on the mounted data folder, or set PUID/PGID to the user that owns it. See docker/docker-compose.yml.',
        { cause: err },
      );
    }
    throw err;
  }
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  return drizzle(sqlite, { schema }) as Db;
}

export function runMigrations(db: Db): void {
  migrate(db, { migrationsFolder: MIGRATIONS_DIR });
}
