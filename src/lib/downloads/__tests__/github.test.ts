import { describe, expect, it, vi } from 'vitest';
import { apiBase, fetchDownloadsCatalog, fetchReleases } from '../github';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const partnerDesktopRelease = {
  tag_name: 'v1.0.109',
  published_at: '2026-12-28T18:54:53Z',
  draft: false,
  prerelease: false,
  assets: [
    {
      name: 'FunPrintingPartner-Setup.exe',
      size: 90_000_000,
      state: 'uploaded',
      browser_download_url: 'https://github.com/FunPrinting/partner-desktop/releases/download/v1.0.109/FunPrintingPartner-Setup.exe',
    },
  ],
};

describe('apiBase', () => {
  it('uses GitHub unless the e2e stub is explicitly enabled on loopback', () => {
    expect(apiBase({})).toEqual({ base: 'https://api.github.com', stub: false });
    expect(apiBase({ DOWNLOADS_GITHUB_API_URL: 'http://127.0.0.1:3199' })).toEqual({ base: 'https://api.github.com', stub: false });
    expect(apiBase({ DOWNLOADS_GITHUB_STUB: '1', DOWNLOADS_GITHUB_API_URL: 'http://127.0.0.1:3199/' })).toEqual({ base: 'http://127.0.0.1:3199', stub: true });
    expect(apiBase({ DOWNLOADS_GITHUB_STUB: '1', DOWNLOADS_GITHUB_API_URL: 'http://localhost:3199' }).stub).toBe(true);
    for (const url of ['https://evil.example', 'http://10.0.0.5:3199', 'http://127.0.0.1.evil.example:80', 'http://127.0.0.1']) {
      expect(apiBase({ DOWNLOADS_GITHUB_STUB: '1', DOWNLOADS_GITHUB_API_URL: url }).stub, url).toBe(false);
    }
    expect(apiBase({ DOWNLOADS_GITHUB_STUB: '1', DOWNLOADS_GITHUB_API_URL: 'http://127.0.0.1:3199', VERCEL_ENV: 'production' }).stub).toBe(false);
  });
});

describe('fetchReleases', () => {
  it('asks GitHub for the release list, cached for 5 minutes, with the token when set', async () => {
    const f = vi.fn(async () => json([partnerDesktopRelease]));
    const out = await fetchReleases('FunPrinting/partner-desktop', { GITHUB_TOKEN: 'tok' }, f as unknown as typeof fetch);
    expect(out).toHaveLength(1);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit & { next?: { revalidate: number } }];
    expect(url).toBe('https://api.github.com/repos/FunPrinting/partner-desktop/releases?per_page=30');
    expect(init.next).toEqual({ revalidate: 300 });
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('never sends the token to the stub and does not cache stub answers', async () => {
    const f = vi.fn(async () => json([]));
    await fetchReleases('A/b', { GITHUB_TOKEN: 'tok', DOWNLOADS_GITHUB_STUB: '1', DOWNLOADS_GITHUB_API_URL: 'http://127.0.0.1:3199' }, f as unknown as typeof fetch);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:3199/repos/A/b/releases?per_page=30');
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(init.cache).toBe('no-store');
  });

  it('treats a missing repo as no releases and every other failure as unknown', async () => {
    const call = (impl: () => Promise<Response>) => fetchReleases('A/b', {}, vi.fn(impl) as unknown as typeof fetch);
    expect(await call(async () => json({ message: 'Not Found' }, 404))).toEqual([]);
    expect(await call(async () => json({ message: 'rate limited' }, 403))).toBeNull();
    expect(await call(async () => json({ message: 'oops' }, 500))).toBeNull();
    expect(await call(async () => json({ not: 'a list' }))).toBeNull();
    expect(await call(async () => new Response('<html>', { status: 200 }))).toBeNull();
    expect(await call(async () => Promise.reject(new TypeError('fetch failed')))).toBeNull();
  });
});

describe('fetchDownloadsCatalog', () => {
  it('returns an unavailable catalog when GitHub is down, without throwing', async () => {
    const cat = await fetchDownloadsCatalog({}, (async () => Promise.reject(new Error('ENOTFOUND'))) as unknown as typeof fetch);
    expect([cat.customer.android, cat.customer.desktop, cat.shop.android, cat.shop.desktop].map((a) => a.status)).toEqual([
      'unavailable',
      'unavailable',
      'unavailable',
      'unavailable',
    ]);
  });

  it('fetches each repo once and builds the catalog', async () => {
    const f = vi.fn(async (url: string) => (url.includes('/partner-desktop/') ? json([partnerDesktopRelease]) : json({ message: 'Not Found' }, 404)));
    const cat = await fetchDownloadsCatalog({}, f as unknown as typeof fetch);
    expect(f).toHaveBeenCalledTimes(5);
    expect(cat.shop.desktop.status).toBe('ok');
    expect(cat.shop.desktop.files[0]).toMatchObject({ os: 'windows', arch: null, ext: 'exe', version: 'v1.0.109' });
    expect(cat.customer.desktop.status).toBe('empty');
  });
});
