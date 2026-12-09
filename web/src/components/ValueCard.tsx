import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api, type Copy, errorMessage, type PricePoint, unwrap } from '../api/client';
import { CONDITIONS, type Condition, conditionLabel, money, sourceLabel } from '../lib/labels';
import { Button, Card, ErrorText, Field, Input, Select, Spinner, useToast } from './ui';

function age(iso: string): string {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days < 1) return 'today';
  if (days < 60) return `${days} day${days === 1 ? '' : 's'} ago`;
  const months = Math.round(days / 30);
  return months < 24 ? `${months} months ago` : `${Math.round(days / 365)} years ago`;
}

/** Inline SVG line of value over time (oldest to newest). */
function Sparkline({ points }: { points: PricePoint[] }) {
  const pts = [...points].reverse();
  const xs = pts.map((p) => new Date(p.recordedAt).getTime());
  // Needs at least two distinct dates to draw a meaningful line.
  if (new Set(xs).size < 2) return null;
  const ys = pts.map((p) => p.valueCents);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
  const W = 300;
  const H = 60;
  const sx = (x: number) => ((x - x0) / (x1 - x0)) * W;
  const sy = (y: number) => (y1 === y0 ? H / 2 : H - 4 - ((y - y0) / (y1 - y0)) * (H - 8));
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${sx(xs[i]!).toFixed(1)},${sy(p.valueCents).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-16 w-full" role="img" aria-label="Value over time">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="2" className="text-accent" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function ValueCard({ copy }: { copy: Copy }) {
  const qc = useQueryClient();
  const toast = useToast();
  const id = copy.id;
  const [adding, setAdding] = useState(false);
  const [value, setValue] = useState('');
  const today = () => new Date().toISOString().slice(0, 10);
  const [date, setDate] = useState(today);
  const [basis, setBasis] = useState<Condition | ''>(copy.conditionMedia ?? '');

  const history = useQuery({
    queryKey: ['copies', 'values', id],
    queryFn: () => unwrap(api.GET('/api/v1/copies/{id}/values', { params: { path: { id } } })),
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['copies'] });
    void qc.invalidateQueries({ queryKey: ['stats'] });
  };
  const add = useMutation({
    mutationFn: (cents: number) =>
      unwrap(
        api.POST('/api/v1/copies/{id}/values', {
          params: { path: { id } },
          body: { valueCents: cents, recordedAt: date, conditionBasis: basis || null },
        }),
      ),
    onSuccess: () => {
      refresh();
      setAdding(false);
      setValue('');
      setDate(today());
      toast('Value saved');
    },
  });
  const canAutoPrice = !!copy.edition.externalIds.discogs_release;
  const autoPrice = useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/copies/{id}/values/refresh', { params: { path: { id } } })),
    onSuccess: (r) => {
      refresh();
      const msg = r.results.map((x) =>
        x.status === 'recorded'
          ? `${sourceLabel(x.source)}: value updated (${x.message})`
          : x.status === 'no_data'
            ? `${sourceLabel(x.source)}: no price available`
            : `${sourceLabel(x.source)}: ${x.message ?? 'failed'}`,
      );
      toast(msg.length ? msg.join(' · ') : 'No pricing source is set up for this item');
    },
  });
  const del = useMutation({
    mutationFn: (pid: number) => unwrap(api.DELETE('/api/v1/values/{id}', { params: { path: { id: pid } } })),
    onSuccess: refresh,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const n = Number(value.replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || value.trim() === '') return;
    add.mutate(Math.round(n * 100));
  };

  const current = copy.currentValue;
  const points = history.data?.history ?? [];
  const paid = copy.purchasePriceCents;
  const delta = current && paid !== null && copy.purchaseCurrency === current.currency ? current.valueCents - paid : null;

  return (
    <Card>
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-semibold">Value</h2>
        {!adding && (
          <div className="flex gap-1">
            {canAutoPrice && (
              <Button variant="ghost" disabled={autoPrice.isPending} onClick={() => autoPrice.mutate()}>
                {autoPrice.isPending ? 'Refreshing…' : 'Refresh value'}
              </Button>
            )}
            <Button variant="ghost" onClick={() => setAdding(true)}>
              Add value
            </Button>
          </div>
        )}
      </div>

      {current ? (
        <div className="mb-3">
          <div className="text-3xl font-semibold">{money(current.valueCents, current.currency)}</div>
          <div className="text-sm text-neutral-400">
            {sourceLabel(current.source)}
            {current.copyId === null && ' (edition)'} · {age(current.recordedAt)}
            {delta !== null && (
              <span className={delta >= 0 ? 'ml-2 text-emerald-400' : 'ml-2 text-red-400'}>
                {delta >= 0 ? '+' : '−'}
                {money(Math.abs(delta), current.currency)} vs paid
              </span>
            )}
          </div>
        </div>
      ) : (
        !adding && <p className="mb-3 text-sm text-neutral-400">No value recorded yet.</p>
      )}

      {adding && (
        <form onSubmit={submit} className="mb-4 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Value">
              <Input inputMode="decimal" required autoFocus placeholder="0.00" value={value} onChange={(e) => setValue(e.target.value)} />
            </Field>
            <Field label="Date">
              <Input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
          </div>
          <Field label="Condition basis">
            <Select value={basis} onChange={(e) => setBasis(e.target.value as Condition | '')}>
              <option value="">Not specified</option>
              {CONDITIONS.map(([cid, label]) => (
                <option key={cid} value={cid}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <div className="flex gap-2">
            <Button type="submit" disabled={add.isPending}>
              Save value
            </Button>
            <Button type="button" variant="ghost" onClick={() => setAdding(false)}>
              Cancel
            </Button>
          </div>
          <ErrorText>{add.error ? errorMessage(add.error) : null}</ErrorText>
        </form>
      )}

      {history.isPending ? (
        <Spinner />
      ) : points.length > 0 ? (
        <>
          <Sparkline points={points} />
          <h3 className="mt-2 text-xs font-medium tracking-wide text-neutral-400 uppercase">History</h3>
          <ul className="text-sm">
            {points.map((p) => (
              <li key={p.id} className="flex items-center gap-3 border-b border-neutral-800/60 py-1.5 last:border-0">
                <span className="w-24 shrink-0 text-neutral-400">{p.recordedAt.slice(0, 10)}</span>
                <span className="flex-1">
                  {money(p.valueCents, p.currency)}
                  <span className="ml-2 text-neutral-500">
                    {[sourceLabel(p.source), p.copyId === null && 'edition', conditionLabel(p.conditionBasis)].filter(Boolean).join(' · ')}
                  </span>
                </span>
                {p.source === 'manual' && (
                  <button
                    type="button"
                    className="text-xs text-neutral-500 hover:text-red-400"
                    aria-label={`Delete value from ${p.recordedAt.slice(0, 10)}`}
                    disabled={del.isPending}
                    onClick={() => {
                      if (confirm('Delete this value?')) del.mutate(p.id);
                    }}
                  >
                    Delete
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <ErrorText>{del.error ? errorMessage(del.error) : autoPrice.error ? errorMessage(autoPrice.error) : null}</ErrorText>
    </Card>
  );
}
