import { cached } from './cache';

/**
 * GitHub Releases access for the mobile update check (docs/OTA.md). Everything goes through the
 * 60 s cache in ./cache with stale-on-error. GITHUB_TOKEN is optional (raises the API limit from
 * 60 to 5000 requests per hour); downloads use public release URLs without the token.
 */

export const RELEASE_LIST_TTL_MS = 60_000;
/** Release assets never change once uploaded, so their text (runtime-<app>.txt) is kept for a day. */
const ASSET_TEXT_TTL_MS = 24 * 3600_000;
const TIMEOUT_MS = 8000;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export const DEFAULT_MOBILE_RELEASE_REPO = 'FunPrinting/funprinting-mobile';
export const DEFAULT_LEGACY_PARTNER_REPO = 'FunPrinting/partner-mobile';
export const DEFAULT_LEGACY_CUSTOMER_REPO = 'FunPrinting/customer-mobile';

function repoFromEnv(name: string, fallback: string): string {
  const v = process.env[name]?.trim();
  return v && REPO_RE.test(v) ? v : fallback;
}

export const mobileReleaseRepo = () => repoFromEnv('MOBILE_RELEASE_REPO', DEFAULT_MOBILE_RELEASE_REPO);
export const legacyRepo = (app: MobileApp) =>
  app === 'partner'
    ? repoFromEnv('LEGACY_PARTNER_REPO', DEFAULT_LEGACY_PARTNER_REPO)
    : repoFromEnv('LEGACY_CUSTOMER_REPO', DEFAULT_LEGACY_CUSTOMER_REPO);

export type MobileApp = 'customer' | 'partner';
export const MOBILE_APPS: readonly MobileApp[] = ['customer', 'partner'];
export const isMobileApp = (v: string | null): v is MobileApp => v === 'customer' || v === 'partner';

/** APK and runtime file names on a full release of the mobile repo. */
export const APK_ASSET: Record<MobileApp, string> = { customer: 'FunPrinting.apk', partner: 'FunPrintingPartner.apk' };
export const runtimeAsset = (app: MobileApp) => `runtime-${app}.txt`;

export interface ReleaseAsset {
  name: string;
  url: string;
  size: number;
}

export interface Release {
  tag: string;
  body: string;
  publishedAt: string;
  draft: boolean;
  prerelease: boolean;
  assets: ReleaseAsset[];
}

export class GitHubUnavailableError extends Error {}

interface ApiRelease {
  tag_name?: string;
  body?: string | null;
  published_at?: string | null;
  created_at?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: { name?: string; browser_download_url?: string; size?: number }[];
}

function slim(r: ApiRelease): Release {
  return {
    tag: String(r.tag_name ?? ''),
    // Release notes are shown in the app: cap their size
    body: String(r.body ?? '').slice(0, 4000),
    publishedAt: String(r.published_at ?? r.created_at ?? ''),
    draft: Boolean(r.draft),
    prerelease: Boolean(r.prerelease),
    assets: (r.assets ?? [])
      .filter((a) => a.name && a.browser_download_url)
      .map((a) => ({ name: String(a.name), url: String(a.browser_download_url), size: Number(a.size) || 0 })),
  };
}

function apiHeaders(): HeadersInit {
  const h: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'funprinting-web-update-check',
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) h.authorization = `Bearer ${token}`;
  return h;
}

/** GET a GitHub API path. 404 -> null (repo or release does not exist yet); other failures throw. */
async function api<T>(path: string): Promise<T | null> {
  let res: Response;
  try {
    res = await fetch(`https://api.github.com${path}`, { headers: apiHeaders(), cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    throw new GitHubUnavailableError(`GitHub request failed: ${(err as Error).message}`);
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new GitHubUnavailableError(`GitHub answered ${res.status} for ${path}`);
  return (await res.json()) as T;
}

/** Newest releases of a repo (drafts and prereleases included; callers filter). Missing repo -> []. */
export function listReleases(repo: string): Promise<Release[]> {
  return cached(`releases:${repo}`, RELEASE_LIST_TTL_MS, async () => {
    const list = await api<ApiRelease[]>(`/repos/${repo}/releases?per_page=50`);
    return Array.isArray(list) ? list.map(slim) : [];
  });
}

/** The repo's "latest" release (GitHub's choice: newest non-draft, non-prerelease), or null. */
export function latestRelease(repo: string): Promise<Release | null> {
  return cached(`latest:${repo}`, RELEASE_LIST_TTL_MS, async () => {
    const r = await api<ApiRelease>(`/repos/${repo}/releases/latest`);
    return r && typeof r === 'object' ? slim(r) : null;
  });
}

/** Download a (small, public) release asset as text. */
export function assetText(url: string, maxBytes = 4096): Promise<string> {
  return cached(`asset:${url}`, ASSET_TEXT_TTL_MS, async () => {
    let res: Response;
    try {
      res = await fetch(url, { redirect: 'follow', cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      throw new GitHubUnavailableError(`Download failed: ${(err as Error).message}`);
    }
    if (!res.ok) throw new GitHubUnavailableError(`Download answered ${res.status}`);
    return (await res.text()).slice(0, maxBytes);
  });
}
