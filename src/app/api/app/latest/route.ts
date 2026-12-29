import { NextRequest, NextResponse } from 'next/server';
import { isMobileApp } from '@/lib/mobileReleases/github';
import { getLatest } from '@/lib/mobileReleases/latest';
import { appUpdateRateLimit, checkRateLimit, getClientIdentifier } from '@/lib/ratelimit';
import { withRequestLogger } from '@/lib/logger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_PARAM = 200;
const NO_STORE = { 'cache-control': 'private, max-age=0' };

/**
 * GET /api/app/latest?app=customer|partner&platform=android&runtime=<fingerprint>&version=<appVersion>
 * The phone apps' "is there a new APK?" check (docs/OTA.md). Public. Never 500s: when GitHub
 * cannot be reached and nothing is cached it answers success false, action "none", reason.
 *
 * 200 { success, action: 'apk'|'ota'|'none', latestApk: {...} | null, ota: { available, updateId }, reason? }
 * 400 { success: false, error }  bad app or over-long parameter
 * 429 rate limited
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const app = q.get('app');
  const platform = (q.get('platform') || 'android').toLowerCase();
  const runtime = q.get('runtime')?.trim() || null;
  const version = q.get('version')?.trim() || null;
  if (!isMobileApp(app)) {
    return NextResponse.json({ success: false, error: 'app must be customer or partner.' }, { status: 400 });
  }
  if ((runtime && runtime.length > MAX_PARAM) || (version && version.length > MAX_PARAM)) {
    return NextResponse.json({ success: false, error: 'runtime or version is too long.' }, { status: 400 });
  }

  const limited = await checkRateLimit(appUpdateRateLimit, `latest:${getClientIdentifier(req)}`);
  if (limited) return limited;

  if (platform !== 'android') {
    // Only Android builds are published for now
    return NextResponse.json(
      { success: true, action: 'none', latestApk: null, ota: { available: false, updateId: null } },
      { headers: NO_STORE },
    );
  }

  const answer = await getLatest(app, runtime, version);
  if (!answer.success) withRequestLogger(req).warn({ app, reason: answer.reason }, 'app update check degraded');
  return NextResponse.json(answer, { headers: NO_STORE });
}
