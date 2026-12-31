'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/**
 * Confirmation for a permanent action: the user types `phrase` (case-insensitive, trimmed
 * when `loose`) and the dialog posts { confirm } to `endpoint`. Errors from the server
 * (for example 409 orders_in_progress) are shown in the dialog.
 */
export function TypedConfirmDialog({
  open,
  onOpenChange,
  title,
  children,
  phrase,
  loose,
  endpoint,
  confirmLabel,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: React.ReactNode;
  phrase: string;
  loose?: boolean;
  endpoint: string;
  confirmLabel: string;
  onDone: () => void | Promise<void>;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setText('');
      setError('');
    }
  }, [open]);

  const matches = loose ? text.trim().toLowerCase() === phrase.trim().toLowerCase() : text === phrase;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!matches || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: loose ? text.trim() : text }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        setError(data.error || 'Something went wrong. Please try again.');
        return;
      }
      await onDone();
    } catch {
      setError('We couldn’t reach the server. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2 text-sm text-muted-foreground">{children}</div>
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="typed-confirm">Type <span className="font-semibold text-foreground">{phrase}</span> to confirm</Label>
            <Input id="typed-confirm" value={text} autoComplete="off" onChange={(e) => setText(e.target.value)} autoFocus />
          </div>
          {error ? <p className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{error}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
            <Button type="submit" variant="destructive" disabled={!matches || busy}>
              {busy ? <Loader2 className="animate-spin" /> : null}{confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** What deleting an account removes and keeps; shared by the profile page and the partner settings. */
export function AccountDeletionSummary() {
  return (
    <>
      <p>This permanently deletes your FunPrinting account. You will be signed out on every device.</p>
      <p><strong className="text-foreground">Deleted:</strong> your name, email, phone, sign-ins and app sessions, chats with shops, your own templates, payout details, and uploaded files of finished orders.</p>
      <p><strong className="text-foreground">Kept, without your name or contact details:</strong> order and payment records (amounts, dates, items, shop), because tax law requires us to keep them for 6 years.</p>
      <p>If you own a print shop, the shop is deleted too. Paid orders that are still in progress must be finished first.</p>
    </>
  );
}
