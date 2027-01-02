'use client';
/**
 * "Get there" actions for the pickup shop: Google Maps directions and a Rapido ride.
 * Rapido cannot be told the drop location, so the Rapido link copies the shop's name and address
 * first (the click handler starts the copy before the link opens the app or store).
 */
import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Bike, Navigation } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { LatLng } from '@/lib/maps/helpers';
import { directionsUrl, hasDestination, platformFromUserAgent, rapidoLink, shopAddressText, type Platform } from '@/lib/maps/directions';

export const RAPIDO_COPIED_TOAST = 'Shop address copied — paste it as your drop in Rapido';

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the textarea copy (older browsers, permission denied)
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    el.remove();
    return ok;
  } catch {
    return false;
  }
}

/** The visitor's platform, known after mount (the server render assumes 'other'). */
function usePlatform(): Platform {
  const [platform, setPlatform] = useState<Platform>('other');
  useEffect(() => {
    setPlatform(platformFromUserAgent(navigator.userAgent, navigator.maxTouchPoints));
  }, []);
  return platform;
}

export function GetThere({
  name,
  address,
  point,
  className,
  size = 'sm',
}: {
  name?: string | null;
  address?: string | null;
  point?: LatLng | null;
  className?: string;
  size?: 'sm' | 'default';
}) {
  const platform = usePlatform();
  const dest = { name, address, point };
  if (!hasDestination(dest)) return null;
  const directions = directionsUrl(dest);
  const rapido = rapidoLink(platform);
  const label = name?.trim() || 'the shop';
  const onRapido = () => {
    const text = shopAddressText(dest) || label;
    void copyText(text).then((ok) => {
      if (ok) toast.success(RAPIDO_COPIED_TOAST, { id: 'rapido-copy', duration: 6000 });
      else toast(`Enter this as your drop in Rapido: ${text}`, { id: 'rapido-copy', duration: 8000 });
    });
  };
  return (
    <div className={cn('flex flex-wrap gap-2', className)} data-testid="get-there">
      {directions ? (
        <Button asChild variant="outline" size={size}>
          <a href={directions} target="_blank" rel="noopener noreferrer" aria-label={`Directions to ${label} in Google Maps (opens in a new tab)`}>
            <Navigation aria-hidden />Directions
          </a>
        </Button>
      ) : null}
      <Button asChild variant="outline" size={size}>
        <a
          href={rapido}
          onClick={onRapido}
          {...(platform === 'android' ? {} : { target: '_blank', rel: 'noopener noreferrer' })}
          aria-label={`Ride there with Rapido. Copies the address of ${label} to paste as your drop`}
          data-platform={platform}
        >
          <Bike aria-hidden />Ride there with Rapido
        </a>
      </Button>
    </div>
  );
}
