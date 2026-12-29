import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REPOS,
  apkMatcher,
  buildCatalog,
  desktopMatcher,
  fileLabel,
  formatBytes,
  isAllowedDownloadUrl,
  parseRepo,
  pickFiles,
  readRepos,
  reposToFetch,
  type GitHubRelease,
  type ReleaseLookup,
} from '../catalog';

const asset = (repo: string, tag: string, name: string, size = 1024 * 1024 * 50) => ({
  name,
  size,
  state: 'uploaded',
  browser_download_url: `https://github.com/${repo}/releases/download/${tag}/${name}`,
});

const release = (repo: string, tag: string, publishedAt: string, names: string[], extra: Partial<GitHubRelease> = {}): GitHubRelease => ({
  tag_name: tag,
  published_at: publishedAt,
  draft: false,
  prerelease: false,
  assets: names.map((n) => asset(repo, tag, n)),
  ...extra,
});

describe('desktopMatcher', () => {
  const customer = desktopMatcher('FunPrinting');
  const partner = desktopMatcher('FunPrintingPartner');

  it('matches electron-builder installers per platform and architecture', () => {
    expect(customer('FunPrinting-Setup-x64.exe')).toEqual({ os: 'windows', arch: 'x64', ext: 'exe' });
    expect(customer('FunPrinting-Setup-arm64.dmg')).toEqual({ os: 'macos', arch: 'arm64', ext: 'dmg' });
    expect(customer('FunPrinting-Setup-x64.dmg')).toEqual({ os: 'macos', arch: 'x64', ext: 'dmg' });
    expect(customer('FunPrinting-Setup-arm64.zip')).toEqual({ os: 'macos', arch: 'arm64', ext: 'zip' });
    expect(customer('FunPrinting-Setup-x86_64.AppImage')).toEqual({ os: 'linux', arch: 'x64', ext: 'AppImage' });
  });

  it('matches the partner app names published today (no architecture)', () => {
    expect(partner('FunPrintingPartner-Setup.exe')).toEqual({ os: 'windows', arch: null, ext: 'exe' });
    expect(partner('FunPrintingPartner-Setup.dmg')).toEqual({ os: 'macos', arch: null, ext: 'dmg' });
    expect(partner('FunPrintingPartner-Setup.AppImage')).toEqual({ os: 'linux', arch: null, ext: 'AppImage' });
  });

  it('skips update metadata, other apps and unknown architectures', () => {
    for (const name of [
      'FunPrinting-Setup-x64.exe.blockmap',
      'FunPrinting-Setup-arm64.dmg.blockmap',
      'latest.yml',
      'latest-mac.yml',
      'latest-linux.yml',
      'builder-debug.yml',
      'FunPrinting-Setup-mips.exe',
      'FunPrintingPartner-Setup.exe',
      'Other-Setup-x64.exe',
    ]) {
      expect(customer(name), name).toBeNull();
    }
    expect(partner('FunPrinting-Setup-x64.exe')).toBeNull();
  });
});

describe('apkMatcher', () => {
  it('matches one exact APK name', () => {
    expect(apkMatcher('FunPrinting.apk')('FunPrinting.apk')).toEqual({ os: 'android', arch: null, ext: 'apk' });
    expect(apkMatcher('FunPrinting.apk')('FunPrintingPartner.apk')).toBeNull();
    expect(apkMatcher('FunPrintingPartner.apk')('FunPrinting.apk')).toBeNull();
  });
});

describe('isAllowedDownloadUrl', () => {
  const repo = 'FunPrinting/partner-desktop';
  it('accepts only release downloads of that repo', () => {
    expect(isAllowedDownloadUrl(repo, 'https://github.com/FunPrinting/partner-desktop/releases/download/v1/a.exe')).toBe(true);
    expect(isAllowedDownloadUrl(repo, 'https://github.com/FunPrinting/partner-mobile/releases/download/v1/a.apk')).toBe(false);
    expect(isAllowedDownloadUrl(repo, 'http://github.com/FunPrinting/partner-desktop/releases/download/v1/a.exe')).toBe(false);
    expect(isAllowedDownloadUrl(repo, 'https://evil.example/FunPrinting/partner-desktop/releases/download/v1/a.exe')).toBe(false);
    expect(isAllowedDownloadUrl(repo, 'https://github.com/FunPrinting/partner-desktop/releases/download/v1/a b.exe')).toBe(false);
    expect(isAllowedDownloadUrl(repo, 42)).toBe(false);
  });
});

