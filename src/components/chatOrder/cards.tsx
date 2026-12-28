'use client';
import { CheckCircle2, Clock, FileText, Images, Loader2, Minus, Plus, Printer, Store, Trash2, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import type { BotButton, BotCard, ChatOrderEvent, DraftView, ItemCard } from '@/lib/chatOrder/types';

export const rupees = (paise: number) => {
  const r = paise / 100;
  return `₹${Number.isInteger(r) ? r : r.toFixed(2)}`;
};

export interface CardActions {
  send: (event: ChatOrderEvent, label?: string) => void;
  onButton: (button: BotButton) => void;
  busy: boolean;
}

/** One chip / quick reply. aria-pressed for selected chips. */
export function Chip({ label, selected, disabled, onClick, tone = 'default' }: { label: string; selected?: boolean; disabled?: boolean; onClick: () => void; tone?: 'default' | 'primary' | 'danger' }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={selected === undefined ? undefined : selected}
      className={cn(
        'inline-flex min-h-9 items-center justify-center gap-1 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
        selected
          ? 'border-primary bg-primary text-primary-foreground'
          : tone === 'primary'
            ? 'border-primary bg-primary text-primary-foreground hover:bg-primary/90'
            : tone === 'danger'
              ? 'border-destructive/40 bg-background text-destructive hover:bg-destructive/5'
              : 'border-border bg-background text-foreground hover:border-primary/50 hover:bg-accent'
      )}
    >
      {label}
    </button>
  );
}

/** Live options card for one file: chips change the draft directly. */
export function ItemCardView({ card, editable, actions }: { card: ItemCard; editable: boolean; actions: CardActions }) {
  const Icon = card.kind === 'photo' ? Images : FileText;
  return (
    <div className="w-full min-w-0 rounded-xl border bg-background p-3 text-foreground">
      <div className="flex items-start gap-2.5">
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-accent text-accent-foreground">
          <Icon className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold" title={card.fileName}>{card.fileName}</p>
          <p className="text-xs text-muted-foreground">
            {card.kind === 'photo' ? 'Photo sheet' : `${card.pages} ${card.pages === 1 ? 'page' : 'pages'}`} · {card.summary}
          </p>
        </div>
        {editable ? (
          <button
            type="button"
            className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={`Remove ${card.fileName}`}
            onClick={() => actions.send({ type: 'remove_item', itemId: card.itemId }, `Remove ${card.fileName}`)}
            disabled={actions.busy}
          >
            <Trash2 className="size-4" aria-hidden />
          </button>
        ) : null}
      </div>
      {card.groups.map((g) => (
        <div key={g.key} className="mt-3" role="group" aria-label={g.label}>
          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{g.label}</p>
          <div className="flex flex-wrap gap-1.5">
            {g.chips.map((c) => (
              <Chip
                key={c.label}
                label={c.label}
                selected={c.selected}
                disabled={!editable || actions.busy}
                onClick={() => {
                  if (!c.selected || g.key === 'extras') actions.send({ type: 'option_set', itemId: card.itemId, changes: c.changes });
                }}
              />
            ))}
          </div>
        </div>
      ))}
      <div className="mt-3 flex items-center justify-between gap-3" role="group" aria-label={card.copies.label}>
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{card.copies.label}</p>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="size-9 rounded-full"
            aria-label={`Fewer ${card.copies.label.toLowerCase()}`}
            disabled={!editable || actions.busy || card.copies.value <= card.copies.min}
            onClick={() => actions.send({ type: 'option_set', itemId: card.itemId, changes: { copiesDelta: -1 } })}
          >
            <Minus className="size-4" aria-hidden />
          </Button>
          <span className="w-10 text-center text-base font-semibold tabular-nums" aria-live="polite">{card.copies.value}</span>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="size-9 rounded-full"
            aria-label={`More ${card.copies.label.toLowerCase()}`}
            disabled={!editable || actions.busy || card.copies.value >= card.copies.max}
            onClick={() => actions.send({ type: 'option_set', itemId: card.itemId, changes: { copiesDelta: 1 } })}
          >
            <Plus className="size-4" aria-hidden />
          </Button>
        </div>
      </div>
    </div>
  );
}

