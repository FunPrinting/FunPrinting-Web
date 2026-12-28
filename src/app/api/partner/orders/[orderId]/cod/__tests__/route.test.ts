import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  connectDB: vi.fn(async () => undefined),
  resolvePartnerRequest: vi.fn(),
  orderFindOne: vi.fn(),
  orderFindOneAndUpdate: vi.fn(),
  createJobForOrder: vi.fn(async () => ({ jobId: 'JORD1', status: 'queued' })),
  announce: vi.fn(async () => undefined),
  ensureOrderConversation: vi.fn(async () => ({ conversationId: 'chat_1' })),
  appendChatMessage: vi.fn(async () => ({})),
  convUpdateOne: vi.fn(async () => ({})),
  printJobFindOneAndUpdate: vi.fn(),
  printJobFindOne: vi.fn(),
  orderUpdateOne: vi.fn(async () => ({})),
  userUpdateOne: vi.fn(async () => ({})),
}));

vi.mock('@/lib/mongodb', () => ({ default: mocks.connectDB }));
vi.mock('@/lib/authz', () => ({ resolvePartnerRequest: mocks.resolvePartnerRequest }));
vi.mock('@/lib/jobs/service', () => {
  class JobError extends Error {
    constructor(message: string, public readonly status = 400) {
      super(message);
    }
  }
  return { createJobForOrder: mocks.createJobForOrder, announce: mocks.announce, JobError };
});
vi.mock('@/lib/chat/service', () => ({
  ensureOrderConversation: mocks.ensureOrderConversation,
  appendChatMessage: mocks.appendChatMessage,
}));
vi.mock('@/models/Order', () => ({
  default: { findOne: mocks.orderFindOne, findOneAndUpdate: mocks.orderFindOneAndUpdate, updateOne: mocks.orderUpdateOne },
}));
vi.mock('@/models/Conversation', () => ({ default: { updateOne: mocks.convUpdateOne } }));
vi.mock('@/models/PrintJob', () => ({
  default: { findOneAndUpdate: mocks.printJobFindOneAndUpdate, findOne: mocks.printJobFindOne },
}));
vi.mock('@/models/User', () => ({ default: { updateOne: mocks.userUpdateOne } }));

import { POST } from '@/app/api/partner/orders/[orderId]/cod/route';

