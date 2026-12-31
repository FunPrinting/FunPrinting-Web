'use client';

import { useState } from 'react';
import Link from 'next/link';
import { signOut } from 'next-auth/react';
import { Store, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { AccountDeletionSummary, TypedConfirmDialog } from '@/components/account/TypedConfirmDialog';

/**
 * Danger zone of the partner Settings page (docs/ACCOUNT_DELETION.md).
 * Owner: delete the shop (POST /api/partner/delete) or the whole account (POST /api/account/delete).
 * Member: only the whole account; leaving the shop is in the Team card.
 */
export function PartnerDangerZone({ shopName, role }: { shopName: string; role: 'owner' | 'member' }) {
  const [dialog, setDialog] = useState<null | 'shop' | 'account'>(null);
  const isOwner = role === 'owner';
  return (
    <Card className="border-destructive/40">
      <CardHeader>
        <CardTitle className="text-destructive">Danger zone</CardTitle>
        <CardDescription>
          These actions are permanent. <Link href="/account/delete" className="text-primary hover:underline">What is deleted and kept</Link>
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {isOwner ? (
          <div className="flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <p className="text-sm font-medium">Delete shop</p>
              <p className="text-sm text-muted-foreground">Closes {shopName} for good. Your account stays, so you can still order prints.</p>
            </div>
            <Button type="button" variant="destructive" className="shrink-0" onClick={() => setDialog('shop')}><Store />Delete shop</Button>
          </div>
        ) : null}
        <div className="flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <p className="text-sm font-medium">Delete my whole account</p>
            <p className="text-sm text-muted-foreground">
              {isOwner ? 'Deletes your account and your shop.' : 'Deletes your account and removes you from this shop. To only leave the shop, remove yourself in the Team card.'}
            </p>
          </div>
          <Button type="button" variant="destructive" className="shrink-0" onClick={() => setDialog('account')}><Trash2 />Delete account</Button>
        </div>
      </CardContent>
      {isOwner ? (
        <TypedConfirmDialog
          open={dialog === 'shop'}
          onOpenChange={(o) => setDialog(o ? 'shop' : null)}
          title={`Delete ${shopName}?`}
          phrase={shopName}
          loose
          endpoint="/api/partner/delete"
          confirmLabel="Delete shop"
          onDone={() => window.location.assign('/partner/dashboard')}
        >
          <p>The shop stops taking orders, its QR codes stop working, and every device signed in to it is signed out. Your team loses access.</p>
          <p>Past orders and payments are kept for tax records. A deleted shop cannot be restored, but you can register a new one later.</p>
          <p>Orders that are accepted, printing or ready must be finished first.</p>
        </TypedConfirmDialog>
      ) : null}
      <TypedConfirmDialog
        open={dialog === 'account'}
        onOpenChange={(o) => setDialog(o ? 'account' : null)}
        title="Delete your whole account?"
        phrase="DELETE"
        endpoint="/api/account/delete"
        confirmLabel="Delete my account"
        onDone={() => signOut({ callbackUrl: '/' })}
      >
        <AccountDeletionSummary />
      </TypedConfirmDialog>
    </Card>
  );
}
