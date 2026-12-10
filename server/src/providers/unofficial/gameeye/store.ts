import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import Database from 'better-sqlite3';
import type { FetchLike } from '../../http.js';
import { extractZipEntry } from './unzip.js';

/** Endpoints the GameEye app uses for its offline database (see README.md). */
export const GAMEEYE_DATA = 'https://dt.gameye.app/updates/mobile/data';
export const MANIFEST_URL = `${GAMEEYE_DATA}/manifest/v2/manifest.json`;
export const encyclopediaUrl = (version: number) => `${GAMEEYE_DATA}/encyclopedia/v1/db${version}/encyclopedia.db.zip`;
/** The app downloads with OkHttp; a plain, realistic client string. */
export const GAMEEYE_USER_AGENT = 'okhttp/4.12.0';

/** Tables the provider reads; a download without them is rejected. */
const REQUIRED_TABLES = ['items', 'upcs', 'platforms', 'countries'];

export interface GameEyeStatus {
  state: 'missing' | 'downloading' | 'ready' | 'error';
  /** Database version (from GameEye's manifest) installed locally. */
  version: number | null;
  items: number | null;
  barcodes: number | null;
  downloadedAt: string | null;
  /** Last time the manifest was checked for a newer version. */
  checkedAt: string | null;
  progress: { receivedBytes: number; totalBytes: number | null } | null;
  error: string | null;
}

interface Meta {
  version: number;
  downloadedAt: string;
  checkedAt: string;
  items: number;
  barcodes: number;
}

/**
 * GameEye's encyclopedia, a SQLite file published for the app's offline mode,
 * kept in the data volume. Lookups read it locally: a scan makes no request at all.
 * Updates download the file again only when the manifest names a newer version.
 */
export class GameEyeStore {
  private handle: Database.Database | null = null;
  private running: Promise<GameEyeStatus> | null = null;
  private progress: GameEyeStatus['progress'] = null;
  private lastError: string | null = null;

  constructor(
    readonly dir: string,
    private fetchImpl: FetchLike = fetch,
  ) {}

  get dbPath() {
    return path.join(this.dir, 'encyclopedia.db');
  }
  private get metaPath() {
    return path.join(this.dir, 'meta.json');
  }

  meta(): Meta | null {
    try {
      return JSON.parse(readFileSync(this.metaPath, 'utf8')) as Meta;
    } catch {
      return null;
    }
  }

  isReady(): boolean {
    return existsSync(this.dbPath) && this.meta() !== null;
  }

  status(): GameEyeStatus {
    const m = this.meta();
    const ready = this.isReady();
    return {
      state: this.running ? 'downloading' : ready ? 'ready' : this.lastError ? 'error' : 'missing',
      version: ready ? (m?.version ?? null) : null,
      items: ready ? (m?.items ?? null) : null,
      barcodes: ready ? (m?.barcodes ?? null) : null,
      downloadedAt: ready ? (m?.downloadedAt ?? null) : null,
      checkedAt: m?.checkedAt ?? null,
      progress: this.running ? this.progress : null,
      error: this.lastError,
    };
  }

  /** Read-only handle to the local database, or null when none is installed. */
  db(): Database.Database | null {
    if (this.handle) return this.handle;
    if (!this.isReady()) return null;
    try {
      this.handle = new Database(this.dbPath, { readonly: true, fileMustExist: true });
    } catch {
      return null;
    }
    return this.handle;
  }

  close() {
    this.handle?.close();
    this.handle = null;
  }

  /** Whether the last manifest check is older than `days`. */
  isDue(days: number, now = Date.now()): boolean {
    const m = this.meta();
    if (!m || !existsSync(this.dbPath)) return true;
    return now - Date.parse(m.checkedAt) >= days * 86_400_000;
  }

  /**
   * Checks the manifest and downloads the database when it is missing or older.
   * One update at a time; a second call joins the running one.
   */
  update(opts: { force?: boolean } = {}): Promise<GameEyeStatus> {
    if (!this.running) {
      this.running = this.doUpdate(opts.force === true)
        .then(
          () => undefined,
          (err) => {
            this.lastError = (err as Error).message;
          },
        )
        .finally(() => {
          this.running = null;
          this.progress = null;
        })
        .then(() => this.status());
    }
    return this.running;
  }

  /** Starts an update without waiting for it. */
  startUpdate(opts: { force?: boolean } = {}): GameEyeStatus {
    void this.update(opts);
    return this.status();
  }

