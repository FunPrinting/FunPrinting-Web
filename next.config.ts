import type { NextConfig } from "next";

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-XSS-Protection', value: '1; mode=block' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
];

const nextConfig: NextConfig = {
  // Required by the Dockerfile (copies .next/standalone)
  output: 'standalone',
  // Release tag on client error reports (src/lib/errorTracking/client.ts)
  env: {
    NEXT_PUBLIC_APP_RELEASE: (process.env.VERCEL_GIT_COMMIT_SHA || process.env.APP_RELEASE || '').slice(0, 12),
  },
  // Packages that must run as plain Node modules on the server
  // @napi-rs/canvas is a native addon; pdf.js loads its worker module at runtime (template previews)
  serverExternalPackages: ['mongoose', 'pino', '@napi-rs/canvas', 'pdfjs-dist'],
  // Non-Turbopack builds: keep Node built-ins out of client bundles
  webpack: (config, { isServer }) => {
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
        path: false,
        crypto: false,
      };
    }
    return config;
  },
  async redirects() {
    // The old customer dashboard duplicated My orders
    return [
      { source: '/dashboard', destination: '/my-orders', permanent: true },
      // Order sheets printed before the order page took over handover checks
      { source: '/verify-order/:id', destination: '/orders/:id', permanent: true },
      // Creator payout details moved to the Payouts card on My templates (masked, Razorpay Route)
      { source: '/payout-settings', destination: '/my-templates#payouts', permanent: false },
    ];
  },
  async headers() {
    return [
      // The PDF viewer is embedded in same-origin iframes
      {
        source: '/api/admin/pdf-viewer',
        headers: [...securityHeaders, { key: 'X-Frame-Options', value: 'SAMEORIGIN' }],
      },
      // Everything else. The PDF viewer is excluded because, when two rules match,
      // Next applies the later one, and DENY would override SAMEORIGIN above.
      {
        source: '/((?!api/admin/pdf-viewer).*)',
        headers: [...securityHeaders, { key: 'X-Frame-Options', value: 'DENY' }],
      },
    ];
  },
};

export default nextConfig;
