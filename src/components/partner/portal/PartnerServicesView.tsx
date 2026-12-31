'use client';
import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { BookOpen, Camera, Copy, FileStack, Layers, Loader2, Printer, ScanLine } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { catalogForPartner } from '@/lib/catalog';
import {
  pricesFor,
  servicesFormFrom,
  servicesPayload,
  previewPartner,
  validateServicesForm,
  type FormErrors,
  type FormServices,
  type PriceKey,
  type ServicesForm,
} from '@/lib/partnerServicesForm';
import { usePartnerPortal } from './PartnerPortalContext';
import { ProfileSaveError, saveProfile } from './shared';

const SIZE_LABEL: Record<string, string> = { a4: 'A4', a3: 'A3', legal: 'Legal' };
const MODE_LABEL: Record<string, string> = { blackAndWhite: 'B&W', color: 'Colour' };
const SIDED_LABEL: Record<string, string> = { singleSided: 'single-sided', doubleSided: 'double-sided' };

/** Label and unit under each price input. */
function priceLabel(key: PriceKey): { label: string; unit: string } {
  const p = key.split('.');
  if (p[0] === 'printing') return { label: `${SIZE_LABEL[p[1]]} ${MODE_LABEL[p[2]]}, ${SIDED_LABEL[p[3]]}`, unit: 'per page' };
  const fixed: Record<string, { label: string; unit: string }> = {
    'binding.spiral': { label: 'Spiral binding', unit: 'per book' },
    'binding.perfect': { label: 'Perfect binding', unit: 'per book' },
    'binding.staple': { label: 'Stapling', unit: 'per set' },
    'lamination.a4': { label: 'A4 lamination', unit: 'per sheet' },
    'lamination.a3': { label: 'A3 lamination', unit: 'per sheet' },
    plasticFiles: { label: 'Plastic file', unit: 'per file' },
    'photocopying.blackAndWhite': { label: 'B&W copy', unit: 'per page' },
    'photocopying.color': { label: 'Colour copy', unit: 'per page' },
    scanning: { label: 'Scanning', unit: 'per page' },
    'photo.passportSheet': { label: 'Passport photos', unit: 'per sheet' },
    'photo.idCardSheet': { label: 'ID card copy', unit: 'per sheet' },
    'photo.miniPrintSheet': { label: 'Mini prints', unit: 'per sheet' },
  };
  return fixed[key];
}

