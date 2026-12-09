import type { Candidate } from '../../types.js';
import { compact, ids } from '../../types.js';
import type { BlurayRelease } from './types.js';

/** Edition data comes from Blu-ray.com; the work is later enriched from TMDB when possible. */
export function toCandidate(r: BlurayRelease): Candidate {
  const type = r.isTv ? 'tv' : 'movie';
  const details: Record<string, unknown> = compact({
    steelbook: r.steelbook || undefined,
    slipcover: r.slipcover || undefined,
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
