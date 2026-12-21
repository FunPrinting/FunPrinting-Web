import { NextRequest } from 'next/server';
import NextAuth from 'next-auth';
import { getAuthOptions } from '@/lib/auth';

async function handler(req: NextRequest, context: { params: Promise<{ nextauth: string[] }> }) {
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host');
  return NextAuth(req, context, getAuthOptions(host));
}

export { handler as GET, handler as POST };
