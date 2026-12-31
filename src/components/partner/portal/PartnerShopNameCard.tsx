'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { Loader2, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { usePartner } from './PartnerPortalContext';
import { ProfileSaveError, saveProfile } from './shared';

/** Shop name (owner only, POST /api/partner/profile { businessName }, docs/PARTNER_TEAM.md). */
export function PartnerShopNameCard() {
  const { partner, setPartner, isOwner } = usePartner();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const trimmed = name.trim().replace(/\s+/g, ' ');
  const tooShort = trimmed.length < 2;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (tooShort || trimmed.length > 80) return setError('Shop name must be 2 to 80 characters.');
    setSaving(true);
    setError(null);
    try {
      const p = await saveProfile({ businessName: trimmed });
      setPartner(p);
      setEditing(false);
      toast.success('Shop name saved');
    } catch (err) {
      if (err instanceof ProfileSaveError && err.code === 'owner_only') setError('Only the owner can rename the shop.');
      else setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Shop name</CardTitle>
        <CardDescription>Shown to customers on the map, in orders and in messages.</CardDescription>
      </CardHeader>
      {editing ? (
        <form onSubmit={save} noValidate>
          <CardContent className="space-y-2">
            <Label htmlFor="shop-name">Shop name</Label>
            <Input
              id="shop-name"
              value={name}
              onChange={(e) => { setName(e.target.value); setError(null); }}
              minLength={2}
              maxLength={80}
              required
              autoFocus
              className="max-w-md"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? 'shop-name-error' : 'shop-name-hint'}
            />
            {error ? <p id="shop-name-error" className="text-sm text-destructive" role="alert">{error}</p> : <p id="shop-name-hint" className="text-xs text-muted-foreground">2 to 80 characters.</p>}
          </CardContent>
          <CardFooter className="gap-2 border-t pt-6">
            <Button type="submit" disabled={saving || tooShort}>{saving ? <Loader2 className="animate-spin" /> : null}Save</Button>
            <Button type="button" variant="outline" onClick={() => { setEditing(false); setError(null); }}>Cancel</Button>
          </CardFooter>
        </form>
      ) : (
        <>
          <CardContent>
            <p className="text-lg font-medium">{partner.businessName}</p>
          </CardContent>
          <CardFooter className="border-t pt-6">
            {isOwner ? (
              <Button variant="outline" onClick={() => { setName(partner.businessName || ''); setError(null); setEditing(true); }}><Pencil />Edit</Button>
            ) : (
              <p className="text-sm text-muted-foreground">Only the owner can rename the shop.</p>
            )}
          </CardFooter>
        </>
      )}
    </Card>
  );
}
