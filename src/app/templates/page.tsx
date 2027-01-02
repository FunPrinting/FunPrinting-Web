'use client';
import Link from 'next/link';
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useSession } from 'next-auth/react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import toast from 'react-hot-toast';
import { FileText, Loader2, Plus, RefreshCw, SearchX } from 'lucide-react';
import { borderCss, DEFAULT_BORDER, type BorderPreference } from '@/lib/templateBorders';
import { TemplateCard, type TemplateSummary } from '@/components/templates/TemplateCard';
import { TemplateSearchBox } from '@/components/templates/TemplateSearchBox';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
type View = 'all' | 'favourites' | 'mine';
interface SearchResult {
  query: string;
  view: View;
  templates: TemplateSummary[];
  total: number;
  nextCursor: string | null;
  didYouMean: Array<{ id: string; name: string }>;
}
export default function TemplatesPage() {
  return (
    <Suspense fallback={<div className="mx-auto max-w-6xl px-4 py-10 sm:px-6"><Skeleton className="h-48 rounded-xl" /></div>}>
      <TemplatesBrowser />
    </Suspense>
  );
}
function TemplatesBrowser() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const query = (params.get('q') ?? '').trim();
  const { status } = useSession();
  const signedIn = status === 'authenticated';
  const [templates, setTemplates] = useState<TemplateSummary[] | null>(null);
  const [results, setResults] = useState<SearchResult | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [view, setView] = useState<View>('all');
  const [border, setBorder] = useState<BorderPreference>(DEFAULT_BORDER);
  const load = useCallback(async () => {
    setError('');
    try {
      const data = await (await fetch('/api/templates')).json();
      if (!data.success) throw new Error(data.error);
      setTemplates(data.templates);
    } catch {
      setError('We couldn’t load the templates. Check your connection and try again.');
    }
  }, []);
  const search = useCallback(async (q: string, v: View, cursor?: string) => {
    setError('');
    const url = `/api/templates/search?q=${encodeURIComponent(q)}&view=${v}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    try {
      const data = await (await fetch(url)).json();
      if (!data.success) throw new Error(data.error);
      setResults((prev) => ({
        query: q,
        view: v,
        templates: cursor && prev ? [...prev.templates, ...data.templates] : data.templates,
        total: data.total ?? data.templates.length,
        nextCursor: data.nextCursor ?? null,
        didYouMean: data.didYouMean ?? [],
      }));
    } catch {
      setError('Search isn’t working right now. Check your connection and try again.');
    }
  }, []);
  useEffect(() => {
    if (status !== 'loading' && !query) load();
  }, [status, query, load]);
  useEffect(() => {
    if (status !== 'loading' && query) search(query, view);
  }, [status, query, view, search]);
  useEffect(() => {
    if (!signedIn) return;
    fetch('/api/user/profile')
      .then((r) => r.json())
      .then((d) => d.success && d.profile?.templateBorderPreference && setBorder(d.profile.templateBorderPreference))
      .catch(() => undefined);
  }, [signedIn]);
  const goSearch = (q: string) => router.push(`${pathname}?q=${encodeURIComponent(q)}`, { scroll: false });
  const clearSearch = () => router.push(pathname, { scroll: false });
  const patch = (id: string, isFavorite: boolean) => {
    setTemplates((all) => all?.map((x) => (x.id === id ? { ...x, isFavorite } : x)) ?? null);
    setResults((r) => (r ? { ...r, templates: r.templates.map((x) => (x.id === id ? { ...x, isFavorite } : x)) } : r));
  };
  const toggleFavourite = async (t: TemplateSummary) => {
    if (!signedIn) return router.push(`/auth/signin?callbackUrl=${encodeURIComponent(query ? `/templates?q=${encodeURIComponent(query)}` : '/templates')}`);
    const was = t.isFavorite;
    patch(t.id, !was);
    try {
      const res = await fetch('/api/user/favorites', { method: was ? 'DELETE' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ templateId: t.id }) });
      if (!(await res.json()).success) throw new Error();
    } catch {
      patch(t.id, was);
      toast.error('We couldn’t update your favourites. Please try again.');
    }
  };
  const browsing = !query;
  const shown = useMemo(() => {
    if (!browsing) return results && results.query === query && results.view === view ? results.templates : null;
    if (!templates) return null;
    return templates.filter((t) => (view === 'favourites' ? t.isFavorite : view === 'mine' ? t.isMine : true));
  }, [browsing, results, query, view, templates]);
  const top = browsing && view === 'all' && shown ? shown.filter((t) => t.rank).sort((a, b) => (a.rank ?? 9) - (b.rank ?? 9)) : [];
  const rest = (shown ?? []).filter((t) => !top.includes(t));
  const favStyle = borderCss(border);
  const card = (t: TemplateSummary) => <TemplateCard key={t.id} t={t} favouriteStyle={favStyle} onToggleFavourite={toggleFavourite} />;
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold">Templates</h1>
          <p className="mt-1 text-muted-foreground">Pick a template, fill in your details, and print the finished document.</p>
        </div>
        {signedIn ? <Button asChild><Link href="/templates/create"><Plus />Create a template</Link></Button> : null}
      </div>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <TemplateSearchBox value={query} onSearch={goSearch} onClear={clearSearch} />
        {signedIn ? (
          <Tabs value={view} onValueChange={(v) => setView(v as View)}>
            <TabsList>
              <TabsTrigger value="all">All</TabsTrigger>
              <TabsTrigger value="favourites">Favourites</TabsTrigger>
              <TabsTrigger value="mine">Mine</TabsTrigger>
            </TabsList>
          </Tabs>
        ) : null}
      </div>
      {query && shown ? (
        <p className="mt-4 text-sm text-muted-foreground" aria-live="polite">
          {results?.total ? `${results.total} ${results.total === 1 ? 'template' : 'templates'} for “${query}”` : ''}
        </p>
      ) : null}
      <div className="mt-6 space-y-10">
        {error ? (
          <Card><CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <p>{error}</p>
            <Button variant="outline" onClick={() => (query ? search(query, view) : load())}><RefreshCw />Try again</Button>
          </CardContent></Card>
        ) : shown === null ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-48 rounded-xl" />)}</div>
        ) : !shown.length && query ? (
          <Card><CardContent className="flex flex-col items-center gap-3 py-14 text-center">
            <span className="grid size-12 place-items-center rounded-full bg-accent text-accent-foreground"><SearchX className="size-6" aria-hidden /></span>
            <h2 className="font-semibold">No templates match “{query}”{view === 'favourites' ? ' in your favourites' : view === 'mine' ? ' in your templates' : ''}</h2>
            {results?.didYouMean.length ? (
              <p className="max-w-md text-sm">
                Did you mean{' '}
                {results.didYouMean.map((d, i) => (
                  <span key={d.id}>
                    {i ? (i === results.didYouMean.length - 1 ? ' or ' : ', ') : ''}
                    <button type="button" className="font-medium text-primary underline-offset-4 hover:underline" onClick={() => goSearch(d.name)}>{d.name}</button>
                  </span>
                ))}
                ?
              </p>
            ) : (
              <p className="max-w-sm text-sm text-muted-foreground">Check the spelling or try fewer words.</p>
            )}
            <p className="text-sm text-muted-foreground">Can’t find what you need?</p>
            <Button asChild variant="outline"><Link href="/templates/create"><Plus />Create a template</Link></Button>
          </CardContent></Card>
        ) : !shown.length ? (
          <Card><CardContent className="flex flex-col items-center gap-3 py-14 text-center">
            <span className="grid size-12 place-items-center rounded-full bg-accent text-accent-foreground"><FileText className="size-6" aria-hidden /></span>
            <h2 className="font-semibold">{view === 'favourites' ? 'No favourites yet' : view === 'mine' ? 'You haven’t made a template yet' : 'No templates yet'}</h2>
            <p className="max-w-sm text-sm text-muted-foreground">
              {view === 'favourites' ? 'Tap the heart on a template to keep it here.' : 'Upload a Word file with {{placeholders}} and others can fill it in.'}
            </p>
            {view !== 'favourites' ? <Button asChild><Link href="/templates/create">Create a template</Link></Button> : null}
          </CardContent></Card>
        ) : (
          <>
            {top.length ? (
              <section aria-labelledby="top">
                <h2 id="top" className="mb-3 text-lg font-semibold">Most used</h2>
                <div className="grid gap-4 md:grid-cols-3">{top.map(card)}</div>
              </section>
            ) : null}
            {rest.length ? (
              <section aria-label={query ? 'Search results' : 'Templates'}>
                {top.length ? <h2 className="mb-3 text-lg font-semibold">All templates</h2> : null}
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{rest.map(card)}</div>
              </section>
            ) : null}
            {query && results?.nextCursor ? (
              <div className="flex justify-center">
                <Button
                  variant="outline"
                  disabled={loadingMore}
                  onClick={async () => {
                    setLoadingMore(true);
                    await search(query, view, results.nextCursor ?? undefined);
                    setLoadingMore(false);
                  }}
                >
                  {loadingMore ? <Loader2 className="animate-spin" /> : null}Show more
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
