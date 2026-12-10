import type { SettingValues } from '../domain/settings.js';
import type { MediaType } from '../domain/media.js';
import { amiibo } from './amiibo.js';
import { discogs } from './discogs.js';
import { googlebooks } from './googlebooks.js';
import { igdb } from './igdb.js';
import { metron } from './metron.js';
import { musicbrainz } from './musicbrainz.js';
import { openlibrary } from './openlibrary.js';
import { pokemontcg } from './pokemontcg.js';
import { scryfall } from './scryfall.js';
import { tmdb } from './tmdb.js';
import type { MetadataProvider } from './types.js';
import { blurayCom } from './unofficial/bluray-com/index.js';
import { gameeye } from './unofficial/gameeye/index.js';
import { ygoprodeck } from './ygoprodeck.js';

export const PROVIDERS: MetadataProvider[] = [tmdb, discogs, musicbrainz, openlibrary, googlebooks, igdb, metron, amiibo, pokemontcg, scryfall, ygoprodeck, blurayCom, gameeye];

export function getProvider(id: string): MetadataProvider | undefined {
  return PROVIDERS.find((p) => p.id === id);
}

/** Providers that are configured, optionally limited to one media type. */
export function enabledProviders(settings: SettingValues, type?: MediaType): MetadataProvider[] {
  return PROVIDERS.filter((p) => p.isEnabled(settings) && (!type || p.mediaTypes.includes(type)));
}