  private async get(url: string): Promise<Response> {
    const res = await this.fetchImpl(url, {
      headers: { 'User-Agent': GAMEEYE_USER_AGENT, Accept: '*/*' },
      signal: AbortSignal.timeout(30 * 60 * 1000),
    });
    if (!res.ok) throw new Error(`GameEye ${new URL(url).pathname} answered HTTP ${res.status}`);
    return res;
  }

  private async doUpdate(force: boolean): Promise<void> {
    mkdirSync(this.dir, { recursive: true });
    this.lastError = null;
    const manifest = (await (await this.get(MANIFEST_URL)).json()) as Record<string, unknown>;
    const version = Number(manifest.encyclopedia_db_version);
    if (!Number.isInteger(version) || version <= 0) throw new Error('GameEye manifest has no encyclopedia_db_version');
    const now = new Date().toISOString();
    const current = this.meta();
    if (!force && current && current.version >= version && existsSync(this.dbPath)) {
      writeFileSync(this.metaPath, JSON.stringify({ ...current, checkedAt: now }));
      return;
    }

    const zipPath = path.join(this.dir, 'encyclopedia.db.zip.part');
    const tmpDb = path.join(this.dir, 'encyclopedia.db.part');
    try {
      const res = await this.get(encyclopediaUrl(version));
      if (!res.body) throw new Error('GameEye download had no body');
      const total = Number(res.headers.get('content-length')) || null;
      this.progress = { receivedBytes: 0, totalBytes: total };
      const body = Readable.fromWeb(res.body as WebReadableStream<Uint8Array>);
      body.on('data', (chunk: Buffer) => {
        if (this.progress) this.progress.receivedBytes += chunk.length;
      });
      await pipeline(body, createWriteStream(zipPath));
      await extractZipEntry(zipPath, 'encyclopedia.db', tmpDb);

      const check = new Database(tmpDb, { readonly: true, fileMustExist: true });
      let items = 0;
      let barcodes = 0;
      try {
        const tables = new Set(
          (check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name),
        );
        const missing = REQUIRED_TABLES.filter((t) => !tables.has(t));
        if (missing.length) throw new Error(`GameEye database is missing ${missing.join(', ')}; its format may have changed`);
        items = (check.prepare('SELECT count(*) AS n FROM items').get() as { n: number }).n;
        barcodes = (check.prepare('SELECT count(*) AS n FROM upcs').get() as { n: number }).n;
      } finally {
        check.close();
      }

      this.close();
      renameSync(tmpDb, this.dbPath);
      const meta: Meta = { version, downloadedAt: now, checkedAt: now, items, barcodes };
      writeFileSync(this.metaPath, JSON.stringify(meta));
    } finally {
      rmSync(zipPath, { force: true });
      rmSync(tmpDb, { force: true });
    }
  }

  /** Removes the local copy. */
  remove() {
    this.close();
    rmSync(this.dbPath, { force: true });
    rmSync(this.metaPath, { force: true });
    this.lastError = null;
  }
}

let active: GameEyeStore | null = null;

/** The store the provider reads; set when the app starts. */
export function useGameEyeStore(store: GameEyeStore | null) {
  if (active && active !== store) active.close();
  active = store;
}
export function gameEyeStore(): GameEyeStore | null {
  return active;
}

/**
 * Background updates: when the provider is enabled, checks GameEye's manifest every
 * `gameeyeUpdateDays` and downloads a newer database. Never throws.
 */
export function startGameEyeSync(
  store: GameEyeStore,
  settings: () => { gameeyeEnabled?: boolean | null; gameeyeUpdateDays?: number | null },
  log: { info: (o: object, msg: string) => void; warn: (o: object, msg: string) => void },
): () => void {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  // Exponential backoff after failures: 1 h, 2 h, 4 h ... up to a day.
  let failures = 0;
  let retryAt = 0;
  const run = async () => {
    try {
      const s = settings();
      if (s.gameeyeEnabled === true && Date.now() >= retryAt && store.isDue(s.gameeyeUpdateDays ?? 7)) {
        const before = store.meta()?.version ?? null;
        const st = await store.update();
        if (st.error) {
          failures++;
          retryAt = Date.now() + Math.min(24, 2 ** (failures - 1)) * 60 * 60 * 1000;
          if (failures === 1) log.warn({ err: st.error }, 'GameEye database update failed');
        } else {
          failures = 0;
          if (st.version !== before) log.info({ version: st.version, items: st.items }, 'GameEye database updated');
        }
      }
    } catch (err) {
      log.warn({ err: (err as Error).message }, 'GameEye database update failed');
    }
    if (!stopped) timer = setTimeout(run, 60 * 60 * 1000).unref();
  };
  timer = setTimeout(run, 60 * 1000).unref();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
