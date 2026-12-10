# GameEye provider (unofficial)

> **Unofficial — may break.** GameEye has no public API. This provider downloads
> the same offline database file the GAMEEYE Android app downloads, from the same
> address. That is not an endorsed use and may be against GameEye's terms. It is
> opt-in, off by default, used at your own risk, and may stop working at any time
> (a new URL, version scheme or table layout breaks it until this code is updated).

## What it does

GameEye ships its catalog of games, systems, controllers, accessories, toys-to-life
and print media as a SQLite file the app keeps for offline use. Hardcopy keeps a
copy in the data volume (`<data>/gameeye/encyclopedia.db`, about 300 MB; the
download is about 150 MB) and answers barcode lookups and searches from it
locally. A scan makes **no request** to GameEye.

- Off by default (`gameeyeEnabled`). When on, Settings > Unofficial providers has
  "Download now"; a background job then checks the manifest every
  `gameeyeUpdateDays` (default 7) and downloads the file again only when GameEye
  has published a newer version. Errors back off exponentially (1 h, 2 h ... 24 h)
  and are logged once.
- The provider is hidden (disabled) until a database has been downloaded.
- No account, key or token is involved, and nothing secret is stored or shipped.
- A failed or malformed download (missing tables) is discarded; the previous
  copy, if any, stays in use. Lookups fall through to the rest of the chain
  (UPC lookup -> title parser -> IGDB) whenever GameEye has nothing.

## Endpoints (as observed)

Read from the GAMEEYE app, version 6.01.00 (`com.hairyharri.gameye`), by static
analysis of the APK supplied by the maintainer (class `ki1` holds the URLs, `d80`
parses the manifest, `p01` opens `encyclopedia.db`).
**Last verified: 2026-12-10**, against the live CDN.

| Purpose | Request |
|---|---|
| Manifest | `GET https://dt.gameye.app/updates/mobile/data/manifest/v2/manifest.json` -> `{"price_db_version":3745,"encyclopedia_db_version":201,"matchers_version":10}` |
| Encyclopedia | `GET https://dt.gameye.app/updates/mobile/data/encyclopedia/v1/db{encyclopedia_db_version}/encyclopedia.db.zip` -> zip with one deflated entry, `encyclopedia.db` |
| Item images | `https://dt.gameye.app/data/streaming/images/items/v1/{images_items.filename}` (webp) |
| Item page | `https://www.gameye.app/encyclopedia/{items.id}` |

No authentication or special headers; the provider sends `User-Agent: okhttp/4.12.0`
like the app's HTTP client. Not used by this provider, noted for reference:

- Prices: `GET .../prices/v1/db{price_db_version}/prices.db.zip` -> `prices.db`,
  table `prices (id, name, loose, cib, new, box, manual, boxed, page_url)` in
  cents, keyed by PriceCharting id (`items.vgpc_id`), plus `exchange_rates`.
  Using it would need a decision under CLAUDE.md's pricing rules first.
- Cover matcher model: `.../matcher/v2/db{matchers_version}/matcher.zip`.
- Account and collection sync under `https://www.gameye.app/api/` (login required).

## Tables used

| Table | Columns used |
|---|---|
| `items` | `id`, `name` (edition in brackets: `"Fallout 3 [Game of the Year Edition]"`), `category_id`, `release_date` (epoch seconds), `platform_id`, `country_id`, `vgpc_id` (PriceCharting), `tgdb_id` (TheGamesDB), `release_type_id`, `product_code_box`, `product_code_media` |
| `upcs` | `item_id`, `upc` (12-digit UPC-A or 13-digit EAN; one code can map to several items) |
| `upcs_unmatched` | `upc`, `name`, `platform_id`, `category_id`, `country_id`: barcodes known only by name |
| `items_titles` | `item_id`, `search_string` (lower case letters and digits), alternate titles |
| `platforms`, `countries` (`iso_code`), `release_types` | names |
| `images_items` | `filename`, `type` (0 front cover, 1 back, 2 screenshot, ...) |
| `item_publishers` / `item_developers` -> `companies`; `item_genres` -> `genres` | names |

`items.category_id`: 0 game, 1 system, 2 controller, 3 toys-to-life, 4 print
media (strategy guides, magazines, art books), 5 accessory.

Database version 201 (2026-12-09): 184,172 items, 114,249 barcodes, 22,808
unmatched barcodes, 184 platforms.

## Mapping

| GameEye | Hardcopy |
|---|---|
| category 0 | `game`; format from the platform (card, cartridge, disc...), `details.platform` |
| categories 1, 2, 5 | `hardware` (console / handheld, controller, accessory); color and storage from the bracketed name |
| category 3 | `toys`; `line` is the platform (amiibo, Skylanders, Disney Infinity...); amiibo cards are `nfc_card` |
| category 4 | `other`, format "Strategy guide", "Magazine" or "Art book" |
| bracketed name parts, non-"Official" release type | edition name |
| country | region: NTSC-U (US, CA, MX, BR), NTSC-J (JP), PAL (Europe, AU, NZ, Middle East...), else the country name |
| `product_code_box` / `_media` | catalog number |
| first publisher, developers, genres, front cover | publisher, creators, `metadata.genres`, cover |
| `id`, `vgpc_id`, `tgdb_id` | edition `externalIds.gameeye`, `pricecharting`, `thegamesdb` |

Each GameEye item is one release, so the work is keyed by the normalized title
(`externalIds.gameeye_title`): every release of a title shares one work. With
IGDB set up the resolver takes a game's work from IGDB when the title matches.

## GameEye collection imports

A GameEye export names each item by the database's own title and platform, so the
importer (Settings > Import) finds every row in the local copy: games, systems,
controllers, accessories and toys. An exact title + platform match is tried first,
then the title's search key with the same bracketed edition; the row's country
picks between regional releases. A match gives the edition its front cover,
barcode (so a later scan finds the copy), catalog number, release date and ids
(`gameeye_id`, `pricecharting`, `thegamesdb`; `gameeye` stays the export row key).
Importing the same file again adds no copies but fills in what earlier imports
are missing, never overwriting a value.

## Tests

`server/test/gameeye-provider.test.ts` builds a tiny fake database with the same
table layout (all names and codes made up) and serves it zipped through a fake
fetch. No real GameEye data is committed.
