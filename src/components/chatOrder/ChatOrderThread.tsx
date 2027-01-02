'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { ArrowLeft, Bot, Camera, Check, CheckCheck, FileText, Loader2, Paperclip, SendHorizontal, Store, UserRound } from 'lucide-react';
import { scrollListToEnd } from '@/lib/chat/scroll';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useChatMessages, type ChatMsg } from '@/components/chat/useChatMessages';
import { PhotoSheetBuilder, type PhotoSheetReady } from '@/components/photo/PhotoSheetBuilder';
import { ShopPicker, type ShopChoice } from '@/components/order/ShopPicker';
import { uploadFile } from '@/lib/order/client';
import { ACCEPTED_FILES } from '@/lib/order/files';
import { BotCards, buttonEnabled, Chip, type CardActions } from '@/components/chatOrder/cards';
import { HomeDeliveryForm } from '@/components/chatOrder/HomeDeliveryForm';
import type { BotButton, BotCard, ChatOrderEvent, DeliveryAddress, DraftView } from '@/lib/chatOrder/types';

interface ConversationInfo {
  conversationId: string;
  partnerId: string;
  partnerName: string;
  unreadPartner?: number;
  aiPausedUntil?: string;
}

interface Upload {
  id: string;
  name: string;
  progress: number;
}

type PhotoProduct = 'passport_photo' | 'id_card_copy' | 'mini_prints';

const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
const day = (iso: string) => {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
};

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('') || 'FP';
}

/**
 * The customer's order chat with a shop, laid out like a messenger: header, bubbles,
 * cards with tappable options, composer with attach / camera / text. Every action goes
 * to /api/chat/order/[id]/events; the thread polls /api/chat/conversations/[id]/messages.
 */
