import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { FetchLike } from '../src/providers/http.js';

export function fixture(name: string): unknown {
  return JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8'));
}

export interface Route {
  /** Matches when every string is contained in the URL (or the request body). */
  match: (string | RegExp)[];
  status?: number;
  body?: unknown;
  /** Fixture file name; alternative to body. */
  fixture?: string;
}

export interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

/** A fetch replacement that serves fixtures and records every call. */
export function fakeFetch(routes: Route[]) {
  const calls: Call[] = [];
  const fn: FetchLike = async (url, init) => {
    const body = typeof init?.body === 'string' ? init.body : undefined;
    const call: Call = {
      url,
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body,
    };
    calls.push(call);
    const hay = url + '\n' + (body ?? '');
    const route = routes.find((r) => r.match.every((m) => (typeof m === 'string' ? hay.includes(m) : m.test(hay))));
    if (!route) return new Response('{"message":"not found"}', { status: 404 });
    const payload = route.fixture ? fixture(route.fixture) : route.body;
    return new Response(JSON.stringify(payload ?? null), {
      status: route.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetch: fn, calls };
}
