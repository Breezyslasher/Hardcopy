import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, type Copy, errorMessage, unwrap } from '../api/client';
import { type CopyState, FullCopyFields, copyBody } from '../components/CopyFields';
import { Badge, Button, Card, EditionCover, ErrorText, Field, Input, Select, Spinner, useToast } from '../components/ui';
import { DETAIL_FIELDS, MEDIA_TYPES, applyDetailText, completenessLabel, conditionLabel, detailText, formatLabel, money, typeLabel } from '../lib/labels';
import { DetailFields } from '../components/DetailFields';
import { useCollections } from '../lib/collections';
import { ValueCard } from '../components/ValueCard';
import { useEnums } from '../lib/useEnums';

function Row({ label, children }: { label: string; children: ReactNode }) {
  if (children === null || children === undefined || children === '' || children === false) return null;
  return (
    <div className="flex justify-between gap-4 border-b border-neutral-800/60 py-2 text-sm last:border-0">
      <dt className="text-neutral-400">{label}</dt>
      <dd className="text-right text-neutral-100">{children}</dd>
    </div>
  );
}

const toCopyState = (c: Copy): CopyState => ({
  conditionMedia: c.conditionMedia,
  conditionPackaging: c.conditionPackaging,
  completeness: c.completeness,
  missingItems: c.missingItems.join(', '),
  purchasePrice: c.purchasePriceCents !== null ? (c.purchasePriceCents / 100).toFixed(2) : '',
  purchaseDate: c.purchaseDate ?? '',
  purchaseLocation: c.purchaseLocation ?? '',
  storageLocation: c.storageLocation ?? '',
  tags: c.tags.join(', '),
  notes: c.notes ?? '',
  collectionIds: c.collectionIds,
});

function EditCopy({ copy, onDone }: { copy: Copy; onDone: () => void }) {
  const qc = useQueryClient();
  const [state, setState] = useState(() => toCopyState(copy));
  const currency = copy.purchaseCurrency ?? 'USD';
  const save = useMutation({
    mutationFn: () => unwrap(api.PATCH('/api/v1/copies/{id}', { params: { path: { id: copy.id } }, body: copyBody(state, currency) })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['copies'] });
      void qc.invalidateQueries({ queryKey: ['collections'] });
      onDone();
    },
  });
  return (
    <div className="space-y-4">
      <FullCopyFields value={state} onChange={setState} currency={currency} />
      <ErrorText>{save.error ? errorMessage(save.error) : null}</ErrorText>
      <div className="flex gap-2">
        <Button variant="primary" onClick={() => save.mutate()} disabled={save.isPending}>
          Save
        </Button>
        <Button onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}

