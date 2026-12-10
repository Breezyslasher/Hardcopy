# API conventions

Base path: `/api/v1`. The OpenAPI document at `/api/docs/json` is the source of
truth; it is generated from the Zod schemas used for validation.

## Authentication

- **Web UI:** `POST /auth/login` sets an HTTP-only signed session cookie
  (`hardcopy_session`, 30 days). `POST /auth/logout` ends it.
- **API clients:** send `Authorization: Bearer <token>`. Create tokens in Settings
  (`POST /tokens`) or exchange credentials directly with `POST /auth/token`.
  The token is returned once; only its SHA-256 hash is stored.
- **First boot:** `GET /setup` returns `{ "needsSetup": true }` until the admin
  account is created with `POST /setup`.

## Lists

Every list endpoint accepts `page` (from 1), `pageSize` (1-200, default 50),
`sort` (endpoint-specific) and `order` (`asc` | `desc`), and returns:

```json
{ "items": [], "total": 0, "page": 1, "pageSize": 50 }
```

Multi-value filters take comma-separated values: `?type=movie,tv`.

## Errors

```json
{ "error": "validation_error", "message": "...", "details": [] }
```

Codes: `validation_error` / `bad_request` (400), `unauthorized` /
`invalid_credentials` (401), `forbidden` (403), `not_found` (404), `conflict` (409).

## Data model

- **Work** — the title as a thing (`type`: movie, tv, music, book, manga, comic, game, other).
- **Edition** — a release of a work. `format` must be valid for the work's type
  (see `GET /enums`). `details` holds type-specific fields validated per type, e.g.
  `{ "platform": "..." }` (required for games), `{ "seasons": [1, 2] }` for TV,
  `{ "tracks": [...] }` for music.
- **Copy** — a physical item you own: media and packaging condition graded
  separately, `completeness` (sealed / complete / loose / incomplete) plus
  `missingItems`, purchase details, storage location, tags and collections.
  Responses embed the copy's `edition` and `work`.
- **Collection** — user-defined shelf or box; membership via
  `POST /collections/{id}/copies` or a copy's `collectionIds`.

Money is integer minor units (`purchasePriceCents`) plus an ISO-4217 currency.
Dates are `YYYY`, `YYYY-MM` or `YYYY-MM-DD`; timestamps are ISO-8601 UTC.

## Barcodes and lookups

Barcodes are normalized to digits (and `X`). Saving an edition with a barcode
records a user-confirmed entry in the local barcode cache, so the next scan of
that barcode resolves instantly.

The scan flow:

1. `GET /barcode/{code}?type=movie` returns `status` (`confident`, `ambiguous`,
   `none`) and `matches`, each with `source`, `confidence`, `editionId` (set for
   editions already in the catalog) and a `candidate` with `work` and `edition`
   fields ready to pre-fill a form. For comics, `addon` holds the 5-digit
   add-on when the code had one, and `issueNeeded` is true when only the
   series UPC was scanned: resend with `?issue=<number>` (for example
   `GET /barcode/761941000008?type=comic&issue=7`) to find that issue.
2. `POST /catalog/add` with the chosen candidate's `work` and `edition` (edited
   as needed), the `barcode`, the match `source`, and optionally a `copy`.
   For a local match, send `editionId` instead.

Other endpoints: `GET /lookup/providers`, `GET /lookup/search?q=&type=`,
`GET /lookup/{provider}/{sourceId}` for full details, `POST /barcode/confirm`
to link a barcode to an existing edition, and
`DELETE /barcode/{code}/editions/{editionId}` to forget a match.
See [providers.md](providers.md) for the resolution chain.

- `POST /editions/{id}/cover/find` looks the edition barcode up remotely and
  stores the first cover found.
- `POST /works/{id}/split-volumes` (books, manga, comics) looks each edition
  barcode up remotely and moves editions whose title names a different volume
  to that volume's own title. Open Library gives a whole series one work id,
  so volumes saved before this was handled may share a title.
- `GET /maintenance/type-repairs` lists movies and TV shows filed under the
  wrong type, from their titles: season sets and numbered sets ("Set 17",
  "Box Set 3", "Episodes 1-26") saved as movies, and film collections saved
  as TV. It changes nothing. `POST /maintenance/type-repairs` with `workIds`
  fixes the chosen ones: a set is renamed to the show, its editions (with
  copies, values and barcode matches) move onto the show when it is already in
  the catalog, the set name becomes the edition name and the set cover stays
  on the edition. With TMDB set up, each fixed title is matched there once.
  Settings > Repair drives both.

