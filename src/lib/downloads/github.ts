import 'server-only';
import { buildCatalog, readRepos, reposToFetch, type DownloadsCatalog, type GitHubRelease, type ReleaseLookup } from './catalog';

/**
 * GitHub release lookups for /download. Server only: GITHUB_TOKEN must never reach the browser.
 * Results are cached for 5 minutes (Next data cache), so a busy page makes ~12 GitHub calls an hour.
 * Nothing here throws: a failed lookup becomes null and the page shows "temporarily unavailable".
 */

export const GITHUB_API = 'https://api.github.com';
export const REVALIDATE_SECONDS = 300;
const TIMEOUT_MS = 8_000;

type Env = Record<string, string | undefined>;

const LOOPBACK_RE = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{2,5}$/;

/**
 * Base URL of the releases API. The e2e tests point it at a stub on this machine with
 * DOWNLOADS_GITHUB_STUB=1 + DOWNLOADS_GITHUB_API_URL=http://127.0.0.1:<port>. The override is
 * ignored unless both are set, the URL is loopback, and this isn't a Vercel production
 * deployment, so a stray variable can't redirect the lookups anywhere else. Download links are
 * still checked against https://github.com/<repo>/releases/download/ either way.
 */
export function apiBase(env: Env = process.env): { base: string; stub: boolean } {
  const url = (env.DOWNLOADS_GITHUB_API_URL || '').trim().replace(/\/+$/, '');
  const stub = env.DOWNLOADS_GITHUB_STUB === '1' && env.VERCEL_ENV !== 'production' && LOOPBACK_RE.test(url);
  return stub ? { base: url, stub: true } : { base: GITHUB_API, stub: false };
}

/** Published releases of one repo, newest first. [] when the repo has none (or doesn't exist yet), null when the lookup failed. */
export async function fetchReleases(repo: string, env: Env = process.env, fetchImpl: typeof fetch = fetch): Promise<ReleaseLookup> {
  const { base, stub } = apiBase(env);
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'FunPrinting-Web',
  };
  const token = (env.GITHUB_TOKEN || '').trim();
  if (token && !stub) headers.Authorization = `Bearer ${token}`;
  try {
    const res = await fetchImpl(`${base}/repos/${repo}/releases?per_page=30`, {
      headers,
      // The stub changes between tests; GitHub answers are cached for 5 minutes
      ...(stub ? { cache: 'no-store' as const } : { next: { revalidate: REVALIDATE_SECONDS } }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 404) return [];
    if (!res.ok) return null;
    const data: unknown = await res.json();
    return Array.isArray(data) ? (data.filter((r) => r && typeof r === 'object') as GitHubRelease[]) : null;
  } catch {
    return null;
  }
}

/** Everything /download offers. Never throws. */
export async function fetchDownloadsCatalog(env: Env = process.env, fetchImpl: typeof fetch = fetch): Promise<DownloadsCatalog> {
  const repos = readRepos(env);
  const list = reposToFetch(repos);
  const results = await Promise.all(list.map((repo) => fetchReleases(repo, env, fetchImpl)));
  return buildCatalog(repos, new Map(list.map((repo, i) => [repo, results[i]])));
}
