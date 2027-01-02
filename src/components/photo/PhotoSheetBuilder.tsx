'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, IdCard, ImagePlus, Images, Loader2, SquareUser, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Segmented } from '@/components/order/Segmented';
import { PhotoCropper } from '@/components/photo/PhotoCropper';
import { uploadFile } from '@/lib/order/client';
import { getProduct } from '@/lib/catalog';
import { photoCell, PHOTO_SIZES_MM, type PassportSize, type PhotoProductId } from '@/lib/photo/layout';
import { cropDpi } from '@/lib/photo/cropMath';
import { PHOTO_MAX_SOURCE_BYTES, PHOTO_MAX_SOURCE_PIXELS, PHOTO_WARNING_TEXT, type CropBox, type PhotoSheetFileOptions, type PhotoSheetRequest, type PhotoSheetResponse, type PhotoSheetWarning } from '@/lib/photo/contract';

/**
 * Builds one print-ready photo sheet: choose the product, upload and crop the photo(s), see the
 * server-rendered sheet, then hand it to the parent with onReady. Self-contained (own uploads,
 * own API call), so it can sit in a dialog on /order, inside a chat thread, or on its own page.
 * The user must be signed in (uploads and /api/photo-sheet need a session).
 */
export interface PhotoSheetReady {
  /** UploadReceipt of the generated PDF: send it to /api/checkout like any other file. */
  receipt: string;
  /** Pages of the PDF (= sheets, always 1; order more sheets with copies). */
  pages: number;
  /** JPEG data URL of the sheet. */
  preview: string;
  fileName: string;
  product: PhotoProductId;
  perSheet: number;
  size?: PassportSize;
  /** Order-file options checkout and the quote understand. */
  options: PhotoSheetFileOptions;
  effectiveDpi: number;
  warnings: PhotoSheetWarning[];
}

export interface PhotoSheetBuilderProps {
  onReady: (sheet: PhotoSheetReady) => void;
  onCancel?: () => void;
  /** Products to offer (e.g. only what the chosen shop does). Default: all three. */
  products?: PhotoProductId[];
  initialProduct?: PhotoProductId;
  /** Photos already chosen on the order page, placed in the first slots (ID card: front, then back). */
  initialFiles?: File[];
  /** Text of the final button. Default "Add to order". */
  submitLabel?: string;
  className?: string;
}

const ALL: PhotoProductId[] = ['passport_photo', 'id_card_copy', 'mini_prints'];
const ICONS = { passport_photo: SquareUser, id_card_copy: IdCard, mini_prints: Images } as const;
const ACCEPT = 'image/jpeg,image/png,image/webp';

interface Slot {
  id: string;
  file: File;
  url: string;
  progress: number;
  receipt?: string;
  error?: string;
  crop?: CropBox;
  natural?: { width: number; height: number };
}

function perSheetChoices(product: PhotoProductId): number[] {
  const opt = getProduct(product)?.options.find((o) => o.key === 'perSheet');
  return opt?.type === 'choice' ? opt.choices.map((c) => Number(c.value)) : [1];
}
function defaultPerSheet(product: PhotoProductId): number {
  const opt = getProduct(product)?.options.find((o) => o.key === 'perSheet');
  return opt?.type === 'choice' ? Number(opt.default) : 1;
}
function slotLabels(product: PhotoProductId, perSheet: number): string[] {
  if (product === 'passport_photo') return ['Photo'];
  if (product === 'id_card_copy') return ['Front of the card', 'Back of the card (optional)'];
  return Array.from({ length: perSheet }, (_, i) => `Photo ${i + 1}${i ? ' (optional)' : ''}`);
}
const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

async function imageSize(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('This file is not a photo we can open'));
    img.src = url;
  });
}

