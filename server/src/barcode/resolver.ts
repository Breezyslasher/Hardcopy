import { desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { barcodeMatches, editions, works } from '../db/schema.js';
import { FORMATS, MediaType } from '../domain/media.js';
import { amiibo } from '../providers/amiibo.js';
import { discogs, homeRegion, isHomeCountry } from '../providers/discogs.js';
import { googlebooks } from '../providers/googlebooks.js';
import { igdb } from '../providers/igdb.js';
import { metron } from '../providers/metron.js';
import { musicbrainz } from '../providers/musicbrainz.js';
import { openlibrary } from '../providers/openlibrary.js';
import { tmdb } from '../providers/tmdb.js';
import { Candidate, type MetadataProvider, type ProviderContext } from '../providers/types.js';
import { upcitemdbLookup, type UpcProduct } from '../providers/upcitemdb.js';
import { blurayCom } from '../providers/unofficial/bluray-com/index.js';
import { gameeye } from '../providers/unofficial/gameeye/index.js';
import { regionOf } from '../providers/unofficial/gameeye/map.js';
import { type BarcodeInfo, classify, looksLikeComic } from './codes.js';
import { normalizeTitle, titleSimilarity } from './similarity.js';
import { gameFormatForPlatform, type ParsedTitle, parseProductTitle } from './title-parser.js';

/** At or above this, the UI offers a one-tap "Save". */
export const HIGH_CONFIDENCE = 0.85;
/** The only official pressing from the user's region among several sharing a barcode. */
const HOME_PRESSING = 0.86;

export const BarcodeMatch = z
  .object({
    source: z.string().describe('"local" for the barcode cache, otherwise the provider id'),
    confidence: z.number().min(0).max(1),
    editionId: z.number().int().nullable().describe('Set when the match is an edition already in the catalog'),
    candidate: Candidate,
  })
  .meta({ id: 'BarcodeMatch' });
export type BarcodeMatch = z.infer<typeof BarcodeMatch>;

export const ParsedTitleSchema = z.object({
  productName: z.string(),
  title: z.string(),
  year: z.number().int().nullable(),
  format: z.string().nullable(),
  markers: z.array(z.string()),
  seasons: z.array(z.number().int()),
  platform: z.string().nullable(),
  type: MediaType.nullable(),
});

export const BarcodeResolution = z
  .object({
    barcode: z.string().describe('Normalized barcode'),
    kind: z.enum(['isbn13', 'isbn10', 'ean13', 'upca', 'ean8', 'unknown']),
    validChecksum: z.boolean(),
    status: z
      .enum(['confident', 'ambiguous', 'none'])
      .describe('confident: one match at high confidence; ambiguous: pick from matches; none: manual entry'),
    matches: z.array(BarcodeMatch),
    parsedTitle: ParsedTitleSchema.nullable().describe('Present when a generic UPC lookup was used'),
    sourcesTried: z.array(z.string()),
    errors: z.array(z.object({ source: z.string(), message: z.string() })),
    addon: z.string().nullable().describe('5-digit add-on of a 17-digit comic / periodical code (issue, cover, printing)'),
    issueNeeded: z
      .boolean()
      .describe('A comic series barcode without its add-on: the matches are the series; ask for the issue number and resolve again with ?issue='),
  })
  .meta({ id: 'BarcodeResolution' });
export type BarcodeResolution = z.infer<typeof BarcodeResolution>;

export interface ResolverDeps {
  db: Db;
  ctx: ProviderContext;
  log?: (msg: string) => void;
  /** Swappable for tests. */
  upcLookup?: (ctx: ProviderContext, code: string) => Promise<UpcProduct[]>;
}

export interface ResolveOptions {
  type?: MediaType;
  /** Skip the local barcode cache and ask the remote sources (e.g. to find a missing cover). */
  remoteOnly?: boolean;
  /** Comic issue number, for a series barcode scanned without its add-on. */
  issue?: string;
}

const isCollected = (format: string | null | undefined) => !!format && format !== 'single_issue';

class Run {
  matches: BarcodeMatch[] = [];
  sourcesTried: string[] = [];
  errors: { source: string; message: string }[] = [];
  parsedTitle: BarcodeResolution['parsedTitle'] = null;

  constructor(
    public deps: ResolverDeps,
    public info: BarcodeInfo,
  ) {}

  /** Calls a provider; any failure is recorded and the chain continues. */
  async try<T>(source: string, fn: () => Promise<T>, fallback: T): Promise<T> {
    this.sourcesTried.push(source);
    try {
      return await fn();
    } catch (err) {
      const message = (err as Error).message;
      this.errors.push({ source, message });
      this.deps.log?.(`barcode resolver: ${source} failed for ${this.info.normalized}: ${message}`);
      return fallback;
    }
  }

  enabled(p: MetadataProvider) {
    return p.isEnabled(this.deps.ctx.settings);
  }
}

/** Step 0: the local barcode cache, plus editions already carrying this barcode. */
export function localMatches(db: Db, info: BarcodeInfo): BarcodeMatch[] {
  const codes = [...new Set([...info.variants, ...(info.isbn13 ? [info.isbn13] : [])])];
  const cached = db
    .select({ m: barcodeMatches, e: editions, w: works })
    .from(barcodeMatches)
    .innerJoin(editions, eq(editions.id, barcodeMatches.editionId))
    .innerJoin(works, eq(works.id, editions.workId))
    .where(inArray(barcodeMatches.barcode, codes))
    .orderBy(desc(barcodeMatches.confirmedByUser), desc(barcodeMatches.createdAt))
    .all();
  const seen = new Set(cached.map((r) => r.e.id));
  const direct = db
    .select({ e: editions, w: works })
    .from(editions)
    .innerJoin(works, eq(works.id, editions.workId))
    .where(inArray(editions.barcode, codes))
    .all()
    .filter((r) => !seen.has(r.e.id));

  const toMatch = (e: typeof editions.$inferSelect, w: typeof works.$inferSelect, confidence: number): BarcodeMatch => ({
    source: 'local',
    confidence,
    editionId: e.id,
    candidate: {
      source: 'local',
      sourceId: String(e.id),
      url: null,
      work: {
        type: w.type as MediaType,
        title: w.title,
        year: w.year,
        creators: w.creators,
        coverUrl: w.coverUrl,
        externalIds: w.externalIds,
      },
      edition: {
        format: e.format,
        barcode: e.barcode,
        catalogNumber: e.catalogNumber,
        region: e.region,
        publisher: e.publisher,
        releaseDate: e.releaseDate,
        editionName: e.editionName,
        discCount: e.discCount,
        coverUrl: e.coverUrl,
        externalIds: e.externalIds,
        details: e.details,
      },
    },
  });
  return [
    ...cached.map((r) => toMatch(r.e, r.w, r.m.confirmedByUser ? 1 : 0.9)),
    ...direct.map((r) => toMatch(r.e, r.w, 0.9)),
  ];
}

const coverOf = (c: Candidate) => c.edition?.coverUrl ?? c.work.coverUrl ?? null;

async function isbnChain(run: Run, isbn: string, type: MediaType | undefined) {
  // ISBN identifies the edition, so the first source to answer is trusted. A
  // later source is only asked when that answer has no cover, and then lends
  // its cover (and its comic / manga type, when no type was chosen).
  const hits: { p: MetadataProvider; c: Candidate }[] = [];
  // Google Books knows newer releases, covers and separate volumes better, but
  // without a key its shared quota often refuses requests: it goes first only
  // when a key is set.
  const order = run.deps.ctx.settings.googleBooksApiKey ? [googlebooks, openlibrary] : [openlibrary, googlebooks];
  // "Comics & Graphic Novels" covers manga too, and a result can lack the publisher that
  // tells them apart, so without a chosen type a "comic" answer is checked against the
  // other source. Manga beats comic, comic beats book.
  const rank = { book: 0, comic: 1, manga: 2 } as Record<string, number>;
  for (const p of order) {
    if (!run.enabled(p)) continue;
    if (hits[0] && coverOf(hits[0].c) && (type || hits[0].c.work.type !== 'comic')) break;
    const found = await run.try(p.id, () => p.lookupBarcode!(run.deps.ctx, isbn, { type }), []);
    if (found[0]) hits.push({ p, c: found[0] });
  }
  const first = hits[0];
  if (!first) return;
  let candidate = first.c;
  const other = hits[1]?.c;
  if (other && !type && (rank[other.work.type] ?? 0) > (rank[candidate.work.type] ?? 0)) {
    // Same lookup again with the other source's type (served from cache).
    const again = await run.try(first.p.id, () => first.p.lookupBarcode!(run.deps.ctx, isbn, { type: other.work.type }), []);
    if (again[0]) candidate = again[0];
  }
  const img = coverOf(candidate) ?? (other ? coverOf(other) : null);
  if (img && !coverOf(candidate)) {
    candidate = {
      ...candidate,
      work: { ...candidate.work, coverUrl: candidate.work.coverUrl ?? img },
      edition: candidate.edition ? { ...candidate.edition, coverUrl: img } : candidate.edition,
    };
  }
  run.matches.push({ source: first.p.id, confidence: 0.95, editionId: null, candidate });
}

/**
 * Comics: Metron. 17 digits find the exact issue and cover; 12 digits find the
 * series, narrowed to `issue` when the user gave it.
 */
async function comicChain(run: Run, info: BarcodeInfo, issue: string | undefined) {
  if (!run.enabled(metron)) return;
  const found = await run.try(metron.id, () => metron.lookupBarcode!(run.deps.ctx, info.normalized, { type: 'comic', issue }), []);
  if (!found.length) return;
  const single = found.length === 1;
  // Exact: the full code matched (the candidate carries it); else one issue of the series by number.
  const confidence = single ? (found[0]!.edition?.barcode ? 0.95 : issue || info.addon ? 0.88 : 0.6) : 0.6;
  run.matches.push(...found.map((candidate) => ({ source: metron.id, confidence, editionId: null, candidate })));
}

async function musicChain(run: Run, code: string) {
  for (const [p, unique, multiple] of [
    [discogs, 0.9, 0.7],
    [musicbrainz, 0.85, 0.65],
  ] as const) {
    if (!run.enabled(p)) continue;
    const found = await run.try(p.id, () => p.lookupBarcode!(run.deps.ctx, code, {}), []);
    if (found.length) {
      // Several pressings can share a barcode: return them all as a pick list.
      // When exactly one is an official release from the user's region, it is
      // picked (the others stay on the list behind it).
      const region = homeRegion(run.deps.ctx.settings);
      const home = found.filter(
        (c) => isHomeCountry(c.edition?.details?.country as string | undefined, region) && !/unofficial/i.test(c.edition?.editionName ?? ''),
      );
      const pick = found.length > 1 && home.length === 1 ? home[0] : null;
      run.matches.push(
        ...found.slice(0, 10).map((candidate) => ({
          source: p.id,
          confidence: found.length === 1 ? unique : candidate === pick ? HOME_PRESSING : multiple,
          editionId: null,
          candidate,
        })),
      );
      if (pick && !found.slice(0, 10).includes(pick)) run.matches.push({ source: p.id, confidence: HOME_PRESSING, editionId: null, candidate: pick });
      return;
    }
  }
}

function editionFromParsed(parsed: ParsedTitle, type: MediaType, run: Run) {
  const markerFlags: Record<string, unknown> = {};
  if (type === 'movie' || type === 'tv') {
    if (parsed.markers.includes('Steelbook')) markerFlags.steelbook = true;
    if (parsed.markers.includes('Slipcover')) markerFlags.slipcover = true;
    if (type === 'movie' && parsed.markers.includes('Digibook')) markerFlags.digibook = true;
  }
  if (type === 'tv') {
    if (parsed.seasons.length) markerFlags.seasons = parsed.seasons;
    if (parsed.completeSeries) markerFlags.completeSeries = true;
  }
  const editionName = parsed.markers.filter((m) => m !== 'Complete Series').join(', ') || null;
  if (type === 'hardware' || type === 'toys' || type === 'cards') {
    const allowed = FORMATS[type] as readonly string[];
    const details: Record<string, unknown> =
      type === 'hardware'
        ? { ...(parsed.platform ? { platform: parsed.platform } : {}) }
        : type === 'toys'
          ? {
              ...(parsed.toyLine ? { line: parsed.toyLine } : {}),
              ...(parsed.series ? { series: parsed.series } : {}),
              ...(parsed.platform ? { platform: parsed.platform } : {}),
            }
          : {};
    return {
      format: parsed.format && allowed.includes(parsed.format) ? parsed.format : type === 'cards' ? 'sealed' : undefined,
      barcode: run.info.normalized,
      region: run.info.regionHint,
      editionName,
      details,
    };
  }
  if (type === 'game') {
    return {
      format: gameFormatForPlatform(parsed.platform),
      barcode: run.info.normalized,
      region: run.info.regionHint,
      editionName,
      details: parsed.platform ? { platform: parsed.platform } : {},
    };
  }
  // A format from the product name that does not fit the chosen type (a CD scanned as TV) is
  // left for the user to pick rather than saved and rejected.
  const allowed = FORMATS[type] as readonly string[] | null;
  return {
    format: parsed.format && (!allowed || allowed.includes(parsed.format)) ? parsed.format : undefined,
    barcode: run.info.normalized,
    editionName,
    details: markerFlags,
  };
}

/**
 * Unofficial Blu-ray.com step (movies / TV): exact disc edition. The work is
 * enriched from TMDB when a close title match exists, since TMDB is the source
 * for cast, plot and posters.
 */
async function blurayChain(run: Run, code: string) {
  if (!run.enabled(blurayCom)) return;
  const found = await run.try(blurayCom.id, () => blurayCom.lookupBarcode!(run.deps.ctx, code, {}), []);
  if (!found.length) return;
  // One barcode can be listed in several countries (e.g. the US and Canadian release).
  // When exactly one listing is from the user's country and every other one is known to be
  // from elsewhere, that one opens directly. Listings without a country (a 4K + Blu-ray combo
  // listed twice, say) stay a pick list.
  const region = homeRegion(run.deps.ctx.settings);
  const countryOf = (c: Candidate) => (c.edition?.details?.country as string | undefined) ?? null;
  const isHome = (c: Candidate) => {
    const country = countryOf(c);
    return !!country && (country === region || (region === 'GB' && country === 'UK') || isHomeCountry(country, region));
  };
  const home = found.filter(isHome);
  const pick = found.length > 1 && home.length === 1 && found.every((c) => c === home[0] || (countryOf(c) && !isHome(c))) ? home[0] : null;
  const ordered = pick ? [pick, ...found.filter((c) => c !== pick)] : found;
  for (const original of ordered.slice(0, 10)) {
    const confidence = found.length === 1 ? 0.95 : original === pick ? 0.9 : 0.75;
    const candidate = asTvWhenSeason(original);
    let work = candidate.work;
    let edition = candidate.edition;
    if (run.enabled(tmdb)) {
      const bestOf = async (type: MediaType) => {
        const results = await run.try(
          tmdb.id,
          () => tmdb.search!(run.deps.ctx, work.title, { type, year: work.year ?? undefined, limit: 3 }),
          [],
        );
        const best = results
          .map((c) => ({ c, sim: titleSimilarity(work.title, c.work.title) + (c.work.year === work.year ? 0.1 : 0) }))
          .sort((a, b) => b.sim - a.sim)[0];
        return best && best.sim >= 0.85 ? best.c : null;
      };
      let match = await bestOf(work.type);
      // Blu-ray.com has no TV flag, and a miniseries ("Band of Brothers") has a single year
      // and no season in its title: a movie TMDB does not know is checked as a show.
      if (!match && work.type === 'movie') {
        match = await bestOf('tv');
        if (match && edition) {
          const details = { ...(edition.details ?? {}) };
          delete details.digibook;
          edition = { ...edition, details };
        }
      }
      if (match) work = { ...match.work, coverUrl: match.work.coverUrl ?? work.coverUrl };
    }
    run.matches.push({ source: blurayCom.id, confidence, editionId: null, candidate: { ...candidate, work, edition } });
  }
}

/**
 * Unofficial GameEye step (games, consoles, controllers, accessories, toys-to-life): a
 * barcode lookup in the local copy of GameEye's database, no network. Each GameEye item is
 * one release (region, platform, edition), so a unique hit is the exact edition. With IGDB
 * set up, a game's work is taken from IGDB when the title matches closely, so its releases
 * on several platforms share one work with summary and genres.
 */
async function gameeyeChain(run: Run, code: string, type: MediaType | undefined) {
  if (!run.enabled(gameeye)) return;
  const found = await run.try(gameeye.id, () => gameeye.lookupBarcode!(run.deps.ctx, code, { type }), []);
  if (!found.length) return;
  // A name and platform for the barcode without an item: a starting point to confirm.
  if (found.length === 1 && found[0]!.sourceId.startsWith('upc:')) {
    run.matches.push({ source: gameeye.id, confidence: 0.7, editionId: null, candidate: await withIgdbWork(run, found[0]!) });
    return;
  }
  // One barcode can cover a game's releases in several countries (a US and a UAE Switch
  // release, say), or a reprint ("Platinum Hits"). The one official release from the user's
  // own region opens directly; the rest stay on the list. Codes shared by dozens of items are
  // placeholder barcodes and only offered as a list.
  const iso = homeRegion(run.deps.ctx.settings);
  const home = regionOf(iso, null);
  const plain = (c: Candidate) => c.edition?.region === home && !/not for resale|promo|demo|prototype/i.test(c.edition?.editionName ?? '');
  const homeOnes = found.filter(plain);
  const pick = found.length > 1 && found.length <= 10 && homeOnes.length === 1 ? homeOnes[0]! : null;
  const ordered = (pick ? [pick, ...found.filter((c) => c !== pick)] : found).slice(0, 10);
  const enriched = new Map<string, Candidate['work']>();
  for (const c of ordered) {
    const confidence = found.length === 1 ? 0.95 : c === pick ? 0.9 : found.length > 10 ? 0.5 : 0.7;
    // IGDB is asked once per distinct title, for the first few.
    const key = `${c.work.type}|${normalizeTitle(c.work.title)}`;
    let candidate = c;
    if (enriched.has(key)) candidate = { ...c, work: enriched.get(key)! };
    else if (enriched.size < 3) {
      candidate = await withIgdbWork(run, c);
      enriched.set(key, candidate.work);
    }
    run.matches.push({ source: gameeye.id, confidence, editionId: null, candidate });
  }
}

/** A GameEye game with its work from IGDB, when IGDB is set up and has the same title. */
async function withIgdbWork(run: Run, c: Candidate): Promise<Candidate> {
  if (c.work.type !== 'game' || !run.enabled(igdb)) return c;
  const platform = c.edition?.details?.platform as string | undefined;
  const results = await run.try(igdb.id, () => igdb.search!(run.deps.ctx, c.work.title, { type: 'game', platform, limit: 5 }), []);
  const best = results
    .map((r) => ({ r, sim: titleSimilarity(c.work.title, r.work.title) + (c.work.year && r.work.year === c.work.year ? 0.05 : 0) }))
    .sort((a, b) => b.sim - a.sim)[0];
  if (!best || best.sim < 0.9) return c;
  const work = best.r.work;
  return {
    ...c,
    work: {
      ...work,
      coverUrl: work.coverUrl ?? c.work.coverUrl,
      creators: work.creators?.length ? work.creators : c.work.creators,
      externalIds: { ...(c.work.externalIds ?? {}), ...(work.externalIds ?? {}) },
      metadata: { ...(c.work.metadata ?? {}), ...(work.metadata ?? {}) },
    },
    edition: c.edition && { ...c.edition, publisher: c.edition.publisher ?? best.r.edition?.publisher ?? null },
  };
}

/**
 * Blu-ray.com barcode results have no TV flag. A season set is known by its year range
 * (handled in the provider) or its title ("Community: The Complete First Season"). It
 * becomes a TV work under the show's own name, with the seasons on the edition.
 */
export function asTvWhenSeason(c: Candidate): Candidate {
  const parsed = parseProductTitle(c.work.title);
  // The provider already files a release as TV when its year is a range; the title then
  // still needs the show's name split from the season.
  if (c.work.type !== 'tv' && (c.work.type !== 'movie' || parsed.type !== 'tv')) return c;
  if (c.work.type === 'tv' && parsed.title === c.work.title) return c;
  const details = { ...(c.edition?.details ?? {}) };
  delete details.digibook;
  if (parsed.seasons.length) details.seasons = parsed.seasons;
  if (parsed.completeSeries) details.completeSeries = true;
  const sep = c.work.title.indexOf(parsed.title) === 0 ? c.work.title.slice(parsed.title.length).replace(/^[\s:\-–|]+/, '').trim() : '';
  return {
    ...c,
    work: { ...c.work, type: 'tv', title: parsed.title },
    edition: c.edition && { ...c.edition, editionName: c.edition.editionName ?? (sep || null), details },
  };
}

/** Generic UPC lookup -> title parser -> TMDB / IGDB match. */
async function upcChain(run: Run, code: string, hint: MediaType | undefined) {
  const lookup = run.deps.upcLookup ?? upcitemdbLookup;
  const products = await run.try('upcitemdb', () => lookup(run.deps.ctx, code), []);
  const product = products[0];
  if (!product) return;
  const parsed = parseProductTitle(product.title);
  run.parsedTitle = {
    productName: product.title,
    title: parsed.title,
    year: parsed.year,
    format: parsed.format,
    markers: parsed.markers,
    seasons: parsed.seasons,
    platform: parsed.platform,
    type: parsed.type,
  };
  const type: MediaType = hint ?? parsed.type ?? 'other';
  const edition = editionFromParsed(parsed, type, run);

  let provider: MetadataProvider | null = null;
  if ((type === 'movie' || type === 'tv') && run.enabled(tmdb)) provider = tmdb;
  if (type === 'game' && run.enabled(igdb)) provider = igdb;

  if (provider) {
    const results = await run.try(
      provider.id,
      () =>
        provider.search!(run.deps.ctx, parsed.title, {
          type,
          year: parsed.year ?? undefined,
          platform: parsed.platform ?? undefined,
          limit: 5,
        }),
      [],
    );
    const scored = results
      .map((c) => {
        const sim = titleSimilarity(parsed.title, c.work.title);
        const yearBonus = parsed.year && c.work.year === parsed.year ? 0.1 : 0;
        const platformBonus =
          parsed.platform && ((c.work.metadata?.platforms as string[] | undefined) ?? []).includes(parsed.platform)
            ? 0.05
            : 0;
        return { c, score: Math.min(0.8, 0.35 + 0.4 * sim + yearBonus + platformBonus), sim };
      })
      .filter((x) => x.sim >= 0.5)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
    // One clear winner: exactly one result has the product's exact title (and its year, when the
    // product name has one). A remake or reboot with the same title keeps the pick list.
    const exact = results.filter((c) => normalizeTitle(c.work.title) === normalizeTitle(parsed.title));
    const winner =
      (type === 'movie' || type === 'tv') && exact.length === 1 && (!parsed.year || exact[0]!.work.year === parsed.year) ? exact[0] : null;
    if (winner) {
      for (const x of scored) if (x.c === winner) x.score = HIGH_CONFIDENCE;
      scored.sort((a, b) => b.score - a.score);
    }
    if (scored.length) {
      for (const { c, score } of scored) {
        run.matches.push({
          source: provider.id,
          confidence: Number(score.toFixed(2)),
          editionId: null,
          candidate: {
            ...c,
            edition: { ...edition, ...c.edition, details: { ...edition.details, ...(c.edition?.details ?? {}) } },
          },
        });
      }
      return;
    }
  }

  if (type === 'comic' && isCollected(parsed.format) && (await collectedComicChain(run, parsed, edition))) return;
  if (type === 'toys' && parsed.toyLine === 'amiibo' && (await amiiboChain(run, parsed, edition))) return;

  // No metadata match: offer the parsed product name as a pre-filled starting point.
  run.matches.push({
    source: product.source,
    confidence: 0.3,
    editionId: null,
    candidate: {
      source: product.source,
      sourceId: code,
      url: null,
      work: { type, title: parsed.title, year: parsed.year, creators: [], coverUrl: product.imageUrl, externalIds: {} },
      edition: { ...edition, coverUrl: product.imageUrl },
    },
  });
}

/**
 * An amiibo's retail name ("Link amiibo - The Legend of Zelda Series") names the figure and its
 * series. AmiiboAPI lists every amiibo with its image: the one whose name and series fit is
 * offered, keeping the scanned barcode and the package's format (figure or card).
 */
async function amiiboChain(run: Run, parsed: ParsedTitle, edition: ReturnType<typeof editionFromParsed>): Promise<boolean> {
  if (!run.enabled(amiibo)) return false;
  const found = await run.try(amiibo.id, () => amiibo.search!(run.deps.ctx, parsed.title, { type: 'toys', limit: 20 }), []);
  const series = parsed.series ? normalizeTitle(parsed.series) : null;
  const scored = found
    .map((c) => {
      const sim = titleSimilarity(parsed.title, c.work.title);
      const s = normalizeTitle(String(c.edition?.details?.series ?? ''));
      const sameSeries = !!series && !!s && (s.includes(series) || series.includes(s));
      const sameKind = !edition.format || c.edition?.format === edition.format;
      return { c, score: sim + (sameSeries ? 0.15 : 0) + (sameKind ? 0.05 : 0) };
    })
    .filter((x) => titleSimilarity(parsed.title, x.c.work.title) >= 0.8)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
  if (!scored.length) return false;
  const top = scored[0]!;
  const unique = scored.length === 1 || top.score - scored[1]!.score >= 0.1;
  for (const { c } of scored) {
    run.matches.push({
      source: amiibo.id,
      confidence: c === top.c && unique ? 0.85 : 0.6,
      editionId: null,
      candidate: {
        ...c,
        edition: {
          ...(c.edition ?? {}),
          barcode: edition.barcode,
          format: edition.format ?? c.edition?.format,
          // AmiiboAPI's series and character win over the ones read from the package name.
          details: { ...(edition.details as Record<string, unknown>), ...(c.edition?.details ?? {}) },
        },
      },
    });
  }
  return true;
}

const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'vol', 'volume']);
const words = (s: string) => normalizeTitle(s).split(' ').filter((w) => w && !STOP.has(w));