describe('pickFiles', () => {
  const repo = 'FunPrinting/partner-desktop';
  const match = desktopMatcher('FunPrintingPartner');

  it('takes each file from the newest published release that has it', () => {
    const releases = [
      release(repo, 'v1.0.108', '2026-12-21T04:23:52Z', ['FunPrintingPartner-Setup.AppImage', 'FunPrintingPartner-Setup.dmg', 'FunPrintingPartner-Setup.exe', 'latest.yml']),
      release(repo, 'v1.0.109', '2026-12-28T18:54:53Z', ['FunPrintingPartner-Setup.AppImage', 'FunPrintingPartner-Setup.exe', 'FunPrintingPartner-Setup.exe.blockmap', 'builder-debug.yml']),
    ];
    const files = pickFiles(repo, releases, match);
    expect(files.map((f) => [f.name, f.version])).toEqual([
      ['FunPrintingPartner-Setup.exe', 'v1.0.109'],
      ['FunPrintingPartner-Setup.dmg', 'v1.0.108'],
      ['FunPrintingPartner-Setup.AppImage', 'v1.0.109'],
    ]);
    expect(files[0].publishedAt).toBe('2026-12-28T18:54:53Z');
    expect(files[0].sizeBytes).toBe(50 * 1024 * 1024);
  });

  it('ignores drafts, prereleases, unfinished uploads and links to other repos', () => {
    const releases: GitHubRelease[] = [
      release(repo, 'v2.0.0-beta', '2027-01-03T00:00:00Z', ['FunPrintingPartner-Setup.exe'], { prerelease: true }),
      release(repo, 'v2.0.0', '2027-01-02T00:00:00Z', ['FunPrintingPartner-Setup.exe'], { draft: true }),
      {
        tag_name: 'v1.9.0',
        published_at: '2027-01-01T00:00:00Z',
        assets: [
          { ...asset(repo, 'v1.9.0', 'FunPrintingPartner-Setup.exe'), state: 'starter' },
          asset('Someone/else', 'v1.9.0', 'FunPrintingPartner-Setup.dmg'),
        ],
      },
      release(repo, 'v1.0.0', '2026-01-01T00:00:00Z', ['FunPrintingPartner-Setup.exe']),
    ];
    expect(pickFiles(repo, releases, match).map((f) => `${f.name}@${f.version}`)).toEqual(['FunPrintingPartner-Setup.exe@v1.0.0']);
  });

  it('orders Mac builds Apple Silicon first, then Intel, .dmg before .zip', () => {
    const r = 'FunPrinting/funprinting-desktop';
    const files = pickFiles(
      r,
      [release(r, 'v1.0.0', '2027-01-01T00:00:00Z', ['FunPrinting-Setup-x64.zip', 'FunPrinting-Setup-x64.dmg', 'FunPrinting-Setup-arm64.zip', 'FunPrinting-Setup-arm64.dmg', 'FunPrinting-Setup-x64.exe'])],
      desktopMatcher('FunPrinting'),
    );
    expect(files.map((f) => f.name)).toEqual([
      'FunPrinting-Setup-x64.exe',
      'FunPrinting-Setup-arm64.dmg',
      'FunPrinting-Setup-arm64.zip',
      'FunPrinting-Setup-x64.dmg',
      'FunPrinting-Setup-x64.zip',
    ]);
    expect(fileLabel(files[1])).toBe('Download for Apple Silicon (M1 or newer) (.dmg)');
  });
});

