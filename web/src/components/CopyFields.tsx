import { COMPLETENESS, CONDITIONS, type Completeness, type Condition } from '../lib/labels';
import { useCollections } from '../lib/collections';
import { Chips, Field, FieldGroup, Input, Textarea, cx } from './ui';

export interface CopyState {
  conditionMedia: Condition | null;
  conditionPackaging: Condition | null;
  completeness: Completeness | null;
  missingItems: string;
  purchasePrice: string;
  purchaseDate: string;
  purchaseLocation: string;
  storageLocation: string;
  tags: string;
  notes: string;
  collectionIds: number[];
}

export const emptyCopy = (): CopyState => ({
  conditionMedia: null,
  conditionPackaging: null,
  completeness: null,
  missingItems: '',
  purchasePrice: '',
  purchaseDate: '',
  purchaseLocation: '',
  storageLocation: localStorage.getItem('hc.lastStorage') ?? '',
  tags: '',
  notes: '',
  collectionIds: [],
});

const list = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

/** Converts the form state to the API's copy fields. */
export function copyBody(c: CopyState, currency: string) {
  const price = c.purchasePrice.trim() ? Math.round(Number(c.purchasePrice.replace(',', '.')) * 100) : null;
  if (c.storageLocation.trim()) localStorage.setItem('hc.lastStorage', c.storageLocation.trim());
  return {
    conditionMedia: c.conditionMedia,
    conditionPackaging: c.conditionPackaging,
    completeness: c.completeness,
    missingItems: c.completeness === 'incomplete' ? list(c.missingItems) : [],
    purchasePriceCents: price !== null && Number.isFinite(price) ? price : null,
    purchaseCurrency: price !== null ? currency : null,
    purchaseDate: c.purchaseDate || null,
    purchaseLocation: c.purchaseLocation.trim() || null,
    storageLocation: c.storageLocation.trim() || null,
    tags: list(c.tags),
    notes: c.notes.trim() || null,
    collectionIds: c.collectionIds,
  };
}

export function QuickCopyFields({ value, onChange }: { value: CopyState; onChange: (v: CopyState) => void }) {
  const set = <K extends keyof CopyState>(k: K, v: CopyState[K]) => onChange({ ...value, [k]: v });
  return (
    <div className="space-y-4">
      <FieldGroup label="Condition (disc / media)">
        <Chips options={CONDITIONS} value={value.conditionMedia} onChange={(v) => set('conditionMedia', v)} />
      </FieldGroup>
      <FieldGroup label="Completeness">
        <Chips options={COMPLETENESS} value={value.completeness} onChange={(v) => set('completeness', v)} />
      </FieldGroup>
      {value.completeness === 'incomplete' && (
        <Field label="Missing" hint="Comma-separated, e.g. manual, slipcover">
          <Input value={value.missingItems} onChange={(e) => set('missingItems', e.target.value)} />
        </Field>
      )}
    </div>
  );
}

export function FullCopyFields({ value, onChange, currency }: { value: CopyState; onChange: (v: CopyState) => void; currency: string }) {
  const set = <K extends keyof CopyState>(k: K, v: CopyState[K]) => onChange({ ...value, [k]: v });
  const collections = useCollections();
  return (
    <div className="space-y-4">
      <QuickCopyFields value={value} onChange={onChange} />
      <FieldGroup label="Condition (packaging)">
        <Chips options={CONDITIONS} value={value.conditionPackaging} onChange={(v) => set('conditionPackaging', v)} />
      </FieldGroup>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={`Purchase price (${currency})`}>
          <Input inputMode="decimal" value={value.purchasePrice} onChange={(e) => set('purchasePrice', e.target.value)} placeholder="0.00" />
        </Field>
        <Field label="Purchase date">
          <Input type="date" value={value.purchaseDate} onChange={(e) => set('purchaseDate', e.target.value)} />
        </Field>
        <Field label="Bought at">
          <Input value={value.purchaseLocation} onChange={(e) => set('purchaseLocation', e.target.value)} />
        </Field>
        <Field label="Storage location">
          <Input value={value.storageLocation} onChange={(e) => set('storageLocation', e.target.value)} placeholder="e.g. Living room shelf" />
        </Field>
      </div>
      {!!collections.data?.items.length && (
        <FieldGroup label="Shelves / collections">
          <div className="flex flex-wrap gap-2">
            {collections.data.items.map((col) => {
              const on = value.collectionIds.includes(col.id);
              return (
                <button
                  key={col.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => set('collectionIds', on ? value.collectionIds.filter((x) => x !== col.id) : [...value.collectionIds, col.id])}
                  className={cx(
                    'rounded-full border px-3 py-1 text-sm',
                    on ? 'border-accent bg-accent/15 text-accent' : 'border-neutral-700 text-neutral-300',
                  )}
                >
                  {col.name}
                </button>
              );
            })}
          </div>
        </FieldGroup>
      )}
      <Field label="Tags" hint="Comma-separated">
        <Input value={value.tags} onChange={(e) => set('tags', e.target.value)} />
      </Field>
      <Field label="Notes">
        <Textarea rows={2} value={value.notes} onChange={(e) => set('notes', e.target.value)} />
      </Field>
    </div>
  );
}
