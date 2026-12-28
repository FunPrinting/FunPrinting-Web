'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { advanceCursor, mergeMessages, type MessageCursor } from '@/lib/chat/cursor';

export interface ChatMsg {
  _id: string;
  conversationId: string;
  senderType: 'customer' | 'partner' | 'ai_bot' | 'system';
  senderId: string;
  senderName: string;
  body: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

interface Options {
  conversationId: string;
  role: 'customer' | 'partner';
  pollMs?: number;
  /** Called with the full GET payload (conversation, order, draft…) after each fetch. */
  onPayload?: (data: Record<string, unknown>) => void;
  /** Extra query parameters for every fetch (e.g. the draft version the client has). */
  extraQuery?: () => Record<string, string>;
}

/**
 * Messages of one conversation: the newest page first, polling for newer ones, and
 * "load older" paging. See src/lib/chat/cursor.ts for why only GET results move the
 * polling cursor.
 */
export function useChatMessages({ conversationId, role, pollMs = 3500, onPayload, extraQuery }: Options) {
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const cursorRef = useRef<MessageCursor | null>(null);
  const oldestRef = useRef<ChatMsg | null>(null);
  const payloadRef = useRef(onPayload);
  const extraRef = useRef(extraQuery);
  useEffect(() => {
    payloadRef.current = onPayload;
    extraRef.current = extraQuery;
  }, [onPayload, extraQuery]);

  const url = useCallback(
    (qs: URLSearchParams) => `/api/chat/conversations/${encodeURIComponent(conversationId)}/messages?${qs.toString()}`,
    [conversationId]
  );

  const fetchPage = useCallback(
    async (mode: 'initial' | 'newer' | 'older') => {
      const qs = new URLSearchParams({ role, ...(extraRef.current?.() ?? {}) });
      if (mode === 'newer') {
        if (!cursorRef.current) return;
        qs.set('after', cursorRef.current.at);
        if (cursorRef.current.id) qs.set('afterId', cursorRef.current.id);
      } else if (mode === 'older') {
        const oldest = oldestRef.current;
        if (!oldest) return;
        qs.set('before', new Date(oldest.createdAt).toISOString());
        qs.set('beforeId', oldest._id);
        qs.set('peek', '1');
      }
      const res = await fetch(url(qs), { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success || !Array.isArray(data.messages)) return;
      const incoming = data.messages as ChatMsg[];
      if (mode !== 'older') cursorRef.current = advanceCursor(cursorRef.current, incoming);
      if (mode !== 'newer') {
        setHasOlder(Boolean(data.hasOlder));
        if (incoming.length) oldestRef.current = incoming[0];
      }
      setMessages((prev) => (mode === 'initial' ? mergeMessages([], incoming) : mergeMessages(prev, incoming)));
      if (mode !== 'older') payloadRef.current?.(data);
    },
    [role, url]
  );

  useEffect(() => {
    cursorRef.current = null;
    oldestRef.current = null;
    setMessages([]);
    setHasOlder(false);
    setLoading(true);
    fetchPage('initial')
      .catch(() => undefined)
      .finally(() => setLoading(false));
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        fetchPage(cursorRef.current ? 'newer' : 'initial').catch(() => undefined);
      }
    }, pollMs);
    return () => clearInterval(timer);
  }, [conversationId, fetchPage, pollMs]);

  const loadOlder = useCallback(async () => {
    setLoadingOlder(true);
    try {
      await fetchPage('older');
    } finally {
      setLoadingOlder(false);
    }
  }, [fetchPage]);

  /** Shows messages returned by our own POST; does not move the polling cursor. */
  const addLocal = useCallback((added: ChatMsg[]) => {
    setMessages((prev) => mergeMessages(prev, added));
  }, []);

  const refresh = useCallback(() => fetchPage(cursorRef.current ? 'newer' : 'initial').catch(() => undefined), [fetchPage]);

  return { messages, loading, hasOlder, loadingOlder, loadOlder, addLocal, refresh };
}
