import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useState } from 'react';
import { api, errorMessage, unwrap } from '../api/client';
import { Badge, Button, Card, ErrorText, Field, Input, Spinner, useToast } from '../components/ui';
import { useMe } from '../lib/auth';
import { formatLabel, money, typeLabel } from '../lib/labels';

function Section({ title, children, description }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <Card className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        {description && <p className="text-sm text-neutral-400">{description}</p>}
      </div>
      {children}
    </Card>
  );
}

function ExportSection() {
  const link = 'inline-flex items-center rounded-lg border border-neutral-700 px-4 py-2 text-sm font-medium hover:border-neutral-500';
  return (
    <Section
      title="Export"
      description="JSON is a full, lossless backup: works, editions, copies, shelves, value history and your confirmed barcodes. CSV is one row per copy for spreadsheets. API keys, users and tokens are never included."
    >
      <div className="flex flex-wrap gap-2">
        <a className={link} href="/api/v1/export/json" download>
          Download JSON
        </a>
        <a className={link} href="/api/v1/export/csv" download>
          Download CSV
        </a>
      </div>
    </Section>
  );
}

function ImportSection({ currency }: { currency: string }) {
  const qc = useQueryClient();
  const [csv, setCsv] = useState<string | null>(null);
  const [fileName, setFileName] = useState('');
  const [jobId, setJobId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const preview = useMutation({
    mutationFn: (text: string) => unwrap(api.POST('/api/v1/import/gameeye/preview', { body: { csv: text } })),
  });
  const start = useMutation({
    mutationFn: (text: string) => unwrap(api.POST('/api/v1/import/gameeye', { body: { csv: text } })),
    onSuccess: (j) => setJobId(j.id),
  });
  const job = useQuery({
    queryKey: ['import-job', jobId],
    queryFn: () => unwrap(api.GET('/api/v1/import/jobs/{id}', { params: { path: { id: jobId! } } })),
    enabled: !!jobId,
    refetchInterval: (q) => (q.state.data?.status === 'running' ? 1000 : false),
  });
  const finished = job.data && job.data.status !== 'running';
  const [invalidated, setInvalidated] = useState(false);
  if (finished && !invalidated) {
    setInvalidated(true);
    void qc.invalidateQueries();
  }
  const reset = () => {
    setCsv(null);
    setFileName('');
    setJobId(null);
    setInvalidated(false);
    preview.reset();
    start.reset();
  };
  const p = preview.data;
  const items = p?.items.filter((i) => i.copies > 0) ?? [];
  return (
    <Section
      title="Import"
      description="Move a collection over from another app. GameEye: in the app, export your collection as CSV, then pick the file here. Games, consoles, controllers, accessories and toys-to-life come in with their ownership, price paid, notes, tags and value. Digital items are skipped. Importing the same file again adds nothing twice."
    >
      {!jobId && (
        <label className="inline-flex cursor-pointer items-center rounded-lg border border-neutral-700 px-4 py-2 text-sm font-medium hover:border-neutral-500">
          {fileName ? `Change file (${fileName})` : 'Choose GameEye CSV…'}
          <input
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              const text = await f.text();
              setFileName(f.name);
              setCsv(text);
              setShowAll(false);
              preview.mutate(text);
            }}
          />
        </label>
      )}
      {preview.isPending && <Spinner />}
      {preview.error && <ErrorText>{errorMessage(preview.error)}</ErrorText>}
      {p && !jobId && (
        <div className="space-y-3 text-sm">
          <p>
            <strong>{p.copies}</strong> item{p.copies === 1 ? '' : 's'} to add
            {Object.keys(p.byType).length > 0 &&
              ` (${Object.entries(p.byType)
                .map(([t, n]) => `${n} ${typeLabel(t).toLowerCase()}`)
                .join(', ')})`}
            {p.valueCents > 0 && <>, worth {money(p.valueCents, currency)} by the export’s values</>}.
          </p>
          {p.skipped.length > 0 && (
            <p className="text-neutral-400">
              Skipped {p.skipped.length}: {[...new Set(p.skipped.map((x) => x.reason))].join(', ').toLowerCase()}.
            </p>
          )}
          {p.alreadyImported > 0 && (
            <p className="text-neutral-400">
              {p.alreadyImported} were imported before: no copies are added twice
              {p.gameeye ? ', but missing covers and barcodes are filled in from GameEye' : ''}.
            </p>
          )}
          <p className="text-neutral-400">
            {p.gameeye
              ? 'Every item (games, systems, accessories, toys) will be matched in the GameEye database for its cover, barcode and release date.'
              : 'Download the GameEye database under Unofficial providers first to get covers and barcodes for every item, including consoles, accessories and toys.'}{' '}
            {p.igdb
              ? 'Games are also matched on IGDB for summaries and genres; this takes about a second per game.'
              : p.gameeye
                ? ''
                : 'Or add IGDB keys under Metadata sources for game covers.'}
          </p>
          {items.length > 0 && (
            <>
              <ul className="max-h-80 divide-y divide-neutral-800 overflow-y-auto rounded-lg border border-neutral-800">
                {(showAll ? items : items.slice(0, 20)).map((i, k) => (
                  <li key={k} className="flex justify-between gap-3 px-3 py-1.5">
                    <span className="min-w-0">
                      <span className="font-medium">{i.title}</span>
                      <span className="block text-xs text-neutral-500">
                        {[typeLabel(i.type), i.platform, formatLabel(i.format), i.editionName].filter(Boolean).join(' · ')}
                        {i.copies > 1 && ` · ${i.copies} copies`}
                      </span>
                    </span>
                    {i.valueCents > 0 && <span className="shrink-0 text-neutral-400">{money(i.valueCents, currency)}</span>}
                  </li>
                ))}
              </ul>
              {!showAll && items.length > 20 && (
                <Button variant="ghost" onClick={() => setShowAll(true)}>
                  Show all {items.length}
                </Button>
              )}
            </>
          )}
          {start.error && <ErrorText>{errorMessage(start.error)}</ErrorText>}
          <div className="flex gap-2">
            {/* With nothing new to add, a run still fills in GameEye covers for earlier imports. */}
            <Button disabled={(!p.copies && !(p.gameeye && p.alreadyImported)) || start.isPending} onClick={() => csv && start.mutate(csv)}>
              {p.copies
                ? `Import ${p.copies} item${p.copies === 1 ? '' : 's'}`
                : `Fill in covers for ${p.alreadyImported} item${p.alreadyImported === 1 ? '' : 's'}`}
            </Button>
            <Button variant="ghost" onClick={reset}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {job.data && (
        <div className="space-y-2 text-sm">
          <div className="h-2 overflow-hidden rounded bg-neutral-800">
            <div className="h-full bg-accent transition-all" style={{ width: `${job.data.total ? (100 * job.data.done) / job.data.total : 100}%` }} />
          </div>
          <p>
            {job.data.status === 'running'
              ? `Importing… ${job.data.done} of ${job.data.total}`
              : job.data.status === 'failed'
                ? `Import stopped: ${job.data.error}`
                : `Done. Added ${job.data.createdCopies} item${job.data.createdCopies === 1 ? '' : 's'}${
                    job.data.matchedGameEye ? `, ${job.data.matchedGameEye} found in GameEye` : ''
                  }${job.data.matched ? `, ${job.data.matched} games matched on IGDB` : ''}${
                    job.data.updated ? `. Filled in covers and barcodes for ${job.data.updated} items imported before` : ''
                  }.`}
          </p>
          {finished && job.data.unmatched.length > 0 && (
            <details className="text-neutral-400">
              <summary className="cursor-pointer">{job.data.unmatched.length} items not matched (saved without a cover)</summary>
              <ul className="mt-1 list-disc pl-5">
                {job.data.unmatched.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            </details>
          )}
          {finished && job.data.failed.length > 0 && (
            <ErrorText>
              {job.data.failed.length} could not be saved: {job.data.failed.map((f) => `${f.title} (${f.error})`).join('; ')}
            </ErrorText>
          )}
          {finished && (
            <div className="flex gap-2">
              <a href="/library" className="inline-flex items-center rounded-lg border border-neutral-700 px-4 py-2 font-medium hover:border-neutral-500">
                Open library
              </a>
              <Button variant="ghost" onClick={reset}>
                Import another file
              </Button>
            </div>
          )}
        </div>
      )}
    </Section>
  );
}

function RepairSection() {
  const qc = useQueryClient();
  const toast = useToast();
  const [checked, setChecked] = useState(false);
  const [skip, setSkip] = useState<Set<number>>(new Set());
  const list = useQuery({
    queryKey: ['type-repairs'],
    queryFn: () => unwrap(api.GET('/api/v1/maintenance/type-repairs')),
    enabled: checked,
  });
  const fix = useMutation({
    mutationFn: (workIds: number[]) => unwrap(api.POST('/api/v1/maintenance/type-repairs', { body: { workIds } })),
    onSuccess: (r) => {
      toast(`Fixed ${r.fixed.length} item${r.fixed.length === 1 ? '' : 's'}`);
      setSkip(new Set());
      void qc.invalidateQueries();
    },
  });
  const items = list.data?.items ?? [];
  const chosen = items.filter((r) => !skip.has(r.workId)).map((r) => r.workId);
  const titleOf = (id: number | null) => (id === null ? null : items.find((r) => r.workId === id)?.newTitle);
  return (
    <Section
      title="Repair"
      description="Finds movies and TV shows filed under the wrong type: season sets and numbered sets (“Naruto Shippuden: Set 17”) saved as movies, and film collections saved as TV. Nothing changes until you press Fix."
    >
      {!checked ? (
        <Button variant="secondary" onClick={() => setChecked(true)}>
          Check for misfiled items
        </Button>
      ) : list.isPending ? (
        <Spinner />
      ) : list.isError ? (
        <ErrorText>{errorMessage(list.error)}</ErrorText>
      ) : !items.length ? (
        <div className="flex items-center gap-3 text-sm text-neutral-400">
          Nothing to fix.
          <Button variant="ghost" onClick={() => void list.refetch()}>
            Check again
          </Button>
        </div>
      ) : (
        <>
          <ul className="divide-y divide-neutral-800">
            {items.map((r) => {
              const joins = r.joinsWorkId !== null ? (titleOf(r.joinsWorkId) ?? r.newTitle) : null;
              return (
                <li key={r.workId} className="py-2 text-sm">
                  <label className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={!skip.has(r.workId)}
                      onChange={(e) => {
                        const next = new Set(skip);
                        if (e.target.checked) next.delete(r.workId);
                        else next.add(r.workId);
                        setSkip(next);
                      }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{r.title}</span>
                      <span className="block text-xs text-neutral-400">
                        {typeLabel(r.from)} → {typeLabel(r.to)}
                        {r.newTitle !== r.title && ` as “${r.newTitle}”`}
                        {r.editionName && `, edition “${r.editionName}”`}
                        {joins && ` · grouped with ${joins}`} · {r.reason}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          {fix.error && <ErrorText>{errorMessage(fix.error)}</ErrorText>}
          <div className="flex gap-2">
            <Button disabled={!chosen.length || fix.isPending} onClick={() => fix.mutate(chosen)}>
              {fix.isPending ? 'Fixing…' : `Fix ${chosen.length} item${chosen.length === 1 ? '' : 's'}`}
            </Button>
            <Button variant="ghost" onClick={() => void list.refetch()}>
              Check again
            </Button>
          </div>
        </>
      )}
    </Section>
  );
}

type SettingsData = Awaited<ReturnType<typeof loadSettings>>;
const loadSettings = () => unwrap(api.GET('/api/v1/settings'));

function usePatch() {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) => unwrap(api.PATCH('/api/v1/settings', { body: body as never })),
    onSuccess: (data) => {
      qc.setQueryData(['settings'], data);
      void qc.invalidateQueries({ queryKey: ['providers'] });
      toast('Settings saved');
    },
  });
}

function GeneralSettings({ s, admin }: { s: SettingsData; admin: boolean }) {
  const patch = usePatch();
  const v = s.values as Record<string, string | number | boolean | null>;
  const [form, setForm] = useState({
    currency: String(v.currency ?? 'USD'),
    language: String(v.language ?? 'en-US'),
    ebayMarketplace: String(v.ebayMarketplace ?? 'EBAY_US'),
    priceRefreshDays: String(v.priceRefreshDays ?? 7),
  });
  const locked = (k: string) => s.envOverrides.includes(k);
  function submit(e: FormEvent) {
    e.preventDefault();
    const body: Record<string, unknown> = {};
    if (!locked('currency')) body.currency = form.currency.trim().toUpperCase();
    if (!locked('language')) body.language = form.language.trim();
    if (!locked('ebayMarketplace')) body.ebayMarketplace = form.ebayMarketplace.trim().toUpperCase();
    if (!locked('priceRefreshDays')) body.priceRefreshDays = Number(form.priceRefreshDays);
    patch.mutate(body);
  }
  const f = (k: keyof typeof form, label: string) => (
    <Field label={label} hint={locked(k) ? 'Set by an environment variable' : s.descriptions[k]}>
      <Input value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} disabled={!admin || locked(k)} />
    </Field>
  );
  return (
    <Section title="General">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          {f('currency', 'Currency')}
          {f('language', 'Language')}
          {f('ebayMarketplace', 'eBay marketplace')}
          {f('priceRefreshDays', 'Price refresh (days)')}
        </div>
        <ErrorText>{patch.error ? errorMessage(patch.error) : null}</ErrorText>
        {admin && (
          <Button type="submit" variant="primary" disabled={patch.isPending}>
            Save
          </Button>
        )}
      </form>
    </Section>
  );
}

const KEY_GROUPS: { title: string; keys: [string, string][]; help?: ReactNode }[] = [
  { title: 'TMDB (movies, TV)', keys: [['tmdbApiKey', 'API key or read access token']], help: 'themoviedb.org → Settings → API' },
  {
    title: 'Discogs (music)',
    keys: [['discogsToken', 'Personal access token']],
    help: 'discogs.com → Settings → Developers. Also turns on automatic music values, refreshed on the schedule above. Prices per condition need your Discogs seller settings filled in (no need to sell); without them the lowest current listing is used.',
  },
  { title: 'IGDB (games)', keys: [['igdbClientId', 'Twitch client ID'], ['igdbClientSecret', 'Twitch client secret']], help: 'dev.twitch.tv → Your Console → Applications' },
  { title: 'Google Books (optional)', keys: [['googleBooksApiKey', 'API key']], help: 'With a key, book, manga and comic scans ask Google Books first (better for new releases, covers and separate volumes) and Open Library second. Free key: console.cloud.google.com → enable Books API → Credentials.' },
  { title: 'Metron (comics)', keys: [['metronToken', 'API token']], help: 'Finds single comic issues by barcode. Free account at metron.cloud, then create an API token from your account page.' },
  { title: 'Pokémon TCG API (optional)', keys: [['pokemonTcgApiKey', 'API key']], help: 'Pokémon card search works without a key. A free key from dev.pokemontcg.io raises the daily limit. Magic (Scryfall), Yu-Gi-Oh! (YGOPRODeck) and amiibo (AmiiboAPI) need no key.' },
  { title: 'UPCitemdb (optional)', keys: [['upcitemdbKey', 'API key']], help: 'Without a key the free trial (about 100 lookups/day) is used.' },
  { title: 'eBay (prices)', keys: [['ebayClientId', 'Client ID (App ID)'], ['ebayClientSecret', 'Client secret (Cert ID)']], help: 'Free keys: developer.ebay.com → Application Keysets → Production. Values movies, TV, books, comics, manga, games, consoles and accessories, toys-to-life, cards and music without a Discogs release from the median of current listings (barcode first, then title + format).' },
  { title: 'PriceCharting (optional)', keys: [['pricechartingToken', 'API token']] },
];

function SecretInput({ k, label, s, admin }: { k: string; label: string; s: SettingsData; admin: boolean }) {
  const patch = usePatch();
  const [value, setValue] = useState('');
  const isSet = s.secrets[k];
  const locked = s.envOverrides.includes(k);
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2 text-xs font-medium tracking-wide text-neutral-400 uppercase">
        {label} {isSet ? <Badge tone="good">set</Badge> : <Badge>not set</Badge>}
        {locked && <Badge>environment</Badge>}
      </div>
      {admin && !locked && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (value.trim()) patch.mutate({ [k]: value.trim() }, { onSuccess: () => setValue('') });
          }}
        >
          <Input type="password" autoComplete="off" placeholder={isSet ? '•••••••• (enter to replace)' : 'Paste here'} value={value} onChange={(e) => setValue(e.target.value)} aria-label={label} />
          <Button type="submit" disabled={!value.trim() || patch.isPending}>
            Save
          </Button>
          {isSet && (
            <Button variant="ghost" onClick={() => patch.mutate({ [k]: null })}>
              Clear
            </Button>
          )}
        </form>
      )}
      <ErrorText>{patch.error ? errorMessage(patch.error) : null}</ErrorText>
    </div>
  );
}

