'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useSession } from 'next-auth/react';
import toast from 'react-hot-toast';
import { saveProfile, type Partner, type PartnerOrder, type PartnerRole } from './shared';

type Financials = { todayEarnings: number; totalEarnings: number; completedOrdersCount: number };

interface PartnerPortalValue {
  /** undefined while loading, null when the signed-in user has no shop yet. */
  partner: Partner | null | undefined;
  setPartner: (p: Partner) => void;
  role: PartnerRole;
  isOwner: boolean;
  orders: PartnerOrder[];
  setOrders: (o: PartnerOrder[]) => void;
  loadOrders: () => Promise<void>;
  loadingOrders: boolean;
  financials: Financials | null;
  /** Paid orders waiting for the shop's OK (manual acceptance). */
  pendingCount: number;
  /** Optimistic save of the online switch / new-order mode; rolls back and toasts on error. */
  toggle: (key: 'isOnline' | 'acceptanceMode', value: boolean | string) => Promise<void>;
}

const PartnerPortalContext = createContext<PartnerPortalValue | null>(null);

/**
 * Loads the partner profile (GET /api/partner/profile → { partner, role }) once for every portal
 * page, plus orders and earnings for approved shops.
 */
export function PartnerPortalProvider({ children }: { children: React.ReactNode }) {
  const { status } = useSession();
  const [partner, setPartnerState] = useState<Partner | null | undefined>(undefined);
  const [role, setRole] = useState<PartnerRole>('owner');
  const [orders, setOrders] = useState<PartnerOrder[]>([]);
  const [financials, setFinancials] = useState<Financials | null>(null);
  const [loadingOrders, setLoadingOrders] = useState(false);

  const loadOrders = useCallback(async () => {
    setLoadingOrders(true);
    try {
      const [o, f] = await Promise.all([fetch('/api/partner/orders').then((r) => r.json()), fetch('/api/partner/financials').then((r) => r.json())]);
      if (o.success) setOrders(o.orders);
      if (f.success) setFinancials(f.financials);
    } catch {
      toast.error('Could not load orders');
    } finally {
      setLoadingOrders(false);
    }
  }, []);

  useEffect(() => {
    if (status !== 'authenticated') return;
    (async () => {
      const data = await (await fetch('/api/partner/profile')).json().catch(() => ({}));
      setPartnerState(data.success ? data.partner : null);
      setRole(data.role === 'member' ? 'member' : 'owner');
      if (data.partner?.isActive) loadOrders();
    })();
  }, [status, loadOrders]);

  const setPartner = useCallback((p: Partner) => setPartnerState(p), []);

  const toggle = useCallback(
    async (key: 'isOnline' | 'acceptanceMode', value: boolean | string) => {
      const before = partner;
      setPartnerState({ ...partner, [key]: value });
      try {
        setPartnerState(await saveProfile({ [key]: value }));
      } catch (err) {
        setPartnerState(before);
        toast.error(err instanceof Error ? err.message : 'Could not save');
      }
    },
    [partner]
  );

  const pendingCount = useMemo(() => orders.filter((o) => o.job?.status === 'pending_acceptance').length, [orders]);

  const value = useMemo<PartnerPortalValue>(
    () => ({ partner, setPartner, role, isOwner: role === 'owner', orders, setOrders, loadOrders, loadingOrders, financials, pendingCount, toggle }),
    [partner, setPartner, role, orders, loadOrders, loadingOrders, financials, pendingCount, toggle]
  );

  return <PartnerPortalContext.Provider value={value}>{children}</PartnerPortalContext.Provider>;
}

export function usePartnerPortal(): PartnerPortalValue {
  const ctx = useContext(PartnerPortalContext);
  if (!ctx) throw new Error('usePartnerPortal must be used inside PartnerPortalProvider');
  return ctx;
}

/** For pages rendered only once the shop exists (the portal layout guarantees it). */
export function usePartner() {
  const ctx = usePartnerPortal();
  return { ...ctx, partner: ctx.partner as Partner };
}
