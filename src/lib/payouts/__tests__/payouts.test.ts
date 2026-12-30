import { describe, expect, it, vi } from 'vitest';
import { maskBankAccount, maskVpa, payoutInputSchema, payoutIssue } from '@/lib/payouts/validation';
import { buildAccountBody, classify, createOrUpdateLinkedAccount, fetchLinkedAccount, legalBusinessName, razorpayPhone, type LinkedAccountRequest } from '@/lib/payments/linkedAccount';
import { hasPayoutDestination, payoutRequiredFor, payoutView } from '@/lib/payouts/service';
import { scrubContext, scrubText } from '@/lib/errorTracking/scrub';
import { PAYOUT_SECRET_KEYS, REDACT_PATHS } from '@/lib/logger';

describe('masking', () => {
  it('UPI keeps the first 2 handle characters and the full @psp', () => {
    expect(maskVpa('abcdef@okaxis')).toBe('ab••••@okaxis');
    expect(maskVpa('Ravi.Kumar@OkHDFCbank')).toBe('ra••••@okhdfcbank');
  });
  it('bank shows IFSC and the last 4 digits', () => {
    expect(maskBankAccount('hdfc0001234', '50100123456789')).toBe('HDFC0001234 •••• 6789');
  });
});

describe('payout validation', () => {
  const bank = { method: 'bank_account', accountNumber: '50100123456789', confirmAccountNumber: '50100123456789', ifsc: 'hdfc0001234', beneficiaryName: 'Ravi Kumar' };
  it('accepts UPI and bank, uppercasing the IFSC', () => {
    expect(payoutInputSchema.parse({ method: 'upi', vpa: ' Ravi@OkAxis ', beneficiaryName: 'Ravi Kumar' })).toMatchObject({ vpa: 'ravi@okaxis' });
    expect(payoutInputSchema.parse(bank)).toMatchObject({ ifsc: 'HDFC0001234' });
  });
  it.each([
    [{ ...bank, confirmAccountNumber: '50100123456780' }, 'confirmAccountNumber'],
    [{ ...bank, accountNumber: '1234', confirmAccountNumber: '1234' }, 'accountNumber'],
    [{ ...bank, ifsc: 'HDFC1001234' }, 'ifsc'],
    [{ ...bank, beneficiaryName: '' }, 'beneficiaryName'],
    [{ method: 'upi', vpa: 'not-a-vpa', beneficiaryName: 'Ravi' }, 'vpa'],
    [{ method: 'cash' }, 'method'],
    [null, 'method'],
  ])('rejects %j (field %s)', (body, field) => {
    const r = payoutInputSchema.safeParse(body);
    expect(r.success).toBe(false);
    if (!r.success) expect(payoutIssue(r.error).field).toBe(field);
  });
});

describe('linked account request', () => {
  it('pads short names and strips +91', () => {
    expect(legalBusinessName('AB')).toBe('AB Shop');
    expect(legalBusinessName('  Ravi   Prints ')).toBe('Ravi Prints');
    expect(razorpayPhone('+91 98765-43210')).toBe('9876543210');
  });
  it('builds the composite body', () => {
    const body = buildAccountBody({ partnerId: 'p1', businessName: 'Ravi Prints', email: 'r@x.in', phone: '+919876543210', idempotencyKey: 'k', settlement: { method: 'upi', vpa: 'ravi@okaxis', beneficiaryName: 'Ravi' } });
    expect(body).toEqual({
      type: 'route', tnc_accepted: true, reference_id: 'p1', legal_business_name: 'Ravi Prints', business_type: 'individual', email: 'r@x.in', phone: '9876543210',
      settlement_accounts: [{ method: 'upi', upi: { vpa: 'ravi@okaxis', beneficiary_name: 'Ravi', currency: 'INR', is_default: true } }],
    });
  });
});

