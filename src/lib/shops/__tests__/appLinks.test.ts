import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as assetLinksRoute } from '@/app/.well-known/assetlinks.json/route';
import { GET as aasaRoute } from '@/app/.well-known/apple-app-site-association/route';
import { middleware } from '@/middleware';

describe('/.well-known/assetlinks.json', () => {
  it('is JSON built from the Android env', async () => {
    vi.stubEnv('ANDROID_APP_PACKAGE', '');
    vi.stubEnv('ANDROID_SHA256_CERT_FINGERPRINTS', 'aa:bb:cc, DD:EE:FF');
    const res = assetLinksRoute();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(res.headers.get('location')).toBeNull();
    expect(await res.json()).toEqual([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: 'com.funprinting.customer', sha256_cert_fingerprints: ['AA:BB:CC', 'DD:EE:FF'] },
      },
    ]);
  });
  it('is an empty list until a fingerprint is configured', async () => {
    vi.stubEnv('ANDROID_SHA256_CERT_FINGERPRINTS', '');
    expect(await assetLinksRoute().json()).toEqual([]);
  });
});

describe('/.well-known/apple-app-site-association', () => {
  it('is JSON with /s/* and /orders/* for the team and bundle id', async () => {
    vi.stubEnv('APPLE_TEAM_ID', 'ABCDE12345');
    vi.stubEnv('IOS_BUNDLE_ID', 'com.example.app');
    const res = aasaRoute();
    expect(res.headers.get('content-type')).toBe('application/json');
    const json = await res.json();
    expect(json.applinks.details).toEqual([
      {
        appIDs: ['ABCDE12345.com.example.app'],
        appID: 'ABCDE12345.com.example.app',
        components: [{ '/': '/s/*' }, { '/': '/orders/*' }],
        paths: ['/s/*', '/orders/*'],
      },
    ]);
  });
  it('defaults the bundle id and lists no app without a team id', async () => {
    vi.stubEnv('APPLE_TEAM_ID', 'ABCDE12345');
    vi.stubEnv('IOS_BUNDLE_ID', '');
    expect((await aasaRoute().json()).applinks.details[0].appIDs).toEqual(['ABCDE12345.com.funprinting.customer']);
    vi.stubEnv('APPLE_TEAM_ID', '');
    expect((await aasaRoute().json()).applinks.details).toEqual([]);
  });
});

describe('middleware leaves deep links alone', () => {
  const run = (url: string) => middleware(new NextRequest(url, { headers: { host: new URL(url).host } }));
  it.each([
    'https://admin.funprinting.store/.well-known/apple-app-site-association',
    'https://admin.funprinting.store/.well-known/assetlinks.json',
    'https://admin.funprinting.store/s/AB3DEX',
    'https://www.funprinting.store/s/AB3DEX',
    'https://www.funprinting.store/.well-known/apple-app-site-association',
  ])('%s passes through (no redirect or rewrite)', (url) => {
    const res = run(url);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('x-middleware-rewrite')).toBeNull();
    expect(res.headers.get('x-middleware-next')).toBe('1');
  });
});
