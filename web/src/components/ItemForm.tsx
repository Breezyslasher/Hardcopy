import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Candidate, errorMessage, type MediaType, unwrap } from '../api/client';
import { DETAIL_FIELDS, MEDIA_TYPES, applyDetailText, detailText, formatLabel, sourceLabel } from '../lib/labels';
import { DetailFields } from './DetailFields';
import { useEnums } from '../lib/useEnums';
import { type CopyState, FullCopyFields, QuickCopyFields, copyBody, emptyCopy } from './CopyFields';
import { Badge, Button, EditionCover, ErrorText, Field, Input, Select } from './ui';

export interface SavedResult {
  copyId: number | null;
  editionId: number;
  title: string;
  /** For showing the saved item's cover. */
  type: string;
  format: string | null;
  editionCover: string | null;
  workCover: string | null;
}

interface Props {
  /** Pre-filled data (a candidate from a scan or search, or a blank manual entry). */
  candidate: Candidate;
  /** For a match already in the catalog: only a copy is added. */
  editionId?: number | null;
  barcode?: string | null;
  source: string;
  confidence?: number;
  /** Start with the full form open (for low-confidence or manual entries). */
  expanded?: boolean;
  onSaved: (r: SavedResult) => void;
  onCancel?: () => void;
}

interface WorkState {
  type: MediaType;
  title: string;
  year: string;
  creators: string;
  coverUrl: string;
}
interface EditionState {
  format: string;
  editionName: string;
  region: string;
  publisher: string;
  releaseDate: string;
  catalogNumber: string;
  discCount: string;
  barcode: string;
  platform: string;
  seasons: string;
  steelbook: boolean;
  slipcover: boolean;
}

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const listOf = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

