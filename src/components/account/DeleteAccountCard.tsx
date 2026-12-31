'use client';

import { useState } from 'react';
import Link from 'next/link';
import { signOut } from 'next-auth/react';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { AccountDeletionSummary, TypedConfirmDialog } from '@/components/account/TypedConfirmDialog';

/** "Delete account" danger zone of the profile page (POST /api/account/delete). */
export function DeleteAccountCard() {
  const [open, setOpen] = useState(false);
  return (
    <Card className="border-destructive/40">
      <CardHeader>
        <CardTitle className="text-destructive">Delete account</CardTitle>
        <CardDescription>
          Permanently delete your account and personal data. Order records are kept without your details, as tax law requires. <Link href="/account/delete" className="text-primary hover:underline">What is deleted and kept</Link>
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button type="button" variant="destructive" onClick={() => setOpen(true)}><Trash2 />Delete my account</Button>
      </CardContent>
      <TypedConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Delete your account?"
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
