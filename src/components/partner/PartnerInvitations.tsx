'use client';
import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Check, Loader2, MailOpen, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export interface InviteSummary {
  id: string;
  shopName: string;
  invitedBy: string | null;
  expiresAt: string;
}

export const INVITE_MESSAGES: Record<string, string> = {
  invite_not_found: 'This invitation was cancelled or no longer exists.',
  invite_expired: 'This invitation has expired. Ask the owner to send a new one.',
  wrong_email: 'This invitation is for another email. Sign in with the email it was sent to.',
  already_partner: 'This account already has a print shop or works for another one.',
  email_in_use: 'This email already belongs to another print shop.',
  team_full: 'This shop’s team is full. Ask the owner to make room.',
  email_not_verified: 'Verify your email first: sign in with an email code or Google.',
};

export async function answerInvite(action: 'accept' | 'decline', ref: { id?: string; token?: string }): Promise<{ ok: boolean; error?: string; code?: string }> {
  const res = await fetch(`/api/partner/invites/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ref) });
  const data = await res.json().catch(() => ({}));
  if (res.ok) return { ok: true };
  const error = res.status === 429 ? 'Too many tries. Wait a minute and try again.' : INVITE_MESSAGES[data.code] || data.error || 'Something went wrong. Try again.';
  return { ok: false, code: data.code, error };
}

export const expiryText = (iso: string) => `Expires ${new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}`;

/**
 * Open team invitations for the signed-in email (docs/PARTNER_TEAM.md), shown to signed-in
 * users without a shop above "Become a partner". Renders nothing when there are none.
 */
export function PartnerInvitations({ onJoined }: { onJoined: () => void }) {
  const [invites, setInvites] = useState<InviteSummary[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    const res = await fetch('/api/partner/invites', { cache: 'no-store' }).catch(() => null);
    const data = res?.ok ? await res.json().catch(() => ({})) : {};
    setInvites(Array.isArray(data.invites) ? data.invites : []);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (!invites.length) return null;
  const answer = async (invite: InviteSummary, action: 'accept' | 'decline') => {
    setBusy(`${action}:${invite.id}`);
    try {
      const r = await answerInvite(action, { id: invite.id });
      if (!r.ok) {
        toast.error(r.error || 'Could not answer the invitation');
        if (r.code === 'invite_not_found' || r.code === 'invite_expired') setInvites((list) => list.filter((i) => i.id !== invite.id));
        return;
      }
      if (action === 'accept') {
        toast.success(`You joined ${invite.shopName}`);
        onJoined();
      } else {
        setInvites((list) => list.filter((i) => i.id !== invite.id));
      }
    } finally {
      setBusy(null);
    }
  };
  return (
    <Card className="border-primary/30">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><MailOpen className="size-5" aria-hidden />You have an invitation</CardTitle>
        <CardDescription>Join a shop’s team to manage its orders and messages. Or register your own shop below.</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y rounded-lg border">
          {invites.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium">{i.invitedBy || 'The owner'} invited you to <b>{i.shopName}</b></p>
                <p className="text-xs text-muted-foreground">{expiryText(i.expiresAt)}</p>
              </div>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => answer(i, 'accept')} disabled={Boolean(busy)}>{busy === `accept:${i.id}` ? <Loader2 className="animate-spin" /> : <Check />}Accept</Button>
                <Button size="sm" variant="outline" onClick={() => answer(i, 'decline')} disabled={Boolean(busy)}>{busy === `decline:${i.id}` ? <Loader2 className="animate-spin" /> : <X />}Decline</Button>
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