describe('buildCatalog', () => {
  const repos = readRepos({});
  const mobile = (tag: string, names: string[]) => [release(DEFAULT_REPOS.mobile, tag, '2027-01-05T00:00:00Z', names)];

  const lookups = (entries: Partial<Record<string, ReleaseLookup>>) =>
    new Map(reposToFetch(repos).map((r) => [r, r in entries ? (entries[r] as ReleaseLookup) : []]));

  it('uses the combined mobile repo for both APKs when it has them', () => {
    const cat = buildCatalog(
      repos,
      lookups({
        [DEFAULT_REPOS.mobile]: mobile('v2.0.0', ['FunPrinting.apk', 'FunPrintingPartner.apk']),
        [DEFAULT_REPOS.legacyPartner]: [release(DEFAULT_REPOS.legacyPartner, 'v1.0.52', '2026-12-28T00:00:00Z', ['FunPrintingPartner.apk'])],
      }),
    );
    expect(cat.customer.android).toMatchObject({ status: 'ok', releasesUrl: 'https://github.com/FunPrinting/funprinting-mobile/releases' });
    expect(cat.customer.android.files.map((f) => f.name)).toEqual(['FunPrinting.apk']);
    expect(cat.shop.android.files.map((f) => `${f.name}@${f.version}`)).toEqual(['FunPrintingPartner.apk@v2.0.0']);
  });

  it('falls back to the legacy repos when the mobile repo lacks an APK or does not exist', () => {
    const cat = buildCatalog(
      repos,
      lookups({
        [DEFAULT_REPOS.mobile]: mobile('v2.0.0', ['FunPrinting.apk']),
        [DEFAULT_REPOS.legacyPartner]: [release(DEFAULT_REPOS.legacyPartner, 'v1.0.52', '2026-12-28T00:00:00Z', ['FunPrintingPartner.apk'])],
      }),
    );
    expect(cat.shop.android).toMatchObject({ status: 'ok', releasesUrl: 'https://github.com/FunPrinting/partner-mobile/releases' });
    expect(cat.shop.android.files[0].version).toBe('v1.0.52');

    const missing = buildCatalog(
      repos,
      lookups({ [DEFAULT_REPOS.legacyCustomer]: [release(DEFAULT_REPOS.legacyCustomer, 'v0.9.0', '2026-10-01T00:00:00Z', ['FunPrinting.apk'])] }),
    );
    expect(missing.customer.android).toMatchObject({ status: 'ok', releasesUrl: 'https://github.com/FunPrinting/customer-mobile/releases' });
  });

  it('is empty when GitHub answered but nothing is published, unavailable when a lookup failed', () => {
    const empty = buildCatalog(repos, lookups({}));
    expect(empty.customer.android.status).toBe('empty');
    expect(empty.customer.desktop).toEqual({ status: 'empty', files: [], releasesUrl: 'https://github.com/FunPrinting/funprinting-desktop/releases' });

    const down = buildCatalog(repos, new Map());
    for (const app of [down.customer.android, down.customer.desktop, down.shop.android, down.shop.desktop]) {
      expect(app.status).toBe('unavailable');
      expect(app.files).toEqual([]);
    }
  });

  it('a failed primary lookup still offers the fallback repo', () => {
    const cat = buildCatalog(
      repos,
      lookups({
        [DEFAULT_REPOS.mobile]: null,
        [DEFAULT_REPOS.legacyPartner]: [release(DEFAULT_REPOS.legacyPartner, 'v1.0.52', '2026-12-28T00:00:00Z', ['FunPrintingPartner.apk'])],
      }),
    );
    expect(cat.shop.android.status).toBe('ok');
    expect(cat.customer.android.status).toBe('unavailable');
  });
});

describe('repo overrides', () => {
  it('accepts owner/repo or a bare FunPrinting repo name, else the default', () => {
    expect(parseRepo('Me/my-fork', 'X/y')).toBe('Me/my-fork');
    expect(parseRepo(' partner-desktop-v2 ', 'X/y')).toBe('FunPrinting/partner-desktop-v2');
    for (const bad of ['', '   ', '../../etc', 'a/b/c', 'https://github.com/a/b', 'a b', '..']) {
      expect(parseRepo(bad, 'X/y'), bad).toBe('X/y');
    }
  });

  it('reads every override from env', () => {
    expect(
      readRepos({
        MOBILE_RELEASE_REPO: 'A/m',
        DESKTOP_RELEASE_REPO: 'A/d',
        PARTNER_DESKTOP_REPO: 'A/pd',
        LEGACY_PARTNER_REPO: 'A/lp',
        LEGACY_CUSTOMER_REPO: 'A/lc',
      }),
    ).toEqual({ mobile: 'A/m', desktop: 'A/d', partnerDesktop: 'A/pd', legacyPartner: 'A/lp', legacyCustomer: 'A/lc' });
    expect(readRepos({})).toEqual(DEFAULT_REPOS);
    expect(reposToFetch(readRepos({ LEGACY_PARTNER_REPO: 'FunPrinting/funprinting-mobile' }))).toHaveLength(4);
  });
});

describe('formatBytes', () => {
  it('formats sizes and hides unknown ones', () => {
    expect(formatBytes(52_428_800)).toBe('50.0 MB');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(null)).toBeNull();
    expect(formatBytes(0)).toBeNull();
  });
});
