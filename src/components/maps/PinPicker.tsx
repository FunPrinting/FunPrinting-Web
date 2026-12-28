'use client';

/**
 * Pick a place on the map: search an address (on submit only, never as you type: Nominatim policy),
 * "Use my location", tap the map or drag the pin. After the pin moves, the address at the pin is
 * looked up (/api/geo/reverse-geocode) and handed to onAddress so the form can fill its fields.
 */
import { useEffect, useRef, useState } from 'react';
import { Loader2, LocateFixed, Search } from 'lucide-react';
import FpMap from './FpMap';
import { reverseGeocodeClient, searchAddress, type GeoAddress, type GeoResult } from '@/lib/geo/client';
import { isValidLatLng, type LatLng } from '@/lib/maps/helpers';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export interface PinPickerProps {
  value: LatLng | null;
  onChange: (p: LatLng) => void;
  /** Address found for the pin (search result or reverse lookup). */
  onAddress?: (address: GeoAddress, label: string) => void;
  /** Where the map starts when there is no pin yet. */
  initialCenter?: LatLng | null;
  height?: number | string;
  /** Prefix for element ids (two pickers on one page). */
  idPrefix?: string;
}

/** Time the pin must rest before its address is looked up (dragging, several taps). */
const REVERSE_DEBOUNCE_MS = 600;

export default function PinPicker({ value, onChange, onAddress, initialCenter, height = 300, idPrefix = 'pin' }: PinPickerProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<GeoResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [locating, setLocating] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [addressLabel, setAddressLabel] = useState<string | null>(null);
  const lastSearch = useRef('');
  const reverseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reverseSeq = useRef(0);
  const onAddressRef = useRef(onAddress);
  onAddressRef.current = onAddress;

  useEffect(() => () => {
    if (reverseTimer.current) clearTimeout(reverseTimer.current);
  }, []);

  /** Move the pin; look up its address unless we already know it (search result). */
  const place = (p: LatLng, known?: GeoResult) => {
    onChange(p);
    if (reverseTimer.current) clearTimeout(reverseTimer.current);
    const seq = ++reverseSeq.current;
    if (known) {
      setAddressLabel(known.label);
      onAddressRef.current?.(known.address, known.label);
      return;
    }
    reverseTimer.current = setTimeout(async () => {
      try {
        const r = await reverseGeocodeClient(p);
        if (seq !== reverseSeq.current) return;
        setAddressLabel(r?.label ?? null);
        if (r) onAddressRef.current?.(r.address, r.label);
      } catch {
        if (seq === reverseSeq.current) setAddressLabel(null);
      }
    }, REVERSE_DEBOUNCE_MS);
  };

  const search = async (e: React.FormEvent | React.KeyboardEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (q.length < 2 || searching) return;
    // The same text again: show the results we have (no second request).
    if (q === lastSearch.current && results) return;
    lastSearch.current = q;
    setSearching(true);
    setMessage(null);
    try {
      const found = await searchAddress(q);
      setResults(found);
      if (!found.length) setMessage('No places found. Try adding the area or city, or place the pin on the map.');
    } catch (err) {
      setResults(null);
      lastSearch.current = '';
      setMessage(err instanceof Error ? err.message : 'Address search failed.');
    } finally {
      setSearching(false);
    }
  };

  const locate = () => {
    if (!navigator.geolocation) return setMessage('Your browser can’t share its location. Search or place the pin on the map.');
    setLocating(true);
    setMessage(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        place({ lat: Number(pos.coords.latitude.toFixed(6)), lng: Number(pos.coords.longitude.toFixed(6)) });
      },
      () => {
        setLocating(false);
        setMessage('Allow location access, or search the address / place the pin on the map.');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  return (
    <div className="space-y-3">
      {/* Not a <form>: PinPicker sits inside other forms. Enter or the button searches. */}
      <div className="flex gap-2" role="search">
        <label htmlFor={`${idPrefix}-search`} className="sr-only">Search an address</label>
        <Input
          id={`${idPrefix}-search`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void search(e);
          }}
          placeholder="Search an address or place"
          maxLength={200}
          autoComplete="off"
        />
        <Button type="button" variant="outline" onClick={search} disabled={searching || query.trim().length < 2}>
          {searching ? <Loader2 className="animate-spin" /> : <Search />}
          Search
        </Button>
        <Button type="button" variant="outline" onClick={locate} disabled={locating} title="Use my location">
          {locating ? <Loader2 className="animate-spin" /> : <LocateFixed />}
          <span className="hidden sm:inline">Use my location</span>
          <span className="sr-only sm:hidden">Use my location</span>
        </Button>
      </div>

      {results?.length ? (
        <div className="rounded-lg border">
          <ul className="max-h-48 divide-y overflow-y-auto text-sm">
            {results.map((r, i) => (
              <li key={`${r.lat},${r.lng},${i}`}>
                <button
                  type="button"
                  className="w-full px-3 py-2 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                  onClick={() => {
                    setResults(null);
                    place({ lat: r.lat, lng: r.lng }, r);
                  }}
                >
                  {r.label}
                </button>
              </li>
            ))}
          </ul>
          <p className="border-t px-3 py-1 text-[11px] text-muted-foreground">Search by OpenStreetMap</p>
        </div>
      ) : null}
      {message ? <p className="text-sm text-muted-foreground" role="status">{message}</p> : null}

      <FpMap
        eager
        height={height}
        pin={isValidLatLng(value) ? value : null}
        onPinChange={(p) => place(p)}
        center={isValidLatLng(value) ? value : initialCenter ?? null}
        ariaLabel="Map. Tap the map or drag the pin to set the location."
        fallbackPoint={isValidLatLng(value) ? value : null}
      />
      <p className="text-xs text-muted-foreground">
        {isValidLatLng(value)
          ? `${addressLabel ? `${addressLabel} · ` : ''}${value.lat.toFixed(5)}, ${value.lng.toFixed(5)}. Drag the pin to fine-tune.`
          : 'Tap the map, search, or use your location to drop the pin.'}
      </p>
    </div>
  );
}
