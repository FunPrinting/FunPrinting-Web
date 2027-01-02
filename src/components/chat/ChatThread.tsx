'use client';

import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Bot, Loader2, Megaphone, Send } from 'lucide-react';
import { scrollListToEnd } from '@/lib/chat/scroll';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useChatMessages, type ChatMsg } from '@/components/chat/useChatMessages';

export type { ChatMsg };
interface ChatThreadProps {
  conversationId: string;
  role: 'customer' | 'partner';
  emptyHint?: string;
  className?: string;
  onMessageSent?: () => void;
}

export function ChatThread({
  conversationId,
  role,
  emptyHint = 'No messages yet. Send a message below.',
  className,
  onMessageSent,
}: ChatThreadProps) {
  const { messages, loading, hasOlder, loadingOlder, loadOlder, addLocal, refresh } = useChatMessages({ conversationId, role });
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const scrolledOnce = useRef(false);
  const lastId = messages[messages.length - 1]?._id;
  useEffect(() => {
    if (!lastId) return;
    scrollListToEnd(listRef.current, scrolledOnce.current);
    scrolledOnce.current = true;
  }, [lastId]);
  const send = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const res = await fetch(
        `/api/chat/conversations/${encodeURIComponent(conversationId)}/messages?role=${role}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ body }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Could not send message');
      }
      setDraft('');
      if (data.message) {
        // Shown at once; the polling cursor stays put so replies that arrived meanwhile are still fetched
        addLocal([data.message, ...(data.aiMessage ? [data.aiMessage] : [])] as ChatMsg[]);
      }
      void refresh();
      onMessageSent?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to send');
    } finally {
      setSending(false);
    }
  };

  if (loading) {
    return (
      <div className={cn('flex h-72 items-center justify-center', className)}>
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className={cn('flex flex-col', className)}>
      <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto overscroll-contain px-1 py-3 max-h-96 min-h-52">
        {hasOlder ? (
          <div className="flex justify-center">
            <Button type="button" variant="ghost" size="sm" onClick={() => void loadOlder()} disabled={loadingOlder}>
              {loadingOlder ? <Loader2 className="size-3.5 animate-spin" /> : null}
              Load older messages
            </Button>
          </div>
        ) : null}
        {messages.length === 0 ? (
          <p className="py-10 text-center text-xs text-muted-foreground">{emptyHint}</p>
        ) : (
          messages.map((m) => {
            if (m.senderType === 'system') {
              return (
                <div
                  key={m._id}
                  className="mx-auto max-w-[90%] rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-foreground"
                >
                  <div className="mb-0.5 flex items-center gap-1.5 font-semibold text-primary">
                    <Megaphone className="size-3.5" aria-hidden />
                    <span>{m.senderName}</span>
                    <span className="ml-auto font-normal text-[10px] text-muted-foreground">
                      {new Date(m.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap">{m.body}</p>
                </div>
              );
            }

            const isOwn =
              (role === 'customer' && m.senderType === 'customer') ||
              (role === 'partner' && (m.senderType === 'partner' || m.senderType === 'ai_bot'));

            return (
              <div key={m._id} className={cn('flex flex-col', isOwn ? 'items-end' : 'items-start')}>
                <div className="mb-0.5 flex items-center gap-1.5 px-1 text-[10px] text-muted-foreground">
                  {m.senderType === 'ai_bot' ? (
                    <span className="inline-flex items-center gap-1 font-medium text-primary">
                      <Bot className="size-3" aria-hidden />
                      {m.senderName} (AI)
                    </span>
                  ) : (
                    <span>{isOwn ? 'You' : m.senderName}</span>
                  )}
                  <span>·</span>
                  <span>{new Date(m.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</span>
                </div>
                <div
                  className={cn(
                    'max-w-[85%] rounded-2xl px-3.5 py-2 text-sm whitespace-pre-wrap break-words',
                    isOwn
                      ? 'rounded-br-sm bg-primary text-primary-foreground'
                      : 'rounded-bl-sm bg-muted text-foreground'
                  )}
                >
                  {m.body}
                  <OrderCardsSummary metadata={m.metadata} />
                </div>
              </div>
            );
          })
        )}

      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
        className="mt-2 flex items-end gap-2 border-t pt-3"
      >
        <Textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder="Type a message…"
          rows={2}
          maxLength={2000}
          className="min-h-[44px] max-h-28 resize-none text-sm"
        />
        <Button type="submit" size="icon" disabled={!draft.trim() || sending} className="size-10 shrink-0" aria-label="Send message">
          {sending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
        </Button>
      </form>
    </div>
  );
}


/** Read-only text for chat-order cards (staff view; the customer sees tappable cards in /chat). */
function OrderCardsSummary({ metadata }: { metadata?: Record<string, unknown> }) {
  if (metadata?.kind !== 'order_bot' || !Array.isArray(metadata.cards)) return null;
  const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  const lines = (metadata.cards as Array<Record<string, any>>).map((c) => {
    if (c.type === 'item') return `📄 ${c.fileName}: ${c.summary}`;
    if (c.type === 'quote') return `💰 Quote ${rupees(c.quote?.total ?? 0)} (${c.deliveryLabel})`;
    if (c.type === 'payment') return `💳 ${c.status === 'paid' ? 'Paid' : c.status === 'cod_placed' ? 'Cash on pickup' : c.status === 'expired' ? 'Link expired' : 'Payment pending'} ${rupees(c.total ?? 0)}`;
    if (c.type === 'order_status') return `📦 ${c.label}`;
    return null;
  }).filter(Boolean);
  if (!lines.length) return null;
  return (
    <ul className="mt-1.5 space-y-0.5 border-t border-current/15 pt-1.5 text-xs opacity-90">
      {lines.map((l, i) => (
        <li key={i}>{l}</li>
      ))}
    </ul>
  );
}
