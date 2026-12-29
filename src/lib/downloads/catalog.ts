/**
 * Turns GitHub release lists into the files offered on /download.
 * Pure and client-safe: the GitHub lookups live in ./github.ts (server only).
 *
 * Apps and where their builds are published:
 *  - FunPrinting (Android):          FunPrinting.apk in the mobile repo, else the legacy customer repo
 *  - FunPrinting Partner (Android):  FunPrintingPartner.apk in the mobile repo, else the legacy partner repo
 *  - FunPrinting for desktop:        FunPrinting-Setup-<arch>.<exe|dmg|zip|AppImage> (electron-builder)
 *  - FunPrinting Partner for PC:     FunPrintingPartner-Setup[-<arch>].<exe|dmg|zip|AppImage>
 *
 * Each file "slot" (platform + architecture + file type) comes from the newest published,
 * non-prerelease release that has it, so a release that only shipped some builds (say, Windows
 * without macOS) doesn't hide the others.
 */

export type Os = 'android' | 'ios' | 'windows' | 'macos' | 'linux';
export type Arch = 'arm64' | 'x64' | 'ia32' | 'universal';
export type FileExt = 'apk' | 'exe' | 'dmg' | 'zip' | 'AppImage';

export interface DownloadFile {
  name: string;
  url: string;
  sizeBytes: number | null;
  os: Os;
  /** Null when the file name has no architecture (one build for the platform). */
  arch: Arch | null;
  ext: FileExt;
  /** Release tag the file comes from, e.g. "v1.0.52". */
  version: string;
  publishedAt: string | null;
}

/**
 * ok: at least one file. empty: GitHub answered but nothing is published yet.
 * unavailable: a lookup failed (GitHub down, rate limited) and nothing could be found.
 */
export type DownloadStatus = 'ok' | 'empty' | 'unavailable';

export interface AppDownloads {
  status: DownloadStatus;
  files: DownloadFile[];
  /** Releases page to send people to (the repo the files came from, when there are any). */
  releasesUrl: string;
}

export interface DownloadsCatalog {
  customer: { android: AppDownloads; desktop: AppDownloads };
  shop: { android: AppDownloads; desktop: AppDownloads };
}

export const CUSTOMER_APK = 'FunPrinting.apk';
export const PARTNER_APK = 'FunPrintingPartner.apk';
export const CUSTOMER_DESKTOP_PREFIX = 'FunPrinting';
export const PARTNER_DESKTOP_PREFIX = 'FunPrintingPartner';

export const DEFAULT_REPOS = {
  mobile: 'FunPrinting/funprinting-mobile',
  desktop: 'FunPrinting/funprinting-desktop',
  partnerDesktop: 'FunPrinting/partner-desktop',
  legacyPartner: 'FunPrinting/partner-mobile',
  legacyCustomer: 'FunPrinting/customer-mobile',
} as const;

export type RepoKey = keyof typeof DEFAULT_REPOS;

const REPO_RE = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;

/** "owner/repo", or a bare repo name in the FunPrinting org. Anything else falls back to `fallback`. */
export function parseRepo(raw: string | undefined | null, fallback: string): string {
  const v = (raw || '').trim();
  if (REPO_RE.test(v) && !v.includes('..')) return v;
  if (NAME_RE.test(v) && v !== '.' && v !== '..') return `FunPrinting/${v}`;
  return fallback;
}

export const releasesUrl = (repo: string) => `https://github.com/${repo}/releases`;

