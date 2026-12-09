import type { Candidate } from '../../types.js';
import { compact, ids } from '../../types.js';
import type { BlurayItem, BlurayProduct, BlurayRelease } from './types.js';

/** Combines a separated leading article ("The") with the sortable title. */
function fullTitle(item: BlurayItem): string {
  const title = (item.title ?? '').trim();
  const the = (item.the ?? '').trim();
  return the ? `${the} ${title}` : title;
}

/** First year of "YYYY" or "YYYY-YYYY". */
function parseYear(year: string | undefined): number | null {
  const m = (year ?? '').match(/\b(1[89]\d\d|2[01]\d\d)\b/);
  return m ? Number(m[1]) : null;
}

/**
 * Hardcopy format from the product URL slug, refined by the UHD/3D flags. The
 * slug is the most reliable signal the app exposes (e.g.
 * ".../The-Matrix-4K-Blu-ray/..."); the numeric media/category ids have no
 * public lookup table.
 */
export function formatFromRelease(item: BlurayItem): string | null {
  if (item.ultrahd === 1) return '4k_uhd';
  if (item['3d'] === 1) return 'bluray_3d';
  const slug = decodeURIComponent(item.url ?? '').toLowerCase();
  if (/\b4k\b|\buhd\b/.test(slug)) return '4k_uhd';
  if (/\b3d\b/.test(slug)) return 'bluray_3d';
  if (/hd-dvd|hddvd/.test(slug)) return 'hddvd';
  if (/\bdvd\b/.test(slug)) return 'dvd';
  if (/\bvhs\b/.test(slug)) return 'vhs';
  if (/blu-ray|bluray/.test(slug)) return 'bluray';
  return null;
}

/** Disc regions from the `regions` bitmask (1=A, 2=B, 4=C). */
function regionLabel(regions: number | undefined): string | null {
  if (!regions || regions < 0) return null;
  const parts = [[1, 'A'], [2, 'B'], [4, 'C']].filter(([bit]) => regions & (bit as number)).map(([, l]) => l);
  if (!parts.length) return null;
  return parts.length === 3 ? 'A/B/C' : parts.join('/');
}

const steelbookLike = (text: string) => /steel\s*book/i.test(text);
const digibookLike = (text: string) => /digi\s*book|digipack|digipak/i.test(text);

function baseRelease(item: BlurayItem, upc: string | null): BlurayRelease {
  const id = item.pid !== undefined ? `${item.pid}${item.ctid !== undefined ? `/${item.ctid}` : ''}` : String(item.gpid ?? '');
  const title = fullTitle(item);
  const edition = (item.edition ?? '').replace(/&quot;/g, '"').trim() || null;
  const text = `${title} ${edition ?? ''}`;
  const slip = item.slipcover === 1 || item.slipbox === 1;
  const releaseDate = item.releasetimestamp ? new Date(item.releasetimestamp * 1000).toISOString().slice(0, 10) : null;
  return {
    id,
    url: item.url ?? null,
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
    discCount: typeof item.numdiscs === 'number' && item.numdiscs > 0 ? item.numdiscs : null,
    upc,
    coverUrl: item.coverurl0 || null,
    retailerExclusive: item.retailerexclusiveid && item.retailerexclusiveid > 0 ? 'Retailer exclusive' : null,
    isTv: item.tv === 1 || item.tvseries === 1,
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
  if (product.discs?.num && !r.discCount) r.discCount = product.discs.num;
  if (product.releasedate && !r.releaseDate) r.releaseDate = product.releasedate.slice(0, 10);
  if (product.packaging) {
    r.slipcover = r.slipcover || product.packaging.slip === 1 || product.packaging.slipbox === 1;
    if (product.packaging.case) {
      r.steelbook = r.steelbook || steelbookLike(product.packaging.case);
      r.digibook = r.digibook || digibookLike(product.packaging.case);
    }
  }
  return r;
}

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
