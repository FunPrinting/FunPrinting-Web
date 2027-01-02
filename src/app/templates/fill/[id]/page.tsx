'use client';

import Link from 'next/link';
import { use, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { ArrowLeft, CircleAlert, FileText, Loader2, Lock, Pencil } from 'lucide-react';
import { startTemplateCheckout } from '@/lib/payments/client';
import { withProcessingFee } from '@/lib/payments/money';
import { categoryLabel, priceLabel } from '@/lib/templates';
import { readPending, savePending } from '@/lib/templates/pending';
import InlineAuthModal from '@/components/InlineAuthModal';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { displayValue, emptyValues, FieldInput, missingFields, type FieldValues } from '@/components/templates/FieldInputs';
import { fieldsOf, type TemplateField } from '@/lib/templateFields';

interface Template {
  id: string;
  name: string;
  description: string;
  category: string;
  placeholders: string[];
  formSchema?: unknown[];
  /** Typed fields (older templates: derived from formSchema/placeholders). */
  fields: TemplateField[];
  isPaid: boolean;
  price: number;
  allowFreeDownload: boolean;
  /** Signed-in creator (or admin): no payment needed. */
  isOwner?: boolean;
}

export default function TemplateFillPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { status } = useSession();
  const signedIn = status === 'authenticated';
  const [template, setTemplate] = useState<Template | null>(null);
  const [problem, setProblem] = useState('');
  const [values, setValues] = useState<FieldValues>({});
  const [review, setReview] = useState(false);
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState('');
  const [authOpen, setAuthOpen] = useState(false);

  useEffect(() => {
    // Wait for the session: whether the caller made the template (free for them) depends on it
    if (status === 'loading') return;
    fetch(`/api/templates/${encodeURIComponent(id)}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) throw new Error(res.status === 403 ? 'This template is private.' : res.status === 404 ? 'We couldn’t find this template.' : data.error || 'We couldn’t load this template.');
        const t = data.template as Template;
        // Older templates only have formSchema or placeholders
        const fields = fieldsOf(t);
        setTemplate({ ...t, fields });
        // Answers saved before a Google sign-in redirect come back with the page
        const saved = readPending(id);
        // Keep what was typed when the template is reloaded after signing in
        setValues((prev) => (Object.keys(prev).length ? prev : emptyValues(fields, saved?.paymentRef ? null : saved?.formData)));
      })
      .catch((e) => setProblem(e instanceof Error ? e.message : 'We couldn’t load this template.'));
  }, [id, status]);

  const missing = useMemo(() => missingFields(template?.fields ?? [], values), [template, values]);
  const ownerFree = Boolean(template?.isOwner && template.isPaid && template.price > 0);
  const paid = Boolean(template?.isPaid && template.price > 0 && !template.isOwner);
  const totals = paid ? withProcessingFee(Math.round(template!.price * 100)) : null;

  if (problem) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16">
        <Card><CardContent className="flex flex-col items-center gap-3 py-12 text-center">
          <CircleAlert className="size-8 text-muted-foreground" aria-hidden />
          <p>{problem}</p>
          <Button asChild variant="outline"><Link href="/templates">Back to templates</Link></Button>
        </CardContent></Card>
      </div>
    );
  }
  if (!template) {
    return <div className="mx-auto max-w-3xl space-y-4 px-4 py-10"><Skeleton className="h-10 w-2/3" /><Skeleton className="h-96 rounded-xl" /></div>;
  }

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (missing.length) return setError(`Please fill in: ${missing.join(', ')}.`);
    setError('');
    if (!signedIn) return setAuthOpen(true);
    if (paid) return setReview(true);
    savePending({ templateId: template.id, formData: values });
    router.push(`/templates/fill/${encodeURIComponent(template.id)}/loading`);
  };

  const pay = async () => {
    setPaying(true);
    setError('');
    try {
      await startTemplateCheckout(template.id, values); // leaves for Razorpay; the payment page continues from there
    } catch (e) {
      setError(e instanceof Error ? e.message : 'We couldn’t start the payment. Please try again.');
      setPaying(false);
    }
  };

  const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0 })}`;

  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2 mb-4"><Link href="/templates"><ArrowLeft />Templates</Link></Button>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">{template.name}</h1>
          {template.description ? <p className="mt-2 max-w-2xl text-muted-foreground">{template.description}</p> : null}
        </div>
        <div className="flex gap-1.5"><Badge variant="secondary">{categoryLabel(template.category)}</Badge><Badge variant={paid ? 'default' : 'outline'}>{priceLabel(template)}</Badge></div>
      </div>
      {ownerFree ? <p className="mt-3 text-sm text-muted-foreground">Free for you as the creator.</p> : null}

      {review ? (
        <Card className="mt-8">
          <CardHeader>
            <CardTitle>Check your details, then pay</CardTitle>
            <CardDescription>Your document is created from exactly this after the payment goes through.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {error ? <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert> : null}
            <dl className="divide-y rounded-lg border">
              {template.fields.map((f) => (
                <div key={f.name} className="grid gap-1 px-4 py-2.5 text-sm sm:grid-cols-3">
                  <dt className="text-muted-foreground">{f.label}</dt>
                  <dd className="whitespace-pre-wrap break-words sm:col-span-2">{displayValue(f, values[f.name]) || <span className="text-muted-foreground">—</span>}</dd>
                </div>
              ))}
            </dl>
            <Separator />
            <dl className="space-y-1.5 text-sm">
              <div className="flex justify-between"><dt className="text-muted-foreground">Template</dt><dd className="tabular-nums">{rupees(totals!.subtotal)}</dd></div>
              <div className="flex justify-between"><dt className="text-muted-foreground">Processing fee (3%)</dt><dd className="tabular-nums">{rupees(totals!.fee)}</dd></div>
              <div className="flex items-baseline justify-between pt-1"><dt className="font-medium">Total</dt><dd className="text-xl font-semibold tabular-nums">{rupees(totals!.total)}</dd></div>
            </dl>
            <p className="text-xs text-muted-foreground">One payment includes up to 5 document creations, in case you need to try again. Payments are processed by Razorpay.</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setReview(false)} disabled={paying}><Pencil />Edit details</Button>
              <Button size="lg" onClick={pay} disabled={paying}>{paying ? <Loader2 className="animate-spin" /> : <Lock />}Pay {rupees(totals!.total)}</Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <form onSubmit={submit} noValidate className="mt-8">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><FileText className="size-5 text-muted-foreground" aria-hidden />Your details</CardTitle>
              <CardDescription>They are filled into the document. Fields marked * are required.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              {error ? <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert> : null}
              {template.fields.map((f, i) => (
                <FieldInput key={f.name} field={f} id={`f-${i}`} value={values[f.name]} onChange={(v) => setValues((all) => ({ ...all, [f.name]: v }))} />
              ))}
            </CardContent>
          </Card>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Button type="submit" size="lg">{!signedIn ? 'Sign in to continue' : paid ? 'Review and pay' : 'Create my document'}</Button>
            {!signedIn ? <p className="text-sm text-muted-foreground">You need an account to create documents. Your answers are kept while you sign in.</p> : null}
          </div>
        </form>
      )}

      <InlineAuthModal
        isOpen={authOpen}
        onClose={() => setAuthOpen(false)}
        onAuthSuccess={() => setAuthOpen(false)}
        initialMode="signin"
        onBeforeGoogleSignIn={() => savePending({ templateId: template.id, formData: values })}
      />
    </div>
  );
}
