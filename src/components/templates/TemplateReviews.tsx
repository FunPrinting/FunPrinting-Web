'use client';
import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { EllipsisVertical, Flag, Loader2, MessageSquareReply, Pencil, Star, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';

interface Review {
  id: string;
  userName: string;
  rating: number;
  text: string;
  createdAt: string;
  edited: boolean;
  reply: { text: string; at: string; edited: boolean } | null;
  isMine: boolean;
  hidden: boolean;
  reportedByMe: boolean;
}
interface Data {
  summary: { average: number; count: number; distribution: Array<{ stars: number; count: number; share: number }> };
  reviews: Review[];
  nextCursor: string | null;
  me: { signedIn: boolean; canReview: boolean; reason: string | null; message: string | null; isCreator: boolean; canReply: boolean; review: Review | null };
}
type Sort = 'recent' | 'helpful' | 'rating';

const date = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
}

export function Stars({ value, className }: { value: number; className?: string }) {
  return (
    <span className={cn('inline-flex text-amber-500', className)} role="img" aria-label={`${value} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((i) => <Star key={i} className={cn('size-4', i <= Math.round(value) ? 'fill-current' : 'text-muted-foreground/40')} aria-hidden />)}
    </span>
  );
}

function StarPicker({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <div role="radiogroup" aria-label="Your rating" className="flex gap-1">
      {[1, 2, 3, 4, 5].map((i) => (
        <button
          key={i}
          type="button"
          role="radio"
          aria-checked={value === i}
          aria-label={`${i} ${i === 1 ? 'star' : 'stars'}`}
          className="rounded p-0.5 text-amber-500 focus-visible:outline-2 focus-visible:outline-ring"
          onClick={() => onChange(i)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowUp') onChange(Math.min(5, value + 1));
            if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') onChange(Math.max(1, value - 1));
          }}
        >
          <Star className={cn('size-7', i <= value ? 'fill-current' : 'text-muted-foreground/40')} aria-hidden />
        </button>
      ))}
    </div>
  );
}

function ReviewForm({ initial, onCancel, onSubmit }: { initial?: Review | null; onCancel?: () => void; onSubmit: (rating: number, text: string) => Promise<void> }) {
  const [rating, setRating] = useState(initial?.rating ?? 0);
  const [text, setText] = useState(initial?.text ?? '');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="space-y-3 rounded-lg border p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!rating) return toast.error('Choose 1 to 5 stars.');
        setBusy(true);
        try {
          await onSubmit(rating, text);
        } finally {
          setBusy(false);
        }
      }}
    >
      <StarPicker value={rating} onChange={setRating} />
      <div className="space-y-1.5">
        <Label htmlFor="review-text">Your review <span className="font-normal text-muted-foreground">(optional)</span></Label>
        <Textarea id="review-text" rows={3} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} placeholder="What was good? What could be better?" />
        <p className="text-right text-xs text-muted-foreground">{text.length}/1000</p>
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : null}{initial ? 'Save review' : 'Post review'}</Button>
        {onCancel ? <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Button> : null}
      </div>
    </form>
  );
}

function ReplyForm({ initial, onCancel, onSubmit }: { initial?: string; onCancel: () => void; onSubmit: (text: string) => Promise<void> }) {
  const [text, setText] = useState(initial ?? '');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="mt-3 space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!text.trim()) return;
        setBusy(true);
        try {
          await onSubmit(text);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Textarea aria-label="Your reply" rows={2} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} placeholder="Thank them, or explain how to get the best result" />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy || !text.trim()}>{busy ? <Loader2 className="animate-spin" /> : null}{initial ? 'Save reply' : 'Post reply'}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Button>
      </div>
    </form>
  );
}

/** Rating summary, "Write a review", and the reviews list with creator replies (template page). */
export function TemplateReviews({ templateId }: { templateId: string }) {
  const base = `/api/templates/${encodeURIComponent(templateId)}/reviews`;
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [sort, setSort] = useState<Sort>('recent');
  const [writing, setWriting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [replying, setReplying] = useState<string | null>(null);
  const [reporting, setReporting] = useState<Review | null>(null);
  const [reason, setReason] = useState('');
  const [more, setMore] = useState(false);

  const load = useCallback(async () => {
    setError('');
    try {
      const d = await (await fetch(`${base}?sort=${sort}`)).json();
      if (!d.success) throw new Error(d.error);
      setData(d);
    } catch {
      setError('We couldn’t load the reviews.');
    }
  }, [base, sort]);
  useEffect(() => {
    load();
  }, [load]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast.success(ok);
      await load();
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Something went wrong.');
      return false;
    }
  };

  if (error) return <section id="reviews" className="mt-10"><p className="text-sm text-muted-foreground">{error} <Button variant="link" className="h-auto p-0" onClick={load}>Try again</Button></p></section>;
  if (!data) return <section id="reviews" className="mt-10"><Skeleton className="h-40 rounded-xl" /></section>;
  const { summary, me } = data;
  const mine = me.review;
  const others = data.reviews.filter((r) => !r.isMine);

  const reviewItem = (r: Review) => (
    <li key={r.id} className="py-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Stars value={r.rating} />
            <span className="text-sm font-medium">{r.userName}</span>
            <span className="text-xs text-muted-foreground">{date(r.createdAt)}{r.edited ? ' · edited' : ''}</span>
            {r.hidden ? <Badge variant="outline">Hidden while we check a report</Badge> : null}
          </div>
          {r.text ? <p className="mt-1.5 whitespace-pre-wrap break-words text-sm">{r.text}</p> : null}
        </div>
        {me.signedIn && !r.isMine ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="-mr-2 size-8 shrink-0" aria-label={`More actions for ${r.userName}’s review`}><EllipsisVertical /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={r.reportedByMe} onSelect={() => { setReason(''); setReporting(r); }}>
                <Flag />{r.reportedByMe ? 'Reported' : 'Report review'}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      {r.reply && replying !== r.id ? (
        <div className="ml-4 mt-3 rounded-lg border-l-2 border-primary bg-muted/50 px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">Creator reply</Badge>
            <span className="text-xs text-muted-foreground">{date(r.reply.at)}{r.reply.edited ? ' · edited' : ''}</span>
          </div>
          <p className="mt-1 whitespace-pre-wrap break-words text-sm">{r.reply.text}</p>
          {me.canReply ? (
            <div className="mt-1 flex gap-1">
              <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => setReplying(r.id)}><Pencil />Edit</Button>
              <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => act(() => send(`${base}/${r.id}/reply`, 'DELETE'), 'Reply deleted')}><Trash2 />Delete</Button>
            </div>
          ) : null}
        </div>
      ) : null}
      {me.canReply && !r.reply && replying !== r.id ? (
        <Button variant="ghost" size="sm" className="mt-2 h-7 px-2" onClick={() => setReplying(r.id)}><MessageSquareReply />Reply</Button>
      ) : null}
      {replying === r.id ? (
        <ReplyForm
          initial={r.reply?.text}
          onCancel={() => setReplying(null)}
          onSubmit={async (text) => {
            if (await act(() => send(`${base}/${r.id}/reply`, r.reply ? 'PUT' : 'POST', { text }), r.reply ? 'Reply saved' : 'Reply posted')) setReplying(null);
          }}
        />
      ) : null}
    </li>
  );

  return (
    <section id="reviews" aria-labelledby="reviews-title" className="mt-10">
      <Card>
        <CardHeader><CardTitle><h2 id="reviews-title">Ratings and reviews</h2></CardTitle></CardHeader>
        <CardContent className="space-y-6">
          <div className="grid gap-6 sm:grid-cols-[auto_1fr] sm:items-center">
            <div className="text-center sm:pr-6">
              <p className="text-5xl font-semibold tabular-nums">{summary.count ? summary.average.toFixed(1) : '–'}</p>
              <Stars value={summary.average} className="mt-1" />
              <p className="mt-1 text-sm text-muted-foreground">{summary.count ? `${summary.count} ${summary.count === 1 ? 'rating' : 'ratings'}` : 'No ratings yet'}</p>
            </div>
            <ul className="space-y-1.5" aria-label="Ratings by stars">
              {summary.distribution.map((d) => (
                <li key={d.stars} className="flex items-center gap-2 text-sm">
                  <span className="w-3 tabular-nums text-muted-foreground">{d.stars}</span>
                  <Star className="size-3.5 fill-current text-amber-500" aria-hidden />
                  <span className="h-2 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden><span className="block h-full rounded-full bg-amber-500" style={{ width: `${Math.round(d.share * 100)}%` }} /></span>
                  <span className="w-8 text-right tabular-nums text-muted-foreground" aria-label={`${d.count} with ${d.stars} stars`}>{d.count}</span>
                </li>
              ))}
            </ul>
          </div>

          {mine && !editing ? (
            <div className="rounded-lg border p-4">
              <p className="text-sm font-medium">Your review</p>
              <ul>{reviewItem(mine)}</ul>
              <div className="flex gap-1">
                <Button variant="outline" size="sm" onClick={() => setEditing(true)}><Pencil />Edit</Button>
                <Button variant="ghost" size="sm" onClick={() => act(() => send(base, 'DELETE'), 'Review deleted')}><Trash2 />Delete</Button>
              </div>
            </div>
          ) : mine && editing ? (
            <ReviewForm initial={mine} onCancel={() => setEditing(false)} onSubmit={async (rating, text) => { if (await act(() => send(base, 'PUT', { rating, text }), 'Review saved')) setEditing(false); }} />
          ) : me.canReview ? (
            writing ? (
              <ReviewForm onCancel={() => setWriting(false)} onSubmit={async (rating, text) => { if (await act(() => send(base, 'POST', { rating, text }), 'Thanks for your review')) setWriting(false); }} />
            ) : (
              <Button onClick={() => setWriting(true)}><Star />Write a review</Button>
            )
          ) : me.message ? (
            <p className="text-sm text-muted-foreground">{me.message}</p>
          ) : null}

          {others.length ? (
            <div>
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-medium">Reviews</h3>
                <Select value={sort} onValueChange={(v) => setSort(v as Sort)}>
                  <SelectTrigger className="w-40" aria-label="Sort reviews"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="recent">Most recent</SelectItem>
                    <SelectItem value="helpful">Most helpful</SelectItem>
                    <SelectItem value="rating">Highest rated</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <ul className="divide-y">{others.map(reviewItem)}</ul>
              {data.nextCursor ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={more}
                  onClick={async () => {
                    setMore(true);
                    try {
                      const d = await (await fetch(`${base}?sort=${sort}&cursor=${data.nextCursor}`)).json();
                      if (d.success) setData((prev) => (prev ? { ...prev, reviews: [...prev.reviews, ...d.reviews], nextCursor: d.nextCursor } : d));
                    } finally {
                      setMore(false);
                    }
                  }}
                >
                  {more ? <Loader2 className="animate-spin" /> : null}More reviews
                </Button>
              ) : null}
            </div>
          ) : !mine ? (
            <p className="text-sm text-muted-foreground">No reviews yet.</p>
          ) : null}
        </CardContent>
      </Card>

      <Dialog open={Boolean(reporting)} onOpenChange={(o) => !o && setReporting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Report this review</DialogTitle>
            <DialogDescription>Tell us what’s wrong. Reviews reported by several people are hidden until we check them.</DialogDescription>
          </DialogHeader>
          <Textarea aria-label="Reason" rows={3} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Spam, rude, not about this template…" />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setReporting(null)}>Cancel</Button>
            <Button
              variant="destructive"
              onClick={async () => {
                const r = reporting;
                if (r && (await act(() => send(`${base}/${r.id}/report`, 'POST', { reason }), 'Thanks, we’ll take a look'))) setReporting(null);
              }}
            >
              Report
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
