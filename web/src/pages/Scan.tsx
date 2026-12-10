import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api, type BarcodeMatch, type BarcodeResolution, type Candidate, errorMessage, lookupDetails, type MediaType, unwrap } from '../api/client';
import { ItemForm, type SavedResult } from '../components/ItemForm';
import { Badge, Button, Card, EditionCover, ErrorText, Input, PageHeader, Select, Spinner, cx } from '../components/ui';
import { MEDIA_TYPES, formatLabel, sourceLabel, typeLabel } from '../lib/labels';
import { Scanner, decodeImageFile } from '../scan/Scanner';

type Step =
  | { kind: 'scan' }
  | { kind: 'results'; res: BarcodeResolution }
  | { kind: 'review'; res: BarcodeResolution; match: BarcodeMatch | null }
  | { kind: 'saved'; result: SavedResult; barcode: string };

const blankCandidate = (type: MediaType, barcode: string): Candidate => ({
  source: 'manual',
  sourceId: barcode,
  work: { type, title: '', creators: [], externalIds: {} },
  edition: { barcode },
});

/** Movies and TV share sources and formats, so mixing those two up is not worth a warning. */
const typeFamily = (t: string) => (t === 'movie' || t === 'tv' ? 'video' : t);

/**
 * The type the product name points to when it clearly differs from the type chosen for the
 * scan: a CD scanned with TV selected, say. Null when nothing was chosen or they agree.
 */
function mismatchedType(res: BarcodeResolution, chosen: MediaType | ''): MediaType | null {
  const named = res.parsedTitle?.type;
  if (!chosen || !named || typeFamily(named) === typeFamily(chosen)) return null;
  return named;
}

function MatchRow({ m, onPick }: { m: BarcodeMatch; onPick: () => void }) {
  const c = m.candidate;
  const e = c.edition ?? {};
  const details = (e.details ?? {}) as Record<string, unknown>;
  return (
    <button type="button" onClick={onPick} className="flex w-full gap-3 rounded-xl border border-neutral-800 bg-neutral-900/60 p-3 text-left hover:border-neutral-600">
      <EditionCover editionCover={e.coverUrl} workCover={c.work.coverUrl} format={e.format} alt={c.work.title} type={c.work.type} band={false} className="w-14 shrink-0" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1">
          <Badge tone={m.source === 'local' ? 'good' : 'neutral'}>{sourceLabel(m.source)}</Badge>
          {m.source !== 'local' && <Badge tone={m.confidence >= 0.85 ? 'good' : 'accent'}>{Math.round(m.confidence * 100)}%</Badge>}
        </div>
        <div className="truncate font-medium">{c.work.title}</div>
        <div className="truncate text-sm text-neutral-400">
          {[c.work.year, (c.work.creators ?? []).slice(0, 2).join(', ')].filter(Boolean).join(' · ')}
        </div>
        <div className="truncate text-xs text-neutral-500">
          {[formatLabel(e.format), e.editionName, e.publisher, e.catalogNumber, details.country as string, e.region && `Region ${e.region}`]
            .filter(Boolean)
            .join(' · ')}
        </div>
      </div>
    </button>
  );
}

/**
 * The scanned barcode attached to a search result: the result describes the work (and maybe
 * another printing), the barcode is what's on the shelf. Edition ids from the search would
 * point at that other printing, so they are dropped.
 */
const withBarcode = (c: Candidate, barcode: string): Candidate => ({
  ...c,
  edition: { ...(c.edition ?? {}), barcode, externalIds: {} },
});

/**
 * When no source knows a barcode (special retailer printings often aren't listed), search by
 * title instead. Saving the pick remembers the barcode, so the next scan finds it at once.
 */
function TitleSearch({ res, initialType, onPick }: { res: BarcodeResolution; initialType: MediaType; onPick: (m: BarcodeMatch) => void }) {
  const [t, setT] = useState<MediaType>(initialType);
  const [q, setQ] = useState(res.parsedTitle?.title ?? '');
  const search = useMutation({
    mutationFn: () => unwrap(api.GET('/api/v1/lookup/search', { params: { query: { q: q.trim(), type: t, limit: 10 } } })),
  });
  const details = useMutation({
    mutationFn: (c: Candidate) => lookupDetails(c.source, c.sourceId).catch(() => c),
    onSuccess: (full, c) =>
      onPick({
        source: c.source,
        confidence: 0.5,
        editionId: null,
        candidate: withBarcode({ ...full, work: { ...full.work, type: c.work.type } }, res.barcode),
      }),
  });
  return (
    <div className="space-y-2">
      <p className="text-sm text-neutral-400">Search by title instead. The barcode is saved with what you pick, so the next scan finds it.</p>
      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim()) search.mutate();
        }}
      >
        <Select value={t} onChange={(e) => setT(e.target.value as MediaType)} className="sm:w-36" aria-label="Type">
          {MEDIA_TYPES.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </Select>
        <Input placeholder="Title, e.g. Fairy Tail 1" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Title" />
        <Button type="submit" disabled={!q.trim() || search.isPending}>
          {search.isPending ? 'Searching…' : 'Search'}
        </Button>
      </form>
      {search.error && <ErrorText>{errorMessage(search.error)}</ErrorText>}
      {search.data && !search.data.results.length && <p className="text-sm text-neutral-500">Nothing found.</p>}
      {details.isPending && <Spinner label="Loading details…" />}
      <div className="space-y-2">
        {search.data?.results.map((c) => (
          <MatchRow
            key={`${c.source}:${c.sourceId}`}
            m={{ source: c.source, confidence: 0.5, editionId: null, candidate: c }}
            onPick={() => details.mutate(c)}
          />
        ))}
      </div>
    </div>
  );
}