/** Only real release downloads of that exact repo are offered. */
export function isAllowedDownloadUrl(repo: string, url: unknown): url is string {
  if (typeof url !== 'string' || /[\s"'<>\\]/.test(url)) return false;
  const prefix = `https://github.com/${repo}/releases/download/`.toLowerCase();
  return url.toLowerCase().startsWith(prefix) && url.length > prefix.length;
}

// ── File name matching ─────────────────────────────────────────────────

export interface FileMatch {
  os: Os;
  arch: Arch | null;
  ext: FileExt;
}
export type AssetMatcher = (name: string) => FileMatch | null;

/** One exact APK name (case-insensitive). */
export const apkMatcher =
  (fileName: string): AssetMatcher =>
  (name) =>
    name.toLowerCase() === fileName.toLowerCase() ? { os: 'android', arch: null, ext: 'apk' } : null;

const ARCH_ALIASES: Record<string, Arch> = {
  x64: 'x64',
  amd64: 'x64',
  x86_64: 'x64',
  arm64: 'arm64',
  aarch64: 'arm64',
  ia32: 'ia32',
  x86: 'ia32',
  universal: 'universal',
};

const EXT_OS: Record<string, { os: Os; ext: FileExt }> = {
  exe: { os: 'windows', ext: 'exe' },
  dmg: { os: 'macos', ext: 'dmg' },
  zip: { os: 'macos', ext: 'zip' },
  appimage: { os: 'linux', ext: 'AppImage' },
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * electron-builder installers named `<prefix>-Setup[-<arch>].<ext>`.
 * Update metadata (.blockmap, latest*.yml, builder-debug.yml) and unknown architectures never match.
 */
export function desktopMatcher(prefix: string): AssetMatcher {
  const re = new RegExp(`^${escapeRe(prefix)}-Setup(?:-([A-Za-z0-9_]+))?\\.(exe|dmg|zip|appimage)$`, 'i');
  return (name) => {
    const m = re.exec(name);
    if (!m) return null;
    const target = EXT_OS[m[2].toLowerCase()];
    if (!m[1]) return { ...target, arch: null };
    const arch = ARCH_ALIASES[m[1].toLowerCase()];
    return arch ? { ...target, arch } : null;
  };
}

// ── Release selection ──────────────────────────────────────────────────

/** The parts of GitHub's release JSON we read. Everything is checked, nothing trusted. */
export interface GitHubRelease {
  tag_name?: unknown;
  published_at?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  assets?: unknown;
}

interface GitHubAsset {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
  state?: unknown;
}

const OS_ORDER: Os[] = ['android', 'ios', 'windows', 'macos', 'linux'];
const ARCH_ORDER: Record<Os, Array<Arch | null>> = {
  android: [null],
  ios: [null],
  windows: ['x64', null, 'arm64', 'ia32', 'universal'],
  macos: ['arm64', 'x64', 'universal', null],
  linux: ['x64', null, 'arm64', 'ia32', 'universal'],
};
const EXT_ORDER: FileExt[] = ['apk', 'exe', 'dmg', 'zip', 'AppImage'];

function compareFiles(a: DownloadFile, b: DownloadFile): number {
  return (
    OS_ORDER.indexOf(a.os) - OS_ORDER.indexOf(b.os) ||
    ARCH_ORDER[a.os].indexOf(a.arch) - ARCH_ORDER[b.os].indexOf(b.arch) ||
    EXT_ORDER.indexOf(a.ext) - EXT_ORDER.indexOf(b.ext)
  );
}

const time = (r: GitHubRelease) => {
  const t = typeof r.published_at === 'string' ? Date.parse(r.published_at) : NaN;
  return Number.isFinite(t) ? t : -Infinity;
};

/** Newest published, non-prerelease file for every slot (platform + arch + file type). */
export function pickFiles(repo: string, releases: readonly GitHubRelease[], match: AssetMatcher): DownloadFile[] {
  const published = releases
    .filter((r) => r && typeof r === 'object' && r.draft !== true && r.prerelease !== true && typeof r.tag_name === 'string' && r.tag_name.trim())
    .sort((a, b) => time(b) - time(a));
  const slots = new Map<string, DownloadFile>();
  for (const release of published) {
    if (!Array.isArray(release.assets)) continue;
    for (const asset of release.assets as GitHubAsset[]) {
      if (!asset || typeof asset !== 'object' || typeof asset.name !== 'string') continue;
      if (typeof asset.state === 'string' && asset.state !== 'uploaded') continue;
      if (!isAllowedDownloadUrl(repo, asset.browser_download_url)) continue;
      const found = match(asset.name);
      if (!found) continue;
      const slot = `${found.os}:${found.arch ?? '-'}:${found.ext}`;
      if (slots.has(slot)) continue;
      slots.set(slot, {
        name: asset.name,
        url: asset.browser_download_url,
        sizeBytes: typeof asset.size === 'number' && Number.isFinite(asset.size) && asset.size > 0 ? asset.size : null,
        ...found,
        version: (release.tag_name as string).trim(),
        publishedAt: typeof release.published_at === 'string' ? release.published_at : null,
      });
    }
  }
  return [...slots.values()].sort(compareFiles);
}

/** A repo's release list, or null when the lookup failed. A missing repo is an empty list. */
export type ReleaseLookup = GitHubRelease[] | null;

export interface Source {
  repo: string;
  lookup: ReleaseLookup;
}

/**
 * Files from the first source that has any (the primary repo, then its fallbacks).
 * Unavailable only when nothing was found and a lookup failed.
 */
export function resolveApp(sources: Source[], match: AssetMatcher): AppDownloads {
  for (const s of sources) {
    if (!s.lookup) continue;
    const files = pickFiles(s.repo, s.lookup, match);
    if (files.length) return { status: 'ok', files, releasesUrl: releasesUrl(s.repo) };
  }
  const failed = sources.find((s) => !s.lookup);
  return failed
    ? { status: 'unavailable', files: [], releasesUrl: releasesUrl(failed.repo) }
    : { status: 'empty', files: [], releasesUrl: releasesUrl(sources[0].repo) };
}

export type Repos = Record<RepoKey, string>;

/** Repos from env overrides (see env.template), each falling back to the default. */
export function readRepos(env: Record<string, string | undefined>): Repos {
  return {
    mobile: parseRepo(env.MOBILE_RELEASE_REPO, DEFAULT_REPOS.mobile),
    desktop: parseRepo(env.DESKTOP_RELEASE_REPO, DEFAULT_REPOS.desktop),
    partnerDesktop: parseRepo(env.PARTNER_DESKTOP_REPO, DEFAULT_REPOS.partnerDesktop),
    legacyPartner: parseRepo(env.LEGACY_PARTNER_REPO, DEFAULT_REPOS.legacyPartner),
    legacyCustomer: parseRepo(env.LEGACY_CUSTOMER_REPO, DEFAULT_REPOS.legacyCustomer),
  };
}

/** Every repo the catalog reads, without duplicates (an override may point two keys at one repo). */
export const reposToFetch = (repos: Repos): string[] => [...new Set(Object.values(repos))];

/** The whole catalog from one lookup per repo. Pure. */
export function buildCatalog(repos: Repos, lookups: ReadonlyMap<string, ReleaseLookup>): DownloadsCatalog {
  const src = (repo: string): Source => ({ repo, lookup: lookups.get(repo) ?? null });
  return {
    customer: {
      android: resolveApp([src(repos.mobile), src(repos.legacyCustomer)], apkMatcher(CUSTOMER_APK)),
      desktop: resolveApp([src(repos.desktop)], desktopMatcher(CUSTOMER_DESKTOP_PREFIX)),
    },
    shop: {
      android: resolveApp([src(repos.mobile), src(repos.legacyPartner)], apkMatcher(PARTNER_APK)),
      desktop: resolveApp([src(repos.partnerDesktop)], desktopMatcher(PARTNER_DESKTOP_PREFIX)),
    },
  };
}

// ── Display helpers ────────────────────────────────────────────────────

export function formatBytes(bytes: number | null): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatReleaseDate(iso: string | null): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(t));
}

const ARCH_LABEL: Record<Os, Partial<Record<Arch, string>>> = {
  android: {},
  ios: {},
  windows: { x64: 'Windows (64-bit)', arm64: 'Windows on Arm', ia32: 'Windows (32-bit)', universal: 'Windows' },
  macos: { arm64: 'Apple Silicon (M1 or newer)', x64: 'Intel Mac', universal: 'Any Mac' },
  linux: { x64: 'Linux (x64)', arm64: 'Linux (Arm64)', ia32: 'Linux (32-bit)', universal: 'Linux' },
};
const OS_LABEL: Record<Os, string> = { android: 'Android', ios: 'iPhone', windows: 'Windows', macos: 'Mac', linux: 'Linux' };

/** Button text, e.g. "Download for Apple Silicon (M1 or newer) (.dmg)". */
export function fileLabel(f: DownloadFile): string {
  const target = (f.arch && ARCH_LABEL[f.os][f.arch]) || OS_LABEL[f.os];
  return f.ext === 'apk' ? 'Download APK' : `Download for ${target} (.${f.ext})`;
}