function MetadataKeys({ s, admin }: { s: SettingsData; admin: boolean }) {
  const providers = useQuery({ queryKey: ['providers'], queryFn: () => unwrap(api.GET('/api/v1/lookup/providers')) });
  return (
    <Section title="Metadata sources" description="Sources without a key are hidden from lookups. MusicBrainz, Open Library and Google Books work without one.">
      <div className="flex flex-wrap gap-1">
        {providers.data?.filter((p) => !p.unofficial).map((p) => (
          <Badge key={p.id} tone={p.enabled ? 'good' : 'neutral'}>
            {p.name}: {p.enabled ? 'on' : 'off'}
          </Badge>
        ))}
      </div>
      {KEY_GROUPS.map((g) => (
        <div key={g.title} className="space-y-2 border-t border-neutral-800 pt-4">
          <h3 className="font-medium">{g.title}</h3>
          {g.help && <p className="text-xs text-neutral-500">{g.help}</p>}
          {g.keys.map(([k, label]) => (
            <SecretInput key={k} k={k} label={label} s={s} admin={admin} />
          ))}
        </div>
      ))}
    </Section>
  );
}

function Unofficial({ s, admin }: { s: SettingsData; admin: boolean }) {
  const patch = usePatch();
  const providers = useQuery({ queryKey: ['providers'], queryFn: () => unwrap(api.GET('/api/v1/lookup/providers')) });
  const br = providers.data?.find((p) => p.id === 'bluray_com');
  const v = s.values as Record<string, unknown>;
  const [interval, setInterval_] = useState(String(v.blurayComMinIntervalSeconds ?? 2));
  return (
    <Section
      title="Unofficial providers"
      description={
        <>
          <Badge tone="warn">Unofficial — may break</Badge> These sources have no public API. Hardcopy makes the same requests their own app makes, with your own
          account where one is needed. This is against their terms of service; use at your own risk. Each lookup is cached forever.
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="font-medium">Blu-ray.com (movies, TV)</h3>
            <p className="text-xs text-neutral-500">{br?.note}</p>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={v.blurayComEnabled === true}
              disabled={!admin || s.envOverrides.includes('blurayComEnabled')}
              onChange={(e) => patch.mutate({ blurayComEnabled: e.target.checked })}
            />
            Enabled
          </label>
        </div>
        <SecretInput k="blurayComSecret" label="App signing key (required)" s={s} admin={admin} />
        <p className="text-xs text-neutral-500">
          Required. The My Movies app signs its requests with a key that is not shipped with Hardcopy. Supply it from your own copy of the app. Lookups stay off
          until it is set. See the provider README.
        </p>
        <SecretInput k="blurayComUsername" label="Blu-ray.com username (optional)" s={s} admin={admin} />
        <SecretInput k="blurayComPassword" label="Blu-ray.com password (optional)" s={s} admin={admin} />
        <p className="text-xs text-neutral-500">
          Not needed for barcode lookups. When set, Hardcopy signs in the way the app does (it sends a hash of the password, not the password itself).
        </p>
        {admin && (
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              patch.mutate({ blurayComMinIntervalSeconds: Number(interval) });
            }}
          >
            <Field label="Seconds between requests" hint="2 minimum; can only be made slower" className="flex-1">
              <Input inputMode="decimal" value={interval} onChange={(e) => setInterval_(e.target.value)} />
            </Field>
            <Button type="submit">Save</Button>
          </form>
        )}
        <ErrorText>{patch.error ? errorMessage(patch.error) : null}</ErrorText>
        <GameEye s={s} admin={admin} />
      </div>
    </Section>
  );
}

