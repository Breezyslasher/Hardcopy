import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, unwrap } from '../api/client';
import { CopyGrid } from '../components/CopyGrid';
import { Button, Card, Spinner } from '../components/ui';
import { MEDIA_TYPES, money } from '../lib/labels';

export function HomePage() {
  const recent = useQuery({
    queryKey: ['copies', 'recent'],
    queryFn: () => unwrap(api.GET('/api/v1/copies', { params: { query: { sort: 'createdAt', order: 'desc', pageSize: 12 } } })),
  });
  const counts = useQuery({
    queryKey: ['copies', 'counts'],
    queryFn: async () => {
      const entries = await Promise.all(
        MEDIA_TYPES.map(async (m) => {
          const r = await unwrap(api.GET('/api/v1/copies', { params: { query: { type: [m.id], pageSize: 1 } } }));
          return [m, r.total] as const;
        }),
      );
      return entries.filter(([, n]) => n > 0);
    },
  });

  const stats = useQuery({
    queryKey: ['stats', 'summary'],
    queryFn: () => unwrap(api.GET('/api/v1/stats/summary')),
  });
  const s = stats.data;
  const main = s?.totals.find((t) => t.currency === s.currency);
  const paid = s?.purchaseTotals.find((t) => t.currency === s.currency);

  return (
    <div className="space-y-6">
      <Link to="/scan" className="block">
        <div className="flex items-center justify-center gap-3 rounded-2xl bg-accent py-8 text-2xl font-bold text-neutral-950 shadow-lg active:scale-[0.99]">
          <svg viewBox="0 0 24 24" className="h-8 w-8" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <path d="M3 7V4h3M21 7V4h-3M3 17v3h3M21 17v3h-3M7 8v8M10 8v8M13 8v8M17 8v8" />
          </svg>
          Scan
        </div>
      </Link>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {s && s.valuedCopies > 0 && (
          <Card className="col-span-2">
            <div className="text-3xl font-semibold">{money(main?.valueCents ?? 0, s.currency)}</div>
            <div className="text-sm text-neutral-400">
              collection value · {s.valuedCopies} of {s.copies} valued
              {paid && ` · paid ${money(paid.cents, s.currency)}`}
            </div>
            {s.totals
              .filter((t) => t.currency !== s.currency)
              .map((t) => (
                <div key={t.currency} className="text-sm text-neutral-400">
                  + {money(t.valueCents, t.currency)} ({t.copies} in {t.currency})
                </div>
              ))}
          </Card>
        )}
        <Card>
          <div className="text-3xl font-semibold">{recent.data?.total ?? '–'}</div>
          <div className="text-sm text-neutral-400">items owned</div>
        </Card>
        {counts.data?.map(([m, n]) => (
          <Link key={m.id} to={`/library?type=${m.id}`}>
            <Card className="hover:border-neutral-600">
              <div className="text-3xl font-semibold">{n}</div>
              <div className="text-sm text-neutral-400">{m.label}</div>
            </Card>
          </Link>
        ))}
      </div>

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Recently added</h2>
          <Link to="/library" className="text-sm text-accent">
            View all
          </Link>
        </div>
        {recent.isPending ? (
          <Spinner />
        ) : recent.data?.items.length ? (
          <CopyGrid copies={recent.data.items} />
        ) : (
          <Card className="space-y-3 text-center text-neutral-400">
            <p>Your shelf is empty. Scan a barcode or search to add your first item.</p>
            <Link to="/add">
              <Button>Add by search</Button>
            </Link>
          </Card>
        )}
      </section>
    </div>
  );
}
