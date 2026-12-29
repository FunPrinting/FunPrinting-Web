import { loadIndex } from '@/lib/ota/manifest';
import {
  APK_ASSET,
  assetText,
  latestRelease,
  legacyRepo,
  listReleases,
  mobileReleaseRepo,
  runtimeAsset,
  type MobileApp,
  type Release,
} from './github';

/**
 * Answer for GET /api/app/latest (docs/OTA.md, "Decision rule"). Pure decision in `decideAction`;
 * `getLatest` gathers the newest APK and OTA from GitHub.
 */

export interface LatestApk {
  version: string;
  url: string;
  runtimeVersion: string | null;
  notes: string;
  publishedAt: string;
  size: number;
}

export interface LatestAnswer {
  success: boolean;
  action: 'apk' | 'ota' | 'none';
  latestApk: LatestApk | null;
  ota: { available: boolean; updateId: string | null };
  reason?: string;
}

/** "v2.0.41" -> "2.0.41". */
export const versionFromTag = (tag: string) => tag.trim().replace(/^v/i, '');

/** Numeric dotted compare ("2.0.10" > "2.0.9"); missing parts count as 0, non-numeric parts as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.');
  const pb = b.split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = parseInt(pa[i] ?? '0', 10) || 0;
    const y = parseInt(pb[i] ?? '0', 10) || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

export function decideAction(latestApk: LatestApk | null, otaAvailable: boolean, runtime: string | null, version: string | null): LatestAnswer['action'] {
  if (latestApk) {
    if (latestApk.runtimeVersion && runtime) {
      if (latestApk.runtimeVersion !== runtime) return 'apk';
    } else if (version && compareVersions(latestApk.version, version) > 0) {
      return 'apk';
    }
  }
  return otaAvailable ? 'ota' : 'none';
}

const byPublishedDesc = (a: Release, b: Release) => (a.publishedAt < b.publishedAt ? 1 : a.publishedAt > b.publishedAt ? -1 : 0);

async function toLatestApk(release: Release, apkName: string, runtimeName: string | null): Promise<LatestApk | null> {
  const apk = release.assets.find((a) => a.name === apkName);
  if (!apk) return null;
  const rt = runtimeName ? release.assets.find((a) => a.name === runtimeName) : undefined;
  const runtimeVersion = rt ? (await assetText(rt.url)).trim().slice(0, 200) || null : null;
  return {
    version: versionFromTag(release.tag),
    url: apk.url,
    runtimeVersion,
    notes: release.body,
    publishedAt: release.publishedAt,
    size: apk.size,
  };
}

/**
 * Newest full (non-draft, non-prerelease) release of the mobile repo that has this app's APK; a
 * release may carry only one app. None there yet -> the legacy repo's latest release (no runtime file).
 */
export async function findLatestApk(app: MobileApp): Promise<LatestApk | null> {
  const apkName = APK_ASSET[app];
  const releases = (await listReleases(mobileReleaseRepo()))
    .filter((r) => !r.draft && !r.prerelease && r.assets.some((a) => a.name === apkName))
    .sort(byPublishedDesc);
  if (releases.length) return toLatestApk(releases[0], apkName, runtimeAsset(app));
  const legacy = await latestRelease(legacyRepo(app));
  return legacy ? toLatestApk(legacy, apkName, null) : null;
}

/** Newest enabled OTA update id for this app (android) and exact runtime, or null. */
export async function findOta(app: MobileApp, runtime: string | null): Promise<string | null> {
  if (!runtime) return null;
  const index = await loadIndex();
  const live = index.updates
    .filter((u) => u.app === app && u.platform === 'android' && u.runtimeVersion === runtime && !u.disabled)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  return live[0]?.id ?? null;
}

export async function getLatest(app: MobileApp, runtime: string | null, version: string | null): Promise<LatestAnswer> {
  try {
    const [latestApk, updateId] = await Promise.all([findLatestApk(app), findOta(app, runtime)]);
    return {
      success: true,
      action: decideAction(latestApk, Boolean(updateId), runtime, version),
      latestApk,
      ota: { available: Boolean(updateId), updateId },
    };
  } catch (err) {
    return {
      success: false,
      action: 'none',
      latestApk: null,
      ota: { available: false, updateId: null },
      reason: `Release information is unavailable right now (${(err as Error).message}).`,
    };
  }
}
