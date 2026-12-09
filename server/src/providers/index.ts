import type { SettingValues } from '../domain/settings.js';
import type { MediaType } from '../domain/media.js';
import { discogs } from './discogs.js';
import { googlebooks } from './googlebooks.js';
import { igdb } from './igdb.js';
import { metron } from './metron.js';
import { musicbrainz } from './musicbrainz.js';
import { openlibrary } from './openlibrary.js';
import { tmdb } from './tmdb.js';
import type { MetadataProvider } from './types.js';
import { blurayCom } from './unofficial/bluray-com/index.js';

export const PROVIDERS: MetadataProvider[] = [tmdb, discogs, musicbrainz, openlibrary, googlebooks, igdb, metron, blurayCom];

export function getProvider(id: string): MetadataProvider | undefined {
  return PROVIDERS.find((p) => p.id === id);
}

/** Providers that are configured, optionally limited to one media type. */
export function enabledProviders(settings: SettingValues, type?: MediaType): MetadataProvider[] {
  return PROVIDERS.filter((p) => p.isEnabled(settings) && (!type || p.mediaTypes.includes(type)));
}