function Toggle({ id, label, hint, checked, onChange }: { id: string; label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2">
      <div>
        <Label htmlFor={id} className="text-sm font-medium">{label}</Label>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

function Prices({ keys, form, errors, onChange }: { keys: PriceKey[]; form: ServicesForm; errors: FormErrors; onChange: (k: PriceKey, v: string) => void }) {
  if (!keys.length) return null;
  return (
    <div className="grid gap-3 pt-2 sm:grid-cols-2 lg:grid-cols-3">
      {keys.map((k) => {
        const { label, unit } = priceLabel(k);
        const id = `price-${k.replace(/\./g, '-')}`;
        return (
          <div key={k} className="space-y-1">
            <Label htmlFor={id} className="text-xs text-muted-foreground">{label}</Label>
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">₹</span>
              <Input
                id={id}
                inputMode="decimal"
                value={form.prices[k]}
                onChange={(e) => onChange(k, e.target.value)}
                className="h-9 w-24 tabular-nums"
                aria-invalid={errors[k] ? true : undefined}
                aria-describedby={errors[k] ? `${id}-err` : undefined}
              />
              <span className="text-xs text-muted-foreground">{unit}</span>
            </div>
            {errors[k] ? <p id={`${id}-err`} className="text-xs text-destructive">{errors[k]}</p> : null}
          </div>
        );
      })}
    </div>
  );
}

function Section({ icon: Icon, title, description, error, children }: { icon: typeof Printer; title: string; description: string; error?: string; children: React.ReactNode }) {
  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base"><Icon className="size-4.5" aria-hidden />{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="divide-y">
        {children}
        {error ? <p className="pt-2 text-sm text-destructive" role="alert">{error}</p> : null}
      </CardContent>
    </Card>
  );
}

/**
 * Services & prices (/partner/services): every service a shop can offer, with its prices.
 * Saves the changed sections only (src/lib/partnerServicesForm.ts). Owners and team members.
 */
export function PartnerServicesView() {
  const { partner, setPartner } = usePartnerPortal();
  const initial = useMemo(() => servicesFormFrom(partner ?? {}), [partner]);
  const [saved, setSaved] = useState<ServicesForm>(initial);
  const [form, setForm] = useState<ServicesForm>(initial);
  const [errors, setErrors] = useState<FormErrors>({});
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setSaved(initial);
    setForm(initial);
  }, [initial]);

  const payload = useMemo(() => servicesPayload(saved, form), [saved, form]);
  const dirty = payload !== null;
  const liveProducts = useMemo(() => {
    try {
      return catalogForPartner(previewPartner(form)).length;
    } catch {
      return null;
    }
  }, [form]);

  const setService = <S extends keyof FormServices>(section: S, patch: Partial<FormServices[S]>) =>
    setForm((f) => ({ ...f, services: { ...f.services, [section]: { ...f.services[section], ...patch } } }));
  const setPrice = (k: PriceKey, v: string) => {
    setForm((f) => ({ ...f, prices: { ...f.prices, [k]: v } }));
    if (errors[k]) setErrors((e) => ({ ...e, [k]: undefined }));
  };
  const s = form.services;
  const keys = (section: Parameters<typeof pricesFor>[0]) => pricesFor(section, s);

  const save = async () => {
    const found = validateServicesForm(form);
    setErrors(found);
    if (Object.values(found).some(Boolean)) {
      toast.error('Check the highlighted prices');
      return;
    }
    if (!payload) return;
    setSaving(true);
    try {
      const next = await saveProfile(payload as Record<string, unknown>);
      setPartner(next);
      toast.success('Services saved');
    } catch (error) {
      toast.error(error instanceof ProfileSaveError ? error.message : 'Could not save. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6 pb-24">
      {liveProducts !== null ? (
        <p className="text-sm text-muted-foreground" aria-live="polite">
          Customers will see <b className="text-foreground">{liveProducts}</b> {liveProducts === 1 ? 'product' : 'products'} at your shop.
        </p>
      ) : null}

      <Section icon={Printer} title="Printing" description="Documents customers upload." error={errors.printing}>
        <Toggle id="printing" label="Printing" checked={s.printing.enabled} onChange={(v) => setService('printing', { enabled: v })} />
        {s.printing.enabled ? (
          <>
            <div className="flex items-center justify-between gap-4 py-2">
              <Label htmlFor="paper" className="text-sm font-medium">Largest paper</Label>
              <Select value={s.printing.maxPaperSize} onValueChange={(v) => setService('printing', { maxPaperSize: v as FormServices['printing']['maxPaperSize'] })}>
                <SelectTrigger id="paper" className="w-36"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="a4">A4 (and Legal)</SelectItem>
                  <SelectItem value="a3">A3</SelectItem>
                  <SelectItem value="letter">Letter</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Toggle id="bw" label="Black & white" checked={s.printing.supportsBlackAndWhite} onChange={(v) => setService('printing', { supportsBlackAndWhite: v })} />
            <Toggle id="color" label="Colour" checked={s.printing.supportsColor} onChange={(v) => setService('printing', { supportsColor: v })} />
            <Toggle id="duplex" label="Double-sided" checked={s.printing.supportsDoubleSided} onChange={(v) => setService('printing', { supportsDoubleSided: v })} />
            <Prices keys={keys('printing')} form={form} errors={errors} onChange={setPrice} />
          </>
        ) : null}
      </Section>

      <Section icon={Camera} title="Photo prints" description="Printed on photo paper. Customers upload a photo and pick how many fit on a sheet.">
        <Toggle id="passport" label="Passport photos" hint="4, 6 or 8 passport-size photos on one sheet" checked={s.photo.passport} onChange={(v) => setService('photo', { passport: v })} />
        <Toggle id="idcard" label="ID card copy" hint="Front and back of an ID card on one sheet (1, 2 or 4 cards)" checked={s.photo.idCard} onChange={(v) => setService('photo', { idCard: v })} />
        <Toggle id="mini" label="Mini prints" hint="Small photo prints, 2, 4 or 6 on one sheet" checked={s.photo.miniPrints} onChange={(v) => setService('photo', { miniPrints: v })} />
        <Prices keys={keys('photo')} form={form} errors={errors} onChange={setPrice} />
      </Section>

      <Section icon={BookOpen} title="Binding" description="Offered as an option on each printed file." error={errors.binding}>
        <Toggle id="binding" label="Binding" checked={s.binding.enabled} onChange={(v) => setService('binding', { enabled: v })} />
        {s.binding.enabled ? (
          <>
            <Toggle id="spiral" label="Spiral" checked={s.binding.types.spiral} onChange={(v) => setService('binding', { types: { ...s.binding.types, spiral: v } })} />
            <Toggle id="perfect" label="Perfect (glued)" checked={s.binding.types.perfect} onChange={(v) => setService('binding', { types: { ...s.binding.types, perfect: v } })} />
            <Toggle id="staple" label="Stapling" checked={s.binding.types.staple} onChange={(v) => setService('binding', { types: { ...s.binding.types, staple: v } })} />
            <Prices keys={keys('binding')} form={form} errors={errors} onChange={setPrice} />
          </>
        ) : null}
      </Section>

      <Section icon={Layers} title="Lamination" description="Offered as an option on each printed file.">
        <Toggle id="lamination" label="Lamination" checked={s.lamination.enabled} onChange={(v) => setService('lamination', { enabled: v })} />
        {s.lamination.enabled ? (
          <>
            <Toggle id="lam-a3" label="Up to A3" hint="Off: A4 only" checked={s.lamination.maxSize === 'a3'} onChange={(v) => setService('lamination', { maxSize: v ? 'a3' : 'a4' })} />
            <Prices keys={keys('lamination')} form={form} errors={errors} onChange={setPrice} />
          </>
        ) : null}
      </Section>

      <Section icon={FileStack} title="Plastic files" description="A clear file for the printed pages.">
        <Toggle id="plastic" label="Plastic files" checked={s.plasticFiles.enabled} onChange={(v) => setService('plasticFiles', { enabled: v })} />
        <Prices keys={keys('plasticFiles')} form={form} errors={errors} onChange={setPrice} />
      </Section>

      <Section icon={Copy} title="Photocopying" description="Copies made at the counter.">
        <Toggle id="photocopy" label="Photocopying" checked={s.photocopying.enabled} onChange={(v) => setService('photocopying', { enabled: v })} />
        {s.photocopying.enabled ? <Toggle id="photocopy-color" label="Colour copies" checked={s.photocopying.supportsColor} onChange={(v) => setService('photocopying', { supportsColor: v })} /> : null}
        <Prices keys={keys('photocopying')} form={form} errors={errors} onChange={setPrice} />
      </Section>

      <Section icon={ScanLine} title="Scanning" description="Scans sent to the customer.">
        <Toggle id="scanning" label="Scanning" checked={s.scanning.enabled} onChange={(v) => setService('scanning', { enabled: v })} />
        <Prices keys={keys('scanning')} form={form} errors={errors} onChange={setPrice} />
      </Section>

      <div
        className={cn(
          'fixed inset-x-0 bottom-16 z-30 border-t bg-background/95 backdrop-blur transition-transform md:bottom-0',
          dirty ? 'translate-y-0' : 'pointer-events-none translate-y-[200%]'
        )}
        aria-hidden={!dirty}
      >
        <div className="mx-auto flex max-w-7xl items-center justify-end gap-2 px-4 py-3 sm:px-6">
          <p className="mr-auto text-sm text-muted-foreground">You have unsaved changes</p>
          <Button variant="outline" onClick={() => { setForm(saved); setErrors({}); }} disabled={saving}>Discard</Button>
          <Button onClick={save} disabled={saving}>{saving ? <Loader2 className="animate-spin" /> : null}Save changes</Button>
        </div>
      </div>
    </div>
  );
}
