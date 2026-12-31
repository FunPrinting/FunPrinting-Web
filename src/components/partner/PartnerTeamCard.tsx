'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';
import toast from 'react-hot-toast';
import { Crown, Loader2, LogOut, Trash2, UserPlus, Users } from 'lucide-react';
import { performSignOut } from '@/lib/authClient';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface Team {
  owner: { email: string; name?: string };
  members: Array<{ email: string; addedAt?: string }>;
  limit: number;
  role: 'owner' | 'member';
}

const MESSAGES: Record<string, string> = {
  invalid_email: 'Enter a valid email address.',
  team_full: 'Your team is full. Remove someone first.',
  owner_only: 'Only the shop owner can do this.',
  not_member: 'That email is not on your team.',
  already_member: 'That email is already on your team.',
  email_in_use: 'That email already owns a shop or works for another shop.',
};

async function call(method: 'GET' | 'POST' | 'DELETE', email?: string): Promise<{ team?: Team; code?: string; error?: string; ok: boolean }> {
  const res = await fetch('/api/partner/team', {
    method,
    cache: 'no-store',
    headers: email ? { 'Content-Type': 'application/json' } : undefined,
    body: email ? JSON.stringify({ email }) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.ok && data.team) return { ok: true, team: data.team };
  const error = res.status === 429 ? 'Too many changes. Try again in a minute.' : MESSAGES[data.code] || data.error || 'Something went wrong. Try again.';
  return { ok: false, code: data.code, error };
}

/**
 * Shop team (docs/PARTNER_TEAM.md): the owner adds up to `limit` emails that sign in to this
 * shop; members see the list and can leave.
 */
export function PartnerTeamCard() {
  const { data: session } = useSession();
  const myEmail = session?.user?.email?.toLowerCase() || '';
  const [team, setTeam] = useState<Team | null | undefined>(undefined);
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await call('GET').catch(() => ({ ok: false as const, team: undefined }));
    setTeam(r.ok && r.team ? r.team : null);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const add = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setAdding(true);
    setError(null);
    try {
      const r = await call('POST', email.trim());
      if (!r.ok || !r.team) {
        setError(r.error || 'Could not add');
        return;
      }
      setTeam(r.team);
      toast.success(`${email.trim()} can now sign in to your shop`);
      setEmail('');
    } catch {
      setError('We couldn’t reach the server. Check your connection and try again.');
    } finally {
      setAdding(false);
    }
  };

  const remove = async (target: string) => {
    setBusy(true);
    try {
      const r = await call('DELETE', target);
      if (!r.ok || !r.team) {
        toast.error(r.error || 'Could not remove');
        return;
      }
      setTeam(r.team);
      setRemoveTarget(null);
      toast.success(`${target} was removed`);
    } finally {
      setBusy(false);
    }
  };

  const leave = async () => {
    setBusy(true);
    try {
      const r = await call('DELETE', myEmail);
      if (!r.ok) {
        toast.error(r.error || 'Could not leave the shop');
        setBusy(false);
        return;
      }
      toast.success('You left the shop');
      await performSignOut('/');
    } catch {
      toast.error('We couldn’t reach the server. Try again.');
      setBusy(false);
    }
  };

  const isOwner = team?.role === 'owner';

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Users className="size-5" aria-hidden />Team</CardTitle>
        <CardDescription>
          People you add sign in with this email (code or Google) in the Partner app or here. They can manage orders and messages, but not payouts, the team or the shop name.
        </CardDescription>
      </CardHeader>
      {team === undefined ? (
        <CardContent><Loader2 className="size-5 animate-spin text-muted-foreground" aria-label="Loading team" /></CardContent>
      ) : team === null ? (
        <CardContent className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted-foreground">Could not load your team.</p>
          <Button size="sm" variant="outline" onClick={() => { setTeam(undefined); void load(); }}>Try again</Button>
        </CardContent>
      ) : (
        <>
          <CardContent className="space-y-4">
            <ul className="divide-y rounded-lg border" aria-label="People with access">
              <li className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{team.owner.name || team.owner.email}</p>
                  {team.owner.name ? <p className="truncate text-xs text-muted-foreground">{team.owner.email}</p> : null}
                </div>
                <Badge variant="secondary" className="shrink-0"><Crown />Owner</Badge>
              </li>
              {team.members.map((m) => (
                <li key={m.email} className="flex items-center justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{m.email}{m.email.toLowerCase() === myEmail ? <span className="ml-1.5 text-xs font-normal text-muted-foreground">(you)</span> : null}</p>
                    {m.addedAt ? <p className="text-xs text-muted-foreground">Added {new Date(m.addedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</p> : null}
                  </div>
                  {isOwner ? (
                    <Button variant="ghost" size="icon" onClick={() => setRemoveTarget(m.email)} aria-label={`Remove ${m.email}`}><Trash2 /></Button>
                  ) : (
                    <Badge variant="outline" className="shrink-0">Team member</Badge>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-sm text-muted-foreground" aria-live="polite">{team.members.length} of {team.limit} people added</p>

            {isOwner ? (
              team.members.length < team.limit ? (
                <form onSubmit={add} className="space-y-2" noValidate>
                  <Label htmlFor="team-email">Add someone by email</Label>
                  <div className="flex flex-wrap gap-2">
                    <Input
                      id="team-email"
                      type="email"
                      autoComplete="off"
                      required
                      value={email}
                      onChange={(e) => { setEmail(e.target.value); setError(null); }}
                      placeholder="name@example.com"
                      className="max-w-sm"
                      aria-invalid={error ? true : undefined}
                      aria-describedby={error ? 'team-error' : undefined}
                    />
                    <Button type="submit" disabled={adding || !email.trim()}>{adding ? <Loader2 className="animate-spin" /> : <UserPlus />}Add</Button>
                  </div>
                  {error ? <p id="team-error" className="text-sm text-destructive" role="alert">{error}</p> : null}
                </form>
              ) : (
                <p className="text-sm text-muted-foreground">Your team is full. Remove someone to add another email.</p>
              )
            ) : null}
          </CardContent>
          {!isOwner ? (
            <CardFooter className="flex-wrap justify-between gap-3 border-t pt-6">
              <p className="text-sm text-muted-foreground">Only the owner can add or remove people.</p>
              {myEmail ? (
                <Button variant="outline" className="text-destructive hover:text-destructive" onClick={() => setLeaving(true)}><LogOut />Leave this shop</Button>
              ) : null}
            </CardFooter>
          ) : null}
        </>
      )}

      <ConfirmDialog
        open={Boolean(removeTarget)}
        onOpenChange={(o) => !o && setRemoveTarget(null)}
        title={`Remove ${removeTarget}?`}
        description="They lose access to this shop straight away, and their devices are signed out of it."
        confirmLabel="Remove"
        destructive
        busy={busy}
        onConfirm={() => (removeTarget ? remove(removeTarget) : undefined)}
      />
      <ConfirmDialog
        open={leaving}
        onOpenChange={setLeaving}
        title="Leave this shop?"
        description="You lose access to its orders and messages straight away and are signed out. The owner can add you again later."
        confirmLabel="Leave shop"
        destructive
        busy={busy}
        onConfirm={leave}
      />
    </Card>
  );
}
