# Blu-ray.com provider (unofficial)

> **Unofficial — may break.** Blu-ray.com has no public API. This provider
> replicates the requests made by the "My Movies by Blu-ray.com" Android app.
> That is against Blu-ray.com's terms of service. It is opt-in, off by default,
> used at your own risk with **your own account**, and may stop working at any
> time.

## Status

**Stubbed — awaiting captured endpoints.** The provider is wired into Settings,
the rate limiter and the movie/TV barcode chain, and the field mapping is
written (`map.ts`). The HTTP calls in `client.ts` are not implemented, because
the endpoints must come from observed app traffic, not guesses. Until they are,
the provider stays disabled even when the setting is on, and movie scans use the
UPC lookup -> title parser -> TMDB chain.

Last verified: never.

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

_Not yet documented._

| Purpose | Method + path | Auth | Notes |
|---|---|---|---|
| Login | | | |
| Barcode lookup | | | |
| Edition detail | | | |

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
