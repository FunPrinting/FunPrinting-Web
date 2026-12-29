import crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/ratelimit', () => ({
  appUpdateRateLimit: {},
  getClientIdentifier: () => '203.0.113.9',
  checkRateLimit: vi.fn(async () => null),
}));

import { GET } from '@/app/api/ota/manifest/route';
import { resetMobileReleaseCache } from '@/lib/mobileReleases/cache';
import type { OtaUpdate } from '@/lib/ota/manifest';

const INDEX_URL = 'https://github.com/FunPrinting/funprinting-mobile/releases/download/ota-index/index.json';
const RT = 'fp-runtime-a';

function update(id: string, createdAt: string, extra: Partial<OtaUpdate> = {}): OtaUpdate {
  const app = extra.app ?? 'customer';
  const runtimeVersion = extra.runtimeVersion ?? RT;
  const manifest = JSON.stringify({
    id,
    createdAt,
    runtimeVersion,
    launchAsset: { hash: 'h', key: 'k', contentType: 'application/javascript', url: `https://github.com/FunPrinting/funprinting-mobile/releases/download/ota-${app}-1/bundle-k.hbc` },
    assets: [],
    metadata: { app },
    extra: {},
  });
  return { id, app, platform: 'android', runtimeVersion, createdAt, releaseTag: `ota-${app}-1`, manifest, signature: null, disabled: false, ...extra };
}

let index: { version: number; updates: OtaUpdate[] } = { version: 1, updates: [] };
let indexStatus = 200;
const fetchMock = vi.fn(async (url: string) => {
  if (url !== INDEX_URL) throw new Error(`unexpected fetch ${url}`);
  if (indexStatus === 0) throw new Error('network down');
  return new Response(JSON.stringify(index), { status: indexStatus });
});

function req(headers: Record<string, string>, app = 'customer') {
  return new NextRequest(`http://localhost/api/ota/manifest?app=${app}`, {
    headers: { 'expo-protocol-version': '1', 'expo-platform': 'android', 'expo-runtime-version': RT, accept: 'multipart/mixed', ...headers },
  });
}

/** Minimal multipart/mixed parser (RFC 2046): parts with lower-cased headers and body. */
function parseMultipart(contentType: string, body: string) {
  const boundary = /boundary=([^;]+)/.exec(contentType)?.[1];
  if (!boundary) throw new Error('no boundary');
  const end = body.indexOf(`\r\n--${boundary}--`);
  expect(end).toBeGreaterThan(0);
  return body
    .slice(0, end + 2)
    .split(`--${boundary}\r\n`)
    .filter(Boolean)
    .map((raw) => {
      const sep = raw.indexOf('\r\n\r\n');
      const headers: Record<string, string> = {};
      for (const line of raw.slice(0, sep).split('\r\n')) {
        const i = line.indexOf(':');
        headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
      }
      return { headers, body: raw.slice(sep + 4).replace(/\r\n$/, '') };
    });
}

async function call(headers: Record<string, string> = {}, app = 'customer') {
  const res = await GET(req(headers, app));
  const text = await res.text();
  const ct = res.headers.get('content-type') || '';
  const parts = ct.startsWith('multipart/mixed') ? parseMultipart(ct, text) : [];
  const part = parts[0];
  const name = part ? /name="([^"]+)"/.exec(part.headers['content-disposition'])?.[1] : undefined;
  return { res, parts, part, name, json: part ? JSON.parse(part.body) : null };
}

beforeEach(() => {
  resetMobileReleaseCache();
  index = { version: 1, updates: [] };
  indexStatus = 200;
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});