export function ScanPage() {
  const [type, setType] = useState<MediaType | ''>(() => (localStorage.getItem('hc.scanType') as MediaType | null) ?? '');
  const [step, setStep] = useState<Step>({ kind: 'scan' });
  const [manual, setManual] = useState('');
  const [photoError, setPhotoError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const resolve = useMutation({
    mutationFn: ({ code, issue, as }: { code: string; issue?: string; as?: MediaType }) => {
      const t = as ?? type;
      return unwrap(
        api.GET('/api/v1/barcode/{code}', {
          params: { path: { code }, query: { ...(t ? { type: t } : {}), ...(issue ? { issue } : {}) } },
        }),
      );
    },
    onSuccess: (res) => {
      const top = res.matches[0];
      if (res.status === 'confident' && top) setStep({ kind: 'review', res, match: top });
      else setStep({ kind: 'results', res });
    },
  });

  const pickType = (t: MediaType | '') => {
    setType(t);
    localStorage.setItem('hc.scanType', t);
  };

  const onCode = (code: string) => resolve.mutate({ code });
  const [issue, setIssue] = useState('');

  async function onPhoto(file: File | undefined) {
    if (!file) return;
    setPhotoError('');
    const code = await decodeImageFile(file);
    if (code) onCode(code);
    else setPhotoError('No barcode found in that photo. Try again closer, with the barcode flat, in focus and without glare, or type the number printed under it.');
    if (fileRef.current) fileRef.current.value = '';
  }

  function submitManual(e: FormEvent) {
    e.preventDefault();
    const code = manual.replace(/[^0-9Xx]/g, '');
    if (code.length >= 8) onCode(code);
  }

  const reset = () => {
    resolve.reset();
    setManual('');
    setIssue('');
    setStep({ kind: 'scan' });
  };

  /** Offers to look the barcode up again as the type its product name points to. */
  const typeHint = (res: BarcodeResolution) => {
    const suggested = mismatchedType(res, type);
    if (!suggested) return null;
    const label = typeLabel(suggested);
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-700/60 bg-amber-950/40 p-3 text-sm">
        <p className="min-w-0 flex-1">
          This looks like {label.toLowerCase() === 'music' ? 'music' : `a ${label.toLowerCase()}`}, but {typeLabel(type)} is selected
          {res.parsedTitle?.productName ? ` ("${res.parsedTitle.productName}")` : ''}.
        </p>
        <Button
          variant="primary"
          onClick={() => {
            pickType(suggested);
            setStep({ kind: 'scan' });
            resolve.mutate({ code: res.barcode, as: suggested });
          }}
        >
          Scan as {label}
        </Button>
      </div>
    );
  };

  if (step.kind === 'saved') {
    return (
      <div className="space-y-4">
        <PageHeader title="Scan" />
        <Card className="space-y-4 text-center">
          <EditionCover
            editionCover={step.result.editionCover}
            workCover={step.result.workCover}
            format={step.result.format}
            type={step.result.type}
            alt={step.result.title}
            className="mx-auto w-40"
          />
          <p className="text-lg">
            Saved <span className="font-semibold">{step.result.title}</span>
          </p>
          <p className="font-mono text-xs text-neutral-500">{step.barcode}</p>
          <div className="flex justify-center gap-2">
            <Button variant="primary" className="px-6 py-3 text-base" onClick={reset} autoFocus>
              Scan next
            </Button>
            {step.result.copyId && (
              <Link to={`/copies/${step.result.copyId}`}>
                <Button className="py-3">Open</Button>
              </Link>
            )}
          </div>
        </Card>
      </div>
    );
  }

  if (step.kind === 'review') {
    const m = step.match;
    const fallbackType: MediaType = type || 'movie';
    return (
      <div className="space-y-4">
        <PageHeader title={m ? (m.source === 'local' ? 'In your catalog' : 'Confirm') : 'Add manually'} />
        {m?.source !== 'local' && typeHint(step.res)}
        <Card>
          <ItemForm
            key={m ? `${m.source}:${m.candidate.sourceId}` : 'manual'}
            candidate={m?.candidate ?? blankCandidate(fallbackType, step.res.barcode)}
            editionId={m?.editionId ?? null}
            barcode={step.res.barcode}
            source={m?.source ?? 'manual'}
            confidence={m?.confidence}
            expanded={!m || m.confidence < 0.85}
            onSaved={(result) => setStep({ kind: 'saved', result, barcode: step.res.barcode })}
            onCancel={() => (step.res.matches.length !== 1 ? setStep({ kind: 'results', res: step.res }) : reset())}
          />
        </Card>
      </div>
    );
  }

  if (step.kind === 'results') {
    const { res } = step;
    return (
      <div className="space-y-4">
        <PageHeader title={res.matches.length ? 'Pick the right one' : 'No match found'} actions={<Button onClick={reset}>Rescan</Button>} />
        <p className="font-mono text-sm text-neutral-400">
          {res.barcode} {!res.validChecksum && <Badge tone="warn">checksum invalid: check the digits</Badge>}
        </p>
        {typeHint(res)}
        {!!res.sourcesTried.length && (
          <p className="text-xs text-neutral-500">Checked: {res.sourcesTried.map(sourceLabel).join(' → ')}</p>
        )}
        {res.issueNeeded && (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (issue.trim()) resolve.mutate({ code: res.barcode, issue: issue.trim() });
            }}
          >
            <p className="text-sm text-neutral-400">
              This barcode covers a whole comic series. Enter the issue number from the cover, or scan again so the small barcode beside it is
              in view.
            </p>
            <div className="flex gap-2">
              <Input aria-label="Issue number" placeholder="Issue #" inputMode="numeric" value={issue} onChange={(e) => setIssue(e.target.value)} />
              <Button type="submit" disabled={!issue.trim() || resolve.isPending}>
                {resolve.isPending ? 'Finding…' : 'Find'}
              </Button>
            </div>
          </form>
        )}
        {res.parsedTitle && (
          <p className="text-sm text-neutral-400">
            Product name: <span className="text-neutral-200">{res.parsedTitle.productName}</span>
          </p>
        )}
        <div className="space-y-2">
          {res.matches.map((m, i) => (
            <MatchRow key={i} m={m} onPick={() => setStep({ kind: 'review', res, match: m })} />
          ))}
        </div>
        <TitleSearch
          key={res.barcode}
          res={res}
          initialType={type || res.parsedTitle?.type || (res.kind === 'isbn13' || res.kind === 'isbn10' ? 'book' : 'movie')}
          onPick={(match) => setStep({ kind: 'review', res, match })}
        />
        <Button variant={res.matches.length ? 'secondary' : 'primary'} className="w-full py-3" onClick={() => setStep({ kind: 'review', res, match: null })}>
          {res.matches.length ? 'None of these: enter manually' : 'Enter manually'}
        </Button>
        {!!res.errors.length && (
          <p className="text-xs text-neutral-500">
            Some sources failed: {res.errors.map((e) => sourceLabel(e.source)).join(', ')}.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <PageHeader title="Scan" />
      <div className="flex gap-2 overflow-x-auto pb-1" role="radiogroup" aria-label="Media type">
        {[{ id: '' as const, label: 'Auto' }, ...MEDIA_TYPES].map((m) => (
          <button
            key={m.id || 'auto'}
            type="button"
            role="radio"
            aria-checked={type === m.id}
            onClick={() => pickType(m.id)}
            className={cx(
              'shrink-0 rounded-full border px-3 py-1 text-sm',
              type === m.id ? 'border-accent bg-accent/15 text-accent' : 'border-neutral-700 text-neutral-300',
            )}
          >
            {m.label}
          </button>
        ))}
      </div>

      {resolve.isPending ? (
        <Card className="flex h-48 items-center justify-center">
          <Spinner label={`Looking up ${resolve.variables?.code ?? ""}…`} />
        </Card>
      ) : (
        <Scanner key={resolve.submittedAt} onDetected={onCode} />
      )}
      <ErrorText>{resolve.error ? errorMessage(resolve.error) : photoError}</ErrorText>

      <div className="flex gap-2">
        <Button className="flex-1" onClick={() => fileRef.current?.click()}>
          Take or choose a photo
        </Button>
        <input ref={fileRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => onPhoto(e.target.files?.[0])} />
      </div>

      <form onSubmit={submitManual} className="flex gap-2">
        <Input inputMode="numeric" placeholder="Or type the barcode / ISBN" value={manual} onChange={(e) => setManual(e.target.value)} aria-label="Barcode" />
        <Button type="submit" variant="primary" disabled={manual.replace(/\D/g, '').length < 8}>
          Look up
        </Button>
      </form>
      <p className="text-xs text-neutral-500">
        Choosing the type first makes lookups faster and more accurate. Auto treats ISBNs as books and tries music, then Blu-ray.com (if enabled), then a general product lookup.
      </p>
    </div>
  );
}