export function ChatOrderThread({ conversationId }: { conversationId: string }) {
  const router = useRouter();
  const [conv, setConv] = useState<ConversationInfo | null>(null);
  const [draft, setDraft] = useState<DraftView | null>(null);
  const draftVersion = useRef<string>('');
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [dragging, setDragging] = useState(false);
  const [shopOpen, setShopOpen] = useState(false);
  const [photoProduct, setPhotoProduct] = useState<PhotoProduct | null>(null);
  const [homeOpen, setHomeOpen] = useState(false);
  const [waitingRef, setWaitingRef] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const cameraInput = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const scrolledOnce = useRef(false);

  const applyDraft = useCallback((d: DraftView | null | undefined) => {
    if (!d) return;
    draftVersion.current = String(d.version);
    setDraft(d);
  }, []);

  const onPayload = useCallback(
    (data: Record<string, unknown>) => {
      if (data.conversation) setConv(data.conversation as ConversationInfo);
      applyDraft(data.draft as DraftView | undefined);
    },
    [applyDraft]
  );
  const extraQuery = useCallback((): Record<string, string> => (draftVersion.current ? { draftVersion: draftVersion.current } : {}), []);
  const { messages, loading, hasOlder, loadingOlder, loadOlder, addLocal, refresh } = useChatMessages({ conversationId, role: 'customer', onPayload, extraQuery });

  const lastId = messages[messages.length - 1]?._id;
  useEffect(() => {
    if (!lastId && !uploads.length) return;
    scrollListToEnd(listRef.current, scrolledOnce.current);
    scrolledOnce.current = true;
  }, [lastId, uploads.length]);

  const post = useCallback(
    async (body: Record<string, unknown>): Promise<boolean> => {
      setBusy(true);
      try {
        const res = await fetch(`/api/chat/order/${encodeURIComponent(conversationId)}/events`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) throw new Error(data.error || 'Could not send. Please try again.');
        if (Array.isArray(data.messages)) addLocal(data.messages as ChatMsg[]);
        applyDraft(data.draft);
        void refresh();
        return true;
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Could not send');
        return false;
      } finally {
        setBusy(false);
      }
    },
    [conversationId, addLocal, applyDraft, refresh]
  );

  const send = useCallback((event: ChatOrderEvent, label?: string) => void post({ kind: 'event', event, ...(label ? { label } : {}) }), [post]);

  // --- files -------------------------------------------------------------------
  const uploadFiles = useCallback(
    async (files: File[]) => {
      for (const file of files.slice(0, 10)) {
        const id = `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`;
        setUploads((u) => [...u, { id, name: file.name, progress: 0 }]);
        try {
          const result = await uploadFile(file, (p) => setUploads((u) => u.map((x) => (x.id === id ? { ...x, progress: p } : x))));
          await post({ kind: 'file', receipt: result.receipt });
        } catch (error) {
          toast.error(error instanceof Error ? error.message : `Could not upload “${file.name}”`);
        } finally {
          setUploads((u) => u.filter((x) => x.id !== id));
        }
      }
    },
    [post]
  );

  const onPhotoReady = async (sheet: PhotoSheetReady) => {
    const ok = await post({ kind: 'photo', receipt: sheet.receipt, product: sheet.product, perSheet: sheet.perSheet, ...(sheet.preview.length < 200_000 ? { preview: sheet.preview } : {}) });
    if (ok) setPhotoProduct(null);
  };

  // --- payment -----------------------------------------------------------------
  const openPayment = (url: string, referenceId: string) => {
    const popup = window.open(url, 'fp_payment', 'popup=yes,width=480,height=760');
    if (!popup) {
      // Popup blocked: pay in this tab; the status page brings the customer back here
      window.location.href = url;
      return;
    }
    setWaitingRef(referenceId);
  };

  const payingRef = draft?.state === 'awaiting_payment' && draft.payment?.method === 'online' ? draft.payment.referenceId : undefined;
  useEffect(() => {
    if (!payingRef) {
      setWaitingRef(null);
      return;
    }
    // /api/payments/[ref] also asks Razorpay when the webhook is late; the next messages
    // poll then posts "Paid ✓" from the Payment record
    const check = async () => {
      if (document.visibilityState !== 'visible') return;
      const res = await fetch(`/api/payments/${encodeURIComponent(payingRef)}`, { cache: 'no-store' }).catch(() => null);
      const data = await res?.json().catch(() => null);
      if (data?.payment?.status && data.payment.status !== 'created') void refresh();
    };
    const t = setInterval(check, waitingRef ? 4000 : 10_000);
    const onMessage = (e: MessageEvent) => {
      if (e.origin === window.location.origin && e.data?.type === 'fp:payment') void refresh();
    };
    window.addEventListener('message', onMessage);
    return () => {
      clearInterval(t);
      window.removeEventListener('message', onMessage);
    };
  }, [payingRef, waitingRef, refresh]);

  // --- buttons -------------------------------------------------------------------
  const onButton = (b: BotButton) => {
    const a = b.action;
    if (a) {
      if (a.type === 'upload_file') fileInput.current?.click();
      else if (a.type === 'take_photo') cameraInput.current?.click();
      else if (a.type === 'photo_sheet') setPhotoProduct(a.product ?? 'passport_photo');
      else if (a.type === 'choose_shop') setShopOpen(true);
      else if (a.type === 'home_delivery_form') setHomeOpen(true);
      else if (a.type === 'open_payment') openPayment(a.url, a.referenceId);
      else if (a.type === 'open_link') router.push(a.url);
      return;
    }
    if (b.event) send(b.event, b.label);
  };
  const actions: CardActions = { send, onButton, busy };

  const chooseShop = async (choice: ShopChoice) => {
    setShopOpen(false);
    if (conv && choice.id === conv.partnerId) {
      const ok = await post({ kind: 'shop', ...(choice.shopId ? { shopId: choice.shopId } : {}) });
      if (ok && choice.deliveryPoint) send({ type: 'delivery_set', delivery: { type: 'pickup', pickupPoint: choice.deliveryPoint } }, choice.deliveryPoint);
      return;
    }
    const res = await fetch('/api/chat/order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ partnerId: choice.id, ...(choice.shopId ? { shopId: choice.shopId } : {}), fromConversationId: conversationId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.conversationId) return void toast.error(data.error || 'Could not open that shop');
    router.push(`/chat/${encodeURIComponent(data.conversationId)}`);
  };

  const submitText = () => {
    const body = text.trim();
    if (!body || busy) return;
    void post({ kind: 'text', text: body }).then((ok) => ok && setText(''));
  };

  const latestBotId = useMemo(() => [...messages].reverse().find((m) => m.senderType === 'ai_bot' && m.metadata?.kind === 'order_bot')?._id, [messages]);
  const paused = Boolean(conv?.aiPausedUntil && new Date(conv.aiPausedUntil).getTime() > Date.now());
  const shopName = draft?.shopName || conv?.partnerName || 'Print shop';

  return (
    <div
      className="relative flex h-[100dvh] flex-col bg-muted/40"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const files = Array.from(e.dataTransfer.files ?? []);
        if (files.length) void uploadFiles(files);
      }}
    >
      {/* Header */}
      <header className="sticky top-0 z-10 flex items-center gap-3 border-b bg-background/95 px-2 py-2 backdrop-blur sm:px-4">
        <Button asChild variant="ghost" size="icon" className="shrink-0" aria-label="Back to chats">
          <Link href="/chat">
            <ArrowLeft className="size-5" />
          </Link>
        </Button>
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary/10 text-sm font-semibold text-primary" aria-hidden>
          {initials(shopName)}
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-semibold leading-tight">{shopName}</h1>
          <p className="truncate text-xs text-muted-foreground" aria-live="polite">
            {paused ? 'Shop staff are replying' : busy ? 'typing…' : draft?.orderId ? `Order #${draft.orderId}` : 'Order assistant · replies instantly'}
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => setShopOpen(true)} className="shrink-0">
          <Store className="size-4" />
          <span className="hidden sm:inline">Change shop</span>
        </Button>
      </header>

      {/* Messages */}
      <div ref={listRef} className="mx-auto w-full max-w-3xl flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-6" role="log" aria-label="Messages" aria-busy={loading}>
        {hasOlder ? (
          <div className="mb-3 flex justify-center">
            <Button variant="secondary" size="sm" className="rounded-full" onClick={() => void loadOlder()} disabled={loadingOlder}>
              {loadingOlder ? <Loader2 className="size-3.5 animate-spin" /> : null}
              Load older messages
            </Button>
          </div>
        ) : null}
        {loading ? (
          <div className="grid h-full place-items-center">
            <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="Loading messages" />
          </div>
        ) : null}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const showDay = !prev || day(prev.createdAt) !== day(m.createdAt);
          return (
            <div key={m._id}>
              {showDay ? (
                <div className="my-3 flex justify-center">
                  <span className="rounded-full bg-background px-3 py-1 text-[11px] font-medium text-muted-foreground shadow-sm">{day(m.createdAt)}</span>
                </div>
              ) : null}
              <MessageBubble m={m} draft={draft} actions={actions} latest={m._id === latestBotId} readByShop={(conv?.unreadPartner ?? 1) === 0} waitingRef={waitingRef} />
            </div>
          );
        })}
        {uploads.map((u) => (
          <div key={u.id} className="mb-2 flex justify-end">
            <div className="w-64 max-w-[85%] rounded-2xl rounded-br-sm bg-primary px-3 py-2 text-primary-foreground shadow-sm">
              <p className="flex items-center gap-2 truncate text-sm">
                <FileText className="size-4 shrink-0" aria-hidden />
                {u.name}
              </p>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-primary-foreground/30" role="progressbar" aria-valuenow={Math.round(u.progress * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={`Uploading ${u.name}`}>
                <div className="h-full bg-primary-foreground transition-all" style={{ width: `${Math.round(u.progress * 100)}%` }} />
              </div>
            </div>
          </div>
        ))}

      </div>

      {dragging ? (
        <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center bg-primary/10 backdrop-blur-[1px]">
          <p className="rounded-xl border-2 border-dashed border-primary bg-background px-6 py-4 text-sm font-semibold text-primary">Drop files to send them</p>
        </div>
      ) : null}

      {/* Composer */}
      <form
        className="border-t bg-background px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2 sm:px-4"
        onSubmit={(e) => {
          e.preventDefault();
          submitText();
        }}
      >
        <div className="mx-auto flex w-full max-w-3xl items-end gap-1.5">
          <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0 rounded-full" aria-label="Attach a file" onClick={() => fileInput.current?.click()} disabled={busy && uploads.length > 0}>
            <Paperclip className="size-5" />
          </Button>
          <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0 rounded-full" aria-label="Take a photo" onClick={() => cameraInput.current?.click()}>
            <Camera className="size-5" />
          </Button>
          <label htmlFor="chat-composer" className="sr-only">Message</label>
          <textarea
            id="chat-composer"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submitText();
              }
            }}
            rows={1}
            maxLength={2000}
            placeholder={draft?.items.length ? 'e.g. 2 copies colour, spiral' : 'Message or attach a file'}
            className="max-h-32 min-h-11 flex-1 resize-none rounded-3xl border bg-muted/40 px-4 py-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <Button type="submit" size="icon" className="size-11 shrink-0 rounded-full" disabled={!text.trim() || busy} aria-label="Send message">
            {busy ? <Loader2 className="size-5 animate-spin" /> : <SendHorizontal className="size-5" />}
          </Button>
        </div>
        <input
          ref={fileInput}
          type="file"
          accept={ACCEPTED_FILES}
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (files.length) void uploadFiles(files);
          }}
        />
        <input
          ref={cameraInput}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (files.length) void uploadFiles(files);
          }}
        />
      </form>

      {/* Sheets */}
      <Sheet open={shopOpen} onOpenChange={setShopOpen}>
        <SheetContent side="bottom" className="max-h-[90dvh] overflow-y-auto sm:mx-auto sm:max-w-3xl">
          <SheetHeader>
            <SheetTitle>Choose a print shop</SheetTitle>
            <SheetDescription>Pick where your order is printed and collected.</SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-6">{shopOpen ? <ShopPicker files={[]} autoSelect={false} onChange={(choice) => void chooseShop(choice)} /> : null}</div>
        </SheetContent>
      </Sheet>
      <Sheet open={Boolean(photoProduct)} onOpenChange={(open) => !open && setPhotoProduct(null)}>
        <SheetContent side="bottom" className="max-h-[92dvh] overflow-y-auto sm:mx-auto sm:max-w-2xl">
          <SheetHeader>
            <SheetTitle>Photo prints</SheetTitle>
            <SheetDescription>Crop your photo; we lay it out on A4 at the exact size.</SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-6">
            {photoProduct ? (
              <PhotoSheetBuilder
                onReady={(s) => void onPhotoReady(s)}
                onCancel={() => setPhotoProduct(null)}
                products={(draft?.photoProducts as PhotoProduct[] | undefined)?.length ? (draft!.photoProducts as PhotoProduct[]) : undefined}
                initialProduct={photoProduct}
                submitLabel="Send to chat"
              />
            ) : null}
          </div>
        </SheetContent>
      </Sheet>
      <Sheet open={homeOpen} onOpenChange={setHomeOpen}>
        <SheetContent side="bottom" className="max-h-[90dvh] overflow-y-auto sm:mx-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>Delivery address</SheetTitle>
            <SheetDescription>We’ll check which delivery options reach you.</SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-6">
            <HomeDeliveryForm
              initial={draft?.delivery.address}
              busy={busy}
              onSubmit={async (address: DeliveryAddress) => {
                if (await post({ kind: 'home_delivery', address })) setHomeOpen(false);
              }}
            />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function MessageBubble({ m, draft, actions, latest, readByShop, waitingRef }: { m: ChatMsg; draft: DraftView | null; actions: CardActions; latest: boolean; readByShop: boolean; waitingRef: string | null }) {
  const meta = (m.metadata ?? {}) as { kind?: string; draftId?: string; cards?: BotCard[]; buttons?: BotButton[]; preview?: string; pages?: number; fileName?: string };
  if (m.senderType === 'system') {
    return (
      <div className="my-2 flex justify-center">
        <p className="max-w-[90%] rounded-lg bg-accent px-3 py-1.5 text-center text-xs text-accent-foreground shadow-sm">
          {m.body} <span className="ml-1 text-[10px] text-muted-foreground">{time(m.createdAt)}</span>
        </p>
      </div>
    );
  }
  const own = m.senderType === 'customer';
  const isBot = m.senderType === 'ai_bot';
  const cards = meta.cards ?? [];
  const buttons = meta.buttons ?? [];
  const wide = cards.length > 0;
  return (
    <div className={cn('mb-2 flex', own ? 'justify-end' : 'justify-start')}>
      <div
        className={cn(
          'relative max-w-[85%] rounded-2xl px-3 py-2 shadow-sm sm:max-w-[75%]',
          wide && 'w-[85%] sm:w-[28rem]',
          own ? 'rounded-br-sm bg-primary text-primary-foreground' : 'rounded-bl-sm bg-background text-foreground'
        )}
      >
        {!own ? (
          <p className={cn('mb-0.5 flex items-center gap-1 text-xs font-semibold', isBot ? 'text-primary' : 'text-warning')}>
            {isBot ? <Bot className="size-3.5" aria-hidden /> : <UserRound className="size-3.5" aria-hidden />}
            {isBot ? 'Assistant' : `${m.senderName} (shop)`}
          </p>
        ) : null}
        {meta.kind === 'order_photo' && meta.preview ? (
          // eslint-disable-next-line @next/next/no-img-element -- data URL preview from the photo sheet API
          <img src={meta.preview} alt="Photo sheet preview" className="mb-1.5 max-h-56 w-full rounded-lg bg-white object-contain" />
        ) : null}
        {meta.kind === 'order_file' ? (
          <p className="flex items-center gap-2 text-sm">
            <FileText className="size-5 shrink-0" aria-hidden />
            <span className="min-w-0">
              <span className="block truncate font-medium">{meta.fileName ?? m.body}</span>
              {meta.pages ? <span className="text-xs opacity-80">{meta.pages} {meta.pages === 1 ? 'page' : 'pages'}</span> : null}
            </span>
          </p>
        ) : (
          <p className="whitespace-pre-wrap break-words text-sm">{m.body}</p>
        )}
        {cards.length ? <BotCards cards={cards} draft={draft} draftId={meta.draftId} actions={actions} waitingRef={waitingRef} /> : null}
        {buttons.length ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {buttons.map((b) => (
              <Chip key={b.id} label={b.label} selected={b.selected ? true : undefined} tone={b.style === 'primary' ? 'primary' : b.style === 'danger' ? 'danger' : 'default'} disabled={actions.busy || !buttonEnabled(b, draft, latest, meta.draftId)} onClick={() => actions.onButton(b)} />
            ))}
          </div>
        ) : null}
        <p className={cn('mt-0.5 flex items-center justify-end gap-1 text-[10px]', own ? 'text-primary-foreground/75' : 'text-muted-foreground')}>
          {time(m.createdAt)}
          {own ? readByShop ? <CheckCheck className="size-3.5" aria-label="Read by the shop" /> : <Check className="size-3.5" aria-label="Sent" /> : null}
        </p>
      </div>
    </div>
  );
}
