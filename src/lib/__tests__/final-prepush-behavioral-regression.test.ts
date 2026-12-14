import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockVerifyApiAuth = vi.fn();
const mockRequireModeratorPermission = vi.fn().mockResolvedValue(null);
const mockGetDriverById = vi.fn();
const mockUpdateDriver = vi.fn();
const mockSupabaseFrom = vi.fn();
const mockReadFeedbackPaginated = vi.fn();
const mockCleanupOldFeedback = vi.fn();

vi.mock('@/lib/security/api-auth', () => ({
  verifyApiAuth: (...args: any[]) => mockVerifyApiAuth(...args),
}));

vi.mock('@/lib/security/moderator-permissions', () => ({
  requireModeratorPermission: (...args: any[]) => mockRequireModeratorPermission(...args),
  getModeratorPermissions: vi.fn().mockResolvedValue({ students: { canView: true } }),
}));

vi.mock('@/domains/identity', () => ({
  getDriverById: (...args: any[]) => mockGetDriverById(...args),
  updateDriver: (...args: any[]) => mockUpdateDriver(...args),
  getUserById: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/supabase-server', () => ({
  getSupabaseServer: () => ({
    from: (...args: any[]) => mockSupabaseFrom(...args),
  }),
}));

vi.mock('@/lib/feedback-utils', () => ({
  readFeedback: vi.fn().mockResolvedValue([]),
  readFeedbackPaginated: (...args: any[]) => mockReadFeedbackPaginated(...args),
  cleanupOldFeedback: (...args: any[]) => mockCleanupOldFeedback(...args),
  addFeedback: vi.fn(),
  checkRateLimit: vi.fn(),
  generateFeedbackId: vi.fn(),
  getAutoDeleteDate: vi.fn(),
}));

vi.mock('@/lib/firebase-admin', () => ({
  auth: {
    verifyIdToken: vi.fn().mockResolvedValue({ uid: 'admin-1', email: 'admin@adtu.in' }),
  },
  adminAuth: {
    verifyIdToken: vi.fn().mockResolvedValue({ uid: 'admin-1', email: 'admin@adtu.in' }),
  },
}));

vi.mock('@/lib/security/role-cache', () => ({
  resolveUserRole: vi.fn().mockResolvedValue({ role: 'admin', name: 'Admin' }),
}));

describe('Final Pre-Push Behavioral Regression Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('F-FLT-04: POST /api/admin/set-driver-reserved active-trip guard & bus unassignment', () => {
    it('rejects with 409 when driver currently has an active non-expired trip', async () => {
      const { POST } = await import('@/app/api/admin/set-driver-reserved/route');
      mockVerifyApiAuth.mockResolvedValue({ authenticated: true, uid: 'admin-1', role: 'admin' });
      mockGetDriverById.mockResolvedValue({ uid: 'drv-1', fullName: 'Driver One', busId: 'bus_01' });
      mockSupabaseFrom.mockImplementation((table: string) => {
        if (table === 'active_trips') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  gt: () => ({
                    maybeSingle: () => Promise.resolve({ data: { trip_id: 'trip-1', bus_id: 'bus_01' }, error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        return {};
      });

      const req = new NextRequest('http://localhost/api/admin/set-driver-reserved', {
        method: 'POST',
        body: JSON.stringify({ driverUID: 'drv-1' }),
        headers: { 'content-type': 'application/json' },
      });
      const res = await POST(req);
      expect(res.status).toBe(409);
      expect(mockUpdateDriver).not.toHaveBeenCalled();
    });
  });

  describe('F-SCN-01: validateStudentScannerContext rejects off-duty drivers supplying arbitrary scannerBusId', () => {
    it('returns 403 when driver has no active trip even if caller supplies scannerBusId', async () => {
      const { validateStudentScannerContext } = await import('@/lib/security/scanner-auth');
      mockSupabaseFrom.mockImplementation(() => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              gt: () => ({
                limit: () => ({
                  maybeSingle: () => Promise.resolve({ data: null, error: null }),
                }),
              }),
            }),
          }),
        }),
      }));

      const denied = await validateStudentScannerContext(
        { uid: 'drv-offduty', role: 'driver' },
        'bus_99'
      );
      expect(denied).not.toBeNull();
      expect(denied!.status).toBe(403);
    });

    it('returns 403 when driver supplies scannerBusId that mismatches active trip bus_id', async () => {
      const { validateStudentScannerContext } = await import('@/lib/security/scanner-auth');
      mockSupabaseFrom.mockImplementation(() => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              gt: () => ({
                limit: () => ({
                  maybeSingle: () =>
                    Promise.resolve({
                      data: { trip_id: 't-1', bus_id: 'bus_01', expires_at: new Date(Date.now() + 3600_000).toISOString() },
                      error: null,
                    }),
                }),
              }),
            }),
          }),
        }),
      }));

      const denied = await validateStudentScannerContext(
        { uid: 'drv-active', role: 'driver' },
        'bus_02'
      );
      expect(denied).not.toBeNull();
      expect(denied!.status).toBe(403);
    });
  });

  describe('F-ADM-03 & F-ADM-05: GET /api/feedback clamps limit, preserves page >= 2 items, and skips destructive GET cleanup', () => {
    it('returns page 2 items without double-slicing and never runs cleanupOldFeedback on GET', async () => {
      const { GET } = await import('@/app/api/feedback/route');
      mockReadFeedbackPaginated.mockResolvedValue({
        total: 40,
        entries: [
          {
            id: 'fb-26',
            user_id: 'u-1',
            name: 'Student A',
            email: 'a@adtu.in',
            message: 'Page 2 item',
            created_at: '2026-10-01T10:00:00Z',
          },
        ],
      });

      const req = new NextRequest('http://localhost/api/feedback?page=2&limit=99999', {
        method: 'GET',
        headers: { authorization: 'Bearer valid-admin-token' },
      });
      const res = await GET(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(mockReadFeedbackPaginated).toHaveBeenCalledWith(2, 100);
      expect(mockCleanupOldFeedback).not.toHaveBeenCalled();
      expect(json.limit).toBe(100);
      expect(json.items).toHaveLength(1);
      expect(json.items[0].id).toBe('fb-26');
    });
  });

  describe('F-FE-03: clearStudentCache purges cached student dashboard data', () => {
    it('clears cached dashboard entry for a signed-out student', async () => {
      const { getCachedStudentDashboard, setCachedStudentDashboard, clearStudentCache } = await import(
        '@/lib/student-cache'
      );
      setCachedStudentDashboard('stu-1', { student: { uid: 'stu-1', status: 'active' } });
      expect(getCachedStudentDashboard('stu-1')?.data.student.status).toBe('active');

      clearStudentCache();
      expect(getCachedStudentDashboard('stu-1')).toBeNull();
    });
  });
});
