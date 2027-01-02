'use client';
import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { STEPS, stepIndex, type StepId, type StepInfo } from '@/lib/order/steps';

export type StepStatus = 'done' | 'active' | 'upcoming';

/** Id of a step's heading: the page moves focus there when the step opens. */
export const stepHeadingId = (id: StepId) => `order-step-${id}-title`;

/**
 * The progress bar at the top of /order: an ordered list, the active step marked with
 * aria-current="step". Steps the customer can already open are buttons.
 */
export function StepProgress({ active, done, canOpen, onOpen }: { active: StepId; done: Record<StepId, boolean>; canOpen: (id: StepId) => boolean; onOpen: (id: StepId) => void }) {
  const activeIndex = stepIndex(active);
  return (
    <nav aria-label="Order progress">
      <ol className="grid grid-cols-4 gap-2">
        {STEPS.map((s, i) => {
          const isActive = s.id === active;
          const isDone = done[s.id] && !isActive;
          const reached = i <= activeIndex || isDone;
          const label = (
            <>
              <span
                className={cn(
                  'grid size-8 shrink-0 place-items-center rounded-full text-sm font-semibold transition-colors',
                  isActive ? 'bg-primary text-primary-foreground ring-4 ring-primary/15' : isDone ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground'
                )}
                aria-hidden
              >
                {isDone ? <Check className="size-4" /> : s.n}
              </span>
              <span className={cn('min-w-0 text-xs leading-tight sm:text-sm', isActive ? 'font-semibold text-foreground' : reached ? 'text-foreground' : 'text-muted-foreground')}>
                <span className="sr-only">Step {s.n}: </span>
                {s.title}
                {isDone ? <span className="sr-only"> (done)</span> : null}
              </span>
            </>
          );
          return (
            <li key={s.id} aria-current={isActive ? 'step' : undefined} className="min-w-0">
              <div className={cn('mb-2.5 h-1.5 rounded-full', i <= activeIndex ? 'bg-primary' : isDone ? 'bg-primary/40' : 'bg-muted')} aria-hidden />
              {!isActive && canOpen(s.id) ? (
                <button type="button" onClick={() => onOpen(s.id)} className="flex w-full min-w-0 flex-col items-start gap-1.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-row sm:items-center sm:gap-2">
                  {label}
                </button>
              ) : (
                <div className="flex min-w-0 flex-col items-start gap-1.5 sm:flex-row sm:items-center sm:gap-2">{label}</div>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/**
 * One step of /order. Active: expanded. Done: a one-line summary with "Edit". Upcoming:
 * greyed title only. `persistent` stays mounted (hidden) while the step is closed, e.g. the
 * shop list, which keeps pricing the order.
 */
export function StepSection({
  step,
  status,
  summary,
  description,
  onEdit,
  children,
  persistent,
  footer,
  footerDesktopOnly,
}: {
  step: StepInfo;
  status: StepStatus;
  summary?: ReactNode;
  description?: ReactNode;
  onEdit?: () => void;
  children?: ReactNode;
  persistent?: ReactNode;
  footer?: ReactNode;
  /** The footer only has desktop buttons (phones use the bottom bar): no empty strip on phones. */
  footerDesktopOnly?: boolean;
}) {
  const active = status === 'active';
  const headingId = stepHeadingId(step.id);
  return (
    <section
      aria-labelledby={headingId}
      data-step={step.id}
      data-status={status}
      className={cn(
        'scroll-mt-24 rounded-2xl bg-card text-card-foreground transition-shadow',
        active ? 'shadow-sm ring-2 ring-primary/25' : 'ring-1 ring-foreground/10',
        status === 'upcoming' && 'bg-muted/30'
      )}
    >
      <div className={cn('flex items-center gap-3 px-4 sm:px-6', active ? 'pb-1 pt-5 sm:pt-6' : 'py-4')}>
        <span
          className={cn(
            'grid size-8 shrink-0 place-items-center rounded-full text-sm font-semibold',
            active ? 'bg-primary text-primary-foreground' : status === 'done' ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground'
          )}
          aria-hidden
        >
          {status === 'done' ? <Check className="size-4" /> : step.n}
        </span>
        <div className="min-w-0 flex-1">
          <h2
            id={headingId}
            tabIndex={-1}
            className={cn('font-heading leading-snug outline-none', active ? 'text-lg font-semibold sm:text-xl' : 'text-base font-medium', status === 'upcoming' && 'text-muted-foreground')}
          >
            <span className="sr-only">Step {step.n}: </span>
            {step.title}
          </h2>
          {active && description ? <p className="mt-0.5 text-sm text-muted-foreground">{description}</p> : null}
          {status === 'done' && summary ? <p className="truncate text-sm text-muted-foreground" data-testid={`step-${step.id}-summary`}>{summary}</p> : null}
        </div>
        {status === 'done' && onEdit ? (
          <Button variant="ghost" size="sm" className="shrink-0 text-primary" onClick={onEdit} aria-label={`Edit ${step.title.toLowerCase()}`}>
            Edit
          </Button>
        ) : null}
      </div>
      {active ? <div className="space-y-5 px-4 pb-5 pt-4 sm:px-6 sm:pb-6">{children}</div> : null}
      {persistent ? <div className={cn(active ? 'px-4 pb-5 sm:px-6 sm:pb-6' : 'hidden')}>{persistent}</div> : null}
      {active && footer ? <div className={cn('rounded-b-2xl border-t bg-muted/30 px-4 py-4 sm:px-6', footerDesktopOnly && 'max-lg:hidden')}>{footer}</div> : null}
    </section>
  );
}
