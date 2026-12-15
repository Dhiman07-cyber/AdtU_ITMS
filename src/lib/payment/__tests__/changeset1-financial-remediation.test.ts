import crypto from 'crypto';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ── Shared Mocks ──────────────────────────────────────────────────────────────
const mockVerifyCronAuth = vi.fn((_req?: any) => true);
const mockFetchOrderPayments = vi.fn();
const mockFetchOrderDetails = vi.fn();
const mockFetchPaymentDetails = vi.fn();
const mockProcessCapturedPayment = vi.fn();
const mockRecoverPaymentEntitlement = vi.fn();
const mockCreateAuditEvent = vi.fn().mockResolvedValue(undefined);
const mockDecryptData = vi.fn((val: string) => (val?.startsWith('enc:v1:') ? val.replace('enc:v1:', 'DEC_') : val));

const mockPaymentsService = {
  getRecentPendingOrders: vi.fn(),
  getStalePendingOrders: vi.fn(),
  getCompletedPaymentsWithPendingEntitlements: vi.fn(),
  getPaymentByRazorpayId: vi.fn(),
  getPaymentById: vi.fn(),
  getPaymentByRazorpayOrderId: vi.fn(),
  updatePaymentMetadata: vi.fn(),
  getPaymentStats: vi.fn(),
  getPaymentsByStudentUid: vi.fn(),
};

vi.mock('@/lib/security/cron-auth', () => ({
  verifyCronAuth: (req: any) => mockVerifyCronAuth(req),
}));

vi.mock('@/lib/services/payments-supabase', () => ({
  paymentsSupabaseService: mockPaymentsService,
}));

vi.mock('@/lib/payment/razorpay.service', () => ({
  fetchOrderPayments: (...args: any[]) => mockFetchOrderPayments(...args),
  fetchOrderDetails: (...args: any[]) => mockFetchOrderDetails(...args),
  fetchPaymentDetails: (...args: any[]) => mockFetchPaymentDetails(...args),
}));

vi.mock('@/lib/payment/payment.service', () => ({
  processCapturedPayment: (...args: any[]) => mockProcessCapturedPayment(...args),
  recoverPaymentEntitlement: (...args: any[]) => mockRecoverPaymentEntitlement(...args),
  processRefundWebhook: vi.fn(),
}));

vi.mock('@/domains/audit', () => ({
  createAuditEvent: (...args: any[]) => mockCreateAuditEvent(...args),
}));

vi.mock('@/lib/security/encryption.service', () => ({
  decryptData: (v: string) => mockDecryptData(v),
  encryptData: (v: string) => `enc:v1:${v}`,
}));

vi.mock('@/lib/security/api-security', () => ({
  withSecurity: (handler: any) => (req: any) => {
    const queryBody: Record<string, string> = {};
    req?.nextUrl?.searchParams?.forEach((v: string, k: string) => {
      queryBody[k] = v;
    });
    return handler(req, {
      auth: { uid: 'student-1', role: 'admin', email: 'admin@adtu.in' },
      body: queryBody,
      requestId: 'req-1',
    });
  },
}));

vi.mock('@/lib/security/api-auth', () => ({
  verifyApiAuth: vi.fn().mockResolvedValue({
    authenticated: true,
    uid: 'student-1',
    role: 'student',
    email: 'student1@adtu.in',
  }),
}));

vi.mock('@/lib/security/rate-limiter', () => ({
  RateLimits: { READ: {}, WRITE: {}, PAYMENT: {} },
  checkRateLimitDistributed: vi.fn().mockResolvedValue({ allowed: true }),
}));

vi.mock('@/domains/application', () => ({
  getByApplicantUid: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/domains/identity', () => ({
  getStudentByUid: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/domains/admin', () => ({
  getSystemConfig: vi.fn().mockResolvedValue({ data: { busFee: { amount: 6000 } } }),
}));

vi.mock('@/domains/fleet', () => ({
  getAllBuses: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/domains/route', () => ({
  getAll: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/lib/deadline-config-service', () => ({
  getDeadlineConfig: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/firebase-admin', () => ({
  adminDb: null,
}));

const mockSupabaseFrom = vi.fn();
const mockSupabaseRpc = vi.fn();

vi.mock('@/lib/supabase-server', () => ({
  getSupabaseServer: () => ({
    rpc: (...args: any[]) => mockSupabaseRpc(...args),
    from: (...args: any[]) => mockSupabaseFrom(...args),
  }),
}));

function signWebhookBody(body: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}