- `GET /covers?url=…` returns a cover image, downloaded once from known cover
  sources (Open Library, Google Books, TMDB, Discogs, Cover Art Archive, IGDB,
  Blu-ray.com) and kept in `covers/` in the data volume. Other hosts, and
  images that cannot be fetched, answer with a redirect to the original URL.
  Google Books covers are fetched at their largest size. Clients should load
  every `coverUrl` through this endpoint.

## Values

Values are stored as an append-only history of price points (`source`,
`valueCents`, `currency`, optional `conditionBasis`, `recordedAt`).

- `POST /copies/{id}/values` records a manual value for one copy;
  `POST /editions/{id}/values` records one for every copy of an edition.
  `currency` defaults to the currency setting and `recordedAt` to now.
- A copy's `currentValue` is its newest own price point, or else the newest
  edition-level one. `GET /copies/{id}/values` returns `current` and the full
  `history` (copy and edition points, newest first).
- `DELETE /values/{id}` deletes a manual value. Values from automatic sources
  cannot be deleted.
- `POST /copies/{id}/values/refresh` asks the automatic pricing sources now and
  returns one result per source (`recorded`, `no_data` or `error`) plus the
  updated history. Automatic values are also refreshed in the background every
  `priceRefreshDays` days (default 7), and a copy added with
  `POST /catalog/add` is valued in the background right after it is saved.

### Automatic pricing sources

| Source | Applies to | Value |
|---|---|---|
| `discogs` | Editions with a Discogs release id (`externalIds.discogs_release`), when a Discogs token is set | Discogs price suggestion for the copy's media condition (sealed = mint, ungraded = near mint). Without Discogs seller settings, or with no suggestion, the lowest current marketplace listing, with `conditionBasis` null. |
| `ebay` | Every type except music that has a Discogs release, when an eBay client ID and secret are set | Median asking price of current fixed-price eBay listings on the `ebayMarketplace` marketplace (Browse API). New listings for sealed copies (`conditionBasis` mint), used listings otherwise (`conditionBasis` null). Searches the edition's barcode first; if that finds nothing, searches title + format (+ edition name, + platform for games) in the type's eBay category and keeps only listings whose title contains every word of the work title, excluding lots and bundles; needs at least 3. These are asking prices, not sold prices. |
- `GET /stats/summary` returns copy and work counts, total value and total paid
  per currency, and copies and value by media type.

## Import

GameEye collection exports (CSV, from the GameEye app's export):

- `POST /import/gameeye/preview` with `{ "csv": "<file text>" }` is a dry run:
  what would be added, per type, with the export's values; skipped rows
  (digital items) and items imported before. Changes nothing.
- `POST /import/gameeye` with the same body starts a background import and
  answers `202` with the job. `GET /import/jobs/{id}` reports progress. Jobs are
  kept in memory until the server restarts.

Each row becomes a copy: games, consoles (handhelds are told apart),
controllers, accessories and toys-to-life (Skylanders, Disney Infinity...).
Rows with the same platform and title share an edition. Bracketed parts of a
title become the edition name ("Greatest Hits"), or a console's colour or
storage. Ownership maps to completeness (CIB is complete, Loose is loose, New
is sealed, Boxed is missing its manual); other values are kept in the notes.
Price paid, notes, tags and the date the item was added in GameEye are kept.
Each copy gets one value from the export (GameEye's value for it as owned),
source `gameeye`. With IGDB set up, each game title is searched there once and
matched by title and platform for its cover, year and IGDB id. Editions carry
`externalIds.gameeye`, so importing the same file again adds only copies that
are missing.

## Export

- `GET /export/json` is a lossless backup: works, editions, copies, collections,
  price history, wishlist and the local barcode cache. Users, API tokens and
  settings (which hold API keys) are never included.
- `GET /export/csv` is one row per copy with its work, edition, collections,
  tags and current value. Cells that start with `=`, `+`, `-` or `@` are
  prefixed with `'` so spreadsheets do not run them as formulas.

Both are sent as file downloads (`Content-Disposition: attachment`).