/**
 * How well a book result explains a shop's product name, which often runs title and creators
 * together and adds stray words ("Batman Harvest The Chalice Dixon Van Fleet"). The result's
 * own title must be (nearly) all in the name, and its title and creators together must account
 * for at least half of the name's words. Null when it does not fit.
 */
export function productFit(name: string, c: Candidate): number | null {
  const q = new Set(words(name));
  const title = words(c.work.title);
  if (!q.size || !title.length) return null;
  const titleCover = title.filter((w) => q.has(w)).length / title.length;
  const known = new Set([...title, ...(c.work.creators ?? []).flatMap(words)]);
  const explained = [...q].filter((w) => known.has(w)).length / q.size;
  return titleCover >= 0.75 && explained >= 0.5 ? explained : null;
}

/**
 * A trade paperback or hardcover found by UPC usually has an ISBN too, so the book sources
 * know it by title. Google Books (with a key) ranks loosely and is asked first; Open Library
 * needs every word to match, so it is asked again without one word at a time, a few times.
 */
async function collectedComicChain(run: Run, parsed: ParsedTitle, edition: ReturnType<typeof editionFromParsed>): Promise<boolean> {
  const name = parsed.title;
  const fits: { c: Candidate; fit: number }[] = [];
  const consider = (found: Candidate[]) => {
    for (const c of found) {
      const fit = productFit(name, c);
      if (fit !== null && !fits.some((f) => f.c.source === c.source && f.c.sourceId === c.sourceId)) fits.push({ c, fit });
    }
    return fits.length > 0;
  };
  const search = (p: MetadataProvider, q: string) => run.try(p.id, () => p.search!(run.deps.ctx, q, { type: 'comic', limit: 10 }), []);

  if (run.enabled(googlebooks) && run.deps.ctx.settings.googleBooksApiKey) consider(await search(googlebooks, name));
  if (!fits.length && run.enabled(openlibrary)) {
    const w = name.split(/\s+/);
    const drops = w.length > 2 ? w.map((x, i) => (STOP.has(x.toLowerCase()) ? null : [...w.slice(0, i), ...w.slice(i + 1)].join(' '))) : [];
    const queries = [name, ...drops.filter((q): q is string => !!q)].slice(0, 5);
    for (const q of queries) if (consider(await search(openlibrary, q))) break;
  }
  if (!fits.length) return false;

  fits.sort((a, b) => b.fit - a.fit);
  for (const { c, fit } of fits.slice(0, 3)) {
    run.matches.push({
      source: c.source,
      // A title match, not a barcode match: always shown for confirmation.
      confidence: Number(Math.min(0.75, 0.4 + 0.4 * fit).toFixed(2)),
      editionId: null,
      candidate: {
        ...c,
        work: { ...c.work, type: 'comic' },
        edition: {
          ...(c.edition ?? {}),
          ...edition,
          coverUrl: c.edition?.coverUrl ?? c.work.coverUrl ?? null,
          details: { ...(c.edition?.details ?? {}), ...edition.details },
        },
      },
    });
  }
  return true;
}

