'use client';

import React from 'react';
import { MapPin } from 'lucide-react';
import { reportThrown } from '@/lib/errorTracking/client';
import { addressMapLink, externalMapLinks, isValidLatLng, type LatLng } from '@/lib/maps/helpers';
import { cn } from '@/lib/utils';

/**
 * Shown instead of a map that cannot load (no WebGL, tiles blocked, script failed): the address and
 * links that open the place in a maps app.
 */
export function MapFallback({
  address,
  point,
  label,
  className,
  style,
}: {
  address?: string;
  point?: LatLng | null;
  label?: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const links = isValidLatLng(point) ? externalMapLinks(point, label) : null;
  const addressLink = !links && address ? addressMapLink(label ? `${label}, ${address}` : address) : null;
  return (
    <div
      role="status"
      data-testid="fp-map-fallback"
      style={style}
      className={cn('flex min-h-[120px] w-full flex-col items-center justify-center gap-2 rounded-xl border bg-muted/40 p-4 text-center text-sm text-muted-foreground', className)}
    >
      <MapPin className="size-5" aria-hidden />
      <p>The map could not load.</p>
      {address ? <p className="text-foreground">{address}</p> : null}
      {links ? (
        <p className="flex flex-wrap justify-center gap-x-3 gap-y-1">
          <a href={links.google} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline-offset-4 hover:underline">
            Open in Google Maps
          </a>
          <a href={links.apple} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline-offset-4 hover:underline">
            Apple Maps
          </a>
        </p>
      ) : addressLink ? (
        <a href={addressLink} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline-offset-4 hover:underline">
          Open in maps
        </a>
      ) : null}
    </div>
  );
}

/**
 * Keeps a map failure from taking down the page. React error boundaries must be classes.
 */
export class MapBoundary extends React.Component<{ children: React.ReactNode; fallback: React.ReactNode; where: string }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    reportThrown(error, { level: 'warning', context: { where: `map:${this.props.where}` } });
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
