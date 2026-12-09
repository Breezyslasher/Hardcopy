import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { api, type MediaType, unwrap } from '../api/client';
import { CopyGrid, CopyList } from '../components/CopyGrid';
import { Button, Input, PageHeader, Select, Spinner } from '../components/ui';
import { useCollections } from '../lib/collections';
import { COMPLETENESS, MEDIA_TYPES, formatLabel, money } from '../lib/labels';
import { useEnums } from '../lib/useEnums';

const SORTS = [
  ['title', 'Title'],
  ['createdAt', 'Date added'],
  ['year', 'Year'],
  ['purchaseDate', 'Purchase date'],
  ['purchasePrice', 'Purchase price'],
  ['value', 'Value'],
] as const;
type Sort = (typeof SORTS)[number][0];

export function LibraryPage() {
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<'grid' | 'list'>(() => (localStorage.getItem('hc.libraryView') as 'grid' | 'list') ?? 'grid');
  const [q, setQ] = useState(params.get('q') ?? '');
  const enums = useEnums();
  const collections = useCollections();

  const type = (params.get('type') as MediaType | null) ?? undefined;
  const format = params.get('format') ?? undefined;
  const collectionId = params.get('collection') ? Number(params.get('collection')) : undefined;
  const completeness = params.get('completeness') ?? undefined;
  const sort = (params.get('sort') as Sort | null) ?? 'title';
  const order = (params.get('order') as 'asc' | 'desc' | null) ?? (sort === 'createdAt' || sort === 'value' ? 'desc' : 'asc');

  const setParam = (k: string, v: string | undefined) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    if (k === 'type') next.delete('format');
    setParams(next, { replace: true });
  };

  useEffect(() => {
    const t = setTimeout(() => {
      if ((params.get('q') ?? '') !== q) setParam('q', q.trim() || undefined);
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const query = useInfiniteQuery({
    queryKey: ['copies', 'library', params.toString()],
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      unwrap(
        api.GET('/api/v1/copies', {
          params: {
            query: {
              page: pageParam,
              pageSize: 60,
              sort,
              order,
              type: type ? [type] : undefined,
              format: format ? [format] : undefined,
              collectionId,
              completeness: completeness ? [completeness as (typeof COMPLETENESS)[number][0]] : undefined,
              q: params.get('q') || undefined,
            },
          },
        }),
      ),
    getNextPageParam: (last) => (last.page * last.pageSize < last.total ? last.page + 1 : undefined),
  });
  const items = query.data?.pages.flatMap((p) => p.items) ?? [];
  const total = query.data?.pages[0]?.total;
  const valueTotals = query.data?.pages[0]?.valueTotals ?? [];
  const valued = valueTotals.reduce((n, t) => n + t.count, 0);
  // With a type chosen, its formats; otherwise every format, grouped by type
  // (each format listed once, under the first type that uses it).
  const formatGroups = (() => {
    const all = enums.data?.formats as Record<string, string[]> | undefined;
    if (!all) return [];
    if (type) return [{ label: null as string | null, formats: all[type] ?? [] }];
    const seen = new Set<string>();
    return MEDIA_TYPES.map((m) => {
      const fs = (all[m.id] ?? []).filter((f) => !seen.has(f));
      fs.forEach((f) => seen.add(f));
      return { label: m.label as string | null, formats: fs };
    }).filter((g) => g.formats.length);
  })();

  return (
    <div className="space-y-4">
      <PageHeader
        title={`Library${total !== undefined ? ` (${total})` : ''}`}
        actions={
          <Button
            onClick={() => {
              const v = view === 'grid' ? 'list' : 'grid';
              setView(v);
              localStorage.setItem('hc.libraryView', v);
            }}
          >
            {view === 'grid' ? 'List' : 'Grid'}
          </Button>
        }
      />
      <Input placeholder="Search title, edition, barcode, notes" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        <Select value={type ?? ''} onChange={(e) => setParam('type', e.target.value || undefined)} aria-label="Type">
          <option value="">All types</option>
          {MEDIA_TYPES.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </Select>
        <Select value={format ?? ''} onChange={(e) => setParam('format', e.target.value || undefined)} aria-label="Format">
          <option value="">All formats</option>
          {formatGroups.map((g) =>
            g.label ? (
              <optgroup key={g.label} label={g.label}>
                {g.formats.map((f) => (
                  <option key={f} value={f}>
                    {formatLabel(f)}
                  </option>
                ))}
              </optgroup>
            ) : (
              g.formats.map((f) => (
                <option key={f} value={f}>
                  {formatLabel(f)}
                </option>
              ))
            ),
          )}
        </Select>
        <Select value={collectionId ?? ''} onChange={(e) => setParam('collection', e.target.value || undefined)} aria-label="Shelf">
          <option value="">All shelves</option>
          {collections.data?.items.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Select value={completeness ?? ''} onChange={(e) => setParam('completeness', e.target.value || undefined)} aria-label="Completeness">
          <option value="">Any completeness</option>
          {COMPLETENESS.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </Select>
        <Select
          value={`${sort}:${order}`}
          onChange={(e) => {
            const [s, o] = e.target.value.split(':');
            const next = new URLSearchParams(params);
            next.set('sort', s!);
            next.set('order', o!);
            setParams(next, { replace: true });
          }}
          aria-label="Sort"
        >
          {SORTS.flatMap(([id, label]) => [
            <option key={id + 'a'} value={`${id}:asc`}>
              {label} ↑
            </option>,
            <option key={id + 'd'} value={`${id}:desc`}>
              {label} ↓
            </option>,
          ])}
        </Select>
      </div>

      {total !== undefined && total > 0 && (
        <p className="text-sm text-neutral-400">
          {valueTotals.length ? (
            <>
              <span className="font-semibold text-neutral-100">{valueTotals.map((t) => money(t.valueCents, t.currency)).join(' + ')}</span>
              {' · '}
              {valued === total ? `all ${total} items valued` : `${valued} of ${total} items valued`}
            </>
          ) : (
            'No values recorded for these items yet'
          )}
        </p>
      )}

      {query.isPending ? (
        <Spinner />
      ) : items.length === 0 ? (
        <p className="py-12 text-center text-neutral-500">Nothing here yet.</p>
      ) : view === 'grid' ? (
        <CopyGrid copies={items} />
      ) : (
        <CopyList copies={items} />
      )}
      {query.hasNextPage && (
        <Button className="w-full" onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage}>
          {query.isFetchingNextPage ? 'Loading…' : 'Load more'}
        </Button>
      )}
    </div>
  );
}
