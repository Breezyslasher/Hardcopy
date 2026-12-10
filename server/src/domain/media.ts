import { z } from 'zod';

export const MEDIA_TYPES = ['movie', 'tv', 'music', 'book', 'manga', 'comic', 'game', 'hardware', 'toys', 'cards', 'other'] as const;
export const MediaType = z.enum(MEDIA_TYPES);
export type MediaType = z.infer<typeof MediaType>;

const VIDEO_FORMATS = ['4k_uhd', 'bluray', 'bluray_3d', 'dvd', 'hd_dvd', 'vhs', 'laserdisc', 'umd'] as const;

/** Allowed edition formats per media type. `other` accepts any non-empty string. */
export const FORMATS = {
  movie: VIDEO_FORMATS,
  tv: VIDEO_FORMATS,
  // DVD and Blu-ray cover concert films and music video discs, which Discogs lists as music.
  music: ['vinyl_lp', 'vinyl_ep', 'vinyl_7', 'vinyl_10', 'vinyl_12', 'cd', 'cassette', 'minidisc', 'dvd', 'bluray'],
  book: ['hardcover', 'paperback', 'mass_market'],
  manga: ['tankobon', 'omnibus', 'box_set'],
  comic: ['single_issue', 'trade_paperback', 'hardcover', 'omnibus'],
  // For games the platform lives in details.platform; format is the physical medium.
  game: ['cartridge', 'disc', 'card', 'umd', 'digital_code', 'cassette', 'floppy', 'other'],
  // Consoles and accessories; the platform they belong to is details.platform.
  hardware: ['console', 'handheld', 'controller', 'accessory'],
  // Toys-to-life: amiibo, Skylanders, Disney Infinity, Lego Dimensions, Starlink...
  toys: ['figure', 'nfc_card', 'starter_pack', 'playset', 'other'],
  // Trading cards: a single card, a graded slab, sealed product (booster box, deck...) or a lot.
  cards: ['single', 'graded', 'sealed', 'lot'],
  other: null,
} as const satisfies Record<MediaType, readonly string[] | null>;

export const CONDITIONS = [
  'mint',
  'near_mint',
  'very_good_plus',
  'very_good',
  'good_plus',
  'good',
  'fair',
  'poor',
] as const;
export const Condition = z.enum(CONDITIONS);

export const COMPLETENESS = ['sealed', 'complete', 'loose', 'incomplete'] as const;
export const Completeness = z.enum(COMPLETENESS);

const optInt = z.number().int().nonnegative().optional();

/** Per-type schemas for `editions.details`. Unknown keys are rejected. */
export const EditionDetails = {
  movie: z
    .object({
      runtimeMinutes: optInt,
      aspectRatio: z.string().optional(),
      audio: z.array(z.string()).optional(),
      subtitles: z.array(z.string()).optional(),
      steelbook: z.boolean().optional(),
      slipcover: z.boolean().optional(),
      digibook: z.boolean().optional(),
      retailerExclusive: z.string().optional(),
      /** Release country, e.g. "US" (from Blu-ray.com). */
      country: z.string().optional(),
    })
    .strict(),
  tv: z
    .object({
      seasons: z.array(z.number().int().nonnegative()).optional(),
      completeSeries: z.boolean().optional(),
      episodeCount: optInt,
      steelbook: z.boolean().optional(),
      slipcover: z.boolean().optional(),
      retailerExclusive: z.string().optional(),
      country: z.string().optional(),
    })
    .strict(),
  music: z
    .object({
      tracks: z
        .array(
          z.object({
            position: z.string(),
            title: z.string(),
            duration: z.string().optional(),
          }),
        )
        .optional(),
      country: z.string().optional(),
      pressing: z.string().optional(),
      color: z.string().optional(),
      rpm: z.union([z.literal(33), z.literal(45), z.literal(78)]).optional(),
    })
    .strict(),
  // Book, manga and comic share their ISBN / series / language fields, so changing the
  // type of a scanned book (e.g. to manga) keeps its details valid.
  book: z
    .object({
      isbn13: z.string().optional(),
      isbn10: z.string().optional(),
      pageCount: optInt,
      printing: z.string().optional(),
      language: z.string().optional(),
      series: z.string().optional(),
      volumeNumber: z.number().nonnegative().optional(),
    })
    .strict(),
  manga: z
    .object({
      series: z.string().optional(),
      volumeNumber: z.number().nonnegative().optional(),
      isbn13: z.string().optional(),
      isbn10: z.string().optional(),
      pageCount: optInt,
      printing: z.string().optional(),
      language: z.string().optional(),
    })
    .strict(),
  comic: z
    .object({
      series: z.string().optional(),
      issueNumber: z.string().optional(),
      volume: z.string().optional(),
      volumeNumber: z.number().nonnegative().optional(),
      coverVariant: z.string().optional(),
      isbn13: z.string().optional(),
      isbn10: z.string().optional(),
      pageCount: optInt,
      printing: z.string().optional(),
      language: z.string().optional(),
    })
    .strict(),
  game: z
    .object({
      platform: z.string().min(1),
      includes: z.array(z.string()).optional(),
    })
    .strict(),
  hardware: z
    .object({
      platform: z.string().optional(),
      model: z.string().optional(),
      color: z.string().optional(),
      storage: z.string().optional(),
      includes: z.array(z.string()).optional(),
    })
    .strict(),
  toys: z
    .object({
      /** Product line: "amiibo", "Skylanders", "Disney Infinity", "Lego Dimensions"... */
      line: z.string().optional(),
      /** Series within the line, e.g. "Super Smash Bros." or "Skylanders Giants". */
      series: z.string().optional(),
      character: z.string().optional(),
      variant: z.string().optional(),
      platform: z.string().optional(),
      /** Source id, e.g. an amiibo's 16-digit hex id. */
      amiiboId: z.string().optional(),
    })
    .strict(),
  cards: z
    .object({
      /** "Pokémon", "Magic: The Gathering", "Yu-Gi-Oh!", "Baseball"... */
      game: z.string().optional(),
      set: z.string().optional(),
      setCode: z.string().optional(),
      number: z.string().optional(),
      rarity: z.string().optional(),
      /** Holo, reverse holo, foil, 1st edition, parallel... */
      variant: z.string().optional(),
      language: z.string().optional(),
      /** Sports cards. */
      player: z.string().optional(),
      team: z.string().optional(),
      manufacturer: z.string().optional(),
      /** Graded slabs. */
      grader: z.string().optional(),
      grade: z.string().optional(),
      certNumber: z.string().optional(),
      /** Sealed product: booster box, pack, elite trainer box, deck... */
      sealedType: z.string().optional(),
    })
    .strict(),
  other: z.record(z.string(), z.unknown()),
} satisfies Record<MediaType, z.ZodType>;

