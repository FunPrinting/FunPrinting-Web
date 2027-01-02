'use client';
import type { TemplateEngineName } from '@/lib/templateFields';
import { cn } from '@/lib/utils';

const OPTIONS: Array<{ value: TemplateEngineName; title: string; text: string; example: string }> = [
  {
    value: 'classic',
    title: 'Standard (fields only)',
    text: 'Each {{placeholder}} becomes one field.',
    example: 'Name: {{Full Name}}\nRoll no: {{Roll Number}}',
  },
  {
    value: 'docxtemplater',
    title: 'Advanced (lists and yes/no parts)',
    text: 'Repeat a table row for each item, or show a part only when the answer is yes.',
    example: '{{#Experiments}}{{No}}  {{Title}}{{/Experiments}}\n{{#Girls}}Girls’ hostel{{/Girls}}{{^Girls}}Boys’ hostel{{/Girls}}',
  },
];

/** Radio cards for the template engine. `suggested` is what the file's tags point to. */
export function EngineChoice({ value, suggested, onChange, disabled }: { value: TemplateEngineName; suggested?: TemplateEngineName; onChange: (v: TemplateEngineName) => void; disabled?: boolean }) {
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2" disabled={disabled}>
      <legend className="sr-only">How the document is filled</legend>
      {OPTIONS.map((o) => (
        <label
          key={o.value}
          className={cn(
            'flex cursor-pointer flex-col gap-2 rounded-xl border p-4 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
            value === o.value ? 'border-primary bg-primary/5' : 'hover:bg-muted/50',
            disabled && 'cursor-not-allowed opacity-60'
          )}
        >
          <span className="flex items-center gap-2">
            <input type="radio" name="template-engine" value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} className="accent-primary" />
            <span className="font-medium">{o.title}</span>
            {suggested === o.value ? <span className="ml-auto rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">Suggested</span> : null}
          </span>
          <span className="text-sm text-muted-foreground">{o.text}</span>
          <code className="whitespace-pre-wrap rounded bg-muted px-2 py-1.5 text-xs">{o.example}</code>
        </label>
      ))}
    </fieldset>
  );
}
