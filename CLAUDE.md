# CLAUDE.md — Hardcopy

Hardcopy is a self-hosted catalog for **physical media I own**: what I have, which edition/version it is, what condition it's in, and what it's worth over time. It is NOT a watch/read tracker (that's Yamtrack's job) — it answers "what's on my shelf and what's it worth?"

Owner: Breezy (github.com/Breezyslasher). Runs on my OpenMediaVault server in Docker. An Android client will be built later against the API, so the API is a first-class product, not an afterthought.

---

## Goals (in priority order)

1. **Every physical media type in one place** — movies, TV seasons/box sets, music, books, manga, comics, video games, consoles and accessories, toys-to-life, trading cards, plus a generic "other" type.
2. **Edition-level tracking** — not "I own The Matrix" but "I own the 2018 4K UHD steelbook, region A, with slipcover, sealed."
3. **Value tracking with history** — current value per item, a stored price history, and collection totals over time.
4. **Fast entry** — barcode scan from a phone, search-and-pick from metadata sources, bulk import. Typing everything by hand is a failure.
5. **Clean, documented REST API with token auth** — anything the web UI can do, the API can do.
6. **Dead-simple deploy** — one container, no `.env` file required, works from a single `docker-compose.yml` on OMV.

## Non-goals

- Tracking watch/read progress, episodes watched, scores (Yamtrack covers this; optional link to it later).
- Streaming or playing media files.
- Marketplace/selling features.
- Multi-tenant SaaS. This is single-household, a few users max.

---

## Tech stack

- **Backend:** TypeScript, Node 22, Fastify. Zod for request/response validation; generate the OpenAPI spec from the Zod schemas.
- **Database:** SQLite (via Drizzle ORM) in a single mounted volume. No separate DB container. Keep queries portable so Postgres is possible later, but don't build for it now.
- **Frontend:** React + Vite + TypeScript, Tailwind. Installable PWA with a camera barcode scanner (ZXing or the native BarcodeDetector API with a fallback).
- **Jobs:** in-process scheduler (e.g. a simple cron loop) for price refreshes and metadata re-sync. No Redis.
- **Container:** one image that serves the API and the built frontend. Multi-arch (amd64 + arm64) via GitHub Actions to GHCR.

If you want to deviate from this stack, ask first.

---

## Configuration rules

- The app **must start with zero configuration**: `docker compose up -d` with only a port and a data volume.
- All settings (API keys, currency, marketplace region, etc.) are editable in a **Settings page** in the UI and stored in the database.
- Environment variables are optional overrides only, and are documented inline in the example `docker-compose.yml` — never require a `.env` file.
- Session secret is auto-generated on first boot and saved in the data volume.
- First boot shows a setup screen to create the admin account. No seeded demo data, ever.
- Defaults: currency USD, eBay marketplace EBAY_US, language en-US.

---

## Data model (starting point)

Separate the **work** (the movie/album/book as a thing) from the **copy I own** (a specific physical edition). This is the core idea of the app.

- `works` — canonical title from metadata: type, title, year, creators, cover, external IDs (tmdb, discogs, musicbrainz, igdb, isbn, comicvine, anilist…), raw metadata JSON.
- `editions` — a specific release of a work: format, barcode/UPC/EAN, catalog number, region, publisher/label/studio, release date, edition name (e.g. "Criterion", "Steelbook", "Collector's Edition", "1st pressing"), disc/volume count, packaging notes.
- `copies` — what I physically own: edition_id, condition (media + packaging graded separately), completeness (sealed / CIB / loose / missing manual / missing slipcover…), purchase price, purchase date, purchase location, storage location, notes, photos, tags.
- `price_points` — copy or edition, source (ebay, discogs, pricecharting, manual), value, currency, condition basis, timestamp. Append-only — this is the history.
- `collections` — user-defined groupings / shelves (e.g. "4K shelf", "Box 3 in closet").
- `wishlist_items` — editions I want, with a target price.
- `users`, `api_tokens`, `settings`.