export interface EditionValidationError {
  path: string;
  message: string;
}

/** Validates an edition's format and details against its work's media type. */
export function validateEditionForType(
  type: MediaType,
  format: string,
  details: unknown,
): { details: Record<string, unknown> } | { errors: EditionValidationError[] } {
  const errors: EditionValidationError[] = [];
  const allowed = FORMATS[type] as readonly string[] | null;
  if (allowed && !allowed.includes(format)) {
    errors.push({
      path: 'format',
      message: `Invalid format "${format}" for ${type}. Allowed: ${allowed.join(', ')}`,
    });
  }
  const parsed = EditionDetails[type].safeParse(details ?? {});
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push({ path: ['details', ...issue.path].join('.'), message: issue.message });
    }
  }
  if (errors.length) return { errors };
  return { details: parsed.data as Record<string, unknown> };
}

/** Printed types whose editions can be converted into each other (a scan filed under the wrong one). */
export const PRINT_TYPES = ['book', 'comic', 'manga'] as const;
type PrintType = (typeof PRINT_TYPES)[number];
export const isPrintType = (t: string): t is PrintType => (PRINT_TYPES as readonly string[]).includes(t);

const FORMAT_CONVERSION: Record<PrintType, (format: string) => string> = {
  book: (f) => (f === 'hardcover' || f === 'omnibus' ? 'hardcover' : f === 'mass_market' ? 'mass_market' : 'paperback'),
  comic: (f) => (f === 'hardcover' ? 'hardcover' : f === 'omnibus' || f === 'box_set' ? 'omnibus' : f === 'single_issue' ? 'single_issue' : 'trade_paperback'),
  manga: (f) => (f === 'omnibus' ? 'omnibus' : f === 'box_set' ? 'box_set' : 'tankobon'),
};

/** Converts an edition's format and details between book, comic and manga, keeping the fields both share. */
export function convertPrintEdition(to: PrintType, format: string, details: Record<string, unknown>) {
  const shape = (EditionDetails[to] as z.ZodObject).shape as Record<string, unknown>;
  const kept = Object.fromEntries(Object.entries(details ?? {}).filter(([k]) => k in shape));
  return { format: FORMAT_CONVERSION[to](format), details: kept };
}

/**
 * Converts an edition to another media type (a disc filed as a movie that is really a concert
 * film, say). The format is kept when the new type allows it, else `fallbackFormat` is used;
 * details fields the new type lacks are dropped. Null when no allowed format is known.
 * Book, comic and manga use convertPrintEdition, which maps their formats onto each other.
 */
export function convertEdition(
  to: MediaType,
  format: string,
  details: Record<string, unknown>,
  fallbackFormat?: string | null,
): { format: string; details: Record<string, unknown> } | null {
  const allowed = FORMATS[to] as readonly string[] | null;
  const fits = (f: string | null | undefined): f is string => !!f && (!allowed || allowed.includes(f));
  const next = fits(format) ? format : fits(fallbackFormat) ? fallbackFormat : null;
  if (!next) return null;
  const shape = (EditionDetails[to] as unknown as { shape?: Record<string, unknown> }).shape;
  const kept = shape ? Object.fromEntries(Object.entries(details ?? {}).filter(([k]) => k in shape)) : { ...(details ?? {}) };
  return { format: next, details: kept };
}
