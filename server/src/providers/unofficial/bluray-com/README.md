# Blu-ray.com provider (unofficial)

> **Unofficial — may break.** Blu-ray.com has no public API. This provider
> replicates the requests made by the "My Movies by Blu-ray.com" Android app.
> That is against Blu-ray.com's terms of service. It is opt-in, off by default,
> used at your own risk with **your own account**, and may stop working at any
> time.

## Status

**Implemented, off by default, and gated on the signing key.** `client.ts` signs
and sends the barcode lookup and product-detail requests; `map.ts` turns the
responses into editions. The endpoints, parameters and field names were read
from the My Movies app (version 2026.2.0) by static analysis of the APK the
maintainer supplied. The request-signing key is **not** in this repository: the
provider is disabled until the key is entered in Settings (`blurayComSecret`).
With no key, or on any error, movie scans fall through to UPC lookup -> title
parser -> TMDB.

Last verified: 2026-12-09, against the live API. Signed `quicksearch.php`,
`products/get.php` and `querygtin.php` all work without a session. The barcode
lookup must send the code as a 14-digit GTIN, as the app does (`jp0.b()` pads
it); a 12- or 13-digit `gtin` gets error 8. `userauth.php` accepts the signed
POST (a made-up account gets error 4) and a real account's login was seen
working from a user's server. A made-up session gets HTTP 403 with error 5.
Live responses send numbers as strings (`"ultrahd":"1"`), use `categoryid`
rather than `ctid`, wrap product detail in `item`, and barcode results can lack
`url` and the format flags (the title carries a "4K" / "3D" suffix instead);
the mapper handles all of these. `categoryid` is 7 for Blu-ray (4K and 3D included)
and 21 for DVD, as the app's own category classes define them. Neither barcode
results nor product detail carry a TV flag (checked live with a TV season on DVD,
2026-12-09), but a TV release's `year` is a range (`"2009-2010"`), so a range, or a
season or "complete series" title, is filed as TV. Product detail adds only a synopsis,
release date, page URL and Amazon prices, so a scan makes just the barcode call. DVD
covers are under `movies/dvdcovers/` rather than `movies/covers/`; both have `_front.jpg`.
Product detail's `url` is a redirect (`/link/mobile.php?t=…&url=<page>`); the page inside is kept.

A Blu-ray.com page link pasted into Add by search (`/movies/<slug>/<pid>/` for Blu-ray and
4K, `/dvd/<slug>/<pid>/` for DVD) opens that disc with one product detail request,
`productid=<pid>` and `categoryid` 7 or 21.

## Capturing the app's traffic (done by the maintainer, locally)

1. Install the My Movies app on an emulator or rooted device. Either patch the
   APK with `apk-mitm` or install the HTTP Toolkit / mitmproxy CA as a system cert.
2. Capture with HTTP Toolkit or `mitmdump -w mymovies.flow`.
3. In the app: log in, scan (or type) one barcode, open the result's detail page.
4. Sanitize before sharing anything: `python3 tools/sanitize-capture.py mymovies.har > capture.json`
   strips cookies, auth headers, tokens, passwords and account IDs. Review the
   output by hand as well.
5. Document below: base URL, login flow, barcode lookup, edition detail, and the
   response fields that map to the list in "Fields".

Never commit raw captures, tokens, app secrets or session data. Do not run the
capture in GitHub Actions: this repository is public, so workflow logs and
artifacts are public too.

## Endpoints (as observed)

Base URL: `https://m.blu-ray.com`. Requests are `GET` with query parameters
unless marked otherwise. Responses are JSON.

| Purpose | Method + path | Parameters | Auth |
|---|---|---|---|
| Barcode lookup | `GET /api/querygtin.php` | `gtin` (the barcode **padded to 14 digits**: `00` + UPC-A, `0` + EAN-13), `imgsz=1`, `othermedia=1` (the scanner always sends it) | Session if signed in (not required) |
| Product detail | `GET /api/products/get.php` | `productid`, `categoryid`, optional `gpid`, `imgsz=1` | Session if signed in |
| Search | `GET /api/quicksearch.php` | `keyword`, `section`, `country` (`ALL` if not set) | Session if signed in |
| Login | `POST /api2/userauth.php` | `u` (username), `eph` (see below); the app also sends push IDs (`gcmregid` / `fcmregid`), which Hardcopy would not send | Returns `session` and `userid` |

`section` values seen in the app include `bluraymovies`, `4k`, `3d`,
`dvdmovies` and several game platforms.

The app also calls collection, price tracker, deals, news and release-calendar
endpoints. Hardcopy does not use them: per the rules, it never syncs catalogs or
pulls prices in bulk.

### Common parameters

Every request carries:

| Param | Value |
|---|---|
| `an` | MD5 (hex) of the app ID string `MyMovies Android <version>` |
| `au` | 16-character random alphanumeric nonce |
| `at` | Unix timestamp in seconds |
| `ah` | SHA-256 (hex) of `au + an + at + <APP_SECRET>` |
| `rs` | SHA-512 (hex) of the canonical query string + `<APP_SECRET>` (computed last) |
| `session` | Session token, for signed-in calls |

Canonical query string: all parameters except `rs`, sorted by key, each
`key=value` URL-encoded as UTF-8, joined with `&`.