function megabytes(bytes: number) {
  return `${(bytes / 1_000_000).toFixed(0)} MB`;
}

function GameEye({ s, admin }: { s: SettingsData; admin: boolean }) {
  const qc = useQueryClient();
  const patch = usePatch();
  const v = s.values as Record<string, unknown>;
  const [days, setDays] = useState(String(v.gameeyeUpdateDays ?? 7));
  const status = useQuery({
    queryKey: ['gameeye'],
    queryFn: () => unwrap(api.GET('/api/v1/providers/gameeye')),
    refetchInterval: (q) => (q.state.data?.state === 'downloading' ? 1500 : false),
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['gameeye'] });
    qc.invalidateQueries({ queryKey: ['providers'] });
  };
  const update = useMutation({
    mutationFn: (force: boolean) => unwrap(api.POST('/api/v1/providers/gameeye/update', { body: { force } })),
    onSettled: refresh,
  });
  const remove = useMutation({ mutationFn: () => unwrap(api.DELETE('/api/v1/providers/gameeye')), onSettled: refresh });
  const st = status.data;
  const enabled = v.gameeyeEnabled === true;
  return (
    <div className="space-y-3 border-t border-neutral-800 pt-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="font-medium">GameEye (games, consoles, accessories, toys-to-life)</h3>
          <p className="text-xs text-neutral-500">
            Downloads the database the GameEye app uses offline (about 150 MB, 300 MB unpacked) into the data volume. Barcodes are then looked up locally, with
            no request per scan. It is downloaded again only when GameEye publishes a new version.
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={enabled}
            disabled={!admin || s.envOverrides.includes('gameeyeEnabled')}
            onChange={(e) => patch.mutate({ gameeyeEnabled: e.target.checked }, { onSuccess: refresh })}
          />
          Enabled
        </label>
      </div>
      {st && (
        <p className="text-sm text-neutral-400">
          {st.state === 'ready' && (
            <>
              Version {st.version}: {st.items?.toLocaleString()} items, {st.barcodes?.toLocaleString()} barcodes. Downloaded{' '}
              {st.downloadedAt ? new Date(st.downloadedAt).toLocaleDateString() : ''}
              {st.checkedAt ? `, last checked ${new Date(st.checkedAt).toLocaleDateString()}` : ''}.
            </>
          )}
          {st.state === 'missing' && 'Not downloaded.'}
          {st.state === 'downloading' && (
            <span className="inline-flex items-center gap-2">
              <Spinner /> Downloading
              {st.progress ? ` ${megabytes(st.progress.receivedBytes)}${st.progress.totalBytes ? ` of ${megabytes(st.progress.totalBytes)}` : ''}` : ''}…
            </span>
          )}
          {st.state === 'error' && <span className="text-red-400">Last download failed: {st.error}</span>}
        </p>
      )}
      {admin && enabled && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={st?.state === 'downloading' || update.isPending} onClick={() => update.mutate(false)}>
            {st?.state === 'ready' ? 'Check for update' : 'Download now'}
          </Button>
          {st?.state === 'ready' && (
            <Button type="button" variant="danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
              Delete local copy
            </Button>
          )}
        </div>
      )}
      {admin && (
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            patch.mutate({ gameeyeUpdateDays: Number(days) });
          }}
        >
          <Field label="Days between update checks" className="flex-1">
            <Input inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
          </Field>
          <Button type="submit">Save</Button>
        </form>
      )}
      <ErrorText>{update.error ? errorMessage(update.error) : remove.error ? errorMessage(remove.error) : null}</ErrorText>
    </div>
  );
}

