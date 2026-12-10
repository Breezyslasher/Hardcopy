# Hardcopy

Self-hosted catalog for the physical media you own: what is on the shelf, which
edition it is, what condition it is in, and what it is worth over time.

Hardcopy separates the **work** (the movie, album, book...) from the **edition**
(a specific release: format, barcode, region, "Steelbook", "1st pressing"...) and
from the **copy** you physically own (condition, completeness, purchase details).

> Status: early development. Working today: setup and login, a mobile-first web
> app (installable PWA) with a camera barcode scanner, metadata lookup (TMDB,
> Discogs, MusicBrainz, Open Library, Google Books, IGDB, Metron for single
> comic issues, AmiiboAPI, Scryfall, Pokémon TCG API and YGOPRODeck for
> toys-to-life and trading cards), barcode resolution
> with a confirm step, library / item / shelf views, manual values with history,
> JSON / CSV export, settings, API tokens and the REST API, plus the opt-in
> unofficial Blu-ray.com provider (you supply the app signing key), the opt-in
> unofficial GameEye provider (games, consoles, accessories and toys-to-life by
> barcode from a local copy of GameEye's offline database), and automatic
> values from Discogs (music) and eBay (everything else), and a GameEye importer
> (Settings > Import). More importers are next. See
> `CLAUDE.md` for the roadmap and [`docs/providers.md`](docs/providers.md) for the
> lookup chain.

## Install (Docker)

```yaml
# docker-compose.yml
services:
  hardcopy:
    image: ghcr.io/breezyslasher/hardcopy:latest
    restart: unless-stopped
    ports:
      - "8080:8080"
    volumes:
      - ./hardcopy-data:/data
```

```bash
docker compose up -d
```

Open `http://<server>:8080`, create the admin account, and configure API keys in
Settings. No `.env` file is needed. The full example with every optional
environment override is in [`docker/docker-compose.yml`](docker/docker-compose.yml).

### Scanning barcodes

Browsers only allow **live camera** access on HTTPS (or `localhost`). On plain
`http://<server>:8080` the Scan page still works with **Take or choose a photo** (your phone's
camera app takes a picture and Hardcopy reads the barcode from it) or by typing
the number. For live scanning, put Hardcopy behind an HTTPS reverse proxy (for
example Nginx Proxy Manager, Caddy or Traefik on OpenMediaVault) and set
`HARDCOPY_SECURE_COOKIES=true`.

Picking the media type before scanning makes lookups faster and more accurate.
On a phone, use the browser's "Add to Home screen" / "Install app" to get the PWA.

## API

REST + JSON under `/api/v1`, documented with OpenAPI at `/api/docs`
(raw spec: `/api/docs/json`). Authenticate with the session cookie or a personal
API token:

```bash
curl -X POST http://localhost:8080/api/v1/auth/token \
  -H 'content-type: application/json' \
  -d '{"username":"admin","password":"...","name":"my script"}'
```

```bash
curl -H 'Authorization: Bearer hc_...' http://localhost:8080/api/v1/copies
```

See [`docs/api.md`](docs/api.md) for conventions.

## Development

Requires Node 22.

```bash
npm install
```

```bash
npm run dev
```

```bash
npm test
```

| Command | What it does |
|---|---|
| `npm run dev` | API (port 8080) and web UI (port 5173, proxies `/api`) with hot reload |
| `npm test` | All tests |
| `npm run typecheck` | TypeScript check of server and web (also `npm run lint` for now) |
| `npm run openapi` | Regenerate `docs/openapi.json` and the web client's API types after changing routes |
| `npm run db:generate` | Generate a new migration from `server/src/db/schema.ts` |
| `npm run db:migrate` | Apply migrations (also done automatically at startup) |
| `docker build -f docker/Dockerfile -t hardcopy .` | Build the image |
