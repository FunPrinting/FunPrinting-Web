'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RotateCcw, RotateCw, Undo2, ZoomIn, ZoomOut } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import type { CropBox } from '@/lib/photo/contract';
import { cropSize, initialView, MAX_ZOOM, panView, rotated, rotateView, viewToCrop, zoomView, type CropView, type Size } from '@/lib/photo/cropMath';

/**
 * Fixed-aspect photo cropper. Drag (mouse, touch, pen) or arrow keys to move, slider / wheel /
 * pinch / + − to zoom, buttons to turn 90°. It only reports the crop box in SOURCE pixels
 * (after EXIF orientation and the chosen rotation); the server cuts the photo, so nothing is
 * re-encoded in the browser.
 *
 * Browsers show photos in their EXIF orientation (CSS image-orientation: from-image is the
 * default), so naturalWidth/naturalHeight here match the server's oriented size.
 */
export interface PhotoCropperProps {
  /** Object URL or data URL of the photo. */
  src: string;
  /** Photo width / height, e.g. 35 / 45. */
  aspect: number;
  /** Called with the crop on every change, and once when the image has loaded. */
  onChange: (crop: CropBox, natural: Size) => void;
  /** Accessible name, e.g. "Crop the front of the card". */
  label?: string;
  /** Draws a face oval (passport) or rounded card outline (ID card) as a guide. */
  guide?: 'face' | 'card' | 'none';
  className?: string;
}

/** Room around the frame where the rest of the photo shows through the dark mask. */
const PAD = 24;
const MAX_FRAME_H = 360;