export function ItemForm({ candidate, editionId, barcode, source, confidence, expanded, onSaved, onCancel }: Props) {
  const qc = useQueryClient();
  const enums = useEnums();
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => unwrap(api.GET('/api/v1/settings')) });
  const currency = (settings.data?.values.currency as string | undefined) ?? 'USD';
  const ed = candidate.edition ?? {};
  const det = (ed.details ?? {}) as Record<string, unknown>;

  const [open, setOpen] = useState(!!expanded && !editionId);
  const [work, setWork] = useState<WorkState>({
    type: candidate.work.type,
    title: candidate.work.title,
    year: str(candidate.work.year),
    creators: (candidate.work.creators ?? []).join(', '),
    coverUrl: str(candidate.work.coverUrl),
  });
  const [edition, setEdition] = useState<EditionState>({
    format: str(ed.format),
    editionName: str(ed.editionName),
    region: str(ed.region),
    publisher: str(ed.publisher),
    releaseDate: str(ed.releaseDate),
    catalogNumber: str(ed.catalogNumber),
    discCount: str(ed.discCount),
    barcode: str(ed.barcode ?? barcode),
    platform: str(det.platform),
    seasons: Array.isArray(det.seasons) ? (det.seasons as number[]).join(', ') : '',
    steelbook: det.steelbook === true,
    slipcover: det.slipcover === true,
  });
  // Type-specific fields of the newer types (consoles, toys-to-life, cards), as text.
  const [extra, setExtra] = useState<Record<string, string>>(() =>
    Object.fromEntries((['hardware', 'toys', 'cards'] as MediaType[]).flatMap((t) => Object.entries(detailText(t, det)))),
  );
  const [copy, setCopy] = useState<CopyState>(emptyCopy);
  const [addCopy, setAddCopy] = useState(true);

  const formats = enums.data?.formats[work.type] ?? null;
  const setW = <K extends keyof WorkState>(k: K, v: WorkState[K]) => setWork((w) => ({ ...w, [k]: v }));
  const setE = <K extends keyof EditionState>(k: K, v: EditionState[K]) => setEdition((e) => ({ ...e, [k]: v }));

  const save = useMutation({
    mutationFn: async () => {
      const copyFields = addCopy ? copyBody(copy, currency) : undefined;
      if (editionId) {
        return unwrap(
          api.POST('/api/v1/catalog/add', {
            body: { editionId, barcode: barcode || undefined, source, copy: copyFields },
          }),
        );
      }
      // Keep details the form does not edit (track lists, page counts...), override the ones it does.
      const t = work.type;
      const details: Record<string, unknown> = DETAIL_FIELDS[t] ? applyDetailText(t, edition.format, det, extra) : { ...det };
      if (t === 'game') details.platform = edition.platform.trim();
      if (t === 'movie' || t === 'tv') {
        if (edition.steelbook) details.steelbook = true;
        else delete details.steelbook;
        if (edition.slipcover) details.slipcover = true;
        else delete details.slipcover;
      }
      if (t === 'tv') {
        const seasons = listOf(edition.seasons).map(Number).filter((n) => Number.isInteger(n) && n >= 0);
        if (seasons.length) details.seasons = seasons;
        else delete details.seasons;
      }
      const year = work.year.trim() ? Number(work.year) : null;
      const discCount = edition.discCount.trim() ? Number(edition.discCount) : null;
      return unwrap(
        api.POST('/api/v1/catalog/add', {
          body: {
            work: {
              type: t,
              title: work.title.trim(),
              year: Number.isInteger(year) ? year : null,
              creators: listOf(work.creators),
              coverUrl: work.coverUrl.trim() || null,
              externalIds: candidate.work.externalIds ?? {},
              metadata: candidate.work.metadata ?? null,
            },
            edition: {
              format: edition.format.trim(),
              editionName: edition.editionName.trim() || null,
              region: edition.region.trim() || null,
              publisher: edition.publisher.trim() || null,
              releaseDate: edition.releaseDate.trim() || null,
              catalogNumber: edition.catalogNumber.trim() || null,
              discCount: Number.isInteger(discCount) ? discCount : null,
              barcode: edition.barcode.trim() || null,
              coverUrl: ed.coverUrl ?? null,
              externalIds: ed.externalIds ?? {},
              details,
            },
            barcode: barcode || undefined,
            source,
            copy: copyFields,
          },
        }),
      );
    },
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['copies'] });
      void qc.invalidateQueries({ queryKey: ['collections'] });
      onSaved({
        copyId: r.copy?.id ?? null,
        editionId: r.edition.id,
        title: r.work.title,
        type: r.work.type,
        format: r.edition.format ?? null,
        editionCover: r.edition.coverUrl ?? null,
        workCover: r.work.coverUrl ?? null,
      });
    },
  });

  const missingFormat = !editionId && !edition.format.trim();
  const missingPlatform = !editionId && work.type === 'game' && !edition.platform.trim();

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (missingFormat || missingPlatform) setOpen(true);
        else save.mutate();
      }}
    >
      <div className="flex gap-4">
        <EditionCover
          editionCover={ed.coverUrl}
          workCover={work.coverUrl || null}
          format={ed.format}
          alt={work.title}
          type={work.type}
          className="w-24 shrink-0 sm:w-28"
        />
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap gap-1">
            <Badge tone={source === 'local' ? 'good' : 'neutral'}>{sourceLabel(source)}</Badge>
            {confidence !== undefined && source !== 'local' && <Badge tone={confidence >= 0.85 ? 'good' : 'accent'}>{Math.round(confidence * 100)}% match</Badge>}
            {candidate.url && (
              <a href={candidate.url} target="_blank" rel="noreferrer" className="text-xs text-accent underline">
                View on {sourceLabel(candidate.source)}
              </a>
            )}
          </div>
          <h2 className="text-lg leading-tight font-semibold">{work.title || 'Untitled'}</h2>
          <p className="text-sm text-neutral-400">
            {[work.year, listOf(work.creators).slice(0, 2).join(', ')].filter(Boolean).join(' · ')}
          </p>
          <p className="text-sm text-neutral-300">
            {[formatLabel(edition.format), edition.editionName, work.type === 'game' ? edition.platform : extra.platform, edition.region && `Region ${edition.region}`]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {edition.barcode && <p className="font-mono text-xs text-neutral-500">{edition.barcode}</p>}
        </div>
      </div>

      {!editionId && (
        <button type="button" className="text-sm text-accent underline" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? 'Hide details' : 'Edit details'}
        </button>
      )}

      {open && !editionId && (
        <div className="space-y-4 rounded-xl border border-neutral-800 p-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Type">
              <Select value={work.type} onChange={(e) => setW('type', e.target.value as MediaType)}>
                {MEDIA_TYPES.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Format">
              {formats ? (
                <Select value={edition.format} onChange={(e) => setE('format', e.target.value)} aria-invalid={missingFormat}>
                  <option value="">Choose…</option>
                  {formats.map((f) => (
                    <option key={f} value={f}>
                      {formatLabel(f)}
                    </option>
                  ))}
                </Select>
              ) : (
                <Input value={edition.format} onChange={(e) => setE('format', e.target.value)} placeholder="e.g. Poster, Box" />
              )}
            </Field>
            <Field label="Title" className="sm:col-span-2">
              <Input value={work.title} onChange={(e) => setW('title', e.target.value)} required />
            </Field>
            <Field label="Year">
              <Input inputMode="numeric" value={work.year} onChange={(e) => setW('year', e.target.value)} />
            </Field>
            <Field
              label={work.type === 'music' ? 'Artists' : work.type === 'game' ? 'Developers' : work.type === 'cards' ? 'Artists' : 'Creators'}
              hint="Comma-separated"
            >
              <Input value={work.creators} onChange={(e) => setW('creators', e.target.value)} />
            </Field>
            {work.type === 'game' && (
              <Field label="Platform" hint="Required for games">
                <Input value={edition.platform} onChange={(e) => setE('platform', e.target.value)} aria-invalid={missingPlatform} placeholder="e.g. Nintendo Switch" />
              </Field>
            )}
            <DetailFields type={work.type} format={edition.format} value={extra} onChange={setExtra} />
            <Field label="Edition name" hint="e.g. Steelbook, Criterion, 1st pressing">
              <Input value={edition.editionName} onChange={(e) => setE('editionName', e.target.value)} />
            </Field>
            <Field label="Region">
              <Input value={edition.region} onChange={(e) => setE('region', e.target.value)} />
            </Field>
            <Field label={work.type === 'music' ? 'Label' : work.type === 'movie' || work.type === 'tv' ? 'Studio' : work.type === 'hardware' || work.type === 'toys' ? 'Maker' : 'Publisher'}>
              <Input value={edition.publisher} onChange={(e) => setE('publisher', e.target.value)} />
            </Field>
            <Field label="Release date" hint="YYYY, YYYY-MM or YYYY-MM-DD">
              <Input value={edition.releaseDate} onChange={(e) => setE('releaseDate', e.target.value)} />
            </Field>
            <Field label="Catalog number">
              <Input value={edition.catalogNumber} onChange={(e) => setE('catalogNumber', e.target.value)} />
            </Field>
            <Field label="Discs / volumes">
              <Input inputMode="numeric" value={edition.discCount} onChange={(e) => setE('discCount', e.target.value)} />
            </Field>
            <Field label="Barcode">
              <Input inputMode="numeric" value={edition.barcode} onChange={(e) => setE('barcode', e.target.value)} />
            </Field>
            {work.type === 'tv' && (
              <Field label="Seasons" hint="Comma-separated numbers">
                <Input value={edition.seasons} onChange={(e) => setE('seasons', e.target.value)} />
              </Field>
            )}
            <Field label="Cover image URL" className="sm:col-span-2">
              <Input value={work.coverUrl} onChange={(e) => setW('coverUrl', e.target.value)} />
            </Field>
          </div>
          {(work.type === 'movie' || work.type === 'tv') && (
            <div className="flex gap-6 text-sm">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={edition.steelbook} onChange={(e) => setE('steelbook', e.target.checked)} /> Steelbook
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={edition.slipcover} onChange={(e) => setE('slipcover', e.target.checked)} /> Slipcover
              </label>
            </div>
          )}
        </div>
      )}

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={addCopy} onChange={(e) => setAddCopy(e.target.checked)} />I own a copy
      </label>
      {addCopy && (open ? <FullCopyFields value={copy} onChange={setCopy} currency={currency} /> : <QuickCopyFields value={copy} onChange={setCopy} />)}
      {addCopy && !open && (
        <button type="button" className="text-sm text-neutral-400 underline" onClick={() => setOpen(true)}>
          More copy details (price, location, shelves…)
        </button>
      )}

      {missingFormat && open && <ErrorText>Choose a format.</ErrorText>}
      {missingPlatform && open && <ErrorText>Enter the platform.</ErrorText>}
      <ErrorText>{save.error ? errorMessage(save.error) : null}</ErrorText>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" className="flex-1 py-3 text-base" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save'}
        </Button>
        {onCancel && (
          <Button onClick={onCancel} className="py-3">
            Back
          </Button>
        )}
      </div>
    </form>
  );
}