describe('GET /api/ota/manifest', () => {
  it('serves the newest enabled update for the app and runtime as a protocol v1 multipart manifest', async () => {
    index.updates = [
      update('11111111-1111-4111-8111-111111111111', '2026-01-01T00:00:00.000Z'),
      update('33333333-3333-4333-8333-333333333333', '2026-03-01T00:00:00.000Z'),
      update('22222222-2222-4222-8222-222222222222', '2026-02-01T00:00:00.000Z'),
      update('44444444-4444-4444-8444-444444444444', '2026-04-01T00:00:00.000Z', { app: 'partner' }),
    ];
    const { res, parts, part, name, json } = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('expo-protocol-version')).toBe('1');
    expect(res.headers.get('expo-sfv-version')).toBe('0');
    expect(res.headers.get('cache-control')).toBe('private, max-age=0');
    expect(parts).toHaveLength(1);
    expect(name).toBe('manifest');
    expect(part.headers['content-type']).toMatch(/^application\/json/);
    expect(part.headers['expo-signature']).toBeUndefined();
    expect(json.id).toBe('33333333-3333-4333-8333-333333333333');
    // Served byte for byte as published (the signature covers this exact string)
    expect(part.body).toBe(index.updates[1].manifest);
    expect(json.launchAsset.url).toBe('https://github.com/FunPrinting/funprinting-mobile/releases/download/ota-customer-1/bundle-k.hbc');
  });

  it('answers noUpdateAvailable for another runtime, for iOS and when there is no index yet', async () => {
    index.updates = [update('11111111-1111-4111-8111-111111111111', '2026-01-01T00:00:00.000Z', { runtimeVersion: 'other' })];
    let r = await call();
    expect(r.name).toBe('directive');
    expect(r.json).toEqual({ type: 'noUpdateAvailable' });

    r = await call({ 'expo-platform': 'ios' });
    expect(r.json).toEqual({ type: 'noUpdateAvailable' });

    resetMobileReleaseCache();
    indexStatus = 404;
    r = await call();
    expect(r.json).toEqual({ type: 'noUpdateAvailable' });
  });

  it('answers noUpdateAvailable when the phone already runs the newest update', async () => {
    index.updates = [update('33333333-3333-4333-8333-333333333333', '2026-03-01T00:00:00.000Z')];
    const r = await call({ 'expo-current-update-id': '33333333-3333-4333-8333-333333333333'.toUpperCase() });
    expect(r.json).toEqual({ type: 'noUpdateAvailable' });
  });

  it('rolls back to the embedded code when every update for the runtime is disabled', async () => {
    index.updates = [
      update('11111111-1111-4111-8111-111111111111', '2026-01-01T00:00:00.000Z', { disabled: true, disabledAt: '2026-01-05T00:00:00.000Z' }),
      update('22222222-2222-4222-8222-222222222222', '2026-02-01T00:00:00.000Z', { disabled: true, disabledAt: '2026-02-03T10:00:00.000Z' }),
    ];
    const r = await call();
    expect(r.name).toBe('directive');
    expect(r.json).toEqual({ type: 'rollBackToEmbedded', parameters: { commitTime: '2026-02-03T10:00:00.000Z' } });
  });

  it('rolls back a phone running a disabled update even when an older enabled one exists', async () => {
    index.updates = [
      update('11111111-1111-4111-8111-111111111111', '2026-01-01T00:00:00.000Z'),
      update('22222222-2222-4222-8222-222222222222', '2026-02-01T00:00:00.000Z', { disabled: true }),
    ];
    const bad = await call({ 'expo-current-update-id': '22222222-2222-4222-8222-222222222222' });
    // No disabledAt: one second after the bad update, so the app treats the directive as newer
    expect(bad.json).toEqual({ type: 'rollBackToEmbedded', parameters: { commitTime: '2026-02-01T00:00:01.000Z' } });
    const fresh = await call();
    expect(fresh.name).toBe('manifest');
    expect(fresh.json.id).toBe('11111111-1111-4111-8111-111111111111');
  });

  it('signs manifests and directives with OTA_SIGNING_PRIVATE_KEY when the app expects a signature', async () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    vi.stubEnv('OTA_SIGNING_PRIVATE_KEY', pem.replace(/\n/g, '\\n'));
    index.updates = [update('33333333-3333-4333-8333-333333333333', '2026-03-01T00:00:00.000Z')];
    const expect_ = { 'expo-expect-signature': 'sig, keyid="main", alg="rsa-v1_5-sha256"' };

    for (const headers of [expect_, { ...expect_, 'expo-current-update-id': '33333333-3333-4333-8333-333333333333' }]) {
      const { part } = await call(headers);
      const m = /^sig="([^"]+)", keyid="main"$/.exec(part.headers['expo-signature']);
      expect(m).not.toBeNull();
      const ok = crypto.createVerify('RSA-SHA256').update(part.body, 'utf8').verify(publicKey, m![1], 'base64');
      expect(ok).toBe(true);
    }
  });

  it('uses the CI signature without a server key, and sends no parts when nothing can be signed', async () => {
    index.updates = [update('33333333-3333-4333-8333-333333333333', '2026-03-01T00:00:00.000Z', { signature: 'Y2k=' })];
    const sig = { 'expo-expect-signature': 'sig, keyid="main"' };
    const signed = await call(sig);
    expect(signed.part.headers['expo-signature']).toBe('sig="Y2k=", keyid="main"');

    const directive = await call({ ...sig, 'expo-current-update-id': '33333333-3333-4333-8333-333333333333' });
    expect(directive.res.status).toBe(204);
    expect(directive.res.headers.get('expo-protocol-version')).toBe('1');
  });

  it('falls back to the CI signature when OTA_SIGNING_PRIVATE_KEY is malformed', async () => {
    vi.stubEnv('OTA_SIGNING_PRIVATE_KEY', 'not a key');
    index.updates = [update('33333333-3333-4333-8333-333333333333', '2026-03-01T00:00:00.000Z', { signature: 'Y2k=' })];
    const sig = { 'expo-expect-signature': 'sig, keyid="main"' };
    const r = await call(sig);
    expect(r.res.status).toBe(200);
    expect(r.part.headers['expo-signature']).toBe('sig="Y2k=", keyid="main"');
    const directive = await call({ ...sig, 'expo-current-update-id': '33333333-3333-4333-8333-333333333333' });
    expect(directive.res.status).toBe(204);
  });

  it('answers single-part JSON to clients that do not accept multipart', async () => {
    index.updates = [update('33333333-3333-4333-8333-333333333333', '2026-03-01T00:00:00.000Z', { signature: 'Y2k=' })];
    const accept = 'application/expo+json, application/json, multipart/mixed;q=0';
    const res = await GET(req({ accept, 'expo-expect-signature': 'sig' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(res.headers.get('expo-signature')).toBe('sig="Y2k=", keyid="main"');
    expect(await res.text()).toBe(index.updates[0].manifest);
    // A directive cannot be sent in single-part form
    const none = await GET(req({ accept: 'application/json', 'expo-current-update-id': '33333333-3333-4333-8333-333333333333' }));
    expect(none.status).toBe(204);
    expect(none.headers.get('expo-protocol-version')).toBe('1');
  });

  it('keeps serving the cached index when GitHub is down, and noUpdateAvailable without one', async () => {
    index.updates = [update('33333333-3333-4333-8333-333333333333', '2026-03-01T00:00:00.000Z')];
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000);
    expect((await call()).json.id).toBe('33333333-3333-4333-8333-333333333333');
    now.mockReturnValue(1_000_000 + 120_000);
    indexStatus = 0;
    const stale = await call();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(stale.json.id).toBe('33333333-3333-4333-8333-333333333333');

    resetMobileReleaseCache();
    const empty = await call();
    expect(empty.res.status).toBe(200);
    expect(empty.json).toEqual({ type: 'noUpdateAvailable' });
  });

  it('rejects bad input', async () => {
    expect((await GET(req({}, 'student'))).status).toBe(400);
    expect((await GET(req({ 'expo-platform': 'web' }))).status).toBe(400);
    expect((await GET(req({ 'expo-protocol-version': '0' }))).status).toBe(406);
    expect((await GET(new NextRequest('http://localhost/api/ota/manifest?app=partner', { headers: { 'expo-platform': 'android' } }))).status).toBe(400);
  });
});
