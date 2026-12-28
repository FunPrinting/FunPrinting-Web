'use client';
import { useState } from 'react';
import { Loader2, LocateFixed } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { DeliveryAddress } from '@/lib/chatOrder/types';

const FIELDS: Array<{ key: keyof DeliveryAddress; label: string; autoComplete: string; inputMode?: 'tel' | 'numeric'; optional?: boolean }> = [
  { key: 'recipientName', label: 'Name', autoComplete: 'name' },
  { key: 'recipientPhone', label: 'Phone', autoComplete: 'tel', inputMode: 'tel' },
  { key: 'address', label: 'House, street, area', autoComplete: 'street-address' },
  { key: 'landmark', label: 'Landmark (optional)', autoComplete: 'off', optional: true },
  { key: 'city', label: 'City', autoComplete: 'address-level2' },
  { key: 'state', label: 'State', autoComplete: 'address-level1' },
  { key: 'pinCode', label: 'Pincode', autoComplete: 'postal-code', inputMode: 'numeric' },
];

/** Address for home delivery; the server prices courier and shop delivery for it. */
export function HomeDeliveryForm({ initial, busy, onSubmit }: { initial?: DeliveryAddress; busy: boolean; onSubmit: (a: DeliveryAddress) => void }) {
  const [form, setForm] = useState<Record<string, string>>(() => ({
    recipientName: initial?.recipientName ?? '',
    recipientPhone: initial?.recipientPhone ?? '',
    address: initial?.address ?? '',
    landmark: initial?.landmark ?? '',
    city: initial?.city ?? '',
    state: initial?.state ?? '',
    pinCode: initial?.pinCode ?? '',
  }));
  const [location, setLocation] = useState<DeliveryAddress['location']>(initial?.location);
  const [locating, setLocating] = useState(false);

  const locate = () => {
    if (!navigator.geolocation) return;
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setLocating(false);
      },
      () => setLocating(false),
      { enableHighAccuracy: true, timeout: 10_000 }
    );
  };

  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({
          recipientName: form.recipientName.trim(),
          recipientPhone: form.recipientPhone.trim(),
          address: form.address.trim(),
          city: form.city.trim(),
          state: form.state.trim(),
          pinCode: form.pinCode.trim(),
          ...(form.landmark.trim() ? { landmark: form.landmark.trim() } : {}),
          ...(location ? { location } : {}),
        });
      }}
    >
      {FIELDS.map((f) => (
        <div key={f.key} className="grid gap-1.5">
          <Label htmlFor={`addr-${f.key}`}>{f.label}</Label>
          <Input
            id={`addr-${f.key}`}
            value={form[f.key] ?? ''}
            onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
            autoComplete={f.autoComplete}
            inputMode={f.inputMode}
            required={!f.optional}
            maxLength={f.key === 'address' ? 500 : 100}
            {...(f.key === 'pinCode' ? { pattern: '\\d{6}' } : {})}
          />
        </div>
      ))}
      <Button type="button" variant="outline" onClick={locate} disabled={locating}>
        {locating ? <Loader2 className="size-4 animate-spin" /> : <LocateFixed className="size-4" />}
        {location ? 'Location added (for shop delivery)' : 'Use my location (for shop delivery)'}
      </Button>
      <Button type="submit" disabled={busy}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : null}
        Check delivery options
      </Button>
    </form>
  );
}