function EditEdition({ copy, onDone }: { copy: Copy; onDone: () => void }) {
  const qc = useQueryClient();
  const enums = useEnums();
  const e = copy.edition;
  const w = copy.work;
  const [s, set] = useState({
    type: w.type,
    title: w.title,
    year: w.year?.toString() ?? '',
    format: e.format,
    editionName: e.editionName ?? '',
    region: e.region ?? '',
    publisher: e.publisher ?? '',
    releaseDate: e.releaseDate ?? '',
    catalogNumber: e.catalogNumber ?? '',
    barcode: e.barcode ?? '',
    coverUrl: e.coverUrl ?? '',
  });
  // Type-specific fields (consoles, toys-to-life, cards) for whichever of those types is chosen.
  const [extra, setExtra] = useState<Record<string, string>>(() =>
    Object.fromEntries((['hardware', 'toys', 'cards'] as const).flatMap((t) => Object.entries(detailText(t, e.details as Record<string, unknown>)))),
  );
  // Split this edition off into a title of its own (e.g. a volume filed under another volume).
  const [split, setSplit] = useState(false);
  // How many editions share this title: renaming the title renames it for all of them.
  const siblings = useQuery({
    queryKey: ['editions', 'byWork', w.id],
    queryFn: () => unwrap(api.GET('/api/v1/editions', { params: { query: { workId: w.id, pageSize: 1 } } })),
  });
  const shared = (siblings.data?.total ?? 1) > 1;
  const renaming = s.title.trim() !== w.title || s.year !== (w.year?.toString() ?? '');
  const formats = enums.data?.formats[s.type] ?? null;
  const save = useMutation({
    mutationFn: async () => {
      if (!s.format) throw new Error('Choose a format');
      const year = s.year.trim() ? Number(s.year) : null;
      // A type change converts every edition of the work on the server; the
      // format chosen here is then applied to this edition.
      let workId: number | undefined;
      if (split) {
        const created = await unwrap(
          api.POST('/api/v1/works', {
            body: {
              type: s.type,
              title: s.title.trim(),
              year: Number.isInteger(year) ? year : null,
              creators: w.creators,
              coverUrl: s.coverUrl.trim() || null,
              externalIds: w.externalIds,
            },
          }),
        );
        workId = created.id;
      } else {
        await unwrap(
          api.PATCH('/api/v1/works/{id}', {
            params: { path: { id: w.id } },
            body: {
              title: s.title.trim(),
              year: Number.isInteger(year) ? year : null,
              // Other editions of the title keep their format when the new type allows it, else take this one.
              ...(s.type !== w.type ? { type: s.type, editionFormat: s.format } : {}),
            },
          }),
        );
      }
      await unwrap(
        api.PATCH('/api/v1/editions/{id}', {
          params: { path: { id: e.id } },
          body: {
            ...(workId ? { workId } : {}),
            format: s.format,
            // A type change converts the details on the server first; only the newer types' fields are sent from here.
            ...(DETAIL_FIELDS[s.type]
              ? { details: applyDetailText(s.type, s.format, s.type === w.type ? (e.details as Record<string, unknown>) : {}, extra) }
              : {}),
            editionName: s.editionName.trim() || null,
            region: s.region.trim() || null,
            publisher: s.publisher.trim() || null,
            releaseDate: s.releaseDate.trim() || null,
            catalogNumber: s.catalogNumber.trim() || null,
            barcode: s.barcode.trim() || null,
            coverUrl: s.coverUrl.trim() || null,
          },
        }),
      );
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['copies'] });
      onDone();
    },
  });
  const f = (k: keyof typeof s, label: string) => (
    <Field label={label}>
      <Input value={s[k]} onChange={(ev) => set({ ...s, [k]: ev.target.value })} />
    </Field>
  );
  return (
    <div className="space-y-4">
      <p className="text-xs text-neutral-500">Changes apply to every copy of this edition.</p>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={split} onChange={(ev) => setSplit(ev.target.checked)} />
        <span>
          Make this edition a separate title
          <span className="block text-xs text-neutral-500">
            For an edition filed under the wrong title, e.g. Vol. 1 saved under Vol. 2. The title and year below go to a new
            title for this edition only; other editions keep the current one.
          </span>
        </span>
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Title"
          hint={
            shared && !split ? (
              <span className={renaming ? 'text-amber-400' : undefined}>
                {renaming
                  ? `This renames the title for all ${siblings.data!.total} editions filed under it. To rename only this edition, tick "Make this edition a separate title" above.`
                  : `Shared by ${siblings.data!.total} editions.`}
              </span>
            ) : undefined
          }
        >
          <Input value={s.title} onChange={(ev) => set({ ...s, title: ev.target.value })} />
        </Field>
        {f('year', 'Year')}
        <Field label="Type" hint={s.type !== w.type && !split ? 'Applies to every edition of this title' : undefined}>
          <Select
            value={s.type}
            onChange={(ev) => {
              const type = ev.target.value as typeof s.type;
              const next = enums.data?.formats[type] ?? [];
              set({ ...s, type, format: next.includes(s.format) ? s.format : '' });
            }}
          >
            {MEDIA_TYPES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Format">
          {formats ? (
            <Select value={s.format} onChange={(ev) => set({ ...s, format: ev.target.value })}>
              {!s.format && <option value="">Choose format</option>}
              {formats.map((x) => (
                <option key={x} value={x}>
                  {formatLabel(x)}
                </option>
              ))}
            </Select>
          ) : (
            <Input value={s.format} onChange={(ev) => set({ ...s, format: ev.target.value })} />
          )}
        </Field>
        <DetailFields type={s.type} format={s.format} value={extra} onChange={setExtra} />
        {f('editionName', 'Edition name')}
        {f('region', 'Region')}
        {f('publisher', 'Publisher / label / studio')}
        {f('releaseDate', 'Release date')}
        {f('catalogNumber', 'Catalog number')}
        {f('barcode', 'Barcode')}
        <div className="sm:col-span-2">
          <Field label="Cover image URL" hint="Paste a link to any cover image, or leave empty to use the title's cover">
            <Input type="url" value={s.coverUrl} placeholder="https://…" onChange={(ev) => set({ ...s, coverUrl: ev.target.value })} />
          </Field>
        </div>
      </div>
      <ErrorText>{save.error ? errorMessage(save.error) : null}</ErrorText>
      <div className="flex gap-2">
        <Button variant="primary" onClick={() => save.mutate()} disabled={save.isPending}>
          Save
        </Button>
        <Button onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}

export function CopyPage() {
  const id = Number(useParams().id);
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const collections = useCollections();
  const [editing, setEditing] = useState<'copy' | 'edition' | null>(null);
  const q = useQuery({
    queryKey: ['copies', 'one', id],
    queryFn: () => unwrap(api.GET('/api/v1/copies/{id}', { params: { path: { id } } })),
  });
  const del = useMutation({
    mutationFn: () => unwrap(api.DELETE('/api/v1/copies/{id}', { params: { path: { id } } })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['copies'] });
      toast('Copy deleted');
      nav('/library');
    },
  });

  const findCover = useMutation({
    mutationFn: (editionId: number) =>
      unwrap(api.POST('/api/v1/editions/{id}/cover/find', { params: { path: { id: editionId } } })),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['copies'] });
      toast(r.found ? 'Cover added' : 'No source has a cover for this barcode. You can paste a cover URL under Edit.');
    },
    onError: (err) => toast(errorMessage(err)),
  });

  const workId = q.data?.work.id;
  const workEditions = useQuery({
    queryKey: ['editions', 'byWork', workId],
    queryFn: () => unwrap(api.GET('/api/v1/editions', { params: { query: { workId: workId!, pageSize: 1 } } })),
    enabled: workId !== undefined,
  });
  const splitVolumes = useMutation({
    mutationFn: (id: number) => unwrap(api.POST('/api/v1/works/{id}/split-volumes', { params: { path: { id } } })),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['copies'] });
      void qc.invalidateQueries({ queryKey: ['editions'] });
      toast(
        r.moved.length
          ? `Moved ${r.moved.length} edition${r.moved.length > 1 ? 's' : ''}: ${r.moved.map((m) => m.title).join(', ')}`
          : 'Every edition here is the same volume. Nothing to split.',
      );
    },
    onError: (err) => toast(errorMessage(err)),
  });

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorText>{errorMessage(q.error)}</ErrorText>;
  const c = q.data;
  const e = c.edition;
  const w = c.work;
  const d = e.details as Record<string, unknown>;
  const tracks = Array.isArray(d.tracks) ? (d.tracks as { position: string; title: string; duration?: string }[]) : [];
  const flags = [d.steelbook && 'Steelbook', d.slipcover && 'Slipcover', d.digibook && 'Digibook', d.completeSeries && 'Complete series'].filter(Boolean) as string[];
  const shelfNames = c.collectionIds.map((cid) => collections.data?.items.find((x) => x.id === cid)?.name).filter(Boolean);
  const blurayUrl = e.externalIds.bluray_com_url;
  const linkDefs: [string, string | undefined][] = [
    [
      'Blu-ray.com',
      e.externalIds.bluray_com &&
        (e.externalIds.bluray_com_url ?? `https://www.blu-ray.com/search/?quicksearch=1&section=bluraymovies&keyword=${encodeURIComponent(w.title)}`),
    ],
    [
      'GameEye',
      ((id) => id && `https://www.gameye.app/encyclopedia/${id}`)(
        e.externalIds.gameeye_id ?? (/^\d+$/.test(e.externalIds.gameeye ?? '') ? e.externalIds.gameeye : undefined),
      ),
    ],
    ['Discogs', e.externalIds.discogs_release && `https://www.discogs.com/release/${e.externalIds.discogs_release}`],
    ['MusicBrainz', e.externalIds.musicbrainz_release && `https://musicbrainz.org/release/${e.externalIds.musicbrainz_release}`],
    ['Open Library', e.externalIds.openlibrary_edition && `https://openlibrary.org/books/${e.externalIds.openlibrary_edition}`],
    ['TMDB', w.externalIds.tmdb && `https://www.themoviedb.org/${w.externalIds.tmdb}`],
    ['IGDB', w.externalIds.igdb && (w.metadata?.url as string | undefined)],
    ['Metron', w.externalIds.metron_issue && (w.metadata?.url as string | undefined)],
    ['Scryfall', w.externalIds.scryfall && (w.metadata?.url as string | undefined)],
    ['YGOPRODeck', w.externalIds.ygoprodeck && (w.metadata?.url as string | undefined)],
    ['TCGplayer', w.externalIds.pokemontcg && (w.metadata?.url as string | undefined)],
  ];
  const links = linkDefs
    .filter((l): l is [string, string] => !!l[1])
    .map(([name, href]) => (
      <a key={name} className="ml-2 text-accent underline" href={href} target="_blank" rel="noreferrer">
        {name}
      </a>
    ));
  const overview = (w.metadata?.overview ?? w.metadata?.summary ?? w.metadata?.description) as string | undefined;

  return (
    <div className="space-y-6">
      <div className="flex gap-4">
        <div className="w-32 shrink-0 space-y-2 sm:w-44">
          <EditionCover editionCover={e.coverUrl} workCover={w.coverUrl} format={e.format} alt={w.title} type={w.type} className="w-full" />
          {/* Movies and TV can swap a film poster for the real case art of this edition. */}
          {!e.coverUrl && (!w.coverUrl || w.type === 'movie' || w.type === 'tv') && e.barcode && (
            <Button variant="ghost" className="w-full" disabled={findCover.isPending} onClick={() => findCover.mutate(e.id)}>
              {findCover.isPending ? 'Searching…' : w.type === 'movie' || w.type === 'tv' ? 'Find case art' : 'Find cover'}
            </Button>
          )}
        </div>
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap gap-1">
            <Badge>{typeLabel(w.type)}</Badge>
            <Badge tone="accent">{formatLabel(e.format)}</Badge>
            {flags.map((f) => (
              <Badge key={f}>{f}</Badge>
            ))}
          </div>
          <h1 className="text-2xl leading-tight font-semibold">{w.title}</h1>
          <p className="text-neutral-400">{[w.year, w.creators.slice(0, 3).join(', ')].filter(Boolean).join(' · ')}</p>
          {e.editionName && <p className="text-neutral-200">{e.editionName}</p>}
          {overview && <p className="line-clamp-4 text-sm text-neutral-400">{overview}</p>}
          {['book', 'manga', 'comic'].includes(w.type) && (workEditions.data?.total ?? 0) > 1 && (
            <div>
              <Button disabled={splitVolumes.isPending} onClick={() => splitVolumes.mutate(w.id)}>
                {splitVolumes.isPending ? 'Checking volumes…' : `Split volumes (${workEditions.data!.total} editions share this title)`}
              </Button>
            </div>
          )}
          {blurayUrl && (
            <a
              href={blurayUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-neutral-700 px-3 py-1.5 text-sm font-medium hover:border-neutral-500"
            >
              View on Blu-ray.com
              <span aria-hidden>↗</span>
            </a>
          )}
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-semibold">My copy</h2>
            {editing !== 'copy' && <Button variant="ghost" onClick={() => setEditing('copy')}>Edit</Button>}
          </div>
          {editing === 'copy' ? (
            <EditCopy copy={c} onDone={() => setEditing(null)} />
          ) : (
            <dl>
              <Row label="Media condition">{conditionLabel(c.conditionMedia)}</Row>
              <Row label="Packaging condition">{conditionLabel(c.conditionPackaging)}</Row>
              <Row label="Completeness">{completenessLabel(c.completeness)}</Row>
              <Row label="Missing">{c.missingItems.join(', ')}</Row>
              <Row label="Paid">{money(c.purchasePriceCents, c.purchaseCurrency)}</Row>
              <Row label="Purchased">{[c.purchaseDate, c.purchaseLocation].filter(Boolean).join(' · ')}</Row>
              <Row label="Stored at">{c.storageLocation}</Row>
              <Row label="Shelves">{shelfNames.join(', ')}</Row>
              <Row label="Tags">{c.tags.join(', ')}</Row>
              <Row label="Notes">{c.notes}</Row>
              <Row label="Added">{new Date(c.createdAt).toLocaleDateString()}</Row>
            </dl>
          )}
        </Card>

        <Card>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-semibold">Edition</h2>
            {editing !== 'edition' && <Button variant="ghost" onClick={() => setEditing('edition')}>Edit</Button>}
          </div>
          {editing === 'edition' ? (
            <EditEdition copy={c} onDone={() => setEditing(null)} />
          ) : (
            <dl>
              <Row label="Format">{formatLabel(e.format)}</Row>
              {(DETAIL_FIELDS[w.type] ?? []).map((fd) => (
                <Row key={fd.key} label={fd.label}>
                  {Array.isArray(d[fd.key]) ? (d[fd.key] as string[]).join(', ') : (d[fd.key] as string | undefined)}
                </Row>
              ))}
              {!DETAIL_FIELDS[w.type] && <Row label="Platform">{d.platform as string}</Row>}
              <Row label="Seasons">{Array.isArray(d.seasons) ? (d.seasons as number[]).join(', ') : null}</Row>
              <Row label="Region">{e.region}</Row>
              <Row label="Publisher / label">{e.publisher}</Row>
              <Row label="Released">{e.releaseDate}</Row>
              <Row label="Catalog #">{e.catalogNumber}</Row>
              <Row label="Discs / volumes">{e.discCount}</Row>
              <Row label="Country">{d.country as string}</Row>
              <Row label="Pages">{d.pageCount as number}</Row>
              <Row label="Barcode">{e.barcode && <span className="font-mono">{e.barcode}</span>}</Row>
              <Row label="Links">{links.length ? links : null}</Row>
            </dl>
          )}
        </Card>
      </div>

      <ValueCard copy={c} />

      {tracks.length > 0 && (
        <Card>
          <h2 className="mb-2 font-semibold">Tracks</h2>
          <ol className="space-y-1 text-sm">
            {tracks.map((t, i) => (
              <li key={i} className="flex gap-3">
                <span className="w-10 shrink-0 text-neutral-500">{t.position}</span>
                <span className="flex-1">{t.title}</span>
                <span className="text-neutral-500">{t.duration}</span>
              </li>
            ))}
          </ol>
        </Card>
      )}

      <div className="flex flex-wrap gap-2">
        <Link to={`/library?q=${encodeURIComponent(w.title)}`}>
          <Button>Other copies</Button>
        </Link>
        <Button
          variant="danger"
          disabled={del.isPending}
          onClick={() => {
            if (confirm(`Delete this copy of “${w.title}”? Its price history is deleted too.`)) del.mutate();
          }}
        >
          Delete copy
        </Button>
      </div>
      <ErrorText>{del.error ? errorMessage(del.error) : null}</ErrorText>
    </div>
  );
}
