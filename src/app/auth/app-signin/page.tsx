'use client';

import { useEffect, useRef, useState } from 'react';
import { signIn } from 'next-auth/react';
import { AuthShell, GoogleButton } from '@/components/auth/AuthShell';

/**
 * Google sign-in for the FunPrinting apps, opened in the system browser by
 * GET /api/mobile/auth/google/start (docs/APP_SIGNIN.md). Runs the website's normal NextAuth
 * Google sign-in; NextAuth then returns to /api/mobile/auth/google/complete, which sends a
 * one-time code back to the app. The callback URL is fixed here, never taken from the URL.
 */
const COMPLETE_URL = '/api/mobile/auth/google/complete';

export default function AppSignInPage() {
  const started = useRef(false);
  const [busy, setBusy] = useState(true);

  const start = () => {
    setBusy(true);
    signIn('google', { callbackUrl: COMPLETE_URL }, { prompt: 'select_account' }).catch(() => setBusy(false));
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    start();
    // If the redirect does not happen (blocked, offline), offer the button
    const t = setTimeout(() => setBusy(false), 4000);
    return () => clearTimeout(t);
  }, []);

  return (
    <AuthShell title="Sign in to the FunPrinting app" description="Opening Google… choose the account to use in the app.">
      <GoogleButton onClick={start} disabled={busy} />
      <p className="text-center text-xs text-muted-foreground">After signing in you return to the app automatically.</p>
    </AuthShell>
  );
}
