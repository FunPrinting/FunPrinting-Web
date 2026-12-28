import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const mocks = vi.hoisted(() => ({
  connectDB: vi.fn(async () => undefined),
  requireUser: vi.fn(),
  orderFindOne: vi.fn(),
  orderFindOneAndUpdate: vi.fn(),
  orderFindById: vi.fn(),
  syncJobFromOrderStatus: vi.fn(async () => undefined),
  ensureOrderConversation: vi.fn(async () => ({ conversationId: 'chat_1' })),
  appendChatMessage: vi.fn(async () => ({})),
}));

vi.mock('@/lib/mongodb', () => ({ default: mocks.connectDB }));
vi.mock('@/lib/authz', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/jobs/service', () => ({ syncJobFromOrderStatus: mocks.syncJobFromOrderStatus }));
vi.mock('@/lib/chat/service', () => ({
  ensureOrderConversation: mocks.ensureOrderConversation,
  appendChatMessage: mocks.appendChatMessage,
}));
vi.mock('@/models/Order', () => ({
  default: {
    findOne: mocks.orderFindOne,
    findOneAndUpdate: mocks.orderFindOneAndUpdate,
    findById: mocks.orderFindById,
  },
}));
vi.mock('next/server', async () => {
  const actual = await vi.importActual<typeof import('next/server')>('next/server');
  return { ...actual, after: (fn: () => unknown) => { void fn(); } };
});

import { POST } from '@/app/api/orders/[id]/collect-qr/route';

const USER_ID = '64b7f0c2a1e4d5f6a7b8c9d0';

function post() {
  return POST(new NextRequest('http://localhost/api/orders/ORD1/collect-qr', { method: 'POST' }), {
    params: Promise.resolve({ id: 'ORD1' }),
  });
}

function orderReturns(order: Record<string, unknown>) {
  mocks.orderFindOne.mockReturnValue({ lean: async () => order });
}

const readyCod = {
  _id: 'o1',
  orderId: 'ORD1',
  userId: USER_ID,
  customerInfo: { email: 'owner@example.com', name: 'Asha' },
  deliveryOption: { type: 'pickup' },
  status: 'ready_for_pickup',
  paymentMethod: 'cod',
  paymentStatus: 'cod_pending',
  amount: 95,
  pricing: { total: 95 },
};

describe('POST /api/orders/[id]/collect-qr', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireUser.mockResolvedValue({ id: USER_ID, email: 'owner@example.com', role: 'customer' });
  });

  it('propagates 401 when unauthenticated', async () => {
    mocks.requireUser.mockResolvedValue(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }));
    const res = await post();
    expect(res.status).toBe(401);
  });

  it('rejects a different signed-in user with 403 (legacy order matched by email)', async () => {
    orderReturns({ ...readyCod, userId: undefined, customerInfo: { email: 'other@example.com' } });
    const res = await post();
    expect(res.status).toBe(403);
    expect(mocks.orderFindOneAndUpdate).not.toHaveBeenCalled();
  });

  it('rejects with 403 when the order belongs to another account id, even if the email matches', async () => {
    orderReturns({ ...readyCod, paymentStatus: 'completed', userId: '64b7f0c2a1e4d5f6a7b8c9d1' });
    const res = await post();
    expect(res.status).toBe(403);
    expect(mocks.orderFindOneAndUpdate).not.toHaveBeenCalled();
  });

  it('rejects unprinted orders with 409', async () => {
    orderReturns({ ...readyCod, status: 'pending_cod_approval' });
    const res = await post();
    expect(res.status).toBe(409);
    expect(mocks.orderFindOneAndUpdate).not.toHaveBeenCalled();
  });

  it('does not let the customer settle COD cash: 409 and no payment fields change', async () => {
    orderReturns(readyCod);
    const res = await post();
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toMatchObject({ success: false, code: 'cod_cash_unconfirmed' });
    expect(body.error).toMatch(/shop must confirm your cash payment first/i);
    expect(mocks.orderFindOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.appendChatMessage).not.toHaveBeenCalled();
    expect(mocks.syncJobFromOrderStatus).not.toHaveBeenCalled();
  });

  it('rejects an unpaid online order with 409', async () => {
    orderReturns({ ...readyCod, paymentMethod: 'online', paymentStatus: 'pending' });
    const res = await post();
    expect(res.status).toBe(409);
    expect(mocks.orderFindOneAndUpdate).not.toHaveBeenCalled();
  });

  it('marks a COD order the shop already settled as collected, without touching payment fields', async () => {
    orderReturns({ ...readyCod, paymentStatus: 'completed' });
    mocks.orderFindOneAndUpdate.mockReturnValue({
      lean: async () => ({ ...readyCod, paymentStatus: 'completed', status: 'completed' }),
    });
    const res = await post();
    expect(res.status).toBe(200);
    expect((await res.json()).success).toBe(true);

    const [filter, update] = mocks.orderFindOneAndUpdate.mock.calls[0];
    expect(filter).toMatchObject({ _id: 'o1', paymentStatus: 'completed' });
    expect(update.$set).toMatchObject({
      status: 'completed',
      orderStatus: 'completed',
      'cod.qrVerifiedByEmail': 'owner@example.com',
    });
    for (const key of ['paymentStatus', 'amountPaid', 'paidAt', 'cod.cashCollectedAt', 'cod.cashCollectedBy']) {
      expect(update.$set).not.toHaveProperty([key]);
    }
    expect(mocks.syncJobFromOrderStatus).toHaveBeenCalledWith('ORD1', 'completed', 'customer:owner@example.com');
  });

  it('marks a paid online order collected for the owner of a legacy (email-only) order', async () => {
    orderReturns({ ...readyCod, userId: undefined, paymentMethod: 'online', paymentStatus: 'completed', status: 'printed' });
    mocks.orderFindOneAndUpdate.mockReturnValue({
      lean: async () => ({ ...readyCod, paymentMethod: 'online', paymentStatus: 'completed', status: 'completed' }),
    });
    const res = await post();
    expect(res.status).toBe(200);
    expect(mocks.orderFindOneAndUpdate).toHaveBeenCalledTimes(1);
  });
});
