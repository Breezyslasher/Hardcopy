import type { Candidate } from '../../types.js';
import { compact, ids } from '../../types.js';
import type { BlurayItem, BlurayProduct, BlurayRelease, Num } from './types.js';

/** A number from the API, which sends most of them as strings. */
function num(v: Num | undefined | null): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}
const flag = (v: Num | undefined) => num(v) === 1;

/** Format suffixes Blu-ray.com appends to product titles ("Now You See Me 4K"). */
const TITLE_FORMAT = /\s+(4K|3D|Blu-ray|DVD)$/i;

/** Combines a separated leading article ("The") with the sortable title, minus a format suffix. */
function fullTitle(item: BlurayItem): string {
  const title = (item.title ?? '').trim().replace(TITLE_FORMAT, '');
  const the = (item.the ?? '').trim();
  return the ? `${the} ${title}` : title;
}

/** First year of "YYYY" or "YYYY-YYYY". */
function parseYear(year: string | undefined): number | null {
  const m = (year ?? '').match(/\b(1[89]\d\d|2[01]\d\d)\b/);
  return m ? Number(m[1]) : null;
}

/**
 * Blu-ray.com category ids, as the My Movies app defines them (its category classes pair
 * 7 with "Blu-ray" and 21 with "DVD"). 4K and 3D discs are in the Blu-ray category and
 * are told apart by their flags or title suffix.
 */
const CATEGORY_BLURAY = 7;
const CATEGORY_DVD = 21;

/**
 * Hardcopy format from the product URL slug, refined by the UHD/3D flags. The
 * slug is the most reliable signal the app exposes (e.g.
 * ".../The-Matrix-4K-Blu-ray/..."); the numeric media/category ids have no
 * public lookup table.
 */
export function formatFromRelease(item: BlurayItem): string | null {
  if (flag(item.ultrahd)) return '4k_uhd';
  if (flag(item['3d'])) return 'bluray_3d';
  // Barcode results can lack both the flags and the URL; the title suffix still says.
  const suffix = TITLE_FORMAT.exec((item.title ?? '').trim())?.[1]?.toLowerCase();
  if (suffix === '4k') return '4k_uhd';
  if (suffix === '3d') return 'bluray_3d';
  if (suffix === 'dvd') return 'dvd';
  const slug = decodeURIComponent(item.url ?? '').toLowerCase();
  if (/\b4k\b|\buhd\b/.test(slug)) return '4k_uhd';
  if (/\b3d\b/.test(slug)) return 'bluray_3d';
  if (/hd-dvd|hddvd/.test(slug)) return 'hd_dvd';
  if (/\bdvd\b/.test(slug)) return 'dvd';
  if (/\bvhs\b/.test(slug)) return 'vhs';
  if (/blu-ray|bluray/.test(slug)) return 'bluray';
  // Barcode results carry the category, which separates DVDs from Blu-rays.
  const category = num(item.categoryid);
  if (category === CATEGORY_DVD) return 'dvd';
  if (category === CATEGORY_BLURAY) return 'bluray';
  return null;
}

/** Disc regions from the `regions` bitmask (1=A, 2=B, 4=C). */
function regionLabel(raw: Num | undefined): string | null {
  const regions = num(raw);
  if (!regions || regions < 0) return null;
  const parts = [[1, 'A'], [2, 'B'], [4, 'C']].filter(([bit]) => regions & (bit as number)).map(([, l]) => l);
  if (!parts.length) return null;
  return parts.length === 3 ? 'A/B/C' : parts.join('/');
}

/**
 * The API returns a small thumbnail (`…/covers/<id>_medium.jpg`, about 156x186; DVDs use `dvdcovers/`). The same
 * folder has the full front of the case as `<id>_front.jpg` (about 400x480), which is what
 * a shelf of cases should show.
 */
export function frontCover(url: string | undefined | null): string | null {
  if (!url) return null;
  // Blu-ray covers live in `covers/`, DVD covers in `dvdcovers/`.
  return url.replace(/(\/(?:dvd)?covers\/\d+)_(?:small|medium|large)\.jpg$/, '$1_front.jpg');
}

/** Product detail links through a redirect (`…/link/mobile.php?t=…&url=<page>`); keep the page itself. */
export function pageUrl(url: string | undefined | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const inner = /\/link\/[\w.]+\.php$/.test(u.pathname) ? u.searchParams.get('url') : null;
    return inner && /^https:\/\/(www\.)?blu-ray\.com\//.test(inner) ? inner : url;
  } catch {
    return url;
  }
}

