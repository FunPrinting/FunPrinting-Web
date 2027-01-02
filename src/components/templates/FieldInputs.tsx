'use client';
import { useState } from 'react';
import { ImagePlus, Loader2, Plus, Trash2 } from 'lucide-react';
import { MAX_LIST_ROWS, MAX_PHOTO_BYTES, type TemplateField } from '@/lib/templateFields';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

export type FieldValues = Record<string, unknown>;
type Row = Record<string, unknown>;

/** Starting values: empty text, "no", one empty row for a required list. */
export function emptyValues(fields: TemplateField[], saved?: FieldValues | null): FieldValues {
  return Object.fromEntries(
    fields.map((f) => {
      const old = saved?.[f.name];
      if (f.type === 'yesno') return [f.name, old === true || old === 'true' || old === 'yes'];
      if (f.type === 'list') return [f.name, Array.isArray(old) ? old : f.required ? [emptyValues(f.fields ?? [])] : []];
      return [f.name, typeof old === 'string' ? old : ''];
    })
  );
}

/** Required fields (and list columns) left empty, as labels for the error message. */
export function missingFields(fields: TemplateField[], values: FieldValues, prefix = ''): string[] {
  const out: string[] = [];
  for (const f of fields) {
    const v = values[f.name];
    if (f.type === 'yesno') continue;
    if (f.type === 'list') {
      const rows = Array.isArray(v) ? (v as Row[]) : [];
      if (f.required && !rows.length) out.push(`${prefix}${f.label}`);
      rows.forEach((r, i) => out.push(...missingFields(f.fields ?? [], r, `${prefix}${f.label} row ${i + 1}: `)));
    } else if (f.required && !(typeof v === 'string' && v.trim())) out.push(`${prefix}${f.label}`);
  }
  return out;
}

/** A value as shown on the review screen. */
export function displayValue(f: TemplateField, v: unknown): string {
  if (f.type === 'yesno') return v ? 'Yes' : 'No';
  if (f.type === 'photo') return v ? 'Photo uploaded' : '';
  if (f.type === 'list') {
    const rows = Array.isArray(v) ? (v as Row[]) : [];
    return rows.map((r, i) => `${i + 1}. ${(f.fields ?? []).map((s) => displayValue(s, r[s.name])).filter(Boolean).join(', ')}`).join('\n');
  }
  return typeof v === 'string' ? v : '';
}

function PhotoInput({ id, value, onChange, label }: { id: string; value: string; onChange: (url: string) => void; label: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setError('');
    if (!/^image\/(jpeg|png)$/.test(file.type)) return setError('Choose a JPEG or PNG photo.');
    if (file.size > MAX_PHOTO_BYTES) return setError('The photo is too large. The limit is 5 MB.');
    setBusy(true);
    try {
      const body = new FormData();
      body.append('file', file);
      const res = await fetch('/api/templates/upload-photo', { method: 'POST', body });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) throw new Error(data.error || 'The photo could not be uploaded.');
      onChange(data.url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The photo could not be uploaded.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-3">
      {/* A preview of the uploaded file from our storage, not a page image */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {value ? <img src={value} alt="" className="size-16 rounded-md border object-cover" /> : null}
      <label htmlFor={id} className="inline-flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-muted">
        {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <ImagePlus className="size-4" aria-hidden />}
        {value ? 'Change photo' : 'Upload photo'}
        <input id={id} type="file" accept="image/jpeg,image/png" className="sr-only" aria-label={label} disabled={busy} onChange={(e) => pick(e.target.files?.[0])} />
      </label>
      {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
    </div>
  );
}

function ListInput({ field, rows, onChange, id }: { field: TemplateField; rows: Row[]; onChange: (rows: Row[]) => void; id: string }) {
  const cols = field.fields ?? [];
  return (
    <div className="space-y-3">
      <ol className="space-y-3">
        {rows.map((row, i) => (
          <li key={i} className="rounded-lg border p-3" aria-label={`${field.label} row ${i + 1}`}>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm font-medium">Row {i + 1}</span>
              <Button type="button" variant="ghost" size="sm" onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label={`Remove row ${i + 1} of ${field.label}`}><Trash2 />Remove</Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {cols.map((c) => (
                <FieldInput key={c.name} field={c} id={`${id}-${i}-${c.name}`} value={row[c.name]} onChange={(v) => onChange(rows.map((r, j) => (j === i ? { ...r, [c.name]: v } : r)))} />
              ))}
            </div>
          </li>
        ))}
      </ol>
      <Button type="button" variant="outline" size="sm" disabled={rows.length >= MAX_LIST_ROWS} onClick={() => onChange([...rows, emptyValues(cols)])}><Plus />Add row</Button>
      {rows.length >= MAX_LIST_ROWS ? <p className="text-xs text-muted-foreground">At most {MAX_LIST_ROWS} rows.</p> : null}
    </div>
  );
}

/** One form field, rendered for its type. */
export function FieldInput({ field: f, value, onChange, id }: { field: TemplateField; value: unknown; onChange: (v: unknown) => void; id: string }) {
  const text = typeof value === 'string' ? value : '';
  const label = (
    <Label htmlFor={id}>
      {f.label}
      {f.type === 'yesno' ? null : f.required ? <span aria-hidden> *</span> : <span className="font-normal text-muted-foreground"> (optional)</span>}
    </Label>
  );
  const help = f.help ? <p id={`${id}-help`} className="text-xs text-muted-foreground">{f.help}</p> : null;
  const a11y = { 'aria-required': f.required, 'aria-describedby': f.help ? `${id}-help` : undefined } as const;
  let control: React.ReactNode;
  switch (f.type) {
    case 'longtext':
      control = <Textarea id={id} rows={4} value={text} onChange={(e) => onChange(e.target.value)} {...a11y} />;
      break;
    case 'date':
      control = <Input id={id} type="date" value={text} onChange={(e) => onChange(e.target.value)} {...a11y} />;
      break;
    case 'number':
      control = <Input id={id} type="number" inputMode="decimal" value={text} onChange={(e) => onChange(e.target.value)} {...a11y} />;
      break;
    case 'dropdown':
      control = (
        <Select value={text || undefined} onValueChange={onChange}>
          <SelectTrigger id={id} className="w-full sm:w-72" {...a11y}><SelectValue placeholder="Choose…" /></SelectTrigger>
          <SelectContent>{(f.options ?? []).map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
        </Select>
      );
      break;
    case 'yesno':
      return (
        <div className="space-y-1.5 sm:col-span-2">
          <div className="flex items-center gap-3"><Switch id={id} checked={value === true} onCheckedChange={onChange} {...a11y} />{label}</div>
          {help}
        </div>
      );
    case 'list':
      return (
        <fieldset className="space-y-2 sm:col-span-2">
          <legend className="text-sm font-medium">{f.label}{f.required ? <span aria-hidden> *</span> : null}</legend>
          {help}
          <ListInput field={f} id={id} rows={Array.isArray(value) ? (value as Row[]) : []} onChange={onChange} />
        </fieldset>
      );
    case 'photo':
      return (
        <div className="space-y-2">
          <p className="text-sm font-medium">{f.label}{f.required ? <span aria-hidden> *</span> : <span className="font-normal text-muted-foreground"> (optional)</span>}</p>
          {help}
          <PhotoInput id={id} value={text} onChange={onChange} label={f.label} />
        </div>
      );
    default:
      control = <Input id={id} value={text} onChange={(e) => onChange(e.target.value)} {...a11y} />;
  }
  return <div className="space-y-2">{label}{control}{help}</div>;
}