function QuoteCardView({ card, draft }: { card: Extract<BotCard, { type: 'quote' }>; draft: DraftView | null }) {
  const q = card.quote;
  const current = draft?.quote?.version === q.version && draft.state === 'quoted';
  return (
    <div className={cn('w-full min-w-0 rounded-xl border bg-background p-3 text-sm text-foreground', !current && 'opacity-70')}>
      <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        <Printer className="size-3.5" aria-hidden />
        Price
        {!current ? <span className="ml-auto normal-case tracking-normal">(older price)</span> : null}
      </p>
      <ul className="space-y-1.5">
        {q.files.map((f) => (
          <li key={f.itemId}>
            <div className="flex justify-between gap-3 font-medium">
              <span className="truncate">{f.name}</span>
              <span className="tabular-nums">{rupees(f.amount)}</span>
            </div>
            {f.lines.length > 1 ? (
              <ul className="mt-0.5 space-y-0.5 pl-3 text-xs text-muted-foreground">
                {f.lines.map((l) => (
                  <li key={l.label} className="flex justify-between gap-3">
                    <span>{l.label}</span>
                    <span className="tabular-nums">{rupees(l.amount)}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
        {q.delivery ? (
          <li className="flex justify-between gap-3">
            <span>Delivery</span>
            <span className="tabular-nums">{rupees(q.delivery)}</span>
          </li>
        ) : null}
      </ul>
      <div className="mt-2 space-y-1 border-t pt-2 text-xs text-muted-foreground">
        <div className="flex justify-between">
          <span>Subtotal</span>
          <span className="tabular-nums">{rupees(q.subtotal)}</span>
        </div>
        <div className="flex justify-between">
          <span>Online payment fee (3%)</span>
          <span className="tabular-nums">{rupees(q.fee)}</span>
        </div>
      </div>
      <div className="mt-1.5 flex justify-between text-base font-semibold">
        <span>Total online</span>
        <span className="tabular-nums">{rupees(q.total)}</span>
      </div>
      {q.cod.eligible ? (
        <p className="mt-1 text-xs text-muted-foreground">
          Or {rupees(q.cod.total)} in cash at pickup{q.cod.cashFee ? ` (incl. ${rupees(q.cod.cashFee)} cash fee)` : ''}.
        </p>
      ) : null}
      <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Store className="size-3.5" aria-hidden />
        {card.deliveryLabel}
      </p>
    </div>
  );
}

function PaymentCardView({ card, waiting }: { card: Extract<BotCard, { type: 'payment' }>; waiting: boolean }) {
  const icon =
    card.status === 'paid' ? <CheckCircle2 className="size-5 text-success" aria-hidden /> : card.status === 'expired' ? <XCircle className="size-5 text-muted-foreground" aria-hidden /> : card.status === 'cod_placed' ? <Store className="size-5 text-primary" aria-hidden /> : waiting ? <Loader2 className="size-5 animate-spin text-primary" aria-hidden /> : <Clock className="size-5 text-warning" aria-hidden />;
  const title =
    card.status === 'paid' ? 'Paid ✓' : card.status === 'expired' ? 'Payment link expired' : card.status === 'cod_placed' ? 'Cash on pickup' : waiting ? 'Waiting for payment…' : 'Payment pending';
  return (
    <div className="flex w-full min-w-0 items-center gap-3 rounded-xl border bg-background p-3 text-foreground" role="status">
      {icon}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{title}</p>
        <p className="truncate text-xs text-muted-foreground">
          {rupees(card.total)}
          {card.orderId ? ` · Order #${card.orderId}` : ''}
        </p>
      </div>
    </div>
  );
}

function StatusCardView({ card }: { card: Extract<BotCard, { type: 'order_status' }> }) {
  return (
    <div className="flex w-full min-w-0 items-center gap-2 rounded-xl border bg-background px-3 py-2 text-foreground">
      <span className="rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-accent-foreground">{card.label}</span>
      <span className="truncate text-xs text-muted-foreground">Order #{card.orderId}</span>
    </div>
  );
}

export function BotCards({ cards, draft: currentDraft, draftId, actions, waitingRef }: { cards: BotCard[]; draft: DraftView | null; draftId?: string; actions: CardActions; waitingRef?: string | null }) {
  // Cards of an earlier order in this chat are shown as they were, never live or tappable
  const draft = currentDraft && (!draftId || draftId === currentDraft.id) ? currentDraft : null;
  const earlier = Boolean(currentDraft && draftId && draftId !== currentDraft.id);
  const editable = Boolean(draft && (draft.state === 'collecting' || draft.state === 'quoted'));
  return (
    <div className="mt-2 flex flex-col gap-2">
      {cards.map((card, i) => {
        if (card.type === 'item') {
          // The live card from the draft (options change in place, like a form)
          const live = draft?.items.find((it) => it.id === card.itemId)?.card;
          if (!live && draft) return <p key={i} className="text-xs italic text-muted-foreground">{card.fileName} (removed)</p>;
          if (earlier) return <ItemCardView key={i} card={card} editable={false} actions={actions} />;
          return <ItemCardView key={i} card={live ?? card} editable={editable && Boolean(live)} actions={actions} />;
        }
        if (card.type === 'products') {
          return (
            <ul key={i} className="flex flex-wrap gap-1.5" aria-label="What this shop prints">
              {card.products.map((p) => (
                <li key={p.id} className="rounded-full border bg-background px-2.5 py-1 text-xs text-foreground">
                  {p.label} <span className="text-muted-foreground">from ₹{p.fromPrice}</span>
                </li>
              ))}
            </ul>
          );
        }
        if (card.type === 'quote') return <QuoteCardView key={i} card={card} draft={draft} />;
        if (card.type === 'payment') {
          const status = card.status === 'pending' && draft?.state === 'paid' && draft.payment?.referenceId === card.referenceId ? { ...card, status: 'paid' as const } : card;
          return <PaymentCardView key={i} card={status} waiting={Boolean(waitingRef && waitingRef === card.referenceId)} />;
        }
        return <StatusCardView key={i} card={card} />;
      })}
    </div>
  );
}

/** Whether a quick-reply button can still be used given the current draft. */
export function buttonEnabled(button: BotButton, currentDraft: DraftView | null, latest: boolean, draftId?: string): boolean {
  const draft = currentDraft && (!draftId || draftId === currentDraft.id) ? currentDraft : null;
  const e = button.event;
  if (!draft && !(button.action?.type === 'open_link' || e?.type === 'new_order')) return false;
  if (button.action) {
    if (button.action.type === 'open_payment') return draft?.state === 'awaiting_payment' && draft.payment?.referenceId === button.action.referenceId;
    if (button.action.type === 'open_link') return true;
    return latest || button.action.type === 'upload_file';
  }
  if (!e) return false;
  if (e.type === 'choose_payment') return draft?.state === 'quoted' && draft.quote?.version === e.quoteVersion;
  if (e.type === 'new_order') return true;
  return latest;
}
