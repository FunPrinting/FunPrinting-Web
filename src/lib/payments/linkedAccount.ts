/**
 * Razorpay Route linked accounts for shop (partner) and template creator payouts (docs/PAYOUTS.md).
 *
 * One composite call creates the linked account with its settlement account (UPI or bank):
 *   POST https://api.razorpay.com/v2/accounts   (basic auth, Idempotency-Key)
 * Results are classified so callers never look at raw Razorpay responses:
 *   ok        200/201: account created (or updated); status from the settlement account
 *   rejected  422 / 400 with a verification problem: VPA inactive, name mismatch, bad bank
 *   disabled  401/403: Route not enabled on the account, or bad keys
 *   conflict  409: reference already linked; the existing account is reused when its id is known
 *   error     anything else (network, 5xx): try again later
 *
 * Dependency-free apart from fetch (injectable), so it is unit tested with a fake fetch.
 * Never logs or returns the account number / VPA.
 */

export const RAZORPAY_API = 'https://api.razorpay.com';
const TIMEOUT_MS = 15_000;

export type SettlementInput =
  | { method: 'upi'; vpa: string; beneficiaryName: string }
  | { method: 'bank_account'; accountNumber: string; ifsc: string; beneficiaryName: string };

export interface LinkedAccountRequest {
  /** Shop id; used as Razorpay reference_id unless referenceId is given. */
  partnerId: string;
  /** reference_id for non-shop owners (creators: creator_<userId>). */
  referenceId?: string;
  businessName: string;
  email: string;
  phone: string;
  settlement: SettlementInput;
  idempotencyKey: string;
  /** The account created earlier for this partner (update its settlement account instead). */
  existingAccountId?: string;
  /**
   * On 409 Razorpay names the account already linked to this reference or email. Return
   * false to refuse reusing it (a creator whose email already belongs to a shop account
   * must not overwrite the shop's settlement details). Default: reuse.
   */
  reuseConflictingAccount?: (accountId: string) => boolean | Promise<boolean>;
}

export type PayoutStatus = 'pending' | 'active' | 'failed';

export type LinkedAccountResult =
  | { kind: 'ok'; accountId: string; settlementAccountId?: string; status: PayoutStatus; failureReason?: string }
  | { kind: 'rejected'; message: string }
  | { kind: 'disabled'; message: string }
  | { kind: 'conflict'; message: string }
  | { kind: 'error'; message: string };

export interface LinkedAccountDeps {
  fetch?: typeof fetch;
  keyId?: string;
  keySecret?: string;
  timeoutMs?: number;
}

/** Razorpay wants a 4-200 character legal name; shop names can be shorter. */
export function legalBusinessName(name: string): string {
  const clean = name.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (clean.length >= 4) return clean;
  return `${clean || 'Print'} Shop`.slice(0, 200).padEnd(4, '.');
}

/** 10 digits, no +91 or spaces (Razorpay rejects formatted numbers). */
export function razorpayPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

function settlementBody(s: SettlementInput) {
  return s.method === 'upi'
    ? { method: 'upi', upi: { vpa: s.vpa, beneficiary_name: s.beneficiaryName, currency: 'INR', is_default: true } }
    : {
        method: 'bank_account',
        bank_account: { account_number: s.accountNumber, beneficiary_name: s.beneficiaryName, code_type: 'ifsc', code: s.ifsc, currency: 'INR', is_default: true },
      };
}

export function buildAccountBody(req: LinkedAccountRequest) {
  return {
    type: 'route',
    tnc_accepted: true,
    reference_id: req.referenceId ?? req.partnerId,
    legal_business_name: legalBusinessName(req.businessName),
    business_type: 'individual',
    email: req.email,
    phone: razorpayPhone(req.phone),
    settlement_accounts: [settlementBody(req.settlement)],
  };
}

const ACTIVE = new Set(['active', 'activated', 'verified', 'success', 'processed']);
const FAILED = new Set(['failed', 'rejected', 'suspended', 'inactive', 'invalid']);

function mapStatus(raw: unknown): PayoutStatus | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.toLowerCase();
  if (ACTIVE.has(s)) return 'active';
  if (FAILED.has(s)) return 'failed';
  return 'pending';
}

type Json = Record<string, unknown>;

/** Reads id + status from a Razorpay account response. Unclassifiable → pending. */
export function parseAccount(body: unknown): Omit<Extract<LinkedAccountResult, { kind: 'ok' }>, 'kind'> | null {
  const b = (body && typeof body === 'object' ? body : {}) as Json;
  const accountId = typeof b.id === 'string' && b.id.startsWith('acc_') ? b.id : undefined;
  if (!accountId) return null;
  const list = Array.isArray(b.settlement_accounts) ? (b.settlement_accounts as Json[]) : [];
  const sa = list.find((a) => a && a.is_default) ?? list[0];
  const saStatus = mapStatus(sa?.status ?? (sa?.upi as Json | undefined)?.status ?? (sa?.bank_account as Json | undefined)?.status);
  const status = saStatus ?? (mapStatus(b.status) === 'failed' ? 'failed' : mapStatus(b.status) === 'active' ? 'active' : 'pending');
  const reasonRaw = sa?.failure_reason ?? sa?.status_reason ?? (b.status_details as Json | undefined)?.description;
  return {
    accountId,
    settlementAccountId: typeof sa?.id === 'string' ? sa.id : undefined,
    status,
    failureReason: status === 'failed' && typeof reasonRaw === 'string' ? reasonRaw.slice(0, 300) : undefined,
  };
}

