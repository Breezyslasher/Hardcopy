# Hardcopy

Self-hosted catalog for the physical media you own: what is on the shelf, which
edition it is, what condition it is in, and what it is worth over time.

Hardcopy separates the **work** (the movie, album, book...) from the **edition**
(a specific release: format, barcode, region, "Steelbook", "1st pressing"...) and
from the **copy** you physically own (condition, completeness, purchase details).

> Status: early development. The API is in place: setup, auth, API tokens,
> settings, works / editions / copies / collections, metadata lookup (TMDB,
> Discogs, MusicBrainz, Open Library, Google Books, IGDB) and barcode resolution
> with a confirm step. Values, import/export and the web UI are next. See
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
| `npm run dev` | API with hot reload on port 8080 (data in `server/data`) |
| `npm test` | All tests |
| `npm run typecheck` | TypeScript check (also `npm run lint` for now) |
| `npm run db:generate` | Generate a new migration from `server/src/db/schema.ts` |
| `npm run db:migrate` | Apply migrations (also done automatically at startup) |
| `docker build -f docker/Dockerfile -t hardcopy .` | Build the image |
