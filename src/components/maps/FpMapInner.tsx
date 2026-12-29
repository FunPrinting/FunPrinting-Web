'use client';

/**
 * The MapLibre map behind FpMap and PinPicker. Browser only: FpMap loads this file with
 * next/dynamic (ssr: false). Markers are DOM elements, so they survive a light / dark style switch.
 */
import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useRef, useState } from 'react';
import type { Marker } from 'maplibre-gl';
import { createMap, type MapLib, type MLMap } from '@/lib/maps/maplibre';
import { cameraFor, DEFAULT_CENTER, isValidLatLng, safePadding, type FpMarker, type LatLng } from '@/lib/maps/helpers';

export interface FpMapInnerProps {
  markers?: FpMarker[];
  selectedId?: string | null;
  onMarkerClick?: (marker: FpMarker) => void;
  userLocation?: LatLng | null;
  /** Fit the view to the markers whenever the set of markers changes (default true). */
  fitToMarkers?: boolean;
  /** Start position when there is nothing to fit to. */
  center?: LatLng | null;
  zoom?: number;
  /** false: a still preview (no pan / zoom), e.g. the shop page. */
  interactive?: boolean;
  /** Draggable pin (PinPicker). Tapping the map moves it too. */
  pin?: LatLng | null;
  onPinChange?: (p: LatLng) => void;
  ariaLabel?: string;
  /** Called when the map cannot load; the parent shows its fallback. */
  onError: (error: Error) => void;
}

const PIN_PATH = 'M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z';

function pinSvg(color: string, size: number, selected: boolean): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" style="display:block;filter:drop-shadow(0 2px 2px rgb(0 0 0 / .35))"><path d="${PIN_PATH}" fill="${color}" stroke="${selected ? '#111827' : '#ffffff'}" stroke-width="${selected ? 1.6 : 1}"/></svg>`;
}

/** Shop: coloured pin with a price pill. Delivery point: round dot with a ring. Text is set with textContent. */
function markerElement(m: FpMarker, selected: boolean, clickable: boolean): HTMLElement {
  const el = document.createElement(clickable ? 'button' : 'div');
  if (clickable) (el as HTMLButtonElement).type = 'button';
  el.className = 'fp-marker';
  el.dataset.kind = m.kind;
  el.setAttribute('aria-label', [m.kind === 'deliveryPoint' ? `Delivery point ${m.title}` : m.title, m.priceLabel].filter(Boolean).join(', '));
  if (selected) el.setAttribute('aria-pressed', 'true');
  el.title = m.title;
  el.style.cssText = `display:flex;flex-direction:column;align-items:center;background:none;border:0;padding:0;cursor:${clickable ? 'pointer' : 'default'};transform-origin:bottom center;${selected ? 'transform:scale(1.25);' : ''}`;
  const color = m.color || '#10b981';
  if (m.priceLabel && m.kind === 'shop') {
    const pill = document.createElement('span');
    pill.textContent = m.priceLabel;
    pill.style.cssText = `font:600 11px/1.4 ui-sans-serif,system-ui,sans-serif;color:#111827;background:#fff;border:1px solid ${selected ? '#111827' : 'rgb(0 0 0 / .15)'};border-radius:9999px;padding:0 6px;margin-bottom:1px;white-space:nowrap;box-shadow:0 1px 2px rgb(0 0 0 / .2)`;
    el.appendChild(pill);
  }
  if (m.kind === 'deliveryPoint') {
    const dot = document.createElement('span');
    dot.style.cssText = `display:block;width:18px;height:18px;border-radius:9999px;background:#fff;border:4px solid ${color};box-shadow:0 0 0 ${selected ? 2 : 1}px ${selected ? '#111827' : 'rgb(0 0 0 / .25)'};box-sizing:border-box`;
    el.appendChild(dot);
  } else {
    const icon = document.createElement('span');
    icon.innerHTML = pinSvg(color, 34, selected);
    el.appendChild(icon);
  }
  return el;
}

function userDotElement(): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('aria-label', 'Your location');
  el.setAttribute('role', 'img');
  el.style.cssText = 'width:16px;height:16px;border-radius:9999px;background:#2563eb;border:3px solid #fff;box-shadow:0 0 0 6px rgb(37 99 235 / .2);box-sizing:border-box;pointer-events:none';
  return el;
}

function dropPinElement(): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('aria-label', 'Selected location. Drag to move.');
  el.style.cssText = 'cursor:grab;color:var(--primary,#4f46e5)';
  el.innerHTML = pinSvg('currentColor', 40, false);
  return el;
}