export function PhotoSheetBuilder({ onReady, onCancel, products = ALL, initialProduct, initialFiles, submitLabel = 'Add to order', className }: PhotoSheetBuilderProps) {
  const offered = products.length ? products : ALL;
  const [product, setProduct] = useState<PhotoProductId>(initialProduct && offered.includes(initialProduct) ? initialProduct : offered[0]);
  // Mini prints handed over by the order page: enough prints per sheet for all of them
  const [perSheet, setPerSheet] = useState(() => {
    const n = initialFiles?.length ?? 0;
    const choices = perSheetChoices(product);
    return product === 'mini_prints' && n > defaultPerSheet(product) ? choices.find((c) => c >= n) ?? Math.max(...choices) : defaultPerSheet(product);
  });
  const [size, setSize] = useState<PassportSize>('passport_35x45');
  const [slots, setSlots] = useState<Array<Slot | null>>([]);
  const [active, setActive] = useState(0);
  const [building, setBuilding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PhotoSheetResponse | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const pickingFor = useRef(0);
  const aborts = useRef(new Map<string, AbortController>());
  const slotsRef = useRef(slots);
  slotsRef.current = slots;

  const labels = slotLabels(product, perSheet);
  const cell = useMemo(() => photoCell(product, { perSheet, size }), [product, perSheet, size]);
  const aspect = cell.width / cell.height;

  // Revoke object URLs and stop uploads when the builder closes
  useEffect(
    () => () => {
      aborts.current.forEach((c) => c.abort());
      slotsRef.current.forEach((s) => s && URL.revokeObjectURL(s.url));
    },
    []
  );

  const clearSlot = (i: number) => {
    const s = slotsRef.current[i];
    if (s) {
      aborts.current.get(s.id)?.abort();
      URL.revokeObjectURL(s.url);
    }
    setSlots((prev) => {
      const next = [...prev];
      next[i] = null;
      return next;
    });
    setResult(null);
  };

  const chooseProduct = (p: PhotoProductId) => {
    setProduct(p);
    setPerSheet(defaultPerSheet(p));
    slotsRef.current.forEach((_, i) => clearSlot(i));
    setSlots([]);
    setActive(0);
    setResult(null);
    setError(null);
  };
  const choosePerSheet = (n: number) => {
    setPerSheet(n);
    // Fewer mini print slots: drop the extra photos
    if (product === 'mini_prints') slotsRef.current.forEach((_, i) => i >= n && clearSlot(i));
    setActive((a) => Math.min(a, slotLabels(product, n).length - 1));
    setResult(null);
  };

  const patchSlot = (id: string, patch: Partial<Slot>) => setSlots((prev) => prev.map((s) => (s && s.id === id ? { ...s, ...patch } : s)));

  const addPhoto = async (i: number, file: File) => {
    setError(null);
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return setError('Choose a JPEG, PNG or WebP photo.');
    if (file.size > PHOTO_MAX_SOURCE_BYTES) return setError(`“${file.name}” is larger than ${PHOTO_MAX_SOURCE_BYTES / 1024 / 1024} MB.`);
    const url = URL.createObjectURL(file);
    try {
      const { width, height } = await imageSize(url);
      if (width * height > PHOTO_MAX_SOURCE_PIXELS) throw new Error(`This photo is larger than ${PHOTO_MAX_SOURCE_PIXELS / 1_000_000} megapixels. Use a smaller copy.`);
    } catch (e) {
      URL.revokeObjectURL(url);
      return setError(e instanceof Error ? e.message : 'This photo could not be opened.');
    }
    if (slotsRef.current[i]) clearSlot(i);
    const slot: Slot = { id: newId(), file, url, progress: 0 };
    setSlots((prev) => {
      const next = [...prev];
      next[i] = slot;
      return next;
    });
    setActive(i);
    setResult(null);
    const controller = new AbortController();
    aborts.current.set(slot.id, controller);
    try {
      const { receipt } = await uploadFile(file, (f) => patchSlot(slot.id, { progress: Math.round(f * 100) }), controller.signal);
      patchSlot(slot.id, { receipt, progress: 100 });
    } catch (e) {
      if (!controller.signal.aborted) patchSlot(slot.id, { error: e instanceof Error ? e.message : 'Upload failed' });
    } finally {
      aborts.current.delete(slot.id);
    }
  };

  // Photos handed over by the order page go into the first slots, once
  const placedInitial = useRef(false);
  useEffect(() => {
    if (placedInitial.current || !initialFiles?.length) return;
    placedInitial.current = true;
    initialFiles.slice(0, labels.length).forEach((f, i) => void addPhoto(i, f));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once on open
  }, []);

  const filled = slots.slice(0, labels.length).filter((s): s is Slot => Boolean(s));
  const mainMissing = !slots[0];
  const uploading = filled.some((s) => !s.receipt && !s.error);
  const failed = filled.find((s) => s.error);
  const current = slots[active] ?? null;
  const currentDpi = current?.crop ? cropDpi(current.crop, cell.width) : null;

  const build = async () => {
    setError(null);
    if (mainMissing) return setError(product === 'id_card_copy' ? 'Add the front of the card.' : 'Add a photo.');
    if (failed) return setError(`A photo did not upload: ${failed.error}`);
    if (uploading) return setError('Wait for the photos to finish uploading.');
    // ID card back is optional but must follow the front; mini prints use the photos in order
    const images = (product === 'id_card_copy' ? [slots[0], slots[1]] : slots.slice(0, labels.length)).filter((s): s is Slot => Boolean(s));
    const body: PhotoSheetRequest = {
      product,
      perSheet,
      size: product === 'passport_photo' ? size : undefined,
      images: images.map((s) => ({ receipt: s.receipt!, crop: s.crop })),
    };
    setBuilding(true);
    try {
      const res = await fetch('/api/photo-sheet', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => null)) as PhotoSheetResponse | { success: false; error?: string } | null;
      if (res.status === 401) throw new Error('Please sign in again.');
      if (!res.ok || !data?.success) throw new Error((data && 'error' in data && data.error) || 'We could not make the photo sheet. Please try again.');
      setResult(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'We could not make the photo sheet.');
    } finally {
      setBuilding(false);
    }
  };

  const finish = () => {
    if (!result) return;
    onReady({
      receipt: result.receipt,
      pages: result.pages,
      preview: result.preview,
      fileName: result.fileName,
      product,
      perSheet: result.perSheet,
      size: result.size,
      options: result.options,
      effectiveDpi: result.effectiveDpi,
      warnings: result.warnings,
    });
  };

  const choices = perSheetChoices(product);

  return (
    <div className={cn('space-y-5', className)}>
      <input
        ref={fileInput}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void addPhoto(pickingFor.current, f);
        }}
      />

      {result ? (
        <div className="space-y-4">
          {/* eslint-disable-next-line @next/next/no-img-element -- data URL preview from the server */}
          <img src={result.preview} alt={`Preview of the ${result.fileName} sheet`} className="mx-auto max-h-[60vh] w-auto rounded-md border bg-white shadow-sm" />
          {result.warnings.map((w) => (
            <p key={w} role="alert" className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                {PHOTO_WARNING_TEXT[w]} ({result.effectiveDpi} DPI; 300 DPI is best). You can still order it, or use a sharper photo.
              </span>
            </p>
          ))}
          <p className="text-sm text-muted-foreground">
            One A4 sheet with {result.perSheet} {product === 'id_card_copy' ? (result.perSheet === 1 ? 'card copy' : 'card copies') : 'photos'}, printed at actual size with cut marks. Choose how many sheets in the order.
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setResult(null)}>Adjust photos</Button>
            <Button type="button" onClick={finish}><CheckCircle2 />{submitLabel}</Button>
          </div>
        </div>
      ) : (
        <>
          <div className="space-y-2">
            <Label>What would you like to print?</Label>
            <div role="radiogroup" aria-label="Photo product" className="grid gap-2 sm:grid-cols-3">
              {offered.map((p) => {
                const def = getProduct(p);
                const Icon = ICONS[p];
                const on = p === product;
                return (
                  <button
                    key={p}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => chooseProduct(p)}
                    className={cn('flex items-start gap-2 rounded-lg border p-3 text-left transition-colors', on ? 'border-primary bg-accent/40 ring-1 ring-primary' : 'hover:bg-muted')}
                  >
                    <Icon className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
                    <span>
                      <span className="block text-sm font-medium">{def?.label}</span>
                      <span className="block text-xs text-muted-foreground">{def?.description}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap gap-x-6 gap-y-3">
            <div className="space-y-1.5">
              <Label>{product === 'id_card_copy' ? 'Cards per sheet' : product === 'mini_prints' ? 'Prints per sheet' : 'Photos per sheet'}</Label>
              <Segmented label="Per sheet" value={String(perSheet)} options={choices.map((n) => ({ value: String(n), label: String(n) }))} onChange={(v) => choosePerSheet(Number(v))} />
            </div>
            {product === 'passport_photo' && (
              <div className="space-y-1.5">
                <Label>Size</Label>
                <Segmented
                  label="Photo size"
                  value={size}
                  options={(Object.keys(PHOTO_SIZES_MM) as PassportSize[]).map((k) => ({ value: k, label: k === 'passport_35x45' ? '35 × 45 mm' : '51 × 51 mm (US)', hint: PHOTO_SIZES_MM[k].label }))}
                  onChange={(v) => {
                    setSize(v);
                    setResult(null);
                  }}
                />
              </div>
            )}
          </div>

          {/* Photo slots */}
          <div className="flex flex-wrap gap-2" role="list" aria-label="Photos">
            {labels.map((label, i) => {
              const s = slots[i];
              return (
                <div key={label} role="listitem" className={cn('flex items-center gap-1 rounded-lg border p-1 pr-2', active === i && s ? 'border-primary ring-1 ring-primary' : '')}>
                  {s ? (
                    <button type="button" onClick={() => setActive(i)} className="flex items-center gap-2 text-left text-sm" aria-label={`Crop ${label}`} aria-pressed={active === i}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- local thumbnail */}
                      <img src={s.url} alt="" className="size-10 rounded object-cover" />
                      <span className="max-w-32 truncate">{label.replace(' (optional)', '')}</span>
                      {s.error ? <AlertTriangle className="size-4 text-destructive" aria-label="Upload failed" /> : !s.receipt ? <span className="text-xs tabular-nums text-muted-foreground">{s.progress}%</span> : null}
                    </button>
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        pickingFor.current = i;
                        fileInput.current?.click();
                      }}
                      disabled={product === 'mini_prints' && i > 0 && !slots[i - 1]}
                    >
                      <ImagePlus />
                      {label}
                    </Button>
                  )}
                  {s && (
                    <Button type="button" variant="ghost" size="icon-sm" onClick={() => clearSlot(i)} aria-label={`Remove ${label}`}>
                      <Trash2 />
                    </Button>
                  )}
                </div>
              );
            })}
          </div>

          {current ? (
            <div className="space-y-2">
              <PhotoCropper
                key={current.id}
                src={current.url}
                aspect={aspect}
                guide={product === 'passport_photo' ? 'face' : product === 'id_card_copy' ? 'card' : 'none'}
                label={`Crop ${labels[active]?.replace(' (optional)', '').toLowerCase()}`}
                onChange={(crop, natural) => patchSlot(current.id, { crop, natural })}
              />
              {current.error && <p className="text-sm text-destructive" role="alert">{current.error}</p>}
              {currentDpi !== null && currentDpi < 250 && (
                <p className="flex items-center gap-2 text-sm text-amber-700 dark:text-amber-300">
                  <AlertTriangle className="size-4 shrink-0" aria-hidden />
                  {PHOTO_WARNING_TEXT.low_resolution} (about {currentDpi} DPI at this zoom).
                </p>
              )}
              {product === 'passport_photo' && <p className="text-xs text-muted-foreground">Fit the face inside the oval: plain light background, eyes open, no glasses glare.</p>}
              {product === 'id_card_copy' && <p className="text-xs text-muted-foreground">Your ID card photos are kept private, shared only with the shop printing your order, and deleted after the order is complete.</p>}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                pickingFor.current = slots[0] ? active : 0;
                fileInput.current?.click();
              }}
              className="flex w-full flex-col items-center gap-2 rounded-xl border-2 border-dashed px-6 py-10 text-center hover:bg-muted/40"
            >
              <ImagePlus className="size-8 text-muted-foreground" aria-hidden />
              <span className="font-medium">{product === 'id_card_copy' ? 'Add a photo of the front of the card' : 'Add a photo'}</span>
              <span className="text-sm text-muted-foreground">JPEG, PNG or WebP, up to 20 MB</span>
            </button>
          )}

          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}

          <div className="flex flex-wrap justify-end gap-2">
            {onCancel && <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>}
            <Button type="button" onClick={build} disabled={building || mainMissing || uploading}>
              {building || uploading ? <Loader2 className="animate-spin" /> : null}
              {building ? 'Making the sheet…' : uploading ? 'Uploading…' : 'Preview sheet'}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
