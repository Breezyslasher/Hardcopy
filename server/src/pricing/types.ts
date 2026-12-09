import type { CONDITIONS, MediaType } from '../domain/media.js';

type Condition = (typeof CONDITIONS)[number];
import type { SettingValues } from '../domain/settings.js';
import type { ProviderContext } from '../providers/types.js';

/** What a pricing source needs to know about the copy being valued. */
export interface PricingInput {
  type: MediaType;
  title: string;
  year: number | null;
  format: string;
  editionName: string | null;
  barcode: string | null;
  /** Edition details JSON (e.g. platform for games). */
  details: Record<string, unknown>;
  externalIds: Record<string, string>;
  /** Condition the value should be based on (sealed copies are valued as mint). */
  condition: Condition;
  currency: string;
}

export interface PriceQuote {
  valueCents: number;
  currency: string;
  /** Condition the price corresponds to, or null when the source gives one price for any condition. */
  conditionBasis: Condition | null;
  /** Short description of what the number is, e.g. "price suggestion" or "lowest listing". */
  basis: string;
}

/**
 * One automatic pricing source: getValue(edition, condition) -> PricePoint | null.
 * A source without credentials is disabled, never an error.
 */
export interface PricingProvider {
  id: string;
  name: string;
  isEnabled(settings: SettingValues): boolean;
  /** Whether this source can price the copy at all (e.g. it needs a Discogs release id). */
  applies(input: PricingInput): boolean;
  getValue(ctx: ProviderContext, input: PricingInput): Promise<PriceQuote | null>;
}