function Tokens() {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [created, setCreated] = useState<string | null>(null);
  const list = useQuery({ queryKey: ['tokens'], queryFn: () => unwrap(api.GET('/api/v1/tokens')) });
  const create = useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/tokens', { body: { name: name.trim() } })),
    onSuccess: (t) => {
      setCreated(t.token);
      setName('');
      void qc.invalidateQueries({ queryKey: ['tokens'] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: number) => unwrap(api.DELETE('/api/v1/tokens/{id}', { params: { path: { id } } })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['tokens'] }),
  });
  return (
    <Section
      title="API tokens"
      description={
        <>
          For scripts and apps. Send as <code className="text-neutral-200">Authorization: Bearer &lt;token&gt;</code>. API docs:{' '}
          <a href="/api/docs" className="text-accent underline">
            /api/docs
          </a>
        </>
      }
    >
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) create.mutate();
        }}
      >
        <Input placeholder="Token name, e.g. Android phone" value={name} onChange={(e) => setName(e.target.value)} aria-label="Token name" />
        <Button type="submit" disabled={!name.trim()}>
          Create
        </Button>
      </form>
      {created && (
        <div className="space-y-2 rounded-lg border border-accent/40 bg-accent/10 p-3">
          <p className="text-sm">Copy this token now. It will not be shown again.</p>
          <code className="block overflow-x-auto rounded bg-neutral-950 p-2 font-mono text-sm break-all" data-testid="new-token">
            {created}
          </code>
          <div className="flex gap-2">
            <Button onClick={() => navigator.clipboard?.writeText(created)}>Copy</Button>
            <Button variant="ghost" onClick={() => setCreated(null)}>
              Done
            </Button>
          </div>
        </div>
      )}
      <ul className="divide-y divide-neutral-800">
        {list.data?.map((t) => (
          <li key={t.id} className="flex items-center justify-between gap-2 py-2 text-sm">
            <div>
              <div className="font-medium">{t.name}</div>
              <div className="text-xs text-neutral-500">
                <span className="font-mono">{t.prefix}…</span> · created {new Date(t.createdAt).toLocaleDateString()}
                {t.lastUsedAt && ` · last used ${new Date(t.lastUsedAt).toLocaleDateString()}`}
              </div>
            </div>
            <Button variant="ghost" onClick={() => confirm(`Revoke “${t.name}”?`) && revoke.mutate(t.id)}>
              Revoke
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Users() {
  const qc = useQueryClient();
  const me = useMe();
  const [form, setForm] = useState({ username: '', password: '', isAdmin: false });
  const list = useQuery({ queryKey: ['users'], queryFn: () => unwrap(api.GET('/api/v1/users')) });
  const create = useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/users', { body: form })),
    onSuccess: () => {
      setForm({ username: '', password: '', isAdmin: false });
      void qc.invalidateQueries({ queryKey: ['users'] });
    },
  });
  const remove = useMutation({
    mutationFn: (id: number) => unwrap(api.DELETE('/api/v1/users/{id}', { params: { path: { id } } })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['users'] }),
  });
  return (
    <Section title="Household users">
      <ul className="divide-y divide-neutral-800">
        {list.data?.map((u) => (
          <li key={u.id} className="flex items-center justify-between py-2 text-sm">
            <span>
              {u.username} {u.isAdmin && <Badge>admin</Badge>} {u.id === me.id && <Badge tone="accent">you</Badge>}
            </span>
            {u.id !== me.id && (
              <Button variant="ghost" onClick={() => confirm(`Delete user ${u.username}?`) && remove.mutate(u.id)}>
                Delete
              </Button>
            )}
          </li>
        ))}
      </ul>
      <form
        className="grid gap-2 sm:grid-cols-[1fr_1fr_auto_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <Input placeholder="Username" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} aria-label="New username" />
        <Input type="password" placeholder="Password (8+)" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} aria-label="New user password" />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.isAdmin} onChange={(e) => setForm({ ...form, isAdmin: e.target.checked })} /> Admin
        </label>
        <Button type="submit" disabled={!form.username || form.password.length < 8}>
          Add user
        </Button>
      </form>
      <ErrorText>{[create.error, remove.error].filter(Boolean).map((e) => errorMessage(e)).join(' ')}</ErrorText>
    </Section>
  );
}