const steelbookLike = (text: string) => /steel\s*book/i.test(text);
const digibookLike = (text: string) => /digi\s*book|digipack|digipak/i.test(text);

function baseRelease(item: BlurayItem, upc: string | null): BlurayRelease {
  const ctid = item.ctid ?? item.categoryid;
  const id = item.pid !== undefined ? `${item.pid}${ctid !== undefined ? `/${ctid}` : ''}` : String(item.gpid ?? '');
  const title = fullTitle(item);
  const edition = (item.edition ?? '').replace(/&quot;/g, '"').trim() || null;
  const text = `${title} ${edition ?? ''}`;
  const slip = flag(item.slipcover) || flag(item.slipbox);
  const ts = num(item.releasetimestamp);
  const releaseDate = ts ? new Date(ts * 1000).toISOString().slice(0, 10) : null;
  const discs = num(item.numdiscs);
  return {
    id,
    url: pageUrl(item.url),
    title,
    year: parseYear(item.year),
    format: formatFromRelease(item),
    editionName: edition,
    steelbook: steelbookLike(text),
    digibook: digibookLike(text),
    slipcover: slip,
    region: regionLabel(item.regions),
    country: item.countrycode || null,
    studio: (item.studio ?? '').replace(/&quot;/g, '"').trim() || null,
    releaseDate,
    discCount: discs && discs > 0 ? discs : null,
    upc,
    coverUrl: frontCover(item.coverurl0),
    retailerExclusive: (num(item.retailerexclusiveid) ?? 0) > 0 ? 'Retailer exclusive' : null,
    // Barcode results have no TV flag, but a season set's year is a range ("2009-2010"). So is
    // a movie set's ("The Terminator / Terminator: Genisys", "The Skywalker Saga"): one that
    // names several films, or calls itself a saga or trilogy, stays a movie.
    isTv:
      flag(item.tv) ||
      flag(item.tvseries) ||
      (/\b\d{4}\s*-\s*(\d{4})?\s*$/.test(item.year ?? '') && !MOVIE_SET.test(item.title ?? '')),
  };
}

/** One barcode-search item -> release. The scanned barcode is the UPC for every item. */
export function releaseFromItem(item: BlurayItem, upc: string): BlurayRelease | null {
  if (!item || (item.pid === undefined && item.gpid === undefined)) return null;
  const r = baseRelease(item, upc);
  return r.title ? r : null;
}

/** Full product detail -> release. */
export function mapProductDetail(product: BlurayProduct): BlurayRelease {
  const r = baseRelease(product, product.gtin ?? null);
  if (num(product.discs?.num) && !r.discCount) r.discCount = num(product.discs?.num);
  if (product.releasedate && !r.releaseDate) r.releaseDate = product.releasedate.slice(0, 10);
  if (product.packaging) {
    r.slipcover = r.slipcover || flag(product.packaging.slip) || flag(product.packaging.slipbox);
    if (product.packaging.case) {
      r.steelbook = r.steelbook || steelbookLike(product.packaging.case);
      r.digibook = r.digibook || digibookLike(product.packaging.case);
    }
  }
  return r;
}

/** Titles of multi-film sets: "A / B", sagas, trilogies, "Double Feature", "4-Movie Collection". */
const MOVIE_SET =
  /\s\/\s|\bsaga\b|\b(tri|quadri|penta|hexa|septa|octa)logy\b|\b(double|triple)\s+feature\b|\b(\d+|two|three|four|five|six|seven|eight|nine)[\s-]*(movie|film)s?\b|\b(movie|film)\s+(collection|set)\b|\bgift\s+set\b/i;

/** Edition data comes from Blu-ray.com; the work is later enriched from TMDB when possible. */
export function toCandidate(r: BlurayRelease): Candidate {
  const type = r.isTv ? 'tv' : 'movie';
  const details: Record<string, unknown> = compact({
    steelbook: r.steelbook || undefined,
    slipcover: r.slipcover || undefined,
    country: r.country,
    retailerExclusive: r.retailerExclusive,
  });
  if (type === 'movie' && r.digibook) details.digibook = true;
  return {
    source: 'bluray_com',
    sourceId: r.id,
    url: r.url,
    work: { type, title: r.title, year: r.year, creators: [], coverUrl: r.coverUrl, externalIds: {} },
    edition: compact({
      format: r.format,
      barcode: r.upc,
      region: r.region,
      publisher: r.studio,
      releaseDate: r.releaseDate,
      editionName: r.editionName,
      discCount: r.discCount,
      coverUrl: r.coverUrl,
      externalIds: ids({ bluray_com: r.id, bluray_com_url: r.url }),
      details,
    }),
  };
}
