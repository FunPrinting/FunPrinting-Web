import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { isMobileApp } from '@/lib/mobileReleases/github';
import { chooseUpdate, loadIndex, multipart, sign, signatureHeader, signingKey, type OtaChoice } from '@/lib/ota/manifest';
import { appUpdateRateLimit, checkRateLimit, getClientIdentifier } from '@/lib/ratelimit';
import { withRequestLogger } from '@/lib/logger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PLATFORMS = new Set(['android', 'ios']);
const COMMON = {
  'expo-protocol-version': '1',
  'expo-sfv-version': '0',
  'cache-control': 'private, max-age=0',
} as const;

/**
 * GET /api/ota/manifest?app=customer|partner: Expo Updates protocol v1 endpoint for the phone apps
 * (docs/OTA.md). Request headers: expo-protocol-version 1, expo-platform, expo-runtime-version
 * (native fingerprint), optional expo-current-update-id and expo-expect-signature.
 *
 * 200 multipart/mixed with one part:
 *   manifest   newest enabled update for app + platform + runtime
 *   directive  rollBackToEmbedded (the running update or all of this runtime's updates were disabled)
 *   directive  noUpdateAvailable (nothing newer; also iOS, and when GitHub cannot be reached)
 * 200 application/json (manifest only) when the accept header has no multipart/mixed
 * 204 when the app expects a signature and the server cannot sign this response, or a
 *     JSON-only client would need a directive
 * 400 bad app / platform / runtime, 406 other protocol version, 429 rate limited.
 * Public: update files are the same JavaScript that ships in the APK; code signing proves origin.
 */
export async function GET(req: NextRequest) {
  const app = req.nextUrl.searchParams.get('app');
  const platform = req.headers.get('expo-platform') || req.nextUrl.searchParams.get('platform') || '';
  const runtimeVersion = req.headers.get('expo-runtime-version') || req.nextUrl.searchParams.get('runtime-version') || '';
  const protocol = req.headers.get('expo-protocol-version');
  if (protocol && protocol !== '1') {
    return NextResponse.json({ error: 'Unsupported protocol version.' }, { status: 406, headers: COMMON });
  }
  if (!isMobileApp(app) || !PLATFORMS.has(platform) || !runtimeVersion || runtimeVersion.length > 200) {
    return NextResponse.json({ error: 'Missing or invalid app, platform or runtime version.' }, { status: 400, headers: COMMON });
  }

  const limited = await checkRateLimit(appUpdateRateLimit, `ota:${getClientIdentifier(req)}`);
  if (limited) return limited;

  let choice: OtaChoice = { kind: 'none' };
  if (platform === 'android') {
    try {
      choice = chooseUpdate(await loadIndex(), app, platform, runtimeVersion, req.headers.get('expo-current-update-id'));
    } catch (err) {
      // GitHub down and nothing cached: phones keep what they run
      withRequestLogger(req).warn({ err }, 'ota index unavailable');
    }
  }

  const wantsSig = Boolean(req.headers.get('expo-expect-signature'));
  const key = wantsSig ? signingKey() : null;
  const signBody = (body: string, presigned?: string | null): string | null => {
    if (!wantsSig) return null;
    if (key) {
      try {
        return sign(body, key);
      } catch (err) {
        // Malformed OTA_SIGNING_PRIVATE_KEY: fall back to the CI signature rather than a 500
        withRequestLogger(req).error({ err }, 'ota signing failed; check OTA_SIGNING_PRIVATE_KEY');
      }
    }
    return presigned || null;
  };
  // The app refuses unsigned responses when it expects a signature: answer "no parts" instead
  const empty = () => new NextResponse(null, { status: 204, headers: COMMON });

  if (!acceptsMultipart(req.headers.get('accept'))) {
    // Single-part JSON (application/expo+json, application/json) can carry a manifest only
    if (choice.kind !== 'update') return empty();
    const sig = signBody(choice.update.manifest, choice.update.signature);
    if (wantsSig && !sig) return empty();
    return new NextResponse(choice.update.manifest, {
      status: 200,
      headers: {
        ...COMMON,
        'content-type': 'application/json; charset=utf-8',
        ...(sig ? { 'expo-signature': signatureHeader(sig) } : {}),
      },
    });
  }

  const boundary = `fp-ota-${crypto.randomBytes(8).toString('hex')}`;
  const send = (name: 'manifest' | 'directive', body: string, presigned?: string | null) => {
    const sig = signBody(body, presigned);
    if (wantsSig && !sig) return empty();
    return new NextResponse(multipart(name, body, sig ? signatureHeader(sig) : null, boundary), {
      status: 200,
      headers: { ...COMMON, 'content-type': `multipart/mixed; boundary=${boundary}` },
    });
  };

  if (choice.kind === 'update') return send('manifest', choice.update.manifest, choice.update.signature);
  if (choice.kind === 'rollback') {
    return send('directive', JSON.stringify({ type: 'rollBackToEmbedded', parameters: { commitTime: choice.commitTime } }));
  }
  return send('directive', JSON.stringify({ type: 'noUpdateAvailable' }));
}

/**
 * Proactive negotiation (RFC 7231): multipart unless the client lists only single-part JSON types.
 * No accept header, a wildcard, or multipart/mixed with q > 0 -> multipart.
 */
function acceptsMultipart(accept: string | null): boolean {
  if (!accept) return true;
  return accept.split(',').some((range) => {
    const [type, ...params] = range.split(';').map((x) => x.trim().toLowerCase());
    const q = params.find((p) => p.startsWith('q='));
    if (q && Number(q.slice(2)) === 0) return false;
    return type === 'multipart/mixed' || type === 'multipart/*' || type === '*/*';
  });
}