function Account() {
  const qc = useQueryClient();
  const toast = useToast();
  const me = useMe();
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const change = useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/auth/password', { body: pw })),
    onSuccess: () => {
      setPw({ currentPassword: '', newPassword: '' });
      toast('Password changed');
    },
  });
  const logout = useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/auth/logout')),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
  });
  return (
    <Section title="Account" description={`Signed in as ${me.username}`}>
      <form
        className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          change.mutate();
        }}
      >
        <Input type="password" autoComplete="current-password" placeholder="Current password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} aria-label="Current password" />
        <Input type="password" autoComplete="new-password" placeholder="New password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} aria-label="New password" />
        <Button type="submit" disabled={!pw.currentPassword || pw.newPassword.length < 8}>
          Change password
        </Button>
      </form>
      <ErrorText>{change.error ? errorMessage(change.error) : null}</ErrorText>
      <Button variant="secondary" onClick={() => logout.mutate()}>
        Sign out
      </Button>
    </Section>
  );
}

export function SettingsPage() {
  const me = useMe();
  const s = useQuery({ queryKey: ['settings'], queryFn: loadSettings });
  if (s.isPending) return <Spinner />;
  if (s.isError) return <ErrorText>{errorMessage(s.error)}</ErrorText>;
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Settings</h1>
      {!me.isAdmin && <p className="text-sm text-neutral-400">Only admins can change server settings.</p>}
      <GeneralSettings s={s.data} admin={me.isAdmin} />
      <MetadataKeys s={s.data} admin={me.isAdmin} />
      <Unofficial s={s.data} admin={me.isAdmin} />
      <ImportSection currency={String((s.data.values as Record<string, unknown>).currency ?? 'USD')} />
      <ExportSection />
      <RepairSection />
      <Tokens />
      {me.isAdmin && <Users />}
      <Account />
    </div>
  );
}
