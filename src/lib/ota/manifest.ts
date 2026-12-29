import crypto from 'node:crypto';
import { cached } from '@/lib/mobileReleases/cache';
import { GitHubUnavailableError, mobileReleaseRepo, RELEASE_LIST_TTL_MS } from '@/lib/mobileReleases/github';

/**
 * Over-the-air JavaScript updates for the phone apps (Expo Updates protocol v1), served by
 * GET /api/ota/manifest. Same design as CampusFleet; contract in docs/OTA.md.
 *
 * The update list is the mobile repo's GitHub prerelease "ota-index" (asset index.json), written by
 * funprinting-mobile CI (scripts/ota-index.mjs). Each entry carries the exact manifest string; its
 * asset URLs point at the GitHub prerelease ota-<app>-<run>, so phones download files from GitHub.
 */

export interface OtaUpdate {
  id: string;
  app: string;
  platform: string;
  runtimeVersion: string;
  createdAt: string;
  releaseTag?: string;
  /** The manifest JSON exactly as signed and served. */
  manifest: string;
  /** CI signature of `manifest` (base64 RSA-SHA256), used when the server has no signing key. */
  signature?: string | null;
  disabled?: boolean;
  disabledAt?: string;
}

export interface OtaIndex {
  updates: OtaUpdate[];
}

export const otaIndexUrl = () => `https://github.com/${mobileReleaseRepo()}/releases/download/ota-index/index.json`;

function isUpdate(u: unknown): u is OtaUpdate {
  const x = u as OtaUpdate;
  return Boolean(x) && typeof x.id === 'string' && typeof x.app === 'string' && typeof x.platform === 'string'
    && typeof x.runtimeVersion === 'string' && typeof x.createdAt === 'string' && typeof x.manifest === 'string';
}

/** The index, cached 60 s with stale-on-error. No index published yet -> empty. GitHub down and nothing cached -> throws. */
export function loadIndex(): Promise<OtaIndex> {
  return cached('ota-index', RELEASE_LIST_TTL_MS, async () => {
    let res: Response;
    try {
      res = await fetch(otaIndexUrl(), { redirect: 'follow', cache: 'no-store', signal: AbortSignal.timeout(8000) });
    } catch (err) {
      throw new GitHubUnavailableError(`OTA index download failed: ${(err as Error).message}`);
    }
    if (res.status === 404) return { updates: [] };
    if (!res.ok) throw new GitHubUnavailableError(`OTA index answered ${res.status}`);
    const body = (await res.json()) as { updates?: unknown };
    if (!Array.isArray(body?.updates)) throw new GitHubUnavailableError('OTA index has no updates list');
    return { updates: body.updates.filter(isUpdate) };
  });
}

export type OtaChoice =
  | { kind: 'update'; update: OtaUpdate }
  /** The phone runs a disabled update, or every update for its runtime is disabled: go back to the APK's code. */
  | { kind: 'rollback'; commitTime: string }
  | { kind: 'none' };

const newestFirst = (a: OtaUpdate, b: OtaUpdate) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0);
const sameId = (a: string, b: string | null | undefined) => Boolean(b) && a.toLowerCase() === String(b).toLowerCase();

/**
 * rollBackToEmbedded is applied only when its commitTime is later than the running update's
 * createdAt (expo-updates selection policy), so use the rollback time, not the update's own time.
 */
function rollbackTime(u: OtaUpdate): string {
  if (u.disabledAt && !Number.isNaN(Date.parse(u.disabledAt))) return new Date(u.disabledAt).toISOString();
  const created = Date.parse(u.createdAt);
  return new Date((Number.isNaN(created) ? 0 : created) + 1000).toISOString();
}

/**
 * Newest enabled update for app + platform + runtime.
 * - The phone already runs it (expo-current-update-id) -> none.
 * - The phone runs a disabled update -> rollback (on its next launch it runs the APK's code, and the
 *   following check then offers the newest enabled update, if any). Serving an older update alone
 *   would not work: expo-updates only switches to an update newer than the one it runs.
 * - Only disabled updates for this runtime -> rollback (CampusFleet behaviour).
 */
export function chooseUpdate(index: OtaIndex | null, app: string, platform: string, runtimeVersion: string, currentUpdateId?: string | null): OtaChoice {
  const forRuntime = (index?.updates ?? [])
    .filter((u) => u.app === app && u.platform === platform && u.runtimeVersion === runtimeVersion)
    .sort(newestFirst);
  const running = forRuntime.find((u) => sameId(u.id, currentUpdateId));
  if (running?.disabled) return { kind: 'rollback', commitTime: rollbackTime(running) };
  const live = forRuntime.find((u) => !u.disabled);
  if (live) return sameId(live.id, currentUpdateId) ? { kind: 'none' } : { kind: 'update', update: live };
  if (forRuntime.length) {
    const times = forRuntime.map(rollbackTime).sort();
    return { kind: 'rollback', commitTime: times[times.length - 1] };
  }
  return { kind: 'none' };
}

/** multipart/mixed body with one part (manifest or directive). */
export function multipart(name: 'manifest' | 'directive', json: string, signature: string | null, boundary: string): string {
  const head = [`--${boundary}`, `content-disposition: form-data; name="${name}"`, 'content-type: application/json; charset=utf-8'];
  if (signature) head.push(`expo-signature: ${signature}`);
  return `${head.join('\r\n')}\r\n\r\n${json}\r\n--${boundary}--\r\n`;
}

/** expo-signature value (Expo SFV dictionary). keyid matches updates.codeSigningMetadata in the app config. */
export const signatureHeader = (sig: string) => `sig="${sig}", keyid="main"`;

/** OTA_SIGNING_PRIVATE_KEY as PEM; accepts "\n" escapes (single-line env values). */
export function signingKey(): string | null {
  const raw = process.env.OTA_SIGNING_PRIVATE_KEY?.trim();
  if (!raw) return null;
  return raw.includes('\\n') ? raw.replace(/\\n/g, '\n') : raw;
}

/** rsa-v1_5-sha256 signature (base64) of the exact body string. */
export function sign(body: string, privateKeyPem: string): string {
  return crypto.createSign('RSA-SHA256').update(body, 'utf8').sign(privateKeyPem, 'base64');
}