describe('Changeset 1 — Financial Integrity & Reconciliation Regression Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.RAZORPAY_WEBHOOK_SECRET = 'test_webhook_secret_123';
    mockPaymentsService.getCompletedPaymentsWithPendingEntitlements.mockResolvedValue({ data: [], error: null });
    mockPaymentsService.getStalePendingOrders.mockResolvedValue({ data: [], error: null });
    mockPaymentsService.getRecentPendingOrders.mockResolvedValue({ data: [], error: null });
    mockPaymentsService.updatePaymentMetadata.mockResolvedValue(true);
  });

  // ── F-PAY-01 ────────────────────────────────────────────────────────────────
  describe('F-PAY-01: Out-of-order refund.created / refund.failed must not downgrade processed refunds', () => {
    it('preserves processed status when delayed refund.created arrives after refund.processed', async () => {
      const { POST } = await import('@/app/api/payment/webhook/razorpay/route');
      mockPaymentsService.getPaymentByRazorpayId.mockResolvedValue({
        payment_id: 'pay_001',
        razorpay_payment_id: 'pay_001',
        amount: 6000,
        status: 'Completed',
        metadata: {
          refund_history: [
            { refund_id: 'rfnd_001', amount: 3000, status: 'processed', processed_at: '2026-10-01T10:00:00Z' },
          ],
          latest_refund_id: 'rfnd_001',
          latest_refund_status: 'processed',
        },
      });

      const body = JSON.stringify({
        event: 'refund.created',
        payload: {
          refund: {
            entity: {
              id: 'rfnd_001',
              payment_id: 'pay_001',
              amount: 300000,
              status: 'created',
            },
          },
        },
      });
      const sig = signWebhookBody(body, process.env.RAZORPAY_WEBHOOK_SECRET!);
      const req = new NextRequest('http://localhost/api/payment/webhook/razorpay', {
        method: 'POST',
        body,
        headers: { 'x-razorpay-signature': sig, 'content-type': 'application/json' },
      });

      const res = await POST(req);
      expect(res.status).toBe(200);

      // Must NOT overwrite processed -> created
      if (mockPaymentsService.updatePaymentMetadata.mock.calls.length > 0) {
        const [, updatedMeta] = mockPaymentsService.updatePaymentMetadata.mock.calls[0];
        const entry = updatedMeta.refund_history.find((r: any) => r.refund_id === 'rfnd_001');
        expect(entry.status).toBe('processed');
        expect(updatedMeta.latest_refund_status).toBe('processed');
      } else {
        expect(mockPaymentsService.updatePaymentMetadata).not.toHaveBeenCalled();
      }
    });

    it('preserves processed status when delayed refund.failed arrives after refund.processed', async () => {
      const { POST } = await import('@/app/api/payment/webhook/razorpay/route');
      mockPaymentsService.getPaymentByRazorpayId.mockResolvedValue({
        payment_id: 'pay_002',
        razorpay_payment_id: 'pay_002',
        amount: 6000,
        status: 'Refunded',
        metadata: {
          refund_history: [
            { refund_id: 'rfnd_002', amount: 6000, status: 'processed', processed_at: '2026-10-01T10:00:00Z' },
          ],
        },
      });

      const body = JSON.stringify({
        event: 'refund.failed',
        payload: {
          refund: {
            entity: {
              id: 'rfnd_002',
              payment_id: 'pay_002',
              amount: 600000,
              status: 'failed',
            },
          },
        },
      });
      const sig = signWebhookBody(body, process.env.RAZORPAY_WEBHOOK_SECRET!);
      const req = new NextRequest('http://localhost/api/payment/webhook/razorpay', {
        method: 'POST',
        body,
        headers: { 'x-razorpay-signature': sig, 'content-type': 'application/json' },
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(mockPaymentsService.updatePaymentMetadata).not.toHaveBeenCalled();
    });
  });

  // ── F-PAY-03 ────────────────────────────────────────────────────────────────
  describe('F-PAY-03: Cron payment reconciliation handles Razorpay collection object, trusted notes, currency/amount checks & decryption', () => {
    it('reconciles captured payment from Razorpay { entity: "collection", items: [...] } using trusted order notes and decrypted student_id', async () => {
      const { GET } = await import('@/app/api/cron/payment-reconciliation/route');
      mockPaymentsService.getRecentPendingOrders.mockResolvedValue({
        data: [
          {
            razorpay_order_id: 'order_rec_1',
            student_uid: 'uid_student_1',
            student_id: 'enc:v1:ADTU2026001',
          },
        ],
        error: null,
      });
      mockFetchOrderPayments.mockResolvedValue({
        entity: 'collection',
        count: 1,
        items: [
          {
            id: 'pay_cap_1',
            order_id: 'order_rec_1',
            status: 'captured',
            amount: 600000,
            currency: 'INR',
            notes: { userId: 'attacker_uid', sessionStartYear: '2099' },
          },
        ],
      });
      mockFetchOrderDetails.mockResolvedValue({
        id: 'order_rec_1',
        amount: 600000,
        currency: 'INR',
        notes: { userId: 'uid_student_1', sessionStartYear: '2026', type: 'renewal' },
      });
      mockProcessCapturedPayment.mockResolvedValue({ status: 'success' });

      const req = new NextRequest('http://localhost/api/cron/payment-reconciliation', { method: 'GET' });
      const res = await GET(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.recoveredCount).toBe(1);
      expect(json.failedCount).toBe(0);
      expect(mockProcessCapturedPayment).toHaveBeenCalledTimes(1);
      const callArg = mockProcessCapturedPayment.mock.calls[0][0];
      expect(callArg.notes.sessionStartYear).toBe('2026');
      expect(callArg.notes.studentId).toBe('DEC_ADTU2026001');
      expect(callArg.notes.userId).toBe('uid_student_1');
    });

    it('rejects captured payment with non-INR currency or amount mismatch against order', async () => {
      const { GET } = await import('@/app/api/cron/payment-reconciliation/route');
      mockPaymentsService.getRecentPendingOrders.mockResolvedValue({
        data: [{ razorpay_order_id: 'order_bad_1', student_uid: 'uid_1', student_id: null }],
        error: null,
      });
      mockFetchOrderPayments.mockResolvedValue({
        entity: 'collection',
        count: 1,
        items: [{ id: 'pay_bad_1', status: 'captured', amount: 10000, currency: 'USD', notes: {} }],
      });
      mockFetchOrderDetails.mockResolvedValue({
        id: 'order_bad_1',
        amount: 600000,
        currency: 'INR',
        notes: { userId: 'uid_1' },
      });

      const req = new NextRequest('http://localhost/api/cron/payment-reconciliation', { method: 'GET' });
      const res = await GET(req);
      const json = await res.json();

      expect(json.recoveredCount).toBe(0);
      expect(json.failedCount).toBe(1);
      expect(mockProcessCapturedPayment).not.toHaveBeenCalled();
    });
  });

  // ── F-PAY-04 ────────────────────────────────────────────────────────────────
  describe('F-PAY-04: /api/payment/recover prioritizes trusted order notes, validates currency/amount, and uses order lookup', () => {
    it('prefers server orderInfo.notes over untrusted razorpayPayment.notes and rejects amount/currency mismatch', async () => {
      const { GET } = await import('@/app/api/payment/recover/route');
      mockPaymentsService.getPaymentByRazorpayOrderId.mockResolvedValue(null);
      mockPaymentsService.getPaymentsByStudentUid.mockResolvedValue([
        {
          payment_id: 'order_trust_1',
          razorpay_order_id: 'order_trust_1',
          status: 'Pending',
          created_at: new Date().toISOString(),
        },
      ]);
      mockFetchOrderPayments.mockResolvedValue({
        entity: 'collection',
        count: 1,
        items: [
          {
            id: 'pay_rec_1',
            order_id: 'order_trust_1',
            status: 'captured',
            amount: 600000,
            currency: 'INR',
            method: 'upi',
            notes: { userId: 'student-1', sessionStartYear: '2099', type: 'forged' },
          },
        ],
      });
      mockFetchOrderDetails.mockResolvedValue({
        id: 'order_trust_1',
        amount: 600000,
        currency: 'INR',
        notes: { userId: 'student-1', sessionStartYear: '2026', type: 'renewal' },
      });
      mockProcessCapturedPayment.mockResolvedValue({ status: 'success', paymentId: 'pay_rec_1' });

      const req = new NextRequest('http://localhost/api/payment/recover?orderId=order_trust_1', { method: 'GET' });
      const res = await GET(req);
      expect(res.status).toBe(200);
      expect(mockProcessCapturedPayment).toHaveBeenCalledTimes(1);
      const arg = mockProcessCapturedPayment.mock.calls[0][0];
      expect(arg.notes.sessionStartYear).toBe('2026');
      expect(arg.notes.type).toBe('renewal');
    });

    it('keeps a known order pending when the gateway cannot answer either lookup', async () => {
      const { GET } = await import('@/app/api/payment/recover/route');
      const { getByApplicantUid } = await import('@/domains/application');
      vi.mocked(getByApplicantUid).mockResolvedValueOnce({ state: 'approved', paymentId: 'pay_previous' } as any);
      mockPaymentsService.getPaymentsByStudentUid.mockResolvedValue([
        { razorpay_order_id: 'order_offline', payment_id: 'order_offline', status: 'Pending' },
      ]);
      mockFetchOrderPayments.mockRejectedValue(new Error('offline'));
      mockFetchOrderDetails.mockRejectedValue(new Error('offline'));
      const response = await GET(new NextRequest('http://localhost/api/payment/recover?orderId=order_offline&studentUid=uid-offline'));
      expect((await response.json()).status).toBe('verification_pending');
      expect(mockFetchPaymentDetails).not.toHaveBeenCalled();
      expect(mockProcessCapturedPayment).not.toHaveBeenCalled();
    });

    it.each(['Captured_Pending_Review', 'Duplicate_Pending_Refund', 'Refunded', 'Refund_Denied'])(
      'returns the exact ledger outcome %s for an older explicitly selected order', async (status) => {
        const { GET } = await import('@/app/api/payment/recover/route');
        mockPaymentsService.getPaymentsByStudentUid.mockResolvedValue([]);
        mockPaymentsService.getPaymentByRazorpayOrderId.mockResolvedValue({
          razorpay_order_id: 'order_old', razorpay_payment_id: 'pay_old', status, student_uid: 'student-1',
        });
        const response = await GET(new NextRequest('http://localhost/api/payment/recover?orderId=order_old'));
        expect(await response.json()).toMatchObject({ status: status.toLowerCase(), orderId: 'order_old', paymentId: 'pay_old' });
        expect(mockProcessCapturedPayment).not.toHaveBeenCalled();
      }
    );

    it('rejects captured payment on /api/payment/recover when amount mismatches authoritative order', async () => {
      const { GET } = await import('@/app/api/payment/recover/route');
      mockPaymentsService.getPaymentByRazorpayOrderId.mockResolvedValue(null);
      mockPaymentsService.getPaymentsByStudentUid.mockResolvedValue([
        {
          payment_id: 'order_underpaid_1',
          razorpay_order_id: 'order_underpaid_1',
          status: 'Pending',
          created_at: new Date().toISOString(),
        },
      ]);
      mockFetchOrderPayments.mockResolvedValue({
        entity: 'collection',
        count: 1,
        items: [
          {
            id: 'pay_underpaid_1',
            order_id: 'order_underpaid_1',
            status: 'captured',
            amount: 10000,
            currency: 'INR',
            method: 'upi',
            notes: { userId: 'student-1' },
          },
        ],
      });
      mockFetchOrderDetails.mockResolvedValue({
        id: 'order_underpaid_1',
        amount: 600000,
        currency: 'INR',
        notes: { userId: 'student-1' },
      });

      const req = new NextRequest('http://localhost/api/payment/recover?orderId=order_underpaid_1&studentUid=student-2', { method: 'GET' });
      const res = await GET(req);
      expect(res.status).toBe(400);
      expect(mockProcessCapturedPayment).not.toHaveBeenCalled();
    });
  });

  // ── F-PAY-05 ────────────────────────────────────────────────────────────────
  describe('F-PAY-05: /api/admin/dashboard-counts aggregates Completed-only revenue via getPaymentStats', () => {
    it('uses paymentsSupabaseService.getPaymentStats() instead of summing raw non-Completed payments', async () => {
      const { GET } = await import('@/app/api/admin/dashboard-counts/route');
      mockSupabaseRpc.mockResolvedValue({ data: [{}], error: null });
      mockSupabaseFrom.mockImplementation((table: string) => {
        if (table === 'payments') {
          throw new Error('dashboard-counts must not query raw unfiltered payments table');
        }
        return {
          select: () => ({
            eq: () => ({ gt: () => Promise.resolve({ data: [], error: null }) }),
            then: (resolve: any) => resolve({ count: 0, data: [], error: null }),
          }),
        };
      });
      mockPaymentsService.getPaymentStats.mockResolvedValue({
        totalPayments: 12,
        completedPayments: 5,
        pendingPayments: 4,
        duplicateRefundCount: 1,
        unresolvedReviewCount: 2,
        totalRevenue: 30000,
        onlinePayments: 3,
        offlinePayments: 2,
      });

      const req = new NextRequest('http://localhost/api/admin/dashboard-counts', { method: 'GET' });
      const res = await GET(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(mockPaymentsService.getPaymentStats).toHaveBeenCalledTimes(1);
      expect(json.data.totalRevenue).toBe(30000);
      expect(json.data.onlinePayments).toBe(3);
      expect(json.data.offlinePayments).toBe(2);
    });
  });
});