export default function FpMapInner({
  markers = [],
  selectedId,
  onMarkerClick,
  userLocation,
  fitToMarkers = true,
  center,
  zoom = 13,
  interactive = true,
  pin,
  onPinChange,
  ariaLabel = 'Map',
  onError,
}: FpMapInnerProps) {
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const libRef = useRef<MapLib | null>(null);
  const markerRefs = useRef(new Map<string, Marker>());
  const userRef = useRef<Marker | null>(null);
  const pinRef = useRef<Marker | null>(null);
  const [ready, setReady] = useState(false);

  // Latest callbacks without rebuilding the map.
  const cb = useRef({ onMarkerClick, onPinChange, onError });
  cb.current = { onMarkerClick, onPinChange, onError };
  const pinMode = Boolean(onPinChange);

  useEffect(() => {
    let alive = true;
    const el = box.current;
    const placed = markerRefs.current;
    if (!el) return;
    const first = markers.find(isValidLatLng);
    const start = (isValidLatLng(pin) && pin) || (isValidLatLng(center) && center) || first || (isValidLatLng(userLocation) && userLocation) || DEFAULT_CENTER;
    createMap(el, { center: start, zoom: pinMode ? 16 : zoom, interactive, isCancelled: () => !alive })
      .then(({ lib, map }) => {
        if (!alive) return map.remove();
        libRef.current = lib;
        mapRef.current = map;
        if (pinMode) {
          map.on('click', (e) => {
            const p = { lat: Number(e.lngLat.lat.toFixed(6)), lng: Number(e.lngLat.lng.toFixed(6)) };
            pinRef.current?.setLngLat([p.lng, p.lat]);
            cb.current.onPinChange?.(p);
          });
        }
        setReady(true);
      })
      .catch((err: Error) => {
        if (alive && err?.message !== 'cancelled') cb.current.onError(err instanceof Error ? err : new Error(String(err)));
      });
    return () => {
      alive = false;
      placed.forEach((m) => m.remove());
      placed.clear();
      userRef.current = null;
      pinRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
      setReady(false);
    };
    // The map is built once; the effects below apply later prop changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Markers (rebuilt when they or the selection change; the lists are short).
  const markerKey = markers.map((m) => `${m.id}@${m.lat},${m.lng}|${m.priceLabel ?? ''}|${m.color ?? ''}`).join(';');
  useEffect(() => {
    const map = mapRef.current;
    const lib = libRef.current;
    if (!ready || !map || !lib) return;
    markerRefs.current.forEach((m) => m.remove());
    markerRefs.current.clear();
    // Selected last so it draws on top.
    const ordered = [...markers].sort((a, b) => Number(a.id === selectedId) - Number(b.id === selectedId));
    for (const m of ordered) {
      const clickable = Boolean(cb.current.onMarkerClick);
      const el = markerElement(m, m.id === selectedId, clickable);
      if (clickable) {
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          cb.current.onMarkerClick?.(m);
        });
      }
      markerRefs.current.set(m.id, new lib.Marker({ element: el, anchor: 'bottom' }).setLngLat([m.lng, m.lat]).addTo(map));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, markerKey, selectedId]);

  // Fit the view when the set of places changes.
  const placesKey = markers.map((m) => `${m.lat.toFixed(5)},${m.lng.toFixed(5)}`).sort().join(';');
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !fitToMarkers || pinMode) return;
    const cam = cameraFor(markers.length ? markers : [userLocation ?? null], 15);
    if (!cam) return;
    if (cam.kind === 'center') map.jumpTo({ center: [cam.center.lng, cam.center.lat], zoom: Math.max(map.getZoom(), cam.zoom) });
    else {
      const c = map.getContainer();
      map.fitBounds(cam.bounds, { padding: safePadding(56, c.clientWidth, c.clientHeight), maxZoom: 16, duration: 0 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, placesKey, fitToMarkers, pinMode]);

  // User location dot.
  useEffect(() => {
    const map = mapRef.current;
    const lib = libRef.current;
    if (!ready || !map || !lib) return;
    if (!isValidLatLng(userLocation)) {
      userRef.current?.remove();
      userRef.current = null;
      return;
    }
    if (!userRef.current) userRef.current = new lib.Marker({ element: userDotElement() }).setLngLat([userLocation.lng, userLocation.lat]).addTo(map);
    else userRef.current.setLngLat([userLocation.lng, userLocation.lat]);
  }, [ready, userLocation?.lat, userLocation?.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  // Draggable pin.
  useEffect(() => {
    const map = mapRef.current;
    const lib = libRef.current;
    if (!ready || !map || !lib || !pinMode) return;
    if (!isValidLatLng(pin)) {
      pinRef.current?.remove();
      pinRef.current = null;
      return;
    }
    if (!pinRef.current) {
      const marker = new lib.Marker({ element: dropPinElement(), anchor: 'bottom', draggable: true }).setLngLat([pin.lng, pin.lat]).addTo(map);
      marker.on('dragend', () => {
        const ll = marker.getLngLat();
        cb.current.onPinChange?.({ lat: Number(ll.lat.toFixed(6)), lng: Number(ll.lng.toFixed(6)) });
      });
      pinRef.current = marker;
      if (!map.getBounds().contains([pin.lng, pin.lat])) map.jumpTo({ center: [pin.lng, pin.lat], zoom: Math.max(map.getZoom(), 15) });
      return;
    }
    const cur = pinRef.current.getLngLat();
    if (Math.abs(cur.lat - pin.lat) > 1e-6 || Math.abs(cur.lng - pin.lng) > 1e-6) {
      pinRef.current.setLngLat([pin.lng, pin.lat]);
    }
    // Keep the pin in view (search result, "use my location").
    if (!map.getBounds().contains([pin.lng, pin.lat])) map.easeTo({ center: [pin.lng, pin.lat], zoom: Math.max(map.getZoom(), 15), duration: 300 });
  }, [ready, pinMode, pin?.lat, pin?.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div
      ref={box}
      role={interactive ? 'application' : 'img'}
      aria-label={ariaLabel}
      data-testid="fp-map-canvas"
      data-ready={ready ? 'true' : 'false'}
      // Explicit size: MapLibre adds .maplibregl-map { position: relative }, which overrides
      // "absolute inset-0" and would leave the box 0 px tall (the map then draws nowhere)
      className="absolute inset-0 h-full w-full"
    />
  );
}