describe('linked account classification', () => {
  it('200: account id and settlement status', () => {
    expect(classify(200, { id: 'acc_ABCDEFGHIJKLMN', settlement_accounts: [{ id: 'sa_1', status: 'active', is_default: true }] })).toEqual({ kind: 'ok', accountId: 'acc_ABCDEFGHIJKLMN', settlementAccountId: 'sa_1', status: 'active', failureReason: undefined });
    expect(classify(200, { id: 'acc_ABCDEFGHIJKLMN', settlement_accounts: [{ status: 'penny_drop_initiated' }] })).toMatchObject({ kind: 'ok', status: 'pending' });
    expect(classify(200, { id: 'acc_ABCDEFGHIJKLMN', status: 'created' })).toMatchObject({ kind: 'ok', status: 'pending' });
    expect(classify(200, { id: 'acc_ABCDEFGHIJKLMN', settlement_accounts: [{ status: 'failed', failure_reason: 'Name mismatch' }] })).toMatchObject({ status: 'failed', failureReason: 'Name mismatch' });
    expect(classify(200, {})).toMatchObject({ kind: 'error' });
  });
  it('409 / 422 / 403 / 5xx', () => {
    expect(classify(409, { error: { description: 'reference_id already exists' } })).toMatchObject({ kind: 'conflict' });
    expect(classify(422, { error: { description: 'VPA is invalid' } })).toEqual({ kind: 'rejected', message: 'VPA is invalid' });
    expect(classify(403, {})).toMatchObject({ kind: 'disabled' });
    expect(classify(401, {})).toMatchObject({ kind: 'disabled' });
    expect(classify(502, null)).toMatchObject({ kind: 'error' });
  });

  const req: LinkedAccountRequest = { partnerId: 'p1', businessName: 'Ravi Prints', email: 'r@x.in', phone: '9876543210', idempotencyKey: 'idem-1', settlement: { method: 'bank_account', accountNumber: '50100123456789', ifsc: 'HDFC0001234', beneficiaryName: 'Ravi' } };
  const deps = (f: ReturnType<typeof vi.fn>) => ({ fetch: f as unknown as typeof fetch, keyId: 'rzp_test_x', keySecret: 'secret' });
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('POSTs with basic auth and Idempotency-Key', async () => {
    const f = vi.fn(async () => reply(200, { id: 'acc_ABCDEFGHIJKLMN', settlement_accounts: [{ status: 'pending' }] }));
    expect(await createOrUpdateLinkedAccount(req, deps(f))).toMatchObject({ kind: 'ok', status: 'pending' });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.razorpay.com/v2/accounts');
    const h = init.headers as Record<string, string>;
    expect(h.Authorization).toBe(`Basic ${Buffer.from('rzp_test_x:secret').toString('base64')}`);
    expect(h['Idempotency-Key']).toBe('idem-1');
    expect(JSON.parse(String(init.body)).settlement_accounts[0].bank_account).toMatchObject({ account_number: '50100123456789', code: 'HDFC0001234', code_type: 'ifsc' });
  });
  it('409 with the existing account id: updates that account', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(reply(409, { error: { description: 'Merchant already linked: acc_EXISTING000001' } }))
      .mockResolvedValueOnce(reply(200, { id: 'acc_EXISTING000001', settlement_accounts: [{ status: 'pending' }] }));
    expect(await createOrUpdateLinkedAccount(req, deps(f))).toMatchObject({ kind: 'ok', accountId: 'acc_EXISTING000001' });
    expect(f.mock.calls[1][0]).toBe('https://api.razorpay.com/v2/accounts/acc_EXISTING000001');
    expect((f.mock.calls[1][1] as RequestInit).method).toBe('PATCH');
  });
  it('409 without an id stays a conflict; known account is PATCHed directly', async () => {
    expect(await createOrUpdateLinkedAccount(req, deps(vi.fn(async () => reply(409, { error: {} }))))).toMatchObject({ kind: 'conflict' });
    const f = vi.fn(async () => reply(200, { id: 'acc_KNOWN000000001' }));
    expect(await createOrUpdateLinkedAccount({ ...req, existingAccountId: 'acc_KNOWN000000001' }, deps(f))).toMatchObject({ kind: 'ok', status: 'pending' });
    expect((f.mock.calls[0] as unknown as [string, RequestInit])[1].method).toBe('PATCH');
  });
  it('422 rejected, 403 disabled, network error, missing keys', async () => {
    expect(await createOrUpdateLinkedAccount(req, deps(vi.fn(async () => reply(422, { error: { description: 'Beneficiary name mismatch' } }))))).toEqual({ kind: 'rejected', message: 'Beneficiary name mismatch' });
    expect(await createOrUpdateLinkedAccount(req, deps(vi.fn(async () => reply(403, { error: { description: 'Route not enabled' } }))))).toMatchObject({ kind: 'disabled' });
    expect(await createOrUpdateLinkedAccount(req, deps(vi.fn(async () => { throw new TypeError('fetch failed'); })))).toMatchObject({ kind: 'error' });
    vi.stubEnv('RAZORPAY_KEY_ID', '');
    vi.stubEnv('RAZORPAY_KEY_SECRET', '');
    expect(await createOrUpdateLinkedAccount(req, { fetch: vi.fn() as unknown as typeof fetch })).toMatchObject({ kind: 'disabled' });
    expect(await fetchLinkedAccount('acc_X', { fetch: vi.fn() as unknown as typeof fetch })).toMatchObject({ kind: 'disabled' });
  });
});