function errorDescription(body: unknown): string {
  const e = ((body && typeof body === 'object' ? (body as Json).error : undefined) ?? {}) as Json;
  return typeof e.description === 'string' ? e.description.slice(0, 300) : '';
}

/** acc_ id mentioned in a 409 body (Razorpay names the account already linked to the reference). */
function accountIdIn(body: unknown): string | undefined {
  return /\bacc_[A-Za-z0-9]{8,20}\b/.exec(JSON.stringify(body ?? ''))?.[0];
}

/** Classifies one Razorpay response. Exported for tests. */
export function classify(status: number, body: unknown): LinkedAccountResult {
  if (status >= 200 && status < 300) {
    const parsed = parseAccount(body);
    return parsed ? { kind: 'ok', ...parsed } : { kind: 'error', message: 'Razorpay returned no account id' };
  }
  const description = errorDescription(body);
  if (status === 401 || status === 403) return { kind: 'disabled', message: description || 'Razorpay Route is not enabled' };
  if (status === 409) return { kind: 'conflict', message: description || 'This shop already has a linked account' };
  if (status === 422 || status === 400) {
    return { kind: 'rejected', message: description || 'Razorpay could not verify these payout details' };
  }
  return { kind: 'error', message: description || `Razorpay responded ${status}` };
}

async function call(deps: Required<Pick<LinkedAccountDeps, 'keyId' | 'keySecret'>> & LinkedAccountDeps, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  const f = deps.fetch ?? fetch;
  const headers: Record<string, string> = {
    Authorization: `Basic ${Buffer.from(`${deps.keyId}:${deps.keySecret}`).toString('base64')}`,
    Accept: 'application/json',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  const res = await f(`${RAZORPAY_API}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
}

function credentials(deps: LinkedAccountDeps) {
  const keyId = deps.keyId ?? process.env.RAZORPAY_KEY_ID;
  const keySecret = deps.keySecret ?? process.env.RAZORPAY_KEY_SECRET;
  return keyId && keySecret ? { ...deps, keyId, keySecret } : null;
}

/** Updates the settlement account of an existing linked account. */
async function updateSettlement(deps: Parameters<typeof call>[0], accountId: string, req: LinkedAccountRequest): Promise<LinkedAccountResult> {
  const res = await call(deps, 'PATCH', `/v2/accounts/${encodeURIComponent(accountId)}`, { settlement_accounts: [settlementBody(req.settlement)] }, req.idempotencyKey);
  const result = classify(res.status, res.body);
  // Some accounts answer the PATCH without the settlement list: keep the id we know
  if (result.kind === 'error' && res.status >= 200 && res.status < 300) return { kind: 'ok', accountId, status: 'pending' };
  return result;
}

/** Creates the linked account (or updates the one we know about). Never throws. */
export async function createOrUpdateLinkedAccount(req: LinkedAccountRequest, deps: LinkedAccountDeps = {}): Promise<LinkedAccountResult> {
  const creds = credentials(deps);
  if (!creds) return { kind: 'disabled', message: 'Razorpay keys are not configured' };
  try {
    if (req.existingAccountId) return await updateSettlement(creds, req.existingAccountId, req);
    const res = await call(creds, 'POST', '/v2/accounts', buildAccountBody(req), req.idempotencyKey);
    const result = classify(res.status, res.body);
    if (result.kind === 'conflict') {
      const existing = accountIdIn(res.body);
      if (existing && (!req.reuseConflictingAccount || (await req.reuseConflictingAccount(existing)))) return await updateSettlement(creds, existing, req);
    }
    return result;
  } catch (error) {
    return { kind: 'error', message: error instanceof Error && error.name === 'TimeoutError' ? 'Razorpay timed out' : 'Could not reach Razorpay' };
  }
}

/** Current status of a linked account (lazy refresh). Never throws. */
export async function fetchLinkedAccount(accountId: string, deps: LinkedAccountDeps = {}): Promise<LinkedAccountResult> {
  const creds = credentials(deps);
  if (!creds) return { kind: 'disabled', message: 'Razorpay keys are not configured' };
  try {
    const res = await call(creds, 'GET', `/v2/accounts/${encodeURIComponent(accountId)}`);
    return classify(res.status, res.body);
  } catch {
    return { kind: 'error', message: 'Could not reach Razorpay' };
  }
}
