'use client';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { signOut, useSession } from 'next-auth/react';
import { CircleAlert, Loader2 } from 'lucide-react';
import { AuthShell } from '@/components/auth/AuthShell';
import { Button } from '@/components/ui/button';
import { isAllowedCustomerRedirect, isValidCodeChallenge, isValidState } from '@/lib/customerAuth/redirect';

/**
 * Opened by the FunPrinting customer app in the system browser:
 *   /customer/app-auth?code_challenge=<S256>&code_challenge_method=S256&state=<random>&redirect_uri=funprinting://callback
 * Signs the customer in on the web, asks them to confirm, then hands a one-time code back
 * to the app (redirect_uri?code=...&state=...). Cancel returns ?error=access_denied&state=...
 */
function CustomerAppAuth() {
  const { data: session, status } = useSession();
  const params = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const request = useMemo(() => {
    const redirectUri = params.get('redirect_uri');
    const codeChallenge = params.get('code_challenge');
    const method = params.get('code_challenge_method');
    const state = params.get('state');
    if (!isAllowedCustomerRedirect(redirectUri)) return { error: 'This sign-in link is not from the FunPrinting app. Open the sign-in from the app again.' } as const;
    if (!isValidCodeChallenge(codeChallenge) || (method !== null && method !== 'S256') || !isValidState(state)) {
      return { error: 'This sign-in link is incomplete. Open the sign-in from the app again.' } as const;
    }
    return { redirectUri, codeChallenge, state } as const;
  }, [params]);

  useEffect(() => {
    if ('error' in request || status !== 'unauthenticated') return;
    // Come back here after signing in, keeping every parameter
    const callbackUrl = `/customer/app-auth?${params.toString()}`;
    window.location.replace(`/auth/signin?callbackUrl=${encodeURIComponent(callbackUrl)}`);
  }, [request, status, params]);

  const returnToApp = (values: Record<string, string>) => {
    if ('error' in request) return;
    const url = new URL(request.redirectUri);
    for (const [k, v] of Object.entries(values)) url.searchParams.set(k, v);
    url.searchParams.set('state', request.state);
    window.location.href = url.toString();
  };

  const onContinue = async () => {
    if ('error' in request) return;
    setBusy(true);
    setError(null);
    try {
      const platform = /android/i.test(navigator.userAgent) ? 'android' : /iphone|ipad|ipod/i.test(navigator.userAgent) ? 'ios' : undefined;
      const res = await fetch('/api/customer/device-auth/code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code_challenge: request.codeChallenge,
          code_challenge_method: 'S256',
          state: request.state,
          redirect_uri: request.redirectUri,
          platform,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || typeof data.code !== 'string') {
        setBusy(false);
        return setError(data.error_description || 'Sign-in failed. Please try again.');
      }
      returnToApp({ code: data.code });
    } catch {
      setBusy(false);
      setError('We couldn’t reach the server. Check your connection and try again.');
    }
  };

  const shownError = 'error' in request ? request.error : error;
  if (shownError) {
    return (
      <AuthShell title="We couldn’t sign you in" description={shownError}>
        <div className="flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
          <CircleAlert className="size-10 text-destructive" aria-hidden />
          <p>You can close this window and try again from the app.</p>
        </div>
      </AuthShell>
    );
  }

  if (status !== 'authenticated') {
    return (
      <AuthShell title="Signing in to the FunPrinting app…" description="Taking you to sign in.">
        <div className="flex justify-center py-2" role="status"><Loader2 className="size-8 animate-spin text-primary" aria-label="Loading" /></div>
      </AuthShell>
    );
  }

  const email = session?.user?.email || 'your account';
  return (
    <AuthShell title={`Sign in to the FunPrinting app as ${email}?`} description="The app will be able to place and view your orders, chat with shops and manage your profile.">
      <div className="flex flex-col gap-3">
        <Button onClick={onContinue} disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          Continue
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => returnToApp({ error: 'access_denied' })}>
          Cancel
        </Button>
        <p className="text-center text-xs text-muted-foreground">
          Not you?{' '}
          <button type="button" className="underline" disabled={busy} onClick={() => signOut({ callbackUrl: `/customer/app-auth?${params.toString()}` })}>
            Use another account
          </button>
        </p>
      </div>
    </AuthShell>
  );
}

export default function CustomerAppAuthPage() {
  return (
    <Suspense fallback={<div className="grid min-h-[60vh] place-items-center"><Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="Loading" /></div>}>
      <CustomerAppAuth />
    </Suspense>
  );
}