/**
 * Resolves a scanned barcode to an edition. Runs the chain for the media type
 * and stops at the first source that answers. Never throws for provider failures.
 */
export async function resolveBarcode(deps: ResolverDeps, code: string, opts: ResolveOptions = {}): Promise<BarcodeResolution> {
  const info = classify(code);
  const run = new Run(deps, info);
  const type = opts.type;

  // A comic UPC without its add-on names the series, not an issue: anything
  // saved under it is only a guess, and the sources are asked as well.
  // Trade paperbacks and hardcovers carry a plain UPC of their own, which names the book
  // itself: one saved as a collected edition is trusted like any other saved barcode.
  const comic = looksLikeComic(info) && (!type || type === 'comic');
  let seriesOnly = comic && !info.addon;
  if (!opts.remoteOnly) {
    run.sourcesTried.push('local');
    const local = localMatches(deps.db, info);
    if (seriesOnly && local.some((m) => isCollected(m.candidate.edition?.format))) seriesOnly = false;
    run.matches.push(...(seriesOnly ? local.map((m) => ({ ...m, confidence: Math.min(m.confidence, 0.6) })) : local));
  }

  if ((!run.matches.length || seriesOnly) && info.normalized.length >= 8) {
    const isIsbn = info.kind === 'isbn13' || info.kind === 'isbn10';
    if (comic) {
      await comicChain(run, info, opts.issue);
      if (!run.matches.length) await upcChain(run, info.normalized.slice(0, 12), type ?? 'comic');
    } else if (isIsbn && (!type || type === 'book' || type === 'manga' || type === 'comic')) {
      await isbnChain(run, info.isbn13!, type);
    } else if (type === 'music') {
      await musicChain(run, info.normalized);
    } else if (type === 'movie' || type === 'tv') {
      await blurayChain(run, info.normalized);
      if (!run.matches.length) await upcChain(run, info.normalized, type);
    } else if (type === 'game' || type === 'hardware' || type === 'toys' || type === 'other') {
      // GameEye is a local lookup: no request is spent when it knows the barcode.
      await gameeyeChain(run, info.normalized, type);
      if (!run.matches.length) await upcChain(run, info.normalized, type);
    } else if (type === 'comic' || type === 'cards') {
      await upcChain(run, info.normalized, type);
    } else if (!type) {
      // Unknown type: GameEye is a local lookup, so it costs nothing to ask first. Then music
      // sources, which answer barcode queries directly.
      await gameeyeChain(run, info.normalized, undefined);
      if (!run.matches.length) await musicChain(run, info.normalized);
      // Blu-ray.com answers disc barcodes directly, so it goes before the generic UPC lookup.
      if (!run.matches.length) await blurayChain(run, info.normalized);
      if (!run.matches.length) await upcChain(run, info.normalized, undefined);
    }
  }

  const matches = run.matches.sort((a, b) => b.confidence - a.confidence);
  const top = matches[0];
  const status: BarcodeResolution['status'] = !top
    ? 'none'
    : top.confidence >= HIGH_CONFIDENCE && (matches.length === 1 || matches[1]!.confidence < HIGH_CONFIDENCE)
      ? 'confident'
      : 'ambiguous';

  return {
    barcode: info.normalized,
    kind: info.kind,
    validChecksum: info.valid,
    status,
    matches,
    parsedTitle: run.parsedTitle,
    sourcesTried: [...new Set(run.sourcesTried)],
    errors: run.errors,
    addon: info.addon,
    // A product name such as "... TP" or "... HC" shows a collected edition: there is no issue to ask for.
    issueNeeded:
      seriesOnly &&
      !opts.issue &&
      status !== 'confident' &&
      run.enabled(metron) &&
      !(run.parsedTitle?.type === 'comic' && isCollected(run.parsedTitle.format)),
  };
}
