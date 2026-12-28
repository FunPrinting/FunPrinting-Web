/**
 * MapLibre GL JS loader for the browser maps (src/components/maps/**). Same stack as CampusFleet:
 * free OpenFreeMap vector tiles, no API key. Only imported from client components that are
 * themselves loaded with next/dynamic (ssr: false), so maplibre-gl never runs on the server.
 *
 * - The library is fetched with a dynamic import on first use; its web worker is served from our own
 *   origin (/vendor/, copied by scripts/copy-maplibre-worker.mjs).
 * - Light style "liberty", dark style "dark" when <html> has the `dark` class (followed live).
 * - Attribution (OpenFreeMap, OpenMapTiles, OpenStreetMap) is always shown, never collapsed.
 */
import type { Map as MLMap } from 'maplibre-gl';
import { MAP_ATTRIBUTION, styleUrlFor, type LatLng, type MapMode } from './helpers';

export type { MLMap };
export type MapLib = typeof import('maplibre-gl');

let libPromise: Promise<MapLib> | null = null;

/** Load MapLibre once per page (its CSS is imported by FpMapInner). */
export function loadMapLibre(): Promise<MapLib> {
  if (typeof window === 'undefined') return Promise.reject(new Error('The map runs in the browser only.'));
  if (libPromise) return libPromise;
  libPromise = import('maplibre-gl').then((mod) => {
    const lib = ((mod as unknown as { default?: MapLib }).default?.Map ? (mod as unknown as { default: MapLib }).default : mod) as MapLib;
    lib.setWorkerUrl(`${window.location.origin}/vendor/maplibre-gl-worker-${lib.getVersion()}.js`);
    return lib;
  });
  libPromise.catch(() => (libPromise = null));
  return libPromise;
}

export const documentIsDark = () => typeof document !== 'undefined' && document.documentElement.classList.contains('dark');

export interface CreateMapOptions {
  center: LatLng;
  zoom: number;
  /** + / − buttons. */
  navigation?: boolean;
  /** false: no scroll zoom / drag pan (small preview maps). */
  interactive?: boolean;
  isCancelled?: () => boolean;
}

/**
 * Create a map in `container` and resolve once the style has loaded. Rejects when WebGL is missing
 * or the style cannot be fetched (callers show their fallback).
 */
export async function createMap(container: HTMLElement, opts: CreateMapOptions): Promise<{ lib: MapLib; map: MLMap }> {
  const lib = await loadMapLibre();
  if (opts.isCancelled?.()) throw new Error('cancelled');
  let mode: MapMode = documentIsDark() ? 'dark' : 'light';
  const map = new lib.Map({
    container,
    style: styleUrlFor(mode),
    center: [opts.center.lng, opts.center.lat],
    zoom: opts.zoom,
    maxZoom: 19,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    cooperativeGestures: false,
    interactive: opts.interactive !== false,
  });
  map.touchZoomRotate.disableRotation();
  map.addControl(new lib.AttributionControl({ compact: false, customAttribution: MAP_ATTRIBUTION }), 'bottom-right');
  if (opts.navigation !== false && opts.interactive !== false) map.addControl(new lib.NavigationControl({ showCompass: false }), 'top-right');

  if (typeof MutationObserver !== 'undefined') {
    const observer = new MutationObserver(() => {
      const next: MapMode = documentIsDark() ? 'dark' : 'light';
      if (next === mode) return;
      mode = next;
      map.setStyle(styleUrlFor(mode));
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    map.once('remove', () => observer.disconnect());
  }

  await new Promise<void>((resolve, reject) => {
    // Only a failed style is fatal; a missing tile before the first frame is not.
    const onError = (e: { error?: { message?: string } }) => {
      if (map.isStyleLoaded()) return;
      map.off('error', onError);
      try {
        map.remove();
      } catch {}
      reject(new Error(e?.error?.message || 'the map style could not load'));
    };
    map.once('load', () => {
      map.off('error', onError);
      resolve();
    });
    map.on('error', onError);
  });
  return { lib, map };
}
