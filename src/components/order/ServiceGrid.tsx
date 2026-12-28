'use client';

import { useId, useMemo, useRef, type KeyboardEvent } from 'react';
import { cn } from '@/lib/utils';
import type { ProductId } from '@/lib/catalog';
import { groupServices, type ServiceGridProduct } from '@/lib/order/serviceStep';
import { ServiceCard } from '@/components/order/ServiceCard';

export interface ServiceGridProps {
  /** Cards to show (CatalogProduct works as is; see serviceProducts for the order page's list). */
  products: readonly ServiceGridProduct[];
  selectedId?: string | null;
  onSelect: (id: ProductId) => void;
  /** A shop is chosen: cards show its prices. */
  shopChosen: boolean;
  /** Smaller cards, e.g. inside a chat thread. */
  compact?: boolean;
  className?: string;
  /** Accessible name of the radio group. Default "Choose a service". */
  label?: string;
}

const KEYS: Partial<Record<string, 'next' | 'prev' | 'first' | 'last'>> = { ArrowRight: 'next', ArrowDown: 'next', ArrowLeft: 'prev', ArrowUp: 'prev', Home: 'first', End: 'last' };

/**
 * Service cards grouped by category (Documents, Finishing, Photo). One radio group:
 * Tab enters at the selected card, arrow keys move the choice, Home/End jump to the ends.
 * Cards of products the shop does not offer (offered: false) are shown but cannot be chosen.
 */
export function ServiceGrid({ products, selectedId, onSelect, shopChosen, compact, className, label = 'Choose a service' }: ServiceGridProps) {
  const uid = useId();
  const sections = useMemo(() => groupServices(products), [products]);
  const flat = useMemo(() => sections.flatMap((s) => s.products), [sections]);
  const enabled = useMemo(() => flat.filter((p) => p.offered !== false), [flat]);
  const refs = useRef(new Map<string, HTMLButtonElement | null>());

  // Roving tabindex: the selected card, else the first one that can be chosen
  const tabStop = flat.find((p) => p.id === selectedId)?.id ?? enabled[0]?.id;

  const move = (from: ServiceGridProduct, to: 'next' | 'prev' | 'first' | 'last') => {
    if (!enabled.length) return;
    const i = enabled.findIndex((p) => p.id === from.id);
    const next =
      to === 'first'
        ? enabled[0]
        : to === 'last'
          ? enabled[enabled.length - 1]
          : enabled[i < 0 ? 0 : (i + (to === 'next' ? 1 : -1) + enabled.length) % enabled.length];
    onSelect(next.id);
    refs.current.get(next.id)?.focus();
  };

  const onKeyDown = (p: ServiceGridProduct) => (e: KeyboardEvent<HTMLButtonElement>) => {
    const to = KEYS[e.key];
    if (!to) return;
    e.preventDefault();
    move(p, to);
  };

  return (
    <div role="radiogroup" aria-label={label} className={cn(compact ? 'space-y-3' : 'space-y-5', className)}>
      {sections.map((section) => {
        const headingId = `${uid}-${section.category}`;
        return (
          <div key={section.category} role="group" aria-labelledby={headingId}>
            <p id={headingId} className={cn('font-medium uppercase tracking-wide text-muted-foreground', compact ? 'mb-1.5 text-[10px]' : 'mb-2 text-xs')}>
              {section.label}
            </p>
            <div className={cn('grid grid-cols-2', compact ? 'gap-2 min-[400px]:grid-cols-3' : 'gap-2.5 min-[480px]:grid-cols-3 sm:gap-3')}>
              {section.products.map((p) => (
                <ServiceCard
                  key={p.id}
                  ref={(el) => {
                    refs.current.set(p.id, el);
                  }}
                  product={p}
                  selected={p.id === selectedId}
                  shopChosen={shopChosen}
                  compact={compact}
                  tabIndex={p.id === tabStop ? 0 : -1}
                  onSelect={() => onSelect(p.id)}
                  onKeyDown={onKeyDown(p)}
                />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
