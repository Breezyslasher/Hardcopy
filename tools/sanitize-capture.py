#!/usr/bin/env python3
"""Sanitize a HAR capture (HTTP Toolkit export, or `mitmdump -r x.flow --set hardump=x.har`)
so it can be shared for writing an unofficial provider.

Removes cookies, auth headers, tokens, passwords, emails and account identifiers,
and keeps only what is needed to document endpoints: method, URL shape, status,
and request/response bodies with sensitive values replaced by "<redacted>".

Usage: python3 tools/sanitize-capture.py capture.har [--host blu-ray.com] > capture.json

Always review the output by hand before sharing it. Never commit raw captures.
"""
import argparse
import json
import re
import sys
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

SENSITIVE_KEY = re.compile(
    r"(auth|token|session|sess|cookie|passw|pwd|secret|key|sig|signature|nonce|csrf|xsrf|"
    r"user_?name|user_?id|uid|nick|account|email|login|device_?id|imei|android_?id|udid|install|ad_?id|"
    r"phone|address|lat|lon)",
    re.I,
)
KEEP_HEADERS = {"content-type", "accept", "user-agent", "x-requested-with"}
EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
LONG_SECRET = re.compile(r"\b[A-Za-z0-9_\-]{32,}\b")
MAX_BODY = 20000


def scrub_value(v):
    if isinstance(v, str):
        v = EMAIL.sub("<email>", v)
        return LONG_SECRET.sub("<redacted>", v)
    return v


def scrub(obj):
    if isinstance(obj, dict):
        return {k: ("<redacted>" if SENSITIVE_KEY.search(k) else scrub(v)) for k, v in obj.items()}
    if isinstance(obj, list):
        return [scrub(x) for x in obj]
    return scrub_value(obj)


def scrub_url(url):
    parts = urlsplit(url)
    q = [(k, "<redacted>" if SENSITIVE_KEY.search(k) else scrub_value(v)) for k, v in parse_qsl(parts.query, keep_blank_values=True)]
    path = LONG_SECRET.sub("<redacted>", parts.path)
    return urlunsplit((parts.scheme, parts.netloc, path, urlencode(q, safe="<>"), ""))


def scrub_body(text, mime):
    if not text:
        return None
    if "json" in (mime or "") or text.lstrip()[:1] in "{[":
        try:
            return scrub(json.loads(text))
        except ValueError:
            pass
    if "x-www-form-urlencoded" in (mime or ""):
        return {k: ("<redacted>" if SENSITIVE_KEY.search(k) else scrub_value(v)) for k, v in parse_qsl(text)}
    return scrub_value(text[:MAX_BODY])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("har")
    ap.add_argument("--host", help="only keep requests whose host contains this")
    args = ap.parse_args()
    with open(args.har, encoding="utf-8") as f:
        har = json.load(f)
    out = []
    for e in har.get("log", {}).get("entries", []):
        req, res = e.get("request", {}), e.get("response", {})
        if args.host and args.host not in urlsplit(req.get("url", "")).netloc:
            continue
        post = req.get("postData") or {}
        content = res.get("content") or {}
        out.append({
            "method": req.get("method"),
            "url": scrub_url(req.get("url", "")),
            "requestHeaders": {h["name"]: h["value"] for h in req.get("headers", []) if h["name"].lower() in KEEP_HEADERS},
            "requestBody": scrub_body(post.get("text"), post.get("mimeType")),
            "status": res.get("status"),
            "responseType": content.get("mimeType"),
            "responseBody": scrub_body(content.get("text"), content.get("mimeType")),
        })
    json.dump(out, sys.stdout, indent=2, ensure_ascii=False)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