describe('POST /api/partner/orders/[orderId]/cod', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolvePartnerRequest.mockResolvedValue({
      partner: { _id: 'p1', businessName: 'Campus Print' },
      userId: 'u_partner',
    });
  });

  it('approves COD order, queues PrintJob, and updates conversation approval status', async () => {
    mocks.orderFindOne.mockReturnValue({
      lean: async () => ({ _id: 'o1', orderId: 'ORD1', paymentMethod: 'cod', status: 'pending_cod_approval' }),
    });
    mocks.orderFindOneAndUpdate.mockReturnValue({
      lean: async () => ({ _id: 'o1', orderId: 'ORD1', paymentMethod: 'cod', status: 'processing' }),
    });

    const req = new NextRequest('http://localhost/api/partner/orders/ORD1/cod', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'approve' }),
    });
    const res = await POST(req, { params: Promise.resolve({ orderId: 'ORD1' }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, job: { jobId: 'JORD1', status: 'queued' } });
    expect(mocks.createJobForOrder).toHaveBeenCalledWith('ORD1', expect.objectContaining({ actor: 'partner:p1' }));
    expect(mocks.convUpdateOne).toHaveBeenCalledWith({ conversationId: 'chat_1' }, { $set: { codApprovalStatus: 'approved' } });
  });

  it('declines unapproved COD order cleanly without Razorpay', async () => {
    mocks.orderFindOne.mockReturnValue({
      lean: async () => ({ _id: 'o1', orderId: 'ORD1', paymentMethod: 'cod', status: 'pending_cod_approval' }),
    });
    mocks.orderFindOneAndUpdate.mockReturnValue({
      lean: async () => ({ _id: 'o1', orderId: 'ORD1', status: 'cancelled' }),
    });

    const req = new NextRequest('http://localhost/api/partner/orders/ORD1/cod', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'decline', reason: 'No confirmation in chat' }),
    });
    const res = await POST(req, { params: Promise.resolve({ orderId: 'ORD1' }) });
    expect(res.status).toBe(200);
    expect(mocks.createJobForOrder).not.toHaveBeenCalled();
    expect(mocks.convUpdateOne).toHaveBeenCalledWith({ conversationId: 'chat_1' }, { $set: { codApprovalStatus: 'rejected' } });
  });

  it('legacy order without userId: no-show penalises the stored account email', async () => {
    mocks.orderFindOne.mockReturnValue({
      lean: async () => ({
        _id: 'o1',
        orderId: 'ORD1',
        paymentMethod: 'cod',
        status: 'ready_for_pickup',
        customerInfo: { email: 'Defaulter@Example.com' },
      }),
    });
    mocks.orderFindOneAndUpdate.mockReturnValue({
      lean: async () => ({ _id: 'o1', orderId: 'ORD1', status: 'cancelled' }),
    });
    mocks.printJobFindOneAndUpdate.mockReturnValue({
      lean: async () => ({ partnerId: 'p1' }),
    });

    const req = new NextRequest('http://localhost/api/partner/orders/ORD1/cod', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'no_show' }),
    });
    const res = await POST(req, { params: Promise.resolve({ orderId: 'ORD1' }) });
    expect(res.status).toBe(200);
    expect(mocks.userUpdateOne).toHaveBeenCalledWith(
      { email: 'defaulter@example.com' },
      { $inc: { failedCodCount: 1 }, $set: { codBlocked: true } }
    );
  });
  function codRequest(body: Record<string, unknown>) {
    return new NextRequest('http://localhost/api/partner/orders/ORD1/cod', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  it('no-show penalises the account that placed the order (userId), not a typed contact email', async () => {
    mocks.orderFindOne.mockReturnValue({
      lean: async () => ({
        _id: 'o1',
        orderId: 'ORD1',
        paymentMethod: 'cod',
        paymentStatus: 'cod_pending',
        status: 'printed',
        userId: '64b7f0c2a1e4d5f6a7b8c9d0',
        customerInfo: { email: 'placer@example.com' },
        contactEmail: 'innocent@example.com',
      }),
    });
    mocks.orderFindOneAndUpdate.mockReturnValue({ lean: async () => ({ _id: 'o1', orderId: 'ORD1', status: 'cancelled' }) });
    mocks.printJobFindOneAndUpdate.mockReturnValue({ lean: async () => null });

    const res = await POST(codRequest({ action: 'no_show' }), { params: Promise.resolve({ orderId: 'ORD1' }) });
    expect(res.status).toBe(200);
    expect(mocks.userUpdateOne).toHaveBeenCalledTimes(1);
    expect(mocks.userUpdateOne).toHaveBeenCalledWith(
      { _id: '64b7f0c2a1e4d5f6a7b8c9d0' },
      { $inc: { failedCodCount: 1 }, $set: { codBlocked: true } }
    );
    const [filter] = mocks.orderFindOneAndUpdate.mock.calls[0];
    expect(filter).toMatchObject({ status: { $in: ['printed', 'ready_for_pickup'] }, paymentStatus: { $ne: 'completed' } });
  });

  it.each(['pending_cod_approval', 'processing', 'printing'])('rejects no-show before the order is ready (%s)', async (status) => {
    mocks.orderFindOne.mockReturnValue({
      lean: async () => ({ _id: 'o1', orderId: 'ORD1', paymentMethod: 'cod', paymentStatus: 'cod_pending', status, customerInfo: { email: 'a@example.com' } }),
    });
    const res = await POST(codRequest({ action: 'no_show' }), { params: Promise.resolve({ orderId: 'ORD1' }) });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/printed or ready for pickup/);
    expect(mocks.orderFindOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.printJobFindOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.userUpdateOne).not.toHaveBeenCalled();
  });

  it('rejects no-show when the shop already collected the cash', async () => {
    mocks.orderFindOne.mockReturnValue({
      lean: async () => ({ _id: 'o1', orderId: 'ORD1', paymentMethod: 'cod', paymentStatus: 'completed', status: 'ready_for_pickup', customerInfo: { email: 'a@example.com' } }),
    });
    const res = await POST(codRequest({ action: 'no_show' }), { params: Promise.resolve({ orderId: 'ORD1' }) });
    expect(res.status).toBe(409);
    expect(mocks.userUpdateOne).not.toHaveBeenCalled();
  });

  it('approve: rolls the order back to pending_cod_approval when job creation fails', async () => {
    mocks.orderFindOne.mockReturnValue({
      lean: async () => ({ _id: 'o1', orderId: 'ORD1', paymentMethod: 'cod', status: 'pending_cod_approval', orderStatus: 'pending' }),
    });
    mocks.orderFindOneAndUpdate.mockReturnValue({
      lean: async () => ({ _id: 'o1', orderId: 'ORD1', paymentMethod: 'cod', status: 'processing' }),
    });
    mocks.createJobForOrder.mockRejectedValueOnce(new Error('db down'));
    mocks.printJobFindOne.mockReturnValue({ lean: async () => null });

    const res = await POST(codRequest({ action: 'approve' }), { params: Promise.resolve({ orderId: 'ORD1' }) });
    expect(res.status).toBe(500);
    expect(mocks.orderUpdateOne).toHaveBeenCalledTimes(1);
    const [filter, update] = mocks.orderUpdateOne.mock.calls[0] as unknown as [Record<string, unknown>, Record<string, any>];
    expect(filter).toMatchObject({ _id: 'o1', status: 'processing' });
    expect(update.$set).toMatchObject({ status: 'pending_cod_approval', orderStatus: 'pending' });
    expect(update.$unset).toMatchObject({ 'cod.approvedAt': '', 'cod.approvedBy': '' });
    expect(mocks.convUpdateOne).not.toHaveBeenCalled();
  });

  it('approve: keeps the approval if a job exists despite the error', async () => {
    mocks.orderFindOne.mockReturnValue({
      lean: async () => ({ _id: 'o1', orderId: 'ORD1', paymentMethod: 'cod', status: 'pending_cod_approval' }),
    });
    mocks.orderFindOneAndUpdate.mockReturnValue({
      lean: async () => ({ _id: 'o1', orderId: 'ORD1', paymentMethod: 'cod', status: 'processing' }),
    });
    mocks.createJobForOrder.mockRejectedValueOnce(new Error('notify failed'));
    mocks.printJobFindOne.mockReturnValue({ lean: async () => ({ jobId: 'JORD1', status: 'queued' }) });

    const res = await POST(codRequest({ action: 'approve' }), { params: Promise.resolve({ orderId: 'ORD1' }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, job: { jobId: 'JORD1' } });
    expect(mocks.orderUpdateOne).not.toHaveBeenCalled();
  });
});

