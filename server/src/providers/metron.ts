import type { Candidate, MetadataProvider, ProviderContext, SearchOptions } from './types.js';
import { yearOf } from './types.js';

/**
 * Metron (metron.cloud), a community comic database with a free API. Unlike
 * Comic Vine it can find an issue by its barcode: the full 17-digit code (the
 * 12-digit UPC of the series plus the 5-digit add-on) is one issue and cover;
 * the 12 digits alone are the series.
 *
 * API as documented in the Metron server repository (api/README.md and
 * comicsdb/filters/issue.py): GET /api/issue/?upc=, ?upc_starts_with=,
 * ?series_name=, ?number=; GET /api/issue/{id}/. Bearer token auth.
 * 20 requests a minute per user.
 */
const API = 'https://metron.cloud/api';
const SITE = 'https://metron.cloud/issue';

interface ListIssue {
  id: number;
  series?: { id?: number; name?: string; volume?: number; year_began?: number };
  number?: string;
  issue?: string;
  cover_date?: string;
  store_date?: string | null;
  image?: string | null;
}
interface Paged<T> {
  count?: number;
  next?: string | null;
  results?: T[];
}
interface Credit {
  creator?: string;
  role?: { name?: string }[];
}
interface DetailIssue extends ListIssue {
  publisher?: { name?: string };
  series?: ListIssue['series'] & { series_type?: { name?: string } };
  title?: string;
  name?: string[];
  price?: string | null;
  upc?: string;
  isbn?: string;
  page?: number | null;
  desc?: string;
  credits?: Credit[];
  variants?: { name?: string; upc?: string; image?: string | null }[];
  resource_url?: string;
}

const auth = (ctx: ProviderContext) => ({ Authorization: `Bearer ${ctx.settings.metronToken}` });

async function list(ctx: ProviderContext, params: Record<string, string>) {
  const res = await ctx.http.json<Paged<ListIssue>>('metron', `${API}/issue/?${new URLSearchParams(params)}`, {
    headers: auth(ctx),
  });
  return res?.results ?? [];
}

async function detail(ctx: ProviderContext, id: number | string) {
  return ctx.http.json<DetailIssue>('metron', `${API}/issue/${encodeURIComponent(String(id))}/`, { headers: auth(ctx) });
}

/** Issue number from a 5-digit add-on: "00711" is issue 7 (cover 1, printing 1). */
export function addonParts(addon: string | null | undefined) {
  if (!addon || !/^\d{5}$/.test(addon)) return null;
  return { issue: String(Number(addon.slice(0, 3))), cover: Number(addon[3]), printing: Number(addon[4]) };
}

const ordinal = (n: number) => `${n}${n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : n % 10 === 1 && n % 100 !== 11 ? 'st' : 'th'}`;

/** Edition name from the add-on: cover variant and printing, when not the first. */
export function addonEditionName(addon: string | null | undefined): string | null {
  const p = addonParts(addon);
  if (!p) return null;
  const parts = [];
  if (p.cover > 1) parts.push(`Cover ${String.fromCharCode(64 + p.cover)}`);
  if (p.printing > 1) parts.push(`${ordinal(p.printing)} printing`);
  return parts.join(', ') || null;
}

function seriesTitle(s: ListIssue['series']) {
  if (!s?.name) return null;
  return s.year_began ? `${s.name} (${s.year_began})` : s.name;
}

function toCandidate(i: DetailIssue, barcode: string | null): Candidate {
  const series = seriesTitle(i.series);
  const title = series && i.number ? `${series} #${i.number}` : (i.issue ?? series ?? `Issue ${i.id}`);
  const creators = [
    ...new Set(
      (i.credits ?? [])
        .filter((c) => (c.role ?? []).some((r) => /writer|artist|penciller|cover/i.test(r.name ?? '')))
        .map((c) => c.creator)
        .filter((c): c is string => !!c),
    ),
  ].slice(0, 6);
  const addon = barcode && barcode.length === 17 ? barcode.slice(12) : null;
  const variant = addon ? i.variants?.find((v) => v.upc === barcode) : undefined;
  const cover = variant?.image ?? i.image ?? null;
  const description = i.desc?.trim();
  const url = i.resource_url ?? `${SITE}/${i.id}/`;
  return {
    source: 'metron',
    sourceId: String(i.id),
    url,
    work: {
      type: 'comic',
      title,
      year: yearOf(i.cover_date ?? null),
      creators,
      coverUrl: i.image ?? cover,
      externalIds: { metron_issue: String(i.id) },
      metadata: { url, ...(description ? { description } : {}) },
    },
    edition: {
      format: 'single_issue',
      barcode,
      publisher: i.publisher?.name ?? null,
      releaseDate: i.store_date ?? i.cover_date ?? null,
      editionName: variant?.name || addonEditionName(addon),
      coverUrl: cover,
      externalIds: { metron_issue: String(i.id) },
      details: {
        ...(i.series?.name ? { series: i.series.name } : {}),
        ...(i.number ? { issueNumber: i.number } : {}),
        ...(i.series?.volume ? { volume: String(i.series.volume) } : {}),
        ...(i.page ? { pageCount: i.page } : {}),
      },
    },
  };
}

export const metron: MetadataProvider = {
  id: 'metron',
  name: 'Metron',
  mediaTypes: ['comic'],
  note: 'Free account: metron.cloud → your account → API Tokens',
  isEnabled: (s) => !!s.metronToken,

  /**
   * 17 digits: the exact issue (main or variant cover). 12 digits: that
   * series' issues, narrowed to opts.issue when given. Only a single match
   * is fetched in full (one extra request).
   */
  async lookupBarcode(ctx, code, opts: SearchOptions) {
    const digits = code.replace(/\D/g, '');
    if (digits.length !== 17 && digits.length !== 12) return [];
    const base = digits.slice(0, 12);
    const issue = opts.issue ?? addonParts(digits.length === 17 ? digits.slice(12) : null)?.issue;

    let found = digits.length === 17 ? await list(ctx, { upc: digits }) : [];
    let exact = found.length > 0;
    if (!found.length) {
      found = await list(ctx, { upc_starts_with: base, ...(issue ? { number: issue } : {}) });
      exact = false;
    }
    if (found.length === 1 && (exact || issue)) {
      const d = await detail(ctx, found[0]!.id);
      // The candidate carries the barcode only when Metron matched the full code.
      if (d) return [toCandidate(d, exact ? digits : null)];
    }
    // Several issues (a series, or variants): a pick list without the extra requests.
    const byNumber = (a: ListIssue, b: ListIssue) => (parseFloat(a.number ?? '') || 0) - (parseFloat(b.number ?? '') || 0);
    return found
      .slice()
      .sort(byNumber)
      .slice(0, 50)
      .map((i) => toCandidate(i, exact ? digits : null));
  },

  async search(ctx, query, opts) {
    const m = /^(.*?)\s*#?\s*(\d+[a-z]?)$/i.exec(query.trim());
    const params: Record<string, string> = m && m[1] ? { series_name: m[1], number: m[2]! } : { series_name: query.trim() };
    const found = await list(ctx, params);
    return found.slice(0, opts.limit ?? 20).map((i) => toCandidate(i, null));
  },

  async getById(ctx, id) {
    if (!/^\d+$/.test(id)) return null;
    const d = await detail(ctx, id);
    return d ? toCandidate(d, null) : null;
  },
};