Login does not send the password itself: `eph` is Base64 (no line wrapping) of
`SHA-256-hex(au + at) + MD5-hex(password)`. Login is signed with `ah` / `rs`
like every other call.

### Errors

A JSON body with an `error` field is a failure, usually with HTTP 200. The app
treats codes 5, 6 and 7 as a stale session: it logs in again and retries. Code 23 means the timestamp is
out of range: the response carries the server's `ts`, and the app re-signs with
that timestamp and retries, up to 10 times. A response that is not JSON maps
HTTP 400 / 403 / 500 / 503 to codes 8 / 3 / 2 / 18.

Messages the app shows per code (from its error table): 4 incorrect username or
password, 5 no session, 6 session expired, 10 no such product in collection,
11 no such collection category, 12 no such product, 14 user not allowed access,
15 try again later, 16 not released yet, 18 closed for maintenance, 19 app
version no longer supported. Codes 2, 3, 7, 8, 9, 17 and 23 are shown only as
"Connection error (code N)". Code 8 is also what the app uses for HTTP 400, so
it most likely means the server rejected the request itself.

### Headers

The app sends `User-Agent: My Movies/<version> Android <release> (<sdk>)` and
Java's default `Accept`. Hardcopy sends the same shape (`client.ts`,
`appHeaders`) for these requests instead of its own User-Agent.

### Request signing

`<APP_SECRET>` is a fixed value built into the app. Blu-ray.com issued it to the
app, not to the user. **It is deliberately not recorded here, in code, in
fixtures or anywhere else in this repository**, per the rule against committing
shared app secrets. Without it, requests cannot be signed.

To use the provider, the operator supplies the key themselves in Settings
(`blurayComSecret`), where it is stored only in their own database, exactly like
an API key. Recover it from your own copy of the app (for example by reading the
string the app signs with) — Hardcopy does not ship it. `blurayComAppVersion`
(default `2026.2.0`) must match the app version the key belongs to, because the
app version is hashed into the `an` parameter. The implementation of the signing
is in `sign.ts`; `sign.test.ts` checks it against a throwaway key.

### Login

Optional: none of the endpoints Hardcopy uses need a session. When the user
sets `blurayComUsername` / `blurayComPassword`, Hardcopy logs in the way the app
does and sends the session along, as the app would:

- `POST /api2/userauth.php`, form-encoded body (the signed canonical query),
  with `u` = username and `eph` = Base64 (no wrapping) of
  `SHA-256-hex(au + at) + MD5-hex(password)`, signed like every other call
  (`eph` is part of the `rs` signature). The password itself is never sent.
- The response carries `session` and `userid`. Hardcopy keeps the session in
  memory only (never logged or stored), and logs in again once on error 5 / 6 / 7
  (a rejected session arrives as HTTP 403 with error 5). Error 4 is a wrong
  username or password.
- Hardcopy does not send the app's push-notification IDs (`gcmregid` /
  `fcmregid`).

## Fields (as read from the app's own parser)

Each `items[]` entry of `querygtin.php` carries (only mapped fields listed):

| JSON field | Meaning | Maps to |
|---|---|---|
| `pid` / `ctid` | product id / category id | `sourceId` = `pid/ctid`; used for detail lookups |
| `title`, `the` | sortable title and leading article | title (`the` + ` ` + `title`) |
| `edition` | edition name, e.g. "Steelbook" | edition name |
| `url` | Blu-ray.com page | link; format is read from the slug |
| `coverurl0` | cover image URL | cover |
| `year` | "YYYY" or "YYYY-YYYY" (TV range) | year (first) |
| `studio` | studio / distributor | publisher |
| `releasetimestamp` | Unix seconds | release date |
| `numdiscs` | disc count | disc count |
| `regions` | bitmask: 1=A, 2=B, 4=C | region ("A", "B", "A/B/C"...) |
| `countrycode` | ISO country, e.g. "US" | details.country |
| `ultrahd`, `3d` | format flags | 4K / 3D (else read from URL slug) |
| `tv`, `tvseries` | TV flags | work type tv vs movie |
| `slipcover`, `slipbox` | packaging | slipcover flag |

Format is taken from the URL slug (`-4K-Blu-ray`, `-DVD`, `-3D`...) and overridden
by the `ultrahd` / `3d` flags; the numeric media/category ids have no public
lookup table. Steelbook / Digibook are detected from the edition text and, in the
detail response, the `packaging.case` field. Product detail (`products/get.php`)
adds `gtin`, `discs`, `releasedate` and `packaging`.

**Pricing is not read.** The detail response carries third-party retailer prices
(Amazon, Best Buy...). Those are not Blu-ray.com valuations, so Hardcopy does not
turn them into price points; movie values come from the normal pricing sources or
manual entry.

## Rules (from CLAUDE.md)

- Opt-in and off by default; labeled "Unofficial — may break".
- The user's own credentials, entered in Settings. Nothing shared is hardcoded.
- One lookup per user action, no crawling. At most 1 request per 2 seconds
  (configurable slower, not faster), exponential backoff on errors.
- Results are cached forever (edition + barcode match), so each disc costs one request.
- Any failure falls through to the next step of the chain; it never breaks a scan.
- Prices only as a side effect of a user-initiated lookup, stored with source `bluray_com`.
- Test fixtures are synthetic or fully sanitized.
