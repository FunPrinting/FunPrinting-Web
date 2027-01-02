'use client';
import { PayoutsCard } from '@/components/payouts/PayoutsCard';

/** Shop payouts (docs/PAYOUTS.md). `readOnly`: team members see the masked account only. */
export function PartnerPayoutsCard({ readOnly = false }: { readOnly?: boolean } = {}) {
  return <PayoutsCard owner="partner" readOnly={readOnly} />;
}
