import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/ratelimit', () => ({
  appUpdateRateLimit: {},
  getClientIdentifier: () => '203.0.113.9',
  checkRateLimit: vi.fn(async () => null),
}));

import { GET } from '@/app/api/app/latest/route';
import { resetMobileReleaseCache } from '@/lib/mobileReleases/cache';
import { compareVersions, decideAction } from '@/lib/mobileReleases/latest';

const API = 'https://api.github.com/repos';
const DL = 'https://github.com/FunPrinting/funprinting-mobile/releases/download';
const INDEX_URL = `${DL}/ota-index/index.json`;

interface Rel {
  tag_name: string;
  published_at: string;
  body?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets: { name: string; browser_download_url: string; size: number }[];
}

const asset = (tag: string, name: string, size = 1000) => ({ name, browser_download_url: `${DL}/${tag}/${name}`, size });

/** v2.0.<run> with the given variants; runtime file text is `rt-<app>-<run>`. */
function release(run: number, apps: ('customer' | 'partner')[], published: string, extra: Partial<Rel> = {}): Rel {
  const tag = `v2.0.${run}`;
  const assets = apps.flatMap((a) => [asset(tag, a === 'customer' ? 'FunPrinting.apk' : 'FunPrintingPartner.apk', 50_000_000 + run), asset(tag, `runtime-${a}.txt`, 64)]);
  return { tag_name: tag, published_at: published, body: `Notes ${run}`, assets, ...extra };
}

let mobileReleases: Rel[] | null = [];
let legacy: Record<string, Rel | null> = {};
let otaUpdates: unknown[] = [];
let down = false;

const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  if (down) throw new Error('network down');
  if (url === `${API}/FunPrinting/funprinting-mobile/releases?per_page=50`) {
    return mobileReleases ? Response.json(mobileReleases) : new Response('{"message":"Not Found"}', { status: 404 });
  }
  const latest = /^https:\/\/api\.github\.com\/repos\/(.+)\/releases\/latest$/.exec(url);
  if (latest) {
    const r = legacy[latest[1]];
    return r ? Response.json(r) : new Response('{}', { status: 404 });
  }
  if (url === INDEX_URL) return Response.json({ version: 1, updates: otaUpdates });
  const rt = /\/(v2\.0\.(\d+))\/runtime-(customer|partner)\.txt$/.exec(url);
  if (rt) return new Response(`rt-${rt[3]}-${rt[2]}\n`);
  throw new Error(`unexpected fetch ${url} ${JSON.stringify(init?.headers ?? {})}`);
});

async function call(qs: string) {
  const res = await GET(new NextRequest(`http://localhost/api/app/latest?${qs}`));
  return { status: res.status, data: await res.json() };
}

const ota = (id: string, app: string, runtimeVersion: string, createdAt: string, disabled = false) => ({
  id, app, platform: 'android', runtimeVersion, createdAt, manifest: '{}', signature: null, disabled,
});

beforeEach(() => {
  resetMobileReleaseCache();
  mobileReleases = [];
  legacy = {};
  otaUpdates = [];
  down = false;
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});

describe('decision helpers', () => {
  it('compares versions numerically', () => {
    expect(compareVersions('2.0.10', '2.0.9')).toBe(1);
    expect(compareVersions('2.0', '2.0.0')).toBe(0);
    expect(compareVersions('1.9.99', '2.0.0')).toBe(-1);
  });

  it('applies the rule: runtime when both are known, else version', () => {
    const apk = { version: '2.0.5', url: 'u', runtimeVersion: 'A', notes: '', publishedAt: '', size: 1 };
    expect(decideAction(apk, true, 'B', '2.0.9')).toBe('apk');
    expect(decideAction(apk, true, 'A', '1.0.0')).toBe('ota');
    expect(decideAction(apk, false, 'A', '1.0.0')).toBe('none');
    const noRt = { ...apk, runtimeVersion: null };
    expect(decideAction(noRt, false, 'A', '2.0.4')).toBe('apk');
    expect(decideAction(noRt, false, 'A', '2.0.5')).toBe('none');
    expect(decideAction(apk, false, null, '2.0.4')).toBe('apk');
    expect(decideAction(noRt, false, null, null)).toBe('none');
    expect(decideAction(null, true, 'A', null)).toBe('ota');
  });
});

