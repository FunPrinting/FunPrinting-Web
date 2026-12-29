import 'server-only';
import connectDB from '@/lib/mongodb';
import User from '@/models/User';
import { logger } from '@/lib/logger';

/**
 * Find-or-create a User for each sign-in method. The website's NextAuth Google sign-in
 * (src/lib/auth.ts) and the app sign-in endpoints (src/app/api/mobile/auth/**) use the same
 * functions, so an account looks the same whichever way it was made.
 */

export interface AccountUser {
  _id: unknown;
  email: string;
  name: string;
  role?: string;
  profilePicture?: string;
  emailVerified?: boolean;
}

const SELECT = '_id email name role profilePicture emailVerified';

/**
 * Google: an existing account (same email, or same Google id) gets lastLogin and the Google
 * picture; otherwise a new verified customer account with provider 'google'.
 */
export async function findOrCreateGoogleUser(profile: {
  email: string;
  name?: string | null;
  image?: string | null;
  providerAccountId: string;
}): Promise<AccountUser> {
  await connectDB();
  const email = profile.email.trim().toLowerCase();
  // Phone number access requires Google app verification; not requested
  const phoneNumber: string | null = null;

  const existingUser = await User.findOne({
    $or: [{ email }, { providerId: profile.providerAccountId }],
  });

  if (existingUser) {
    const updateData: Record<string, unknown> = {
      lastLogin: new Date(),
      profilePicture: profile.image,
    };
    if (phoneNumber && !existingUser.phone) updateData.phone = phoneNumber;
    const updated = await User.findByIdAndUpdate(existingUser._id, updateData, { returnDocument: 'after' }).select(SELECT).lean<AccountUser | null>();
    logger.info({ userId: String(existingUser._id) }, 'google sign-in: existing user');
    return updated ?? (existingUser.toObject() as AccountUser);
  }

  const newUser = await User.create({
    name: profile.name || '',
    email,
    phone: phoneNumber || '',
    provider: 'google',
    providerId: profile.providerAccountId,
    emailVerified: true,
    profilePicture: profile.image,
    lastLogin: new Date(),
    role: 'customer', // Regular customer by default
  });
  logger.info({ userId: String(newUser._id) }, 'google sign-in: new user');
  return newUser.toObject() as AccountUser;
}

/**
 * Email code sign-in (the code proves the address). An existing account gets lastLogin; if
 * it was registered but never verified, the code verifies it (like the verification link in
 * /api/auth/verify-email) and its password is removed, because whoever registered it never
 * proved they own the address. New addresses get a verified customer account with provider
 * 'email' and no password (they can add one later via /auth/forgot-password).
 */
export async function findOrCreateEmailUser(rawEmail: string): Promise<AccountUser> {
  await connectDB();
  const email = rawEmail.trim().toLowerCase();
  const existing = await User.findOne({ email }).select(`${SELECT} password`).lean<(AccountUser & { password?: string }) | null>();
  if (existing) {
    const update: Record<string, unknown> = { $set: { lastLogin: new Date(), ...(existing.emailVerified ? {} : { emailVerified: true }) } };
    if (!existing.emailVerified && existing.password) {
      update.$unset = { password: '' };
      logger.warn({ userId: String(existing._id) }, 'email code sign-in verified an unverified account; its unproven password was removed');
    }
    const updated = await User.findByIdAndUpdate(existing._id, update, { returnDocument: 'after' }).select(SELECT).lean<AccountUser | null>();
    return updated ?? existing;
  }
  try {
    const created = await User.create({
      name: email.split('@')[0] || 'Customer',
      email,
      provider: 'email',
      emailVerified: true,
      lastLogin: new Date(),
      role: 'customer',
    });
    logger.info({ userId: String(created._id) }, 'email code sign-in: new user');
    return created.toObject() as AccountUser;
  } catch (error) {
    // Two sign-ins for a new address at the same moment: the other one created it
    if ((error as { code?: number }).code === 11000) {
      const again = await User.findOne({ email }).select(SELECT).lean<AccountUser | null>();
      if (again) return again;
    }
    throw error;
  }
}
