'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Camera, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { parseShopCode } from '@/lib/order/serviceStep';

/*
 * The browser's BarcodeDetector (Shape Detection API: Chrome and Edge on Android, ChromeOS,
 * macOS; not in Firefox or iOS Safari). Not in TypeScript's DOM types yet.
 * No QR library on purpose: where BarcodeDetector is missing, the phone's own camera app
 * scans the poster's QR (it is a /s/<code> link) and the code can be typed in below.
 */
interface DetectedBarcode {
  rawValue: string;
}
interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<DetectedBarcode[]>;
}
interface BarcodeDetectorClass {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
  getSupportedFormats?: () => Promise<string[]>;
}

async function qrDetector(): Promise<BarcodeDetectorLike | null> {
  const Detector = (globalThis as { BarcodeDetector?: BarcodeDetectorClass }).BarcodeDetector;
  if (!Detector || !navigator.mediaDevices?.getUserMedia) return null;
  try {
    const formats = (await Detector.getSupportedFormats?.()) ?? ['qr_code'];
    return formats.includes('qr_code') ? new Detector({ formats: ['qr_code'] }) : null;
  } catch {
    return null;
  }
}

type CameraState = 'starting' | 'scanning' | 'unsupported' | 'denied' | 'failed';

const CAMERA_HINT: Record<Exclude<CameraState, 'starting' | 'scanning'>, string> = {
  unsupported: 'This browser can’t scan QR codes. Scan the poster with your phone’s camera app, or type the code printed under the QR.',
  denied: 'Camera access is blocked. Allow the camera for this site, or type the code printed under the QR.',
  failed: 'We couldn’t start the camera. Type the code printed under the QR instead.',
};

/**
 * "Scan shop QR": reads a shop poster's QR with the camera (BarcodeDetector) or takes the
 * 6-character code typed in, and hands the code to onCode.
 */
export function ScanShopDialog({ open, onOpenChange, onCode }: { open: boolean; onOpenChange: (open: boolean) => void; onCode: (code: string) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Scan the shop’s QR</DialogTitle>
          <DialogDescription>Point your camera at the FunPrinting poster at the counter.</DialogDescription>
        </DialogHeader>
        {open ? <Scanner onCode={onCode} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function Scanner({ onCode }: { onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [camera, setCamera] = useState<CameraState>('starting');
  const [notShop, setNotShop] = useState(false);
  const [typed, setTyped] = useState('');
  const [typedError, setTypedError] = useState('');
  const inputId = useId();
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    let done = false;
    (async () => {
      const detector = await qrDetector();
      if (done) return;
      if (!detector) return setCamera('unsupported');
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      } catch (e) {
        if (!done) setCamera(e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? 'denied' : 'failed');
        return;
      }
      if (done || !video.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      video.current.srcObject = stream;
      await video.current.play().catch(() => undefined);
      setCamera('scanning');
      let busy = false;
      timer = setInterval(async () => {
        const v = video.current;
        if (busy || done || !v || v.readyState < 2) return;
        busy = true;
        try {
          const found = await detector.detect(v);
          for (const b of found) {
            const code = parseShopCode(b.rawValue);
            if (code) {
              done = true;
              clearInterval(timer);
              stream?.getTracks().forEach((t) => t.stop());
              onCodeRef.current(code);
              return;
            }
          }
          setNotShop(found.length > 0);
        } catch {
          /* a frame that could not be read; try the next one */
        } finally {
          busy = false;
        }
      }, 300);
    })();
    return () => {
      done = true;
      clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const submit = () => {
    const code = parseShopCode(typed);
    if (!code) return setTypedError('Enter the 6 letters and numbers printed under the QR, e.g. K7M2QP.');
    onCode(code);
  };

  const showVideo = camera === 'starting' || camera === 'scanning';
  return (
    <div className="space-y-4">
      {showVideo ? (
        <div className="relative aspect-square w-full overflow-hidden rounded-xl bg-muted">
          <video ref={video} className="size-full object-cover" muted playsInline aria-label="Camera preview" />
          {camera === 'starting' ? (
            <span className="absolute inset-0 grid place-items-center text-sm text-muted-foreground">
              <span className="flex items-center gap-2">
                <Loader2 className="size-4 animate-spin" aria-hidden />
                Starting the camera…
              </span>
            </span>
          ) : (
            <span className="pointer-events-none absolute inset-[18%] rounded-2xl border-2 border-white/90 shadow-[0_0_0_999px_rgb(0_0_0/0.35)]" aria-hidden />
          )}
        </div>
      ) : (
        <div className="flex items-start gap-3 rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
          <Camera className="mt-0.5 size-5 shrink-0" aria-hidden />
          <p>{CAMERA_HINT[camera]}</p>
        </div>
      )}
      <p className="min-h-4 text-xs text-warning" role="status">
        {notShop ? 'That QR is not a FunPrinting shop code. Try the poster at the counter.' : ''}
      </p>
      <form
        className="space-y-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Label htmlFor={inputId}>Or type the shop code</Label>
        <div className="flex gap-2">
          <Input
            id={inputId}
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value.toUpperCase());
              setTypedError('');
            }}
            placeholder="K7M2QP"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={12}
            className="font-mono uppercase tracking-widest"
            aria-invalid={Boolean(typedError) || undefined}
            aria-describedby={typedError ? `${inputId}-error` : undefined}
          />
          <Button type="submit" className="h-9 shrink-0 px-4">
            Go
          </Button>
        </div>
        {typedError ? (
          <p id={`${inputId}-error`} className="text-xs text-destructive">
            {typedError}
          </p>
        ) : null}
      </form>
    </div>
  );
}
