import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/authz';
import { checkRateLimit, generationRateLimit, getClientIdentifier } from '@/lib/ratelimit';
import { uploadGeneratedFile } from '@/lib/documents/generatedFiles';
import { DocxFileError } from '@/lib/docxProcessor';
import { checkPhoto } from '@/lib/templateEngines/photos';
import { MAX_PHOTO_BYTES } from '@/lib/templateFields';
import { withRequestLogger } from '@/lib/logger';

export const runtime = 'nodejs';

/**
 * POST /api/templates/upload-photo (multipart, field "file")
 * Stores a customer's photo for a template photo field: JPEG or PNG (checked from the bytes),
 * at most 5 MB. Returns `{ url }` to send as the field's value. The photo is personal data,
 * so it is deleted after 24 hours like filled documents (GeneratedFile).
 */
export async function POST(request: NextRequest) {
  const limited = await checkRateLimit(generationRateLimit, getClientIdentifier(request));
  if (limited) return limited;
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;
  const log = withRequestLogger(request, { userId: user.id });
  try {
    const form = await request.formData().catch(() => null);
    const file = form?.get('file');
    if (!file || typeof file === 'string') return NextResponse.json({ success: false, error: 'Choose a photo.' }, { status: 400 });
    if (file.size > MAX_PHOTO_BYTES) return NextResponse.json({ success: false, error: 'The photo is too large. The limit is 5 MB.' }, { status: 400 });
    const buffer = Buffer.from(await file.arrayBuffer());
    const { kind } = checkPhoto(buffer);
    const url = await uploadGeneratedFile(buffer, 'template-photos', `image/${kind}`, { kind: 'filled', userId: user.id });
    return NextResponse.json({ success: true, url });
  } catch (error) {
    if (error instanceof DocxFileError) return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    log.error({ err: error }, 'template photo upload failed');
    return NextResponse.json({ success: false, error: 'The photo could not be uploaded.' }, { status: 500 });
  }
}
