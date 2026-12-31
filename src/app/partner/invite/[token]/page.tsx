'use client';
import { use, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { signOut, useSession } from 'next-auth/react';
import { Check, Loader2, MailOpen, X } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { answerInvite, expiryText } from '@/components/partner/PartnerInvitations';

interface Preview {
  shopName: string;
  email: string;
  invitedBy: string | null;
  expiresAt: string;
  status: 'pending' | 'expired' | 'closed';
}

/**
 * The link in the invitation email (docs/PARTNER_TEAM.md). Shows which shop invited which
 * (masked) email; the person signs in with that email and accepts or declines. The link alone
 * grants nothing.
 */
export default function PartnerInvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const { status } = useSession();
  const router = useRouter();
  const [preview, setPreview] = useState<Preview | null | undefined>(undefined);
  const [error, setError] = useState<{ code?: string; text: string } | null>(null);
  const [busy, setBusy] = useState<'accept' | 'decline' | null>(null);
  const [done, setDone] = useState<'declined' | null>(null);
  useEffect(() => {
    fetch(`/api/partner/invites/preview?token=${encodeURIComponent(token)}`, { cache: 'no-store' })
      .then(async (r) => (r.ok ? ((await r.json()).invite as Preview) : null))
      .then(setPreview)
      .catch(() => setPreview(null));
  }, [token]);
  const answer = async (action: 'accept' | 'decline') => {
    setBusy(action);
    setError(null);
    const r = await answerInvite(action, { token }).catch(() => ({ ok: false, error: 'We couldn’t reach the server. Try again.', code: undefined }));
    setBusy(null);
    if (!r.ok) return setError({ code: r.code, text: r.error || 'Something went wrong.' });
    if (action === 'accept') router.push('/partner/dashboard');
    else setDone('declined');
  };
  const callbackUrl = `/partner/invite/${encodeURIComponent(token)}`;
  return (
    <main id="main" className="mx-auto flex min-h-[70vh] max-w-lg items-center px-4 py-12">
      <Card className="w-full">
        {preview === undefined ? (
          <CardContent className="py-10 text-center"><Loader2 className="mx-auto size-6 animate-spin text-muted-foreground" aria-label="Loading invitation" /></CardContent>
        ) : preview === null ? (
          <CardHeader>
            <CardTitle>Invitation not found</CardTitle>
            <CardDescription>This link is not valid. It may have been replaced by a newer invitation; check your latest email or ask the owner to send it again.</CardDescription>
          </CardHeader>
        ) : (
          <>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><MailOpen className="size-5" aria-hidden />Join {preview.shopName}</CardTitle>
              <CardDescription>
                {preview.invitedBy || 'The owner'} invited <b>{preview.email}</b> to help run {preview.shopName} on FunPrinting: print orders and customer messages. You won’t see or change its payouts.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {preview.status === 'expired' ? (
                <Alert><AlertTitle>This invitation has expired</AlertTitle><AlertDescription>Ask the owner to send a new one.</AlertDescription></Alert>
              ) : preview.status === 'closed' ? (
                <Alert><AlertTitle>This invitation was already answered or cancelled</AlertTitle><AlertDescription><Link className="underline" href="/partner/dashboard">Open the partner dashboard</Link></AlertDescription></Alert>
              ) : done === 'declined' ? (
                <Alert><AlertTitle>Invitation declined</AlertTitle><AlertDescription>Nothing was changed. You can close this page.</AlertDescription></Alert>
              ) : (
                <p className="text-sm text-muted-foreground">{expiryText(preview.expiresAt)}</p>
              )}
              {error ? (
                <Alert variant="destructive">
                  <AlertDescription>
                    {error.text}
                    {error.code === 'wrong_email' ? (
                      <Button variant="link" className="h-auto p-0 pl-1" onClick={() => signOut({ callbackUrl: `/auth/signin?callbackUrl=${encodeURIComponent(callbackUrl)}` })}>Switch account</Button>
                    ) : null}
                  </AlertDescription>
                </Alert>
              ) : null}
            </CardContent>
            {preview.status === 'pending' && !done ? (
              <CardFooter className="flex flex-wrap gap-2">
                {status === 'authenticated' ? (
                  <>
                    <Button onClick={() => answer('accept')} disabled={Boolean(busy)}>{busy === 'accept' ? <Loader2 className="animate-spin" /> : <Check />}Accept invitation</Button>
                    <Button variant="outline" onClick={() => answer('decline')} disabled={Boolean(busy)}>{busy === 'decline' ? <Loader2 className="animate-spin" /> : <X />}Decline</Button>
                  </>
                ) : status === 'unauthenticated' ? (
                  <Button asChild><Link href={`/auth/signin?callbackUrl=${encodeURIComponent(callbackUrl)}`}>Sign in with {preview.email} to accept</Link></Button>
                ) : (
                  <Loader2 className="size-5 animate-spin text-muted-foreground" />
                )}
              </CardFooter>
            ) : null}
          </>
        )}
      </Card>
    </main>
  );
}
