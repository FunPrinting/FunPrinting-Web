'use client';
import { X } from 'lucide-react';
import { FIELD_TYPE_LABELS, type FieldType, type TemplateField } from '@/lib/templateFields';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';

/** Kinds a text placeholder can be given. Lists, yes/no parts and photos come from the document. */
const TEXT_KINDS: FieldType[] = ['text', 'longtext', 'date', 'number', 'dropdown'];

function FieldRow({ field, onChange, onRemove, idPrefix }: { field: TemplateField; onChange: (f: TemplateField) => void; onRemove?: () => void; idPrefix: string }) {
  const set = (patch: Partial<TemplateField>) => onChange({ ...field, ...patch });
  const structural = !TEXT_KINDS.includes(field.type);
  const id = (s: string) => `${idPrefix}-${s}`;
  return (
    <li className="space-y-3 rounded-lg border p-3" aria-label={`Field ${field.name}`}>
      <div className="flex flex-wrap items-center gap-2">
        <code className="rounded bg-muted px-1.5 py-0.5 text-sm">{`{{${field.name}}}`}</code>
        {structural ? <Badge variant="secondary">{FIELD_TYPE_LABELS[field.type]}</Badge> : null}
        {onRemove ? (
          <button type="button" onClick={onRemove} className="ml-auto grid size-7 place-items-center rounded-full hover:bg-foreground/10" aria-label={`Remove ${field.name}`}><X className="size-4" /></button>
        ) : null}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5"><Label htmlFor={id('label')}>Label</Label><Input id={id('label')} maxLength={200} value={field.label} onChange={(e) => set({ label: e.target.value })} /></div>
        {!structural ? (
          <div className="space-y-1.5">
            <Label htmlFor={id('type')}>Type</Label>
            <Select value={field.type} onValueChange={(v) => set({ type: v as FieldType, ...(v === 'dropdown' ? {} : { options: undefined }) })}>
              <SelectTrigger id={id('type')} aria-label={`Type of ${field.name}`}><SelectValue /></SelectTrigger>
              <SelectContent>{TEXT_KINDS.map((t) => <SelectItem key={t} value={t}>{FIELD_TYPE_LABELS[t]}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        ) : null}
        <div className="space-y-1.5"><Label htmlFor={id('help')}>Help text (optional)</Label><Input id={id('help')} maxLength={300} value={field.help ?? ''} onChange={(e) => set({ help: e.target.value || undefined })} /></div>
        {field.type === 'dropdown' ? (
          <div className="space-y-1.5">
            <Label htmlFor={id('options')}>Choices, separated by commas</Label>
            <Input id={id('options')} value={(field.options ?? []).join(', ')} onChange={(e) => set({ options: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} placeholder="CSE, ECE, ME" />
          </div>
        ) : null}
        {['text', 'longtext', 'number'].includes(field.type) ? (
          <div className="space-y-1.5">
            <Label htmlFor={id('pattern')}>Format (regular expression, optional)</Label>
            <Input id={id('pattern')} maxLength={200} value={field.pattern ?? ''} onChange={(e) => set({ pattern: e.target.value || undefined })} placeholder="[0-9]{10}" />
          </div>
        ) : null}
        {field.type !== 'yesno' ? (
          <div className="flex items-center gap-2 self-end pb-1.5">
            <Switch id={id('required')} checked={field.required} onCheckedChange={(v) => set({ required: v })} />
            <Label htmlFor={id('required')}>Required</Label>
          </div>
        ) : null}
      </div>
      {field.type === 'list' ? (
        <div className="space-y-2 border-l-2 pl-3">
          <p className="text-sm text-muted-foreground">Columns of each row</p>
          <FieldEditor fields={field.fields ?? []} onChange={(fields) => set({ fields })} idPrefix={id('sub')} />
        </div>
      ) : null}
    </li>
  );
}

/** The creator's field list: label, type, required, help, format and choices for each field. */
export function FieldEditor({ fields, onChange, onRemove, idPrefix = 'fld' }: { fields: TemplateField[]; onChange: (fields: TemplateField[]) => void; onRemove?: (name: string) => void; idPrefix?: string }) {
  return (
    <ul className="space-y-3" aria-label="Fields">
      {fields.map((f, i) => (
        <FieldRow
          key={f.name}
          field={f}
          idPrefix={`${idPrefix}-${i}`}
          onChange={(next) => onChange(fields.map((x, j) => (j === i ? next : x)))}
          onRemove={onRemove ? () => onRemove(f.name) : undefined}
        />
      ))}
    </ul>
  );
}
