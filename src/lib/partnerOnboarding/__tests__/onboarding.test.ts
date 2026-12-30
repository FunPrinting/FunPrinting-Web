import { describe, expect, it, vi } from 'vitest';
import { issueOnboardingToken, ONBOARDING_TTL_SECONDS, verifyOnboardingToken } from '@/lib/partnerOnboarding/token';
import { registerPartnerSchema } from '@/lib/partnerOnboarding/validation';

describe('onboarding token', () => {
  it('round-trips, expires after 30 minutes, and rejects tampering / other secrets', () => {
    vi.stubEnv('NEXTAUTH_SECRET', 'n'.repeat(32));
    const now = Date.now();
    const { token, expiresAt } = issueOnboardingToken({ id: 'u1', email: 'A@B.in' }, 'ios', now);
    expect(new Date(expiresAt).getTime()).toBe(Math.floor(now / 1000) * 1000 + ONBOARDING_TTL_SECONDS * 1000);
    expect(verifyOnboardingToken(token, now)).toMatchObject({ purpose: 'partner_onboarding', sub: 'u1', email: 'a@b.in', platform: 'ios' });
    expect(() => verifyOnboardingToken(token, now + ONBOARDING_TTL_SECONDS * 1000 + 1000)).toThrow(expect.objectContaining({ reason: 'expired' }));
    const [p, payload, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString()), sub: 'u2' })).toString('base64url');
    expect(() => verifyOnboardingToken(`${p}.${forged}.${sig}`, now)).toThrow(expect.objectContaining({ reason: 'invalid' }));
    expect(() => verifyOnboardingToken('eyJhbGciOiJIUzI1NiJ9.e30.x', now)).toThrow(expect.objectContaining({ reason: 'invalid' }));
    vi.stubEnv('NEXTAUTH_SECRET', 'x'.repeat(32));
    expect(() => verifyOnboardingToken(token, now)).toThrow(expect.objectContaining({ reason: 'invalid' }));
  });
});

describe('register validation', () => {
  const ok = { shopName: 'Ravi Prints', ownerName: 'Ravi', phone: '+91 98765 43210', address: { line1: 'Shop 4, Main Market', city: 'Delhi', state: 'Delhi', pincode: '110001' } };
  it('normalises the phone to +91', () => {
    expect(registerPartnerSchema.parse(ok).phone).toBe('+919876543210');
    expect(registerPartnerSchema.parse({ ...ok, phone: '9876543210' }).phone).toBe('+919876543210');
  });
  it.each([
    [{ ...ok, shopName: 'R' }],
    [{ ...ok, ownerName: 'x'.repeat(81) }],
    [{ ...ok, phone: '12345' }],
    [{ ...ok, phone: '+1 415 555 0100' }],
    [{ ...ok, address: { ...ok.address, pincode: '1100' } }],
    [{ ...ok, location: { lat: 200, lng: 77 } }],
  ])('rejects %j', (body) => {
    expect(registerPartnerSchema.safeParse(body).success).toBe(false);
  });
});
