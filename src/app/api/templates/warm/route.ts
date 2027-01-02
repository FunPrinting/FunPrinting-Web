import { after, NextRequest, NextResponse } from 'next/server';
import { warmConverter } from '@/lib/documents/convert';
import { checkRateLimit, converterWarmRateLimit, getClientIdentifier } from '@/lib/ratelimit';

/**
 * POST /api/templates/warm: the fill page calls this on load so our converter
 * (Gotenberg) has LibreOffice running before the user clicks Generate.
 * Answers at once; the GET /health runs after the response.
 */
export async function POST(request: NextRequest) {
  const limited = await checkRateLimit(converterWarmRateLimit, `warm:${getClientIdentifier(request)}`);
  if (limited) return limited;
  after(async () => {
    await warmConverter();
  });
  return NextResponse.json({ success: true }, { status: 202 });
}