export function PhotoCropper({ src, aspect, onChange, label = 'Crop the photo', guide = 'none', className }: PhotoCropperProps) {
  const stage = useRef<HTMLDivElement>(null);
  const [stageW, setStageW] = useState(0);
  const [loaded, setLoaded] = useState<{ src: string; size: Size } | null>(null);
  const natural = loaded?.src === src ? loaded.size : null;
  const [view, setView] = useState<CropView | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; zoom: number } | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Frame size on screen
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setStageW(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  let frameW = Math.max(0, stageW - 2 * PAD);
  let frameH = frameW / aspect;
  if (frameH > MAX_FRAME_H) {
    frameH = MAX_FRAME_H;
    frameW = frameH * aspect;
  }

  // New photo: start from the centred view. New shape: keep the view, clamped to fit
  useEffect(() => {
    setView(natural ? initialView(natural) : null);
  }, [natural]);
  useEffect(() => {
    if (natural) setView((v) => (v ? zoomView(v, natural, aspect, v.zoom) : v));
    // natural is handled by the effect above
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aspect]);

  useEffect(() => {
    if (natural && view) onChangeRef.current(viewToCrop(view, natural, aspect), natural);
  }, [view, natural, aspect]);

  const update = useCallback((fn: (v: CropView, n: Size) => CropView) => {
    if (!natural) return;
    setView((v) => (v ? fn(v, natural) : v));
  }, [natural]);

  const setZoom = (z: number) => update((v, n) => zoomView(v, n, aspect, z));
  const turn = (dir: 1 | -1) => update((v, n) => rotateView(v, n, aspect, dir));
  const reset = () => natural && setView(initialView(natural));

  const onPointerDown = (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2 && view) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: view.zoom };
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const next = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, next);
    if (pointers.current.size === 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const ratio = Math.hypot(a.x - b.x, a.y - b.y) / (pinch.current.dist || 1);
      setZoom(pinch.current.zoom * ratio);
    } else if (pointers.current.size === 1) {
      update((v, n) => panView(v, n, aspect, next.x - prev.x, next.y - prev.y, frameW || 1));
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
  };

  // Wheel zoom needs a non-passive listener so the page does not scroll
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      update((v, n) => zoomView(v, n, aspect, v.zoom * Math.exp(-e.deltaY / 500)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [update, aspect]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 40 : 8;
    const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (moves[e.key]) {
      e.preventDefault();
      const [dx, dy] = moves[e.key];
      update((v, n) => panView(v, n, aspect, dx, dy, frameW || 1));
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      update((v, n) => zoomView(v, n, aspect, v.zoom * 1.1));
    } else if (e.key === '-') {
      e.preventDefault();
      update((v, n) => zoomView(v, n, aspect, v.zoom / 1.1));
    } else if (e.key.toLowerCase() === 'r') {
      e.preventDefault();
      turn(e.shiftKey ? -1 : 1);
    }
  };

  // Where the image sits on screen
  let imgStyle: React.CSSProperties | undefined;
  if (natural && view && frameW) {
    const c = cropSize(natural, aspect, view);
    const s = frameW / c.width; // screen px per source px
    const r = rotated(natural, view.rotate);
    const boxW = r.width * s;
    const boxH = r.height * s;
    const left = PAD + frameW / 2 - view.cx * s;
    const top = PAD + frameH / 2 - view.cy * s;
    imgStyle = {
      width: natural.width * s,
      height: natural.height * s,
      left: left + boxW / 2,
      top: top + boxH / 2,
      transform: `translate(-50%, -50%) rotate(${view.rotate}deg)`,
    };
  }

  const L = 'pointer-events-none absolute size-4 border-white';
  return (
    <div className={cn('space-y-3', className)}>
      <div
        ref={stage}
        role="application"
        aria-roledescription="photo cropper"
        aria-label={`${label}. Drag or use the arrow keys to move, plus and minus to zoom, R to turn.`}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className="relative w-full cursor-grab touch-none select-none overflow-hidden rounded-xl bg-neutral-900 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 active:cursor-grabbing"
        style={{ height: frameH + 2 * PAD || 240 }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- local object URL, sized by the cropper */}
        <img
          src={src}
          alt=""
          draggable={false}
          onLoad={(e) => setLoaded({ src, size: { width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight } })}
          className={cn('pointer-events-none absolute max-w-none', !imgStyle && 'invisible')}
          style={imgStyle}
        />
        {frameW > 0 && (
          <div className="pointer-events-none absolute" style={{ left: PAD, top: PAD, width: frameW, height: frameH, boxShadow: '0 0 0 9999px rgba(0,0,0,0.6)' }}>
            {/* Rule-of-thirds grid */}
            <div className="absolute inset-0 border border-white/70" />
            {[1, 2].map((i) => (
              <div key={`v${i}`} className="absolute inset-y-0 w-px bg-white/35" style={{ left: `${(i * 100) / 3}%` }} />
            ))}
            {[1, 2].map((i) => (
              <div key={`h${i}`} className="absolute inset-x-0 h-px bg-white/35" style={{ top: `${(i * 100) / 3}%` }} />
            ))}
            {/* L-shaped corners */}
            <span className={cn(L, '-left-0.5 -top-0.5 border-l-4 border-t-4')} />
            <span className={cn(L, '-right-0.5 -top-0.5 border-r-4 border-t-4')} />
            <span className={cn(L, '-bottom-0.5 -left-0.5 border-b-4 border-l-4')} />
            <span className={cn(L, '-bottom-0.5 -right-0.5 border-b-4 border-r-4')} />
            {guide === 'face' && (
              // Passport rules: head (chin to crown) about 70-80 % of the photo height, centred
              <div className="absolute left-1/2 rounded-[50%] border-2 border-dashed border-white/70" style={{ width: '58%', height: '72%', top: '10%', transform: 'translateX(-50%)' }} />
            )}
            {guide === 'card' && <div className="absolute inset-[4%] rounded-lg border-2 border-dashed border-white/60" />}
          </div>
        )}
        {!imgStyle && <p className="absolute inset-0 grid place-items-center text-sm text-white/70">Loading photo…</p>}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="icon" onClick={() => turn(-1)} disabled={!view} aria-label="Turn left 90 degrees" title="Turn left">
          <RotateCcw />
        </Button>
        <Button type="button" variant="outline" size="icon" onClick={() => turn(1)} disabled={!view} aria-label="Turn right 90 degrees" title="Turn right">
          <RotateCw />
        </Button>
        <Button type="button" variant="outline" size="icon" onClick={() => view && setZoom(view.zoom / 1.2)} disabled={!view || view.zoom <= 1} aria-label="Zoom out" title="Zoom out">
          <ZoomOut />
        </Button>
        <input
          type="range"
          min={1}
          max={MAX_ZOOM}
          step={0.01}
          value={view?.zoom ?? 1}
          onChange={(e) => setZoom(Number(e.target.value))}
          disabled={!view}
          aria-label="Zoom"
          aria-valuetext={`${Math.round((view?.zoom ?? 1) * 100)} %`}
          className="h-2 min-w-24 flex-1 cursor-pointer accent-primary"
        />
        <Button type="button" variant="outline" size="icon" onClick={() => view && setZoom(view.zoom * 1.2)} disabled={!view || view.zoom >= MAX_ZOOM} aria-label="Zoom in" title="Zoom in">
          <ZoomIn />
        </Button>
        <Button type="button" variant="ghost" size="icon" onClick={reset} disabled={!view} aria-label="Reset crop" title="Reset">
          <Undo2 />
        </Button>
      </div>
    </div>
  );
}
