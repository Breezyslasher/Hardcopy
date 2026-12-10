import type { MediaType } from '../api/client';
import { DETAIL_FIELDS } from '../lib/labels';
import { Field, Input } from './ui';

/** Inputs for a type's own edition details (consoles, toys-to-life, cards). */
export function DetailFields({
  type,
  format,
  value,
  onChange,
}: {
  type: MediaType;
  format: string;
  value: Record<string, string>;
  onChange: (v: Record<string, string>) => void;
}) {
  const fields = (DETAIL_FIELDS[type] ?? []).filter((f) => !f.when || f.when(format, value));
  return (
    <>
      {fields.map((f) => (
        <Field key={f.key} label={f.label} hint={f.hint}>
          <Input value={value[f.key] ?? ''} onChange={(e) => onChange({ ...value, [f.key]: e.target.value })} />
        </Field>
      ))}
    </>
  );
}
