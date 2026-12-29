import type { Arch, DownloadFile, Os } from './catalog';

/**
 * Which device the visitor is on, from what the browser tells us. Pure, so it is unit tested;
 * the page gathers the inputs in the browser (see readDeviceSignals).
 */
export interface DeviceSignals {
  userAgent: string;
  /** navigator.userAgentData.platform (Chromium), e.g. "macOS", "Windows", "Android". */
  platform?: string | null;
  /** navigator.maxTouchPoints: iPadOS Safari claims to be a Mac but has a touch screen. */
  maxTouchPoints?: number;
  /** userAgentData.getHighEntropyValues(['architecture', 'bitness']) (Chromium), e.g. "arm" / "x86". */
  architecture?: string | null;
  bitness?: string | null;
  /** WebGL UNMASKED_RENDERER_WEBGL, e.g. "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, ...)". */
  gpuRenderer?: string | null;
}

export interface Device {
  /** Null when we can't tell (ChromeOS, bots, unusual browsers). */
  os: Os | null;
  /**
   * CPU when the browser gives it away. Macs: Safari and Firefox always report "Intel", so a Mac
   * is arm64 only with a positive hint (UA-CH architecture or an Apple GPU) and otherwise null.
   */
  arch: Arch | null;
}

export function detectDevice(s: DeviceSignals): Device {
  const ua = (s.userAgent || '').toLowerCase();
  const platform = (s.platform || '').toLowerCase();
  const touch = s.maxTouchPoints ?? 0;
  const os = detectOs(ua, platform, touch);
  return { os, arch: os ? detectArch(os, ua, s) : null };
}

function detectOs(ua: string, platform: string, touch: number): Os | null {
  if (platform === 'android' || ua.includes('android')) return 'android';
  if (platform === 'ios' || /iphone|ipad|ipod/.test(ua)) return 'ios';
  if (ua.includes('macintosh') && touch > 1) return 'ios'; // iPadOS "desktop site"
  if (platform === 'chrome os' || platform === 'chromeos' || /\bcros\b/.test(ua)) return null; // not "microsoft"
  if (platform === 'windows' || ua.includes('windows')) return 'windows';
  if (platform === 'macos' || ua.includes('macintosh') || ua.includes('mac os x')) return 'macos';
  if (platform === 'linux' || ua.includes('linux') || ua.includes('x11')) return 'linux';
  return null;
}

function detectArch(os: Os, ua: string, s: DeviceSignals): Arch | null {
  if (os === 'android' || os === 'ios') return null;
  const arch = (s.architecture || '').toLowerCase();
  const bits = (s.bitness || '').toLowerCase();
  if (arch === 'arm') return bits === '32' ? null : 'arm64';
  if (arch === 'x86') return bits === '32' ? 'ia32' : 'x64';
  if (os === 'macos') {
    const gpu = (s.gpuRenderer || '').toLowerCase();
    // Chrome/Firefox name the chip ("Apple M1", "Apple M3 Pro"); Intel Macs report Intel/AMD GPUs.
    // Safari says "Apple GPU" on every Mac, which tells us nothing.
    if (/\bapple m\d/.test(gpu)) return 'arm64';
    if (/intel|amd|radeon|nvidia/.test(gpu)) return 'x64';
    return null;
  }
  if (/aarch64|arm64/.test(ua)) return 'arm64';
  if (/x86_64|x64|win64|wow64|amd64/.test(ua)) return 'x64';
  return null;
}

/**
 * The one file to suggest for this device, or null when we can't be sure (e.g. a Mac whose chip
 * we couldn't tell, with separate Apple Silicon and Intel builds). `files` must be in catalog order.
 */
export function recommendFile(files: readonly DownloadFile[], device: Device): DownloadFile | null {
  if (!device.os) return null;
  const mine = files.filter((f) => f.os === device.os);
  if (!mine.length) return null;
  const any = mine.find((f) => f.arch === null || f.arch === 'universal');
  if (device.arch) return mine.find((f) => f.arch === device.arch) ?? any ?? null;
  if (any) return any;
  // Unknown CPU: Windows and Linux PCs are almost all x64; Macs are an even split, so don't guess
  if (device.os === 'macos') return new Set(mine.map((f) => f.arch)).size === 1 ? mine[0] : null;
  return mine.find((f) => f.arch === 'x64') ?? null;
}

/** Reads the signals in the browser. Every source is optional; failures just mean less detail. */
export async function readDeviceSignals(): Promise<DeviceSignals> {
  const nav = navigator as Navigator & {
    userAgentData?: { platform?: string; getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string; bitness?: string }> };
  };
  const signals: DeviceSignals = {
    userAgent: nav.userAgent,
    platform: nav.userAgentData?.platform ?? null,
    maxTouchPoints: nav.maxTouchPoints ?? 0,
  };
  try {
    const hints = await nav.userAgentData?.getHighEntropyValues?.(['architecture', 'bitness']);
    signals.architecture = hints?.architecture ?? null;
    signals.bitness = hints?.bitness ?? null;
  } catch {
    // not offered (Safari, Firefox) or refused
  }
  if (!signals.architecture && /macintosh/i.test(nav.userAgent)) signals.gpuRenderer = webglRenderer();
  return signals;
}

function webglRenderer(): string | null {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const value = gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}
