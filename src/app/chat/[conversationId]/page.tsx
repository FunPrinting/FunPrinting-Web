'use client';
import { useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { ChatOrderThread } from '@/components/chatOrder/ChatOrderThread';

/** /chat/[conversationId]: one order chat (signed-in customers only). */
export default function ChatConversationPage() {
  const { conversationId } = useParams<{ conversationId: string }>();
  const router = useRouter();
  const { isAuthenticated, isLoading } = useAuth();

  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      router.replace(`/auth/signin?callbackUrl=${encodeURIComponent(`/chat/${conversationId}`)}`);
    }
  }, [isLoading, isAuthenticated, router, conversationId]);

  if (!isAuthenticated) {
    return (
      <div className="grid h-[100dvh] place-items-center">
        <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="Loading" />
      </div>
    );
  }
  return <ChatOrderThread conversationId={conversationId} />;
}