Media-type specifics live in a typed JSON column validated per type (e.g. track list for music, page count / volume number for manga, platform for games, season numbers for TV), not in dozens of nullable columns.

### Media types and formats

| Type | Formats |
|---|---|
| Movie | 4K UHD, Blu-ray, 3D Blu-ray, DVD, HD DVD, VHS, LaserDisc, UMD |
| TV | Same as movie; a copy can cover one or more seasons |
| Music | Vinyl (LP / EP / 7" / 10" / 12"), CD, Cassette, MiniDisc, DVD / Blu-ray (concert films, music videos) |
| Book | Hardcover, Paperback, Mass market |
| Manga | Tankōbon, Omnibus, Box set |
| Comic | Single issue, Trade paperback, Hardcover, Omnibus |
| Game | Platform + format (cartridge, disc, card, UMD, Vita card…), with region |
| Console / accessory | Console, handheld, controller, accessory; platform, model, color, storage, included items |
| Toys-to-life | Figure, NFC card, starter pack, playset (amiibo, Skylanders, Disney Infinity, Lego Dimensions, Starlink…) |
| Cards | Single card, graded slab (grader, grade, cert number), sealed product (booster box, pack, deck…), lot; trading card games and sports cards |
| Other | Free-form |

---

## Metadata sources

Each source is a provider module behind one interface: `search(query)`, `lookupBarcode(code)`, `getById(id)`. A provider with no API key configured is hidden, not an error.

- Movies / TV: TMDB
- Music: Discogs (primary, also gives market value), MusicBrainz + Cover Art Archive (no-key fallback)
- Books: Open Library (no key), Google Books, Hardcover
- Manga: AniList / MangaDex for series info, ISBN sources for individual volumes
- Comics: Comic Vine
- Games: IGDB (via Twitch credentials)
- Toys-to-life: AmiiboAPI (no key)
- Trading cards: Scryfall (Magic), Pokémon TCG API (key optional), YGOPRODeck (Yu-Gi-Oh!); sports cards are entered manually
- Movies / TV editions (unofficial, opt-in): Blu-ray.com — see "Unofficial providers" below

Cache responses and cover images locally. Respect each API's rate limits and terms; Discogs needs a proper User-Agent.

---

## Barcode → edition resolution

The goal of a scan is to land on the exact **edition**, not just the work. Resolution runs as an ordered chain per media type and stops at the first confident match.

**Step 0 — always first: local barcode cache.** Table `barcode_matches` (barcode, edition_id, confirmed_by_user, source, created_at). Any barcode the user has ever confirmed returns that edition instantly with no network calls. This cache is the most valuable data in the app; include it in exports and imports.

Then, by type:

| Type | Chain after the local cache | Expected reliability |
|---|---|---|
| Music | Discogs barcode search → MusicBrainz barcode search | High. Multiple pressings can share a barcode: show a short pick list (label, country, cat#, year) |
| Books / manga / comics (collected) | ISBN → Open Library → Google Books → Hardcover; for manga, attach series info from AniList/MangaDex | Very high: ISBN is edition-level |
| Comics (single issues) | Comic Vine search using UPC/title; fall back to manual pick | Medium |
| Games | PriceCharting (if token) → generic UPC lookup for a title → IGDB match on title + platform; region from barcode prefix where possible | Medium–high |
| Movies / TV | Blu-ray.com provider (if enabled) → generic UPC lookup → parse title → TMDB match | High with Blu-ray.com, ~70–80% without |

**Generic UPC fallback (movies, games, anything):** a pluggable `upc` provider (e.g. UPCitemdb free tier, Barcode Lookup paid) returns a product name like `The Matrix [4K UHD + Blu-ray] (Steelbook)`. A title parser extracts:
- clean title + year
- format (4K UHD, Blu-ray, DVD, 3D, VHS…)
- edition markers (Steelbook, Collector's, Criterion, Limited, Slipcover, Box Set, Season N, Complete Series…)
Then match the clean title against TMDB (or IGDB for games) and pre-fill the edition form.

**Confidence and confirmation:**
- Every resolution returns a confidence score and the source it came from.
- High confidence (local cache, ISBN, unique Discogs/Blu-ray.com match): show the result with a one-tap "Save".
- Anything else: show the best candidates with editable pre-filled fields. When the user saves, write to `barcode_matches` with `confirmed_by_user = true`.
- No match at all: drop into manual entry with the barcode already filled in, so the next scan of that barcode is instant.

The barcode resolver is its own module (`server/src/barcode/`) with a test suite of recorded fixtures for each type, including ambiguous and no-match cases.

---

## Unofficial providers

Some of the best data sources have no public API. Hardcopy may support them through **unofficial providers** that make the same requests the source's own app makes (found by inspecting that app's network traffic), the same approach used in Breezy's Kodi addons. Rules for every unofficial provider:

- **Opt-in and off by default.** Clearly labeled "Unofficial — may break" in Settings, the README and the API docs.
- **User's own credentials.** If the source needs a login, the user enters their own account in Settings. Never hardcode, ship or commit shared keys, tokens, app secrets or captured session data — not in code, fixtures, docs or issues.
- **Low and polite traffic.** One lookup per user action (a scan or a search), never bulk-crawling or catalog syncing. Client-side rate limit (default: max 1 request per 2 seconds, configurable lower but not higher), exponential backoff on errors, and a realistic User-Agent.
- **Cache forever.** A successful lookup is stored locally (edition data + barcode match), so each disc costs one request in its lifetime.
- **Fail soft.** Any error, changed response shape, or auth failure disables the provider for that request and falls through to the next step in the chain. Log it once; never crash a scan or a job.
- **Isolated code.** Each unofficial provider lives in `server/src/providers/unofficial/<name>/` with its own README documenting the endpoints, auth flow and response shapes as observed, plus the date they were last verified.
- **Fixtures are sanitized.** Recorded responses for tests must have all tokens, cookies, account IDs and personal data stripped.

### Blu-ray.com provider (movies / TV)

Blu-ray.com has no public API, but its "My Movies by Blu-ray.com" Android app does barcode lookups against Blu-ray.com servers. This provider replicates those calls.

- **Purpose:** barcode → exact disc edition. This is the one source that knows Steelbook vs. standard, region, slipcover, retailer exclusives, release date and the specific disc's UPC. Use it for edition data; keep TMDB as the source for the work (cast, plot, posters).
- **Discovery (done by Breezy, not by Claude guessing):** capture the My Movies app's traffic with HTTP Toolkit or mitmproxy on an emulator or rooted device (patch the APK with `apk-mitm` or install the CA as a system cert). Record the barcode lookup, edition detail and login calls, then document them in the provider README. **Do not invent endpoints** — if the observed calls aren't documented yet, stub the provider and ask.
- **Fields to map (when present):** title, year, format, edition name, Steelbook/Digibook/slipcover flags, region code, studio/distributor, release date, disc count, UPC, Blu-ray.com ID, cover image, retailer exclusive.
- **Link back:** store the Blu-ray.com ID and show a link to the item's Blu-ray.com page.
- **Pricing:** do not pull Blu-ray.com prices in bulk. If price data appears in the lookup response, it may be stored as a `price_points` row with source `bluray_com`, only as a side effect of a user-initiated lookup.
- **Fallback:** when the provider is disabled, logged out or broken, movie scans continue through UPC lookup → title parse → TMDB.
- **Public repo caution:** the provider code can live in the repo, but the README must state it is unofficial, against the source's terms, used at the user's own risk with their own account, and may stop working at any time.

## Pricing sources

Each pricing source is a provider module too: `getValue(edition, condition) -> PricePoint | null`.

- **Music:** Discogs marketplace stats / price suggestions.
- **Games:** eBay Browse API (free developer keys) using sold/used listing data where available; PriceCharting as an optional paid provider.
- **Movies, books, manga, comics, consoles and accessories, toys-to-life, cards:** eBay as the default automatic source (cards add set, number and grade to the search); manual entry always available.
- Every value records its source and date. The UI shows which source a value came from and how old it is.
- A scheduled job refreshes values (default weekly, configurable), staggered to stay inside rate limits.
- Never bulk-scrape or crawl any site for prices. Unofficial providers follow the rules in "Unofficial providers" above. Otherwise, if a source has no API, support manual entry or CSV import for it instead.

---

## API

- REST, JSON, versioned under `/api/v1`.
- Auth: session cookie for the web UI **and** `Authorization: Bearer <token>` for API clients. Users create and revoke personal API tokens in Settings.
- Generate an OpenAPI spec and serve docs at `/api/docs`. Keep it accurate — the Android client will be generated/written from it.
- Endpoints for: works, editions, copies, collections, wishlist, search (local), metadata lookup (remote providers), barcode lookup, price history, stats (totals by type/format/collection over time), import/export, settings, tokens.
- Pagination, sorting and filtering on every list endpoint.
- The web UI uses only the public API — no private endpoints.

## Import / export

- Export full collection as JSON (lossless) and CSV (flat).
- Import: GameEye collection export (done), CSV with a column-mapping step, Discogs collection (via API), and importers for DVinyl, Media Vault and Koillection exports where feasible.
- Imports run as background jobs with a progress view and a dry-run preview.

## UI essentials

- Mobile-first, installable PWA. Big "Scan" button on the home screen.
- Scan flow: scan barcode → show matching editions → pick one → set condition/completeness → save. Under 10 seconds for a known barcode.
- Library views: grid of covers, list/table, and a shelf view; filter by type, format, collection, tag, condition.
- Item page shows the copy, its edition, the work, photos, and a price-history chart.
- Dashboard: total value, value over time, breakdown by media type, biggest movers, recently added.
- Dark mode by default.

---

## Repo layout

```
/server        Fastify API, providers, jobs, db (Drizzle schema + migrations)
/web           React PWA
/docs          API notes, provider notes, deploy guide
/docker        Dockerfile, example docker-compose.yml
```

## Commands

Run from the repo root (they delegate to `server/`; the web app will be added alongside):

- `npm install` — installs root, server and web dependencies
- `npm run dev` — API on :8080 and the Vite web UI on :5173 (proxies `/api`), both with hot reload
- `npm test` — all tests (Vitest, in-memory SQLite)
- `npm run lint` / `npm run typecheck` — TypeScript check of server and web (no linter configured yet)
- `npm run openapi` — regenerate `docs/openapi.json` and `web/src/api/schema.d.ts` after changing routes (a test fails if they drift)
- `npm run db:generate` — generate a migration after editing `server/src/db/schema.ts`
- `npm run db:migrate` — apply migrations (also applied automatically at startup)
- `docker build -f docker/Dockerfile -t hardcopy .`

## Working rules for Claude

- Start with the data model, migrations and API; UI comes after the API for a feature works and is tested.
- Every provider gets tests with recorded fixtures — no live API calls in tests.
- Database changes go through migrations only. Never edit an applied migration.
- Never commit API keys, tokens or personal collection data. Test data must be fake.
- Keep the example `docker-compose.yml` working at every commit; it is the install guide.
- Prefer small, focused PRs with a clear description. No emojis or icons in release notes or changelogs.
- When a requirement here is ambiguous, ask rather than guess.

## Milestones

1. **MVP:** setup screen, works/editions/copies CRUD, TMDB + Discogs + Open Library + IGDB lookup, barcode scan with the resolver chain (local cache, ISBN, Discogs, UPC fallback + title parser → TMDB/IGDB) and the confirm step, manual values, API tokens, JSON/CSV export, Docker image.
1.5. **Blu-ray.com provider:** once the My Movies app's calls are captured and documented, add the unofficial Blu-ray.com provider behind its opt-in setting.
2. **Values:** price_points history, eBay + Discogs automatic pricing, scheduled refresh, dashboard charts.
3. **Coverage:** manga (AniList/MangaDex), comics (Comic Vine), TV season handling, importers (CSV, Discogs, DVinyl, Media Vault).
4. **Polish:** wishlist with price alerts, photos, storage locations, shelf view, OpenAPI docs complete for the Android client.
