'use client';

import { AlertCircle, ArrowRight, FileImage, FileText, Loader2, Sparkles, Trash2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { fileKind, formatSize, splitFileName, type OrderFile } from '@/lib/order/files';
import { IMAGE_CHOICE_LABEL, type ImageChoice, type Suggestion } from '@/lib/order/smartDefaults';
import { Button } from '@/components/ui/button';

export interface SmartImage {
  choice: ImageChoice;
  choices: ImageChoice[];
  onChoose: (choice: ImageChoice) => void;
  /** Opens the photo builder with this file (and the others of its batch with the same choice). */
  onMakeSheet: () => void;
}

const SHEET_ACTION: Record<Exclude<ImageChoice, 'document'>, string> = {
  id_card_copy: 'Make ID card sheet',
  passport_photo: 'Make passport photo sheet',
  mini_prints: 'Make mini prints sheet',
};

/**
 * One file on step 2: its defaults as chips, one-tap suggestions with prices and, for
 * photos, what to print it as. The full options stay on step 3.
 */
export function SmartFileRow({
  file,
  chips,
  suggestions,
  image,
  onApply,
  onDismiss,
  onRemove,
}: {
  file: OrderFile;
  chips: string[];
  suggestions: Suggestion[];
  image?: SmartImage;
  onApply: (s: Suggestion) => void;
  onDismiss: (s: Suggestion) => void;
  onRemove: () => void;
}) {
  const kind = fileKind(file.file);
  const Icon = kind === 'image' ? FileImage : FileText;
  const { base, ext } = splitFileName(file.file.name);
  const asPhoto = image && image.choice !== 'document' ? image.choice : null;

  return (
    <li className="rounded-xl border bg-background p-3" data-testid="smart-file">
      <div className="flex min-w-0 items-center gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
          <Icon className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <p className="truncate text-sm font-medium" title={file.file.name}>{base}</p>
            {ext ? <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{ext}</span> : null}
          </div>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {formatSize(file.file.size)}
            {file.uploadStatus === 'uploading' ? (
              <span className="inline-flex items-center gap-1 text-primary"><Loader2 className="size-3 animate-spin" aria-hidden />Uploading {Math.round(file.uploadProgress ?? 0)}%</span>
            ) : null}
            {file.uploadStatus === 'error' ? (
              <span className="inline-flex items-center gap-1 text-destructive"><AlertCircle className="size-3" aria-hidden />{file.uploadError || 'Upload failed'}</span>
            ) : null}
          </p>
        </div>
        <Button variant="ghost" size="icon" onClick={onRemove} className="size-8 shrink-0 text-muted-foreground hover:text-destructive" aria-label={`Remove ${file.file.name}`}>
          <Trash2 className="size-4" />
        </Button>
      </div>

      {image && image.choices.length > 1 ? (
        <div className="mt-3 space-y-2">
          <div role="group" aria-label={`Print ${file.file.name} as`} className="flex flex-wrap gap-1.5">
            {image.choices.map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={image.choice === c}
                onClick={() => image.onChoose(c)}
                className={cn(
                  'min-h-8 rounded-full border px-3 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  image.choice === c ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-muted'
                )}
              >
                {IMAGE_CHOICE_LABEL[c]}
              </button>
            ))}
          </div>
          {asPhoto ? (
            <Button size="sm" variant="outline" onClick={image.onMakeSheet}>
              {SHEET_ACTION[asPhoto]}
              <ArrowRight aria-hidden />
            </Button>
          ) : null}
        </div>
      ) : null}

      {!asPhoto ? (
        <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label={`Print options for ${file.file.name}`} data-testid="default-chips">
          {chips.map((c) => (
            <li key={c} className="rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">{c}</li>
          ))}
        </ul>
      ) : null}

      {!asPhoto && suggestions.length ? (
        <ul className="mt-2.5 space-y-1.5">
          {suggestions.map((s) => (
            <li key={s.id} className="flex items-center gap-2 rounded-lg border border-primary/20 bg-primary/5 py-1 pl-2.5 pr-1 text-sm" data-testid={`suggestion-${s.id}`}>
              <Sparkles className="size-3.5 shrink-0 text-primary" aria-hidden />
              <span className="min-w-0 flex-1">
                {/* Keep "save ₹6" on one line */}
                {s.label.includes(' · ') ? (
                  <>
                    {s.label.slice(0, s.label.lastIndexOf(' · '))}
                    {' · '}
                    <span className="whitespace-nowrap font-medium">{s.label.slice(s.label.lastIndexOf(' · ') + 3)}</span>
                  </>
                ) : (
                  s.label
                )}
              </span>
              <Button size="sm" variant="ghost" className="h-8 text-primary" onClick={() => onApply(s)} aria-label={`Apply: ${s.ariaLabel}`}>
                Apply
              </Button>
              <Button size="icon" variant="ghost" className="size-8 text-muted-foreground" onClick={() => onDismiss(s)} aria-label={`Dismiss: ${s.ariaLabel}`}>
                <X className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}
