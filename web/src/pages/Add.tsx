import { useMutation, useQuery } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { api, type Candidate, errorMessage, lookupDetails, type MediaType, unwrap } from '../api/client';
import { ItemForm } from '../components/ItemForm';
import { Badge, Button, Card, Cover, ErrorText, Input, PageHeader, Select, Spinner, useToast } from '../components/ui';
import { MEDIA_TYPES, formatLabel, sourceLabel } from '../lib/labels';

/** A pasted URL is opened directly by the server, whatever type is selected. */
const isLink = (q: string) => /^\s*(https?:\/\/|www\.)\S+\s*$/i.test(q);

export function AddPage() {
  const toast = useToast();
  const [type, setType] = useState<MediaType>(() => (localStorage.getItem('hc.addType') as MediaType | null) || 'movie');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Candidate | null>(null);
  const providers = useQuery({ queryKey: ['providers'], queryFn: () => unwrap(api.GET('/api/v1/lookup/providers')) });
  const search = useMutation({
    mutationFn: () => unwrap(api.GET('/api/v1/lookup/search', { params: { query: { q: q.trim(), type, limit: 10 } } })),
  });
  const details = useMutation({
    mutationFn: (c: Candidate) => lookupDetails(c.source, c.sourceId).catch(() => c),
    onSuccess: (full, c) => setPicked({ ...full, work: { ...full.work, type: c.work.type } }),
  });

  const available = providers.data?.filter((p) => p.enabled && p.mediaTypes.includes(type) && p.capabilities.includes('search')) ?? [];

  function submit(e: FormEvent) {
    e.preventDefault();
    if (q.trim()) search.mutate();
  }

  if (picked) {
    return (
      <div className="space-y-4">
        <PageHeader title="Add" />
        <Card>
          <ItemForm
            key={`${picked.source}:${picked.sourceId}`}
            candidate={picked}
            source={picked.source}
            expanded
            onSaved={(r) => {
              toast(`Saved ${r.title}`);
              setPicked(null);
            }}
            onCancel={() => setPicked(null)}
          />
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <PageHeader title="Add by search" actions={<Link to="/scan"><Button>Scan instead</Button></Link>} />
      <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row">
        <Select
          value={type}
          onChange={(e) => {
            setType(e.target.value as MediaType);
            localStorage.setItem('hc.addType', e.target.value);
            search.reset();
          }}
          className="sm:w-40"
          aria-label="Type"
        >
          {MEDIA_TYPES.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </Select>
        <Input placeholder="Title, artist, author, or paste a link…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" autoFocus />
        <Button type="submit" variant="primary" disabled={!q.trim() || search.isPending || (!available.length && !isLink(q))}>
          Search
        </Button>
      </form>
      {providers.isSuccess && !available.length && !providers.data.some((p) => p.mediaTypes.includes(type)) && (
        <p className="text-sm text-neutral-400">
          There is no online source for this type: enter it manually, or scan its barcode to fill in the name.
        </p>
      )}
      {providers.isSuccess && !available.length && providers.data.some((p) => p.mediaTypes.includes(type)) && (
        <p className="text-sm text-neutral-400">
          No metadata source is set up for this type.{' '}
          <Link to="/settings" className="text-accent underline">
            Add an API key in Settings
          </Link>{' '}
          or enter it manually.
        </p>
      )}
      {!!available.length && (
        <p className="text-xs text-neutral-500">
          Searching {available.map((p) => p.name).join(', ')}. You can also paste a MusicBrainz, Discogs, TMDB, Open Library, Google Books or Blu-ray.com
          link to open that exact item.
        </p>
      )}

      {search.isPending && <Spinner label="Searching…" />}
      <ErrorText>{search.error ? errorMessage(search.error) : null}</ErrorText>
      {search.data && (
        <div className="space-y-2">
          {search.data.results.length === 0 && <p className="text-neutral-500">No results.</p>}
          {search.data.results.map((c) => (
            <button
              key={`${c.source}:${c.sourceId}`}
              type="button"
              onClick={() => details.mutate(c)}
              className="flex w-full gap-3 rounded-xl border border-neutral-800 bg-neutral-900/60 p-3 text-left hover:border-neutral-600"
            >
              <Cover src={c.work.coverUrl ?? c.edition?.coverUrl} alt={c.work.title} type={c.work.type} className="w-12 shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{c.work.title}</div>
                <div className="truncate text-sm text-neutral-400">
                  {[c.work.year, (c.work.creators ?? []).slice(0, 2).join(', ')].filter(Boolean).join(' · ')}
                </div>
                <div className="truncate text-xs text-neutral-500">
                  {[formatLabel(c.edition?.format), c.edition?.editionName, c.edition?.publisher, c.edition?.catalogNumber].filter(Boolean).join(' · ')}
                </div>
              </div>
              <Badge>{sourceLabel(c.source)}</Badge>
            </button>
          ))}
          {search.data.errors.map((e) => (
            <p key={e.source} className="text-xs text-neutral-500">
              {sourceLabel(e.source)} failed: {e.message}
            </p>
          ))}
        </div>
      )}
      {details.isPending && <Spinner label="Loading details…" />}

      <Button
        className="w-full"
        onClick={() => setPicked({ source: 'manual', sourceId: '', work: { type, title: q.trim(), creators: [], externalIds: {} }, edition: {} })}
      >
        Enter manually
      </Button>
    </div>
  );
}
