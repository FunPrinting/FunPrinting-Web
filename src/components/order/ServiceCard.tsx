'use client';

import type { KeyboardEvent, Ref } from 'react';
import { Book, BookOpen, Check, FileText, FolderOpen, IdCard, Images, Layers, Paperclip, Printer, ScrollText, SquareUser, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { ProductIcon } from '@/lib/catalog';
import { formatFromPrice, SERVICE_DETAIL, type ServiceGridProduct } from '@/lib/order/serviceStep';

/** lucide icons by catalogue icon key (src/lib/catalog.ts ProductIcon). */
export const SERVICE_ICONS: Record<ProductIcon, LucideIcon> = { FileText, Printer, ScrollText, BookOpen, Book, Paperclip, Layers, FolderOpen, SquareUser, IdCard, Images };

export interface ServiceCardProps {
  product: ServiceGridProduct;
  selected: boolean;
  /** A shop is chosen: show its price, or "Not at this shop". */
  shopChosen: boolean;
  compact?: boolean;
  /** Roving tabindex: only one card of the group is in the tab order. */
  tabIndex: number;
  onSelect: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLButtonElement>) => void;
  ref?: Ref<HTMLButtonElement>;
}

/** One service as a radio button: icon, name, size line and "from ₹x/unit". Use inside ServiceGrid. */
export function ServiceCard({ product, selected, shopChosen, compact, tabIndex, onSelect, onKeyDown, ref }: ServiceCardProps) {
  const Icon = SERVICE_ICONS[product.icon] ?? FileText;
  const unavailable = product.offered === false;
  const price = shopChosen && !unavailable ? formatFromPrice(product.fromPrice, product.unit) : null;
  return (
    <button
      ref={ref}
      type="button"
      role="radio"
      aria-checked={selected}
      aria-disabled={unavailable || undefined}
      tabIndex={tabIndex}
      title={product.description}
      data-service={product.id}
      onClick={() => {
        if (!unavailable) onSelect();
      }}
      onKeyDown={onKeyDown}
      className={cn(
        'relative flex h-full w-full flex-col items-start rounded-xl border bg-card text-left transition-[border-color,box-shadow,background-color] outline-none',
        'focus-visible:ring-3 focus-visible:ring-ring/50',
        compact ? 'gap-1.5 p-2.5' : 'gap-2 p-3 sm:p-3.5',
        selected ? 'border-primary bg-primary/[0.04] shadow-[0_0_0_1px_var(--primary)]' : 'border-border',
        unavailable ? 'cursor-not-allowed' : !selected && 'hover:border-primary/40 hover:bg-accent/40',
        unavailable && !selected && 'opacity-60'
      )}
    >
      {selected ? (
        <span className="absolute right-2 top-2 grid size-5 place-items-center rounded-full bg-primary text-primary-foreground" aria-hidden>
          <Check className="size-3.5" strokeWidth={3} />
        </span>
      ) : null}
      <span
        className={cn(
          'grid shrink-0 place-items-center rounded-lg transition-colors',
          compact ? 'size-8' : 'size-10',
          unavailable ? 'bg-muted text-muted-foreground' : selected ? 'bg-primary text-primary-foreground' : 'bg-accent text-accent-foreground'
        )}
        aria-hidden
      >
        <Icon className={compact ? 'size-4' : 'size-5'} />
      </span>
      <span className="block w-full min-w-0 pr-5">
        <span className={cn('block font-medium leading-tight text-foreground', compact ? 'text-xs' : 'text-sm')}>{product.label}</span>
        <span className="mt-0.5 block text-xs tabular-nums text-muted-foreground">{SERVICE_DETAIL[product.id]}</span>
      </span>
      {unavailable ? (
        <span className="mt-auto inline-flex rounded-full bg-warning/10 px-2 py-0.5 text-[11px] font-medium text-warning">Not at this shop</span>
      ) : price ? (
        <span
          className={cn(
            'mt-auto inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums',
            selected ? 'bg-primary/10 text-primary' : 'bg-muted text-foreground'
          )}
        >
          {price}
        </span>
      ) : null}
    </button>
  );
}
