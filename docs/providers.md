# Metadata providers

Each provider lives in `server/src/providers/` behind one interface
(`search`, `lookupBarcode`, `getById`). A provider whose credentials are not
configured is hidden (`GET /api/v1/lookup/providers` reports `enabled: false`),
never an error. All requests send the `Hardcopy/<version>` User-Agent, are queued
per provider to stay inside published rate limits, retry twice on 429/503 with
backoff, and successful responses are cached in the database for 30 days.

| Provider | Types | Key (Settings) | Used for |
|---|---|---|---|
| TMDB | movie, tv | `tmdbApiKey` (v3 key or v4 read token) | Work details: title, year, directors/creators, poster |
| Discogs | music | `discogsToken` (personal access token) | Barcode -> exact pressing; search |
| MusicBrainz + Cover Art Archive | music | none | Barcode and search fallback; 1 request/second |
| Open Library | book, manga, comic | none | ISBN -> edition (binding, pages, publisher) |
| Google Books | book, manga, comic | `googleBooksApiKey` (optional, raises quota) | ISBN fallback; search |
| IGDB | game | `igdbClientId` + `igdbClientSecret` (Twitch app) | Game details: developer, publisher, platforms |
| Metron | comic | `metronToken` (free account, API token) | Single-issue barcode (UPC + 5-digit add-on) -> exact issue, variant cover and printing; search. 20 requests/minute |
| AmiiboAPI | toys | none | Every amiibo figure and card with its series and image; search by name, then character. Also names a scanned amiibo box |
| Scryfall | cards | none | Magic: The Gathering; each printing (set + collector number) is a separate result |
| Pokémon TCG API | cards | `pokemonTcgApiKey` (optional, raises the daily limit) | Pokémon cards; a trailing number ("Charizard 4/102") narrows to that card. 5xx answers are retried |
| YGOPRODeck | cards | none | Yu-Gi-Oh!; one result per printing (set code, e.g. LOB-EN005) |
| UPCitemdb | any | `upcitemdbKey` (optional; free trial ~100/day without) | Barcode -> retail product name for the title parser |

| GameEye (unofficial) | game, hardware, toys (and guides as other) | `gameeyeEnabled`; no account | Downloads the offline database the GameEye app uses (~150 MB) into the data volume; barcode -> exact release (region, platform, edition) locally, plus search; see `server/src/providers/unofficial/gameeye/README.md` |
| Blu-ray.com (unofficial) | movie, tv | `blurayComEnabled` + `blurayComSecret` (app signing key); your own `blurayComUsername` / `blurayComPassword` optional | Barcode -> exact disc edition; see `server/src/providers/unofficial/bluray-com/README.md` |

Not yet implemented: Hardcover, AniList / MangaDex, Comic Vine, PriceCharting
(milestone 3).

## Barcode resolution

`GET /api/v1/barcode/{code}?type=` runs (`server/src/barcode/resolver.ts`):

1. **Local barcode cache** (`barcode_matches`, plus editions carrying the code;
   UPC-A and its EAN-13 form are treated as the same code). A hit returns
   immediately with no network calls.