describe('GET /api/app/latest', () => {
  it("answers 'apk' when the newest APK has another runtime", async () => {
    mobileReleases = [release(12, ['customer', 'partner'], '2026-03-01T00:00:00Z')];
    const { status, data } = await call('app=customer&platform=android&runtime=rt-customer-9&version=2.0.9');
    expect(status).toBe(200);
    expect(data).toEqual({
      success: true,
      action: 'apk',
      latestApk: {
        version: '2.0.12',
        url: `${DL}/v2.0.12/FunPrinting.apk`,
        runtimeVersion: 'rt-customer-12',
        notes: 'Notes 12',
        publishedAt: '2026-03-01T00:00:00Z',
        size: 50_000_012,
      },
      ota: { available: false, updateId: null },
    });
  });

  it("answers 'ota' when an enabled OTA exists for this exact runtime, else 'none'", async () => {
    mobileReleases = [release(12, ['customer', 'partner'], '2026-03-01T00:00:00Z')];
    otaUpdates = [
      ota('new-disabled', 'customer', 'rt-customer-12', '2026-03-03T00:00:00Z', true),
      ota('older-live', 'customer', 'rt-customer-12', '2026-03-02T00:00:00Z'),
      ota('other-rt', 'customer', 'rt-customer-1', '2026-03-04T00:00:00Z'),
      ota('partner-one', 'partner', 'rt-customer-12', '2026-03-05T00:00:00Z'),
    ];
    let r = await call('app=customer&runtime=rt-customer-12&version=2.0.12');
    expect(r.data.action).toBe('ota');
    expect(r.data.ota).toEqual({ available: true, updateId: 'older-live' });

    r = await call('app=partner&runtime=rt-partner-12&version=2.0.12');
    expect(r.data.action).toBe('none');
    expect(r.data.ota).toEqual({ available: false, updateId: null });
    expect(r.data.latestApk.url).toBe(`${DL}/v2.0.12/FunPrintingPartner.apk`);
  });

  it('uses the newest release that has the variant (variant-only releases)', async () => {
    mobileReleases = [
      release(15, ['partner'], '2026-04-01T00:00:00Z'),
      release(16, ['customer'], '2026-05-01T00:00:00Z', { prerelease: true }),
      release(14, ['customer'], '2026-03-15T00:00:00Z', { draft: true }),
      release(12, ['customer', 'partner'], '2026-03-01T00:00:00Z'),
    ];
    const customer = await call('app=customer&runtime=rt-customer-12&version=2.0.12');
    expect(customer.data.latestApk.version).toBe('2.0.12');
    expect(customer.data.action).toBe('none');
    const partner = await call('app=partner&runtime=rt-partner-12&version=2.0.12');
    expect(partner.data.latestApk).toMatchObject({ version: '2.0.15', runtimeVersion: 'rt-partner-15', url: `${DL}/v2.0.15/FunPrintingPartner.apk` });
    expect(partner.data.action).toBe('apk');
  });

  it('falls back to the legacy repos until the mobile repo has a release for the app (version compare, no runtime)', async () => {
    mobileReleases = null; // repo does not exist yet
    const pTag = 'v1.0.40';
    legacy['FunPrinting/partner-mobile'] = {
      tag_name: pTag,
      published_at: '2026-01-01T00:00:00Z',
      body: 'legacy',
      assets: [{ name: 'FunPrintingPartner.apk', browser_download_url: `https://github.com/FunPrinting/partner-mobile/releases/download/${pTag}/FunPrintingPartner.apk`, size: 42 }],
    };
    let r = await call('app=partner&runtime=whatever&version=1.0.39');
    expect(r.data).toMatchObject({ success: true, action: 'apk', latestApk: { version: '1.0.40', runtimeVersion: null, size: 42 } });
    r = await call('app=partner&runtime=whatever&version=1.0.40');
    expect(r.data.action).toBe('none');
    // customer-mobile has no release: nothing to offer
    r = await call('app=customer&runtime=x&version=1.0.0');
    expect(r.data).toMatchObject({ success: true, action: 'none', latestApk: null });
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toContain(`${API}/FunPrinting/customer-mobile/releases/latest`);
  });

  it('honours repo env overrides and sends GITHUB_TOKEN to the API only', async () => {
    vi.stubEnv('LEGACY_CUSTOMER_REPO', 'Acme/old-customer');
    vi.stubEnv('GITHUB_TOKEN', 'ghp_test');
    legacy['Acme/old-customer'] = {
      tag_name: 'v1.2.0',
      published_at: '2026-01-01T00:00:00Z',
      assets: [{ name: 'FunPrinting.apk', browser_download_url: 'https://github.com/Acme/old-customer/releases/download/v1.2.0/FunPrinting.apk', size: 7 }],
    };
    const r = await call('app=customer&version=1.1.0');
    expect(r.data.action).toBe('apk');
    const apiCall = fetchMock.mock.calls.find((c) => String(c[0]).startsWith(API));
    expect((apiCall![1]!.headers as Record<string, string>).authorization).toBe('Bearer ghp_test');
  });

  it('serves stale data when GitHub is down after a successful check', async () => {
    mobileReleases = [release(12, ['customer'], '2026-03-01T00:00:00Z')];
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(5_000_000);
    expect((await call('app=customer&runtime=rt-customer-9')).data.action).toBe('apk');
    const calls = fetchMock.mock.calls.length;
    // Within 60 s: from cache, no GitHub call
    now.mockReturnValue(5_000_000 + 30_000);
    await call('app=customer&runtime=rt-customer-9');
    expect(fetchMock.mock.calls.length).toBe(calls);
    // Expired and GitHub down: stale answer
    now.mockReturnValue(5_000_000 + 90_000);
    down = true;
    const r = await call('app=customer&runtime=rt-customer-9');
    expect(fetchMock.mock.calls.length).toBeGreaterThan(calls);
    expect(r.data).toMatchObject({ success: true, action: 'apk', latestApk: { version: '2.0.12' } });
  });

  it('never 500s when GitHub is down and nothing is cached', async () => {
    down = true;
    const r = await call('app=partner&runtime=a&version=1.0.0');
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ success: false, action: 'none', latestApk: null, ota: { available: false, updateId: null } });
    expect(r.data.reason).toMatch(/unavailable/);
  });

  it('does not 500 on GitHub API errors (rate limit)', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('{"message":"API rate limit exceeded"}', { status: 403 }));
    const r = await call('app=customer&runtime=a');
    expect(r.status).toBe(200);
    expect(r.data.success).toBe(false);
  });

  it("answers 'none' for iOS and 400 for a bad app", async () => {
    expect((await call('app=customer&platform=ios')).data).toEqual({ success: true, action: 'none', latestApk: null, ota: { available: false, updateId: null } });
    expect((await call('app=student')).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
