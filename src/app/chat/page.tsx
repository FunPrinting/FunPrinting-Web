'use client';
import Link from 'next/link';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import toast from 'react-hot-toast';
import { Bot, Loader2, MessageSquarePlus, Store } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { ShopPicker, type ShopChoice } from '@/components/order/ShopPicker';
import { Chip } from '@/components/chatOrder/cards';
import { initials } from '@/components/chatOrder/ChatOrderThread';
import { cn } from '@/lib/utils';
import type { BotMessage, DraftSummary } from '@/lib/chatOrder/types';

interface ChatItem {
  conversationId: string;
  orderId?: string;
  partnerName: string;
  lastMessageAt: string;
  lastMessagePreview: string;
  unreadCustomer: number;
  draftSummary?: DraftSummary;
}

const STATE_LABEL: Record<DraftSummary['state'], string> = {
  collecting: 'Building order',
  quoted: 'Price ready',
  awaiting_payment: 'Awaiting payment',
  paid: 'Paid',
  cancelled: 'Cancelled',
};

function when(iso: string): string {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

/**
 * /chat — the customer's order chats and "New order".
 * /chat?shop=<code> opens (or creates) the chat with that shop. /chat?new=1 starts a new
 * order: the assistant asks which shop, chosen with ShopPicker in a sheet.
 */
function ChatHome() {
  const router = useRouter();
  const search = useSearchParams();
  const shopCode = search.get('shop');
  const { isAuthenticated, isLoading } = useAuth();
  const [chats, setChats] = useState<ChatItem[] | null>(null);
  const [greeting, setGreeting] = useState<BotMessage | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const openedCode = useRef<string | null>(null);

  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      const here = `/chat${search.toString() ? `?${search.toString()}` : ''}`;
      router.replace(`/auth/signin?callbackUrl=${encodeURIComponent(here)}`);
    }
  }, [isLoading, isAuthenticated, router, search]);

  const open = useCallback(
    async (body: Record<string, unknown>) => {
      setOpening(true);
      try {
        const res = await fetch('/api/chat/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) throw new Error(data.error || 'Could not open the chat');
        if (data.conversationId) {
          router.replace(`/chat/${encodeURIComponent(data.conversationId)}`);
          return;
        }
        setGreeting(data.greeting as BotMessage);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Could not open the chat');
      } finally {
        setOpening(false);
      }
    },
    [router]
  );

  // /chat?shop=<code>: straight into that shop's chat
  useEffect(() => {
    if (!isAuthenticated || !shopCode || openedCode.current === shopCode) return;
    openedCode.current = shopCode;
    void open({ shopCode });
  }, [isAuthenticated, shopCode, open]);

  useEffect(() => {
    if (!isAuthenticated || search.get('new') !== '1') return;
    void open({});
  }, [isAuthenticated, search, open]);

  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    const load = async () => {
      const res = await fetch('/api/chat/conversations?role=customer', { cache: 'no-store' }).catch(() => null);
      const data = await res?.json().catch(() => null);
      if (!cancelled && data?.success) setChats(data.conversations as ChatItem[]);
    };
    void load();
    const t = setInterval(() => document.visibilityState === 'visible' && void load(), 10_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [isAuthenticated]);

  const chooseShop = (choice: ShopChoice) => {
    setPickerOpen(false);
    void open({ partnerId: choice.id, ...(choice.shopId ? { shopId: choice.shopId } : {}) });
  };

  if (!isAuthenticated || (shopCode && opening)) {
    return (
      <div className="grid min-h-[60vh] place-items-center">
        <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="Opening chat" />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl px-4 py-8 sm:px-6">
      <div className="mb-5 flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Chat orders</h1>
          <p className="mt-1 text-sm text-muted-foreground">Send a file, tap your options, pay, and follow your order, all in one chat.</p>
        </div>
        <Button onClick={() => void open({})} disabled={opening}>
          {opening ? <Loader2 className="size-4 animate-spin" /> : <MessageSquarePlus className="size-4" />}
          New order
        </Button>
      </div>

      {greeting ? (
        <div className="mb-6 rounded-2xl border bg-muted/40 p-4">
          <div className="max-w-[90%] rounded-2xl rounded-bl-sm bg-background px-3 py-2 shadow-sm">
            <p className="mb-0.5 flex items-center gap-1 text-xs font-semibold text-primary">
              <Bot className="size-3.5" aria-hidden />
              Assistant
            </p>
            <p className="text-sm">{greeting.text}</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(greeting.buttons ?? []).map((b) => (
                <Chip key={b.id} label={b.label} tone="primary" onClick={() => setPickerOpen(true)} />
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {chats === null ? (
        <div className="grid min-h-[30vh] place-items-center">
          <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="Loading chats" />
        </div>
      ) : chats.length === 0 ? (
        <div className="rounded-2xl border border-dashed p-10 text-center">
          <Store className="mx-auto size-10 text-muted-foreground/60" aria-hidden />
          <p className="mt-3 font-medium">No chats yet</p>
          <p className="mt-1 text-sm text-muted-foreground">Start a new order and the assistant will guide you.</p>
        </div>
      ) : (
        <ul className="divide-y overflow-hidden rounded-2xl border bg-card">
          {chats.map((c) => (
            <li key={c.conversationId}>
              <Link href={`/chat/${encodeURIComponent(c.conversationId)}`} className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none">
                <span className="grid size-11 shrink-0 place-items-center rounded-full bg-primary/10 text-sm font-semibold text-primary" aria-hidden>
                  {initials(c.partnerName)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate font-semibold">{c.partnerName}</span>
                    <span className={cn('shrink-0 text-xs', c.unreadCustomer ? 'font-semibold text-primary' : 'text-muted-foreground')}>{when(c.lastMessageAt)}</span>
                  </span>
                  <span className="mt-0.5 flex items-center justify-between gap-2">
                    <span className="truncate text-sm text-muted-foreground">{c.lastMessagePreview || 'Open chat'}</span>
                    {c.unreadCustomer ? <Badge className="h-5 min-w-5 justify-center rounded-full px-1.5 text-[10px]">{c.unreadCustomer}</Badge> : null}
                  </span>
                  {c.draftSummary && (c.draftSummary.items.length || c.draftSummary.orderId) ? (
                    <span className="mt-1 inline-block rounded-full bg-accent px-2 py-0.5 text-[11px] font-medium text-accent-foreground">
                      {STATE_LABEL[c.draftSummary.state]}
                      {c.draftSummary.orderId ? ` · #${c.draftSummary.orderId}` : ` · ${c.draftSummary.items.length} ${c.draftSummary.items.length === 1 ? 'file' : 'files'}`}
                    </span>
                  ) : null}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <Sheet open={pickerOpen} onOpenChange={setPickerOpen}>
        <SheetContent side="bottom" className="max-h-[90dvh] overflow-y-auto sm:mx-auto sm:max-w-3xl">
          <SheetHeader>
            <SheetTitle>Choose a print shop</SheetTitle>
            <SheetDescription>Pick where your order is printed and collected.</SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-6">{pickerOpen ? <ShopPicker files={[]} autoSelect={false} onChange={chooseShop} /> : null}</div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

export default function ChatPage() {
  return (
    <Suspense fallback={null}>
      <ChatHome />
    </Suspense>
  );
}