2. By type, stopping at the first source that answers:
   - ISBN (978/979 or a valid ISBN-10), type book / manga / comic or none:
     Open Library -> Google Books, or Google Books -> Open Library when a
     Google Books API key is set. The second source is only asked when the
     first has nothing or no cover. Confidence 0.95.
   - Music: Discogs -> MusicBrainz. One result 0.9 / 0.85; several pressings
     sharing a barcode come back as a pick list at 0.7 / 0.65. Discogs
     pressings are ordered with the user's region first (the region of the
     `language` setting, e.g. en-US -> US, else the eBay marketplace), then a
     neighboring region (US/Canada, UK/Ireland, Australia/New Zealand), and
     unofficial releases last. When exactly one is an official release from
     that region it gets 0.86, so the scan opens it directly; Back shows the
     rest.
   - Comic single issues (a UPC from a comic publisher's prefix: DC, Marvel,
     Image, Dark Horse, IDW, BOOM!, Dynamite), type comic or none: Metron.
     The 12-digit UPC names a series; the small 5-digit add-on beside it
     gives the issue number (digits 1-3), cover variant (4) and printing (5).
     With the add-on (17 digits) Metron is asked for that exact code, then
     for the UPC prefix plus the issue number. Without it the scan returns
     `issueNeeded: true` and the series' issues; resending with `?issue=`
     narrows to that issue. An exact 17-digit match scores 0.95, a single
     issue found by number 0.88, a list 0.6. Earlier saves of the bare
     12-digit UPC are capped at 0.6 since it fits every issue in the series.
     If Metron has nothing, the UPC lookup below runs.
     The web scanner reads the add-on with ZXing; on phones that use the
     native BarcodeDetector it retries ZXing on a few frames (about 1.5 s)
     to pick it up, and otherwise asks for the issue number.
   - Movie / TV: Blu-ray.com first when enabled (exact edition, 0.95 for a
     single match; the work is enriched from TMDB), then as below. When a
     barcode is listed in several countries and exactly one listing is from
     the user's region while the others are from known other countries, that
     one gets 0.9 and opens directly. Listings without a country stay a pick
     list at 0.75.
   - Game, console / controller / accessory, toys-to-life, other: GameEye first
     when enabled and downloaded (a local lookup, no request). One item is the
     exact release, 0.95. A barcode shared by releases in several countries
     opens the one official release from the user's region at 0.9; the rest
     stay on the list at 0.7 (0.5 for codes shared by more than 10 items). A
     barcode GameEye knows only by name and platform is offered at 0.7. With
     IGDB set up, a game's work comes from IGDB when the title matches. If
     GameEye has nothing, the steps below run.
   - Toys-to-life: UPC lookup -> title parser; an amiibo box name
     ("Link amiibo - The Legend of Zelda Series") is matched on AmiiboAPI by
     name and series (0.85 for one clear match, else a pick list at 0.6),
     keeping the scanned barcode and the figure / card format.
   - Consoles and accessories, sealed card products: UPC lookup -> title
     parser. The parser tells a console ("... Console", "Switch Lite"), a
     controller, an accessory (dock, charger, headset...) and sealed cards
     (booster box, elite trainer box, deck...) apart from a game on the same
     platform. Single cards have no barcode: add them by search.
   - Movie, TV, game, comic (no ISBN), other: UPC lookup -> title parser ->
     TMDB (movie/TV) or IGDB (game). Confidence 0.35-0.8 from title similarity,
     year and platform. For movies and TV, when exactly one TMDB result has
     the product's exact title (and its year, when the name has one) it gets
     0.85 and opens directly; a remake sharing the title keeps the pick list. Without a metadata key the parsed product name itself is
     offered at 0.3.
   - No type given: GameEye when enabled (local), then music sources (they
     answer barcodes directly), then Blu-ray.com when enabled, then the UPC lookup.
3. `status` is `confident` when exactly one match is at or above 0.85,
   `ambiguous` when the user should pick, `none` for manual entry.

Any provider error is recorded in `errors`, logged, and the chain continues.

The title parser (`title-parser.ts`) turns names like
`The Matrix [4K UHD + Blu-ray] (Steelbook)` into a clean title, year, format,
edition markers (Steelbook, Collector's Edition, Criterion...), TV seasons and
game platform. Game regions are guessed from the GS1 barcode prefix.

## Confirm step

`POST /api/v1/catalog/add` saves the chosen (and possibly edited) candidate:
work + edition, optionally a copy, in one transaction. Works are reused when a
work of the same type shares an external ID; editions are reused by external ID
(or barcode + format when the candidate has none). The barcode is written to the
local cache as user-confirmed, so the next scan is instant.

## Tests

`server/test/fixtures/` holds synthetic responses shaped like each API's real
responses; tests serve them through a fake `fetch`, and any unexpected network
call fails the test.
