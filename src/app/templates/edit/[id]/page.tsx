'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import toast from 'react-hot-toast';
import { ArrowLeft, Download, Loader2, Upload } from 'lucide-react';
import { TEMPLATE_CATEGORIES } from '@/lib/templates';
import { downloadFile, safeFileName } from '@/lib/templates/download';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { EngineChoice } from '@/components/templates/EngineChoice';
import { FieldEditor } from '@/components/templates/FieldEditor';
import { fieldsOf, type TemplateEngineName, type TemplateField } from '@/lib/templateFields';
interface Template {
  id: string;
  name: string;
  description: string;
  category: string;
  placeholders: string[];
  formSchema?: unknown[];
  fields?: TemplateField[];
  engine?: TemplateEngineName;
  currentVersion?: number;
  versions?: Array<{ n: number; engine: TemplateEngineName; createdAt: string | null }>;
  wordUrl?: string;
  isPublic: boolean;
  isPaid: boolean;
  price?: number;
  allowFreeDownload?: boolean;
  updatedAt: string;
}

export default function EditTemplatePage() {
  const router = useRouter();
  const { id } = useParams<{ id: string }>();
  const { status } = useSession();
  const picker = useRef<HTMLInputElement>(null);
  const [template, setTemplate] = useState<Template | null>(null);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [hasPayout, setHasPayout] = useState<boolean | null>(null);
  const [commission, setCommission] = useState(20);
  const [form, setForm] = useState({ name: '', description: '', category: 'other', isPublic: false, isPaid: false, price: '', allowFreeDownload: true });
  const [engine, setEngine] = useState<TemplateEngineName>('classic');
  const [fields, setFields] = useState<TemplateField[]>([]);
  const [tagProblems, setTagProblems] = useState<string[]>([]);
  const [checking, setChecking] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/templates/${id}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.template) throw new Error(data.error || 'We couldn’t load this template.');
      const t: Template = data.template;
      setTemplate(t);
      setEngine(t.engine === 'docxtemplater' ? 'docxtemplater' : 'classic');
      setFields(fieldsOf(t));
      setTagProblems([]);
      setForm({ name: t.name, description: t.description ?? '', category: t.category || 'other', isPublic: t.isPublic, isPaid: t.isPaid, price: t.price ? String(t.price) : '', allowFreeDownload: t.allowFreeDownload !== false });
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'We couldn’t load this template.');
    }
  }, [id]);

  useEffect(() => {
    if (status === 'unauthenticated') router.push(`/auth/signin?callbackUrl=/templates/edit/${id}`);
    if (status !== 'authenticated') return;
    load();
    fetch('/api/user/payout-settings').then((r) => r.json()).then((d) => setHasPayout(Boolean(d.payoutSettings?.upiId || d.payoutSettings?.bankDetails?.accountNumber))).catch(() => setHasPayout(false));
    fetch('/api/pricing').then((r) => r.json()).then((d) => typeof d.pricing?.templateCommissionPercent === 'number' && setCommission(d.pricing.templateCommissionPercent)).catch(() => undefined);
  }, [status, id, router, load]);

  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));

  if (loadError) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16">
        <Alert variant="destructive"><AlertTitle>Can’t open this template</AlertTitle><AlertDescription>{loadError}</AlertDescription></Alert>
        <Button asChild className="mt-4"><Link href="/my-templates">Back to My templates</Link></Button>
      </div>
    );
  }
  if (!template) {
    return <div className="grid min-h-[60vh] place-items-center"><Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="Loading" /></div>;
  }

  const price = Number(form.price) || 0;
  const earns = Math.floor((price * (100 - commission)) / 100 * 100) / 100;
  const becomingPaid = form.isPaid && !template.isPaid;
  const savedEngine: TemplateEngineName = template.engine === 'docxtemplater' ? 'docxtemplater' : 'classic';
  const fieldsChanged = JSON.stringify(fields) !== JSON.stringify(fieldsOf(template));
  const badDropdown = fields.find((f) => f.type === 'dropdown' && !f.options?.length);
  const problem = tagProblems.length ? 'Your Word file doesn’t work with this option: fix its tags, or choose the other option.' : badDropdown ? `Give “${badDropdown.label}” at least one choice.` : !form.name.trim() ? 'Give the template a name.' : form.isPaid && (price <= 0 || price > 10000) ? 'Enter a price from ₹1 to ₹10,000, or turn off “Charge for it”.' : becomingPaid && !hasPayout ? 'Add your payout details before charging for a template.' : '';

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (problem) return toast.error(problem);
    setSaving(true);
    try {
      const res = await fetch(`/api/templates/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.name,
          description: form.description,
          category: form.category,
          isPublic: form.isPublic,
          isPaid: form.isPaid,
          price: form.isPaid ? price : 0,
          allowFreeDownload: form.allowFreeDownload,
          // A new engine or field list publishes a new version
          ...(engine !== savedEngine ? { engine } : {}),
          ...(fieldsChanged || engine !== savedEngine ? { fields } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        if (data.problems?.length) setTagProblems(data.problems);
        throw new Error(data.error || 'We couldn’t save your changes.');
      }
      toast.success('Changes saved');
      router.push('/my-templates');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'We couldn’t save your changes.');
    } finally {
      setSaving(false);
    }
  };

  /** Reads the stored file with the other engine; tags that don't fit are listed and saving is blocked. */
  const switchEngine = async (next: TemplateEngineName) => {
    if (next === engine) return;
    setEngine(next);
    if (!template.wordUrl) return;
    setChecking(true);
    try {
      const res = await fetch('/api/extract-placeholders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileUrl: template.wordUrl, engine: next }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setTagProblems(data.problems?.length ? data.problems : [data.error || 'We couldn’t read the file with this option.']);
        return;
      }
      setTagProblems([]);
      // Keep the labels and settings of fields that are still there
      const old = new Map(fields.map((f) => [f.name.toLowerCase(), f]));
      setFields((data.fields as TemplateField[]).map((f) => {
        const o = old.get(f.name.toLowerCase());
        return o && o.type === f.type ? { ...o, fields: f.fields ?? o.fields } : o && !['list', 'yesno', 'photo'].includes(f.type) && !['list', 'yesno', 'photo'].includes(o.type) ? o : f;
      }));
    } finally {
      setChecking(false);
    }
  };
  const replaceFile = async (file: File | undefined) => {
    if (!file) return;
    if (!/\.docx$/i.test(file.name)) return toast.error('Choose a Word document (.docx).');
    if (file.size > 20 * 1024 * 1024) return toast.error('The file is too large. The limit is 20 MB.');
    setReplacing(true);
    try {
      let res: Response;
      const presignRes = await fetch('/api/upload-presign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: file.name, contentType: file.type, fileSize: file.size, purpose: 'template' }),
      });
      const presign = await presignRes.json().catch(() => ({}));
      if (presignRes.ok && presign.supported && presign.uploadUrl && presign.fileUrl) {
        const putRes = await fetch(presign.uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': presign.contentType || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
          body: file,
        });
        if (!putRes.ok) throw new Error(`Direct upload to storage failed (${putRes.status}).`);
        res = await fetch(`/api/templates/${id}/update-file`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fileUrl: presign.fileUrl, engine }),
        });
      } else {
        const body = new FormData();
        body.append('file', file);
        body.append('engine', engine);
        res = await fetch(`/api/templates/${id}/update-file`, { method: 'POST', body });
      }
      const data = await res.json().catch(() => ({}));
      // A tag problem's message lists the problems
      if (!res.ok || !data.success) throw new Error(data.error || 'We couldn’t replace the file.');
      toast.success(`File replaced. ${data.placeholders?.length ?? 0} fields found. This is version ${data.currentVersion}.`);
      const nextFields: TemplateField[] = data.fields ?? [];
      setFields(nextFields);
      setTagProblems([]);
      setTemplate((t) => (t ? {
        ...t,
        wordUrl: data.wordUrl ?? t.wordUrl,
        placeholders: data.placeholders ?? t.placeholders,
        fields: nextFields,
        engine: data.engine ?? t.engine,
        currentVersion: data.currentVersion ?? t.currentVersion,
        versions: [{ n: data.currentVersion, engine: data.engine, createdAt: new Date().toISOString() }, ...(t.versions ?? [])],
      } : t));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'We couldn’t replace the file.');
    } finally {
      setReplacing(false);
      if (picker.current) picker.current.value = '';
    }
  };

  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2 mb-4"><Link href="/my-templates"><ArrowLeft />My templates</Link></Button>
      <h1 className="text-3xl font-semibold">Edit template</h1>

      <form onSubmit={save} className="mt-6 flex flex-col gap-6">
        <Card>
          <CardHeader><CardTitle>About the template</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2"><Label htmlFor="e-name">Name</Label><Input id="e-name" maxLength={100} value={form.name} onChange={(e) => set('name', e.target.value)} required /></div>
            <div className="space-y-2"><Label htmlFor="e-desc">Description</Label><Textarea id="e-desc" rows={3} maxLength={500} value={form.description} onChange={(e) => set('description', e.target.value)} /></div>
            <div className="space-y-2">
              <Label htmlFor="e-cat">Category</Label>
              <Select value={form.category} onValueChange={(v) => set('category', v)}>
                <SelectTrigger id="e-cat" className="w-full sm:w-64"><SelectValue /></SelectTrigger>
                <SelectContent>{TEMPLATE_CATEGORIES.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Sharing and price</CardTitle></CardHeader>
          <CardContent className="space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div><Label htmlFor="e-public">Show it to everyone</Label><p className="text-sm text-muted-foreground">{form.isPublic ? 'Anyone can find and use this template.' : 'Only you can use it.'}</p></div>
              <Switch id="e-public" checked={form.isPublic} onCheckedChange={(v) => set('isPublic', v)} />
            </div>
            <div className="flex items-start justify-between gap-4">
              <div>
                <Label htmlFor="e-paid">Charge for it</Label>
                <p className="text-sm text-muted-foreground">
                  {hasPayout === false && !template.isPaid ? <>You need payout details first. <Link href="/payout-settings" className="text-primary hover:underline">Set them up</Link>.</> : 'People pay once, then fill in the form.'}
                </p>
              </div>
              <Switch id="e-paid" checked={form.isPaid} onCheckedChange={(v) => set('isPaid', v)} disabled={hasPayout === false && !template.isPaid} />
            </div>
            {form.isPaid ? (
              <div className="space-y-2">
                <Label htmlFor="e-price">Price (₹)</Label>
                <Input id="e-price" type="number" inputMode="numeric" min={1} max={10000} step={1} className="w-40" value={form.price} onChange={(e) => set('price', e.target.value)} />
                {price > 0 ? <p className="text-sm text-muted-foreground">You receive about ₹{earns.toLocaleString('en-IN')} per purchase ({100 - commission}% after our {commission}% commission). Buyers also pay a 3% processing fee on top.</p> : null}
              </div>
            ) : null}
            <div className="flex items-start justify-between gap-4">
              <div><Label htmlFor="e-dl">Let people download the document</Label><p className="text-sm text-muted-foreground">Turn off to offer printing through Fun Printing only.</p></div>
              <Switch id="e-dl" checked={form.allowFreeDownload} onCheckedChange={(v) => set('allowFreeDownload', v)} />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Word file</CardTitle>
            <CardDescription>Replacing the file takes effect straight away and re-reads the fields. The other changes on this page are saved with the button below.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">Version {template.currentVersion ?? 1}. {template.placeholders.length} fields.</p>
            <input ref={picker} type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => replaceFile(e.target.files?.[0])} />
          </CardContent>
          <CardFooter className="flex-wrap gap-2">
            {template.wordUrl ? <Button type="button" variant="outline" onClick={() => downloadFile(template.wordUrl!, `${safeFileName(template.name)}.docx`)}><Download />Download current file</Button> : null}
            <Button type="button" variant="outline" onClick={() => picker.current?.click()} disabled={replacing}>{replacing ? <Loader2 className="animate-spin" /> : <Upload />}Replace file</Button>
          </CardFooter>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>How is it filled?</CardTitle>
            <CardDescription>Changing this checks your Word file again. People who already bought the template keep the version they paid for.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <EngineChoice value={engine} onChange={switchEngine} disabled={checking || saving} />
            {checking ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden />Checking your file…</p> : null}
            {tagProblems.length ? (
              <Alert variant="destructive">
                <AlertTitle>Your Word file’s tags need fixing for this option</AlertTitle>
                <AlertDescription><ul className="list-disc pl-5">{tagProblems.map((p) => <li key={p}>{p}</li>)}</ul></AlertDescription>
              </Alert>
            ) : null}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Fields</CardTitle>
            <CardDescription>What people fill in. Saved with the button below.</CardDescription>
          </CardHeader>
          <CardContent>
            {fields.length ? <FieldEditor fields={fields} onChange={setFields} /> : <p className="text-sm text-muted-foreground">No fields found.</p>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Version history</CardTitle>
            <CardDescription>A new version is made when you replace the file or change how it is filled or its fields.</CardDescription>
          </CardHeader>
          <CardContent>
            <ol className="divide-y rounded-lg border text-sm" aria-label="Versions">
              {(template.versions ?? [{ n: template.currentVersion ?? 1, engine: savedEngine, createdAt: null }]).map((v) => (
                <li key={v.n} className="flex flex-wrap justify-between gap-2 px-4 py-2.5">
                  <span className="font-medium">Version {v.n}{v.n === (template.currentVersion ?? 1) ? ' (current)' : ''}</span>
                  <span className="text-muted-foreground">{v.engine === 'docxtemplater' ? 'Advanced' : 'Standard'} · {v.createdAt ? new Date(v.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'before version history'}</span>
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" size="lg" disabled={saving || Boolean(problem)}>{saving ? <Loader2 className="animate-spin" /> : null}Save changes</Button>
          <Button asChild type="button" variant="ghost" size="lg"><Link href="/my-templates">Cancel</Link></Button>
          {problem ? <p className="text-sm text-muted-foreground">{problem}</p> : null}
        </div>
      </form>
    </div>
  );
}
