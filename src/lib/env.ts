import 'server-only';
import { z } from 'zod';

/**
 * Server environment, validated with zod.
 *
 * `getServerEnv()` validates on first call and caches the result. It never runs at
 * import time, so `next build` works without production secrets. A missing or invalid
 * variable throws one readable error that lists every problem.
 *
 * Required: what every request path needs (database, auth, payments).
 * Optional: integrations that are checked where they are used.
 */
const optionalString = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined));

const optionalUrl = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v.replace(/\/+$/, '') : undefined))
  .pipe(z.string().url().optional());

const serverEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  // Core
  MONGODB_URI: z.string().trim().min(1, 'is required'),
  NEXTAUTH_SECRET: z.string().trim().min(16, 'must be at least 16 characters'),
  NEXTAUTH_URL: optionalUrl,
  // Web OAuth client: NextAuth Google sign-in, and the audience of Google ID tokens from the
  // apps' native sign-in (the apps' EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID must be this value)
  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_CLIENT_SECRET: optionalString,

  // Admin access
  ADMIN_EMAILS: optionalString,
  ADMIN_EMAIL: optionalString,
  NEXT_PUBLIC_ADMIN_EMAIL: optionalString,

  // Partner app access tokens (device sign-in); at least 32 characters
  PARTNER_JWT_SECRET: z.string().trim().min(32, 'must be at least 32 characters').optional(),
  // Customer app access tokens (src/lib/customerAuth); at least 32 characters, and
  // different from PARTNER_JWT_SECRET and NEXTAUTH_SECRET
  CUSTOMER_JWT_SECRET: optionalString.pipe(z.string().min(32, 'must be at least 32 characters').optional()),

  // Key for the HMAC of stored email sign-in codes (src/lib/otp-store.ts); required in production
  OTP_PEPPER: optionalString.pipe(z.string().min(32, 'must be at least 32 characters').optional()),
  // Payments
  RAZORPAY_KEY_ID: z.string().trim().min(1, 'is required'),
  RAZORPAY_KEY_SECRET: z.string().trim().min(1, 'is required'),
  RAZORPAY_WEBHOOK_SECRET: optionalString,
  RAZORPAYX_ACCOUNT_NUMBER: optionalString,
  // '1' turns on the Razorpay Route partner split (only if Route is active on the account)
  RAZORPAY_ROUTE_ENABLED: z.enum(['0', '1', '']).optional(),
  // Public base URL for Razorpay callbacks; defaults to the request origin
  APP_BASE_URL: optionalUrl,

  // Email (src/lib/mailer.ts)
  EMAIL_HOST: optionalString,
  EMAIL_PORT: z.coerce.number().int().positive().optional(),
  EMAIL_HOST_USER: optionalString,
  EMAIL_HOST_PASSWORD: optionalString,
  EMAIL_USER: optionalString,

  // Jobs and partner dispatch
  CRON_SECRET: optionalString,
  WSS_API_URL: optionalUrl,
  WSS_DISPATCH_SECRET: optionalString,

  // Print job deadlines (optional)
  QSTASH_TOKEN: optionalString,
  QSTASH_CURRENT_SIGNING_KEY: optionalString,
  QSTASH_NEXT_SIGNING_KEY: optionalString,

  // Expo push notifications (src/lib/push/expo.ts); only needed when the Expo project
  // has enhanced push security turned on
  EXPO_ACCESS_TOKEN: optionalString,
  // Rate limiting
  UPSTASH_REDIS_REST_URL: optionalUrl,
  UPSTASH_REDIS_REST_TOKEN: optionalString,
}).superRefine((env, ctx) => {
  // A shared key would let one kind of token pass as another
  const customer = env.CUSTOMER_JWT_SECRET;
  if (customer && (customer === env.PARTNER_JWT_SECRET || customer === env.NEXTAUTH_SECRET)) {
    ctx.addIssue({ code: 'custom', path: ['CUSTOMER_JWT_SECRET'], message: 'must differ from PARTNER_JWT_SECRET and NEXTAUTH_SECRET' });
  }
  if (env.NODE_ENV === 'production' && !env.OTP_PEPPER) {
    ctx.addIssue({ code: 'custom', path: ['OTP_PEPPER'], message: 'is required in production' });
  }
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export class EnvError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid server environment:\n${issues.map((i) => `  - ${i}`).join('\n')}`);
    this.name = 'EnvError';
  }
}

/** Validates an env object. Exported for tests; app code uses getServerEnv(). */
export function parseServerEnv(source: Record<string, string | undefined>): ServerEnv {
  const result = serverEnvSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => {
      const key = issue.path.join('.') || '(root)';
      const message = issue.code === 'invalid_type' && source[key] === undefined ? 'is required' : issue.message;
      return `${key} ${message}`;
    });
    throw new EnvError(issues);
  }
  return result.data;
}

let cached: ServerEnv | null = null;

export function getServerEnv(): ServerEnv {
  if (!cached) cached = parseServerEnv(process.env);
  return cached;
}

/** Test helper: clears the cache so the next call re-reads process.env. */
export function resetServerEnvCache(): void {
  cached = null;
}
