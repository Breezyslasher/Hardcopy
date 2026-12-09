# Blu-ray.com provider (unofficial)

> **Unofficial — may break.** Blu-ray.com has no public API. This provider
> replicates the requests made by the "My Movies by Blu-ray.com" Android app.
> That is against Blu-ray.com's terms of service. It is opt-in, off by default,
> used at your own risk with **your own account**, and may stop working at any
> time.

## Status

**Endpoints documented; client not implemented.** The endpoints and request
format below were read from the My Movies app (version 2026.2.0) by static
analysis of the APK the maintainer supplied. The client in `client.ts` is still
a stub: every request must be signed with a secret built into the app, and that
secret must not be committed (see "Request signing"). How to supply it is an
open decision. Until then the provider stays disabled even when the setting is
on, and movie scans use the UPC lookup -> title parser -> TMDB chain.

Last verified: 2026-12-09, static analysis of app 2026.2.0 only. No request has
been sent to Blu-ray.com yet, and response shapes are not documented.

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
| Barcode lookup | `GET /api/querygtin.php` | `gtin` (the barcode), `imgsz=1`, optional `othermedia=1` | Session if signed in |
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

A JSON body with an `error` field is a failure. The app treats codes 5, 6 and 7
as a stale session: it logs in again and retries. Code 23 means the timestamp is
out of range: the response carries the server's `ts`, and the app re-signs with
that timestamp and retries, up to 10 times. A response that is not JSON maps
HTTP 400 / 403 / 500 / 503 to generic errors.

### Request signing

`<APP_SECRET>` is a fixed value built into the app. Blu-ray.com issued it to the
app, not to the user. **It is deliberately not recorded here, in code, in
fixtures or anywhere else in this repository**, per the rule against committing
shared app secrets. Without it, requests cannot be signed.

## Fields

`map.ts` expects a normalized `BlurayRelease` (see `types.ts`): title, year,
format, edition name, Steelbook / Digibook / slipcover flags, region code,
studio, release date, disc count, UPC, Blu-ray.com ID and URL, cover image,
retailer exclusive, and an optional price. The client's job is to turn the raw
responses into that shape.

## Rules (from CLAUDE.md)

- Opt-in and off by default; labeled "Unofficial — may break".
- The user's own credentials, entered in Settings. Nothing shared is hardcoded.
- One lookup per user action, no crawling. At most 1 request per 2 seconds
  (configurable slower, not faster), exponential backoff on errors.
- Results are cached forever (edition + barcode match), so each disc costs one request.
- Any failure falls through to the next step of the chain; it never breaks a scan.
- Prices only as a side effect of a user-initiated lookup, stored with source `bluray_com`.
- Test fixtures are synthetic or fully sanitized.