describe('gating', () => {
  it('active/pending payout or a manual account counts; failed does not; COD shops are exempt', () => {
    expect(hasPayoutDestination({ payout: { status: 'active' } })).toBe(true);
    expect(hasPayoutDestination({ payout: { status: 'pending' } })).toBe(true);
    expect(hasPayoutDestination({ payout: { status: 'failed' }, razorpayAccountId: 'acc_X' })).toBe(false);
    expect(hasPayoutDestination({ razorpayAccountId: 'acc_X' })).toBe(true);
    expect(hasPayoutDestination({})).toBe(false);
    expect(payoutRequiredFor({})).toBe(true);
    expect(payoutRequiredFor({ cod: { enabled: true } })).toBe(false);
  });
  it('payoutView exposes only the masked fields', () => {
    const view = payoutView({ method: 'upi', display: 'ab••••@okaxis', beneficiaryName: 'A B', status: 'active', linkedAccountId: 'acc_X', settlementAccountId: 'sa', updatedAt: new Date('2025-01-01T00:00:00Z'), lastCheckedAt: new Date() });
    expect(view).toEqual({ method: 'upi', display: 'ab••••@okaxis', beneficiaryName: 'A B', status: 'active', updatedAt: '2025-01-01T00:00:00.000Z' });
    expect(payoutView(null)).toBeNull();
  });
});

describe('log scrubbing', () => {
  it('pino redacts payout keys at any of the first levels', async () => {
    for (const k of ['accountNumber', 'account_number', 'confirmAccountNumber', 'vpa', 'ifsc', 'pan']) {
      expect(PAYOUT_SECRET_KEYS).toContain(k);
      expect(REDACT_PATHS).toEqual(expect.arrayContaining([k, `*.${k}`, `*.*.${k}`]));
    }
    const pino = (await import('pino')).default;
    const lines: string[] = [];
    const log = pino({ redact: { paths: REDACT_PATHS, censor: '[redacted]' } }, { write: (l: string) => void lines.push(l) });
    log.info({ body: { accountNumber: '50100123456789', vpa: 'ravi@okaxis', nested: { ifsc: 'HDFC0001234' } }, pan: 'ABCDE1234F' }, 'x');
    expect(lines.join('')).not.toMatch(/50100123456789|ravi@okaxis|HDFC0001234|ABCDE1234F/);
  });
  it('error tracking scrubs payout keys and values', () => {
    expect(scrubText('accountNumber=50100123456789 vpa: ravi@okaxis ifsc=HDFC0001234')).not.toMatch(/50100123456789|ravi@okaxis|HDFC0001234/);
    expect(scrubContext({ accountNumber: '1', vpa: '2', ifsc: '3', pan: '4', partnerId: 'p1' })).toEqual({ accountNumber: '[redacted]', vpa: '[redacted]', ifsc: '[redacted]', pan: '[redacted]', partnerId: 'p1' });
  });
});
