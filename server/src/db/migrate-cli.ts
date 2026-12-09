import path from 'node:path';
import { loadConfig } from '../config.js';
import { openDb, runMigrations } from './index.js';

const config = loadConfig();
const file = path.join(config.dataDir, 'hardcopy.db');
const db = openDb(file);
runMigrations(db);
db.$client.close();
console.log(`Migrations applied to ${file}`);
