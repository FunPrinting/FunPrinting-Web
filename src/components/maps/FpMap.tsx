'use client';

/**
 * FunPrinting's map: MapLibre GL with free OpenFreeMap tiles (same stack as CampusFleet, see
 * docs/MAPS.md). Client only and lazy: the MapLibre bundle is fetched with next/dynamic (no SSR) once
 * the map box scrolls near the viewport. If the map cannot load, the address and "Open in maps" links
 * are shown instead.
 *
 * Plain-data props (markers, centre, fallback text) so a server component can render it; the
 * callbacks are optional.
 */
import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { MapBoundary, MapFallback } from './MapBoundary';
import type { FpMapInnerProps } from './FpMapInner';
import type { FpMarker, LatLng } from '@/lib/maps/helpers';
import { reportThrown } from '@/lib/errorTracking/client';
import { cn } from '@/lib/utils';

const FpMapInner = dynamic(() => import('./FpMapInner'), { ssr: false, loading: () => <MapSkeleton /> });

function MapSkeleton() {
  return <div className="absolute inset-0 animate-pulse bg-muted" aria-hidden />;
}

export interface FpMapProps extends Omit<FpMapInnerProps, 'onError'> {
  /** CSS height of the map box (default 400px). */
  height?: number | string;
  className?: string;
  /** Shown with "Open in maps" links when the map cannot load. */
  fallbackAddress?: string;
  fallbackPoint?: LatLng | null;
  fallbackLabel?: string;
  /** Card under the map with the selected marker's name and price (default true when markers are clickable). */
  showSelectedCard?: boolean;
  /** Load the map right away instead of when it scrolls into view. */
  eager?: boolean;
  /** Shown over the map, inside its box (e.g. the tapped shop's details). Hides the card under the map. */
  overlay?: React.ReactNode;
}

/** True once the element is within 200 px of the viewport (or right away without IntersectionObserver). */
function useNearViewport(eager: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(eager);
  useEffect(() => {
    if (near) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return setNear(true);
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setNear(true);
        io.disconnect();
      }
    }, { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  return { ref, near };
}

export default function FpMap({
  height = 400,
  className,
  fallbackAddress,
  fallbackPoint,
  fallbackLabel,
  showSelectedCard,
  eager = false,
  overlay,
  ...props
}: FpMapProps) {
  const [failed, setFailed] = useState(false);
  const { ref, near } = useNearViewport(eager);
  const selected: FpMarker | undefined = props.selectedId ? props.markers?.find((m) => m.id === props.selectedId) : undefined;
  const showCard = !overlay && (showSelectedCard ?? Boolean(props.onMarkerClick)) && selected;
  const style = { height: typeof height === 'number' ? `${height}px` : height };
  const point = fallbackPoint ?? (props.markers?.length === 1 ? props.markers[0] : null) ?? props.pin ?? null;
  const fallback = <MapFallback address={fallbackAddress} point={point} label={fallbackLabel} style={style} className={className} />;

  if (failed) return fallback;
  return (
    <div className="space-y-2">
      <div ref={ref} data-testid="fp-map" style={style} className={cn('relative w-full overflow-hidden rounded-xl border bg-muted', className)}>
        <MapBoundary where="FpMap" fallback={fallback}>
          {near ? (
            <FpMapInner
              {...props}
              onError={(err) => {
                reportThrown(err, { level: 'warning', context: { where: 'map:FpMap' } });
                setFailed(true);
              }}
            />
          ) : (
            <MapSkeleton />
          )}
        </MapBoundary>
        {overlay}
      </div>
      {showCard ? (
        <div className="flex items-start justify-between gap-3 rounded-lg border bg-card px-3 py-2 text-sm" aria-live="polite">
          <div className="min-w-0">
            <p className="truncate font-medium">{selected.title}</p>
            {selected.subtitle ? <p className="truncate text-muted-foreground">{selected.subtitle}</p> : null}
          </div>
          {selected.priceLabel ? <span className="shrink-0 rounded bg-accent px-2 py-0.5 font-semibold text-accent-foreground">{selected.priceLabel}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

export type { FpMarker, LatLng };
