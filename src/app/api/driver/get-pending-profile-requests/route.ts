import { getAllBuses } from '@/domains/fleet';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { EmptySchema } from '@/lib/security/validation-schemas';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextResponse } from 'next/server';

/**
 * POST /api/driver/get-pending-profile-requests
 * 
 * Fetches pending profile update requests for students on the driver's assigned buses.
 * 100% PostgreSQL from public.student_profiles.pending_profile_update (Zero Firestore).
 */
export const POST = withSecurity(
  async (request, { auth }) => {
    const driverUid = auth.uid;
    const supabase = getSupabaseServer();

    // Get all buses assigned to this driver (from PG)
    const allBuses = await getAllBuses();
    const driverBuses = allBuses.filter(
      b => (b as any).assignedDriverId === driverUid || b.driverUID === driverUid
    );
    const busIds = driverBuses.map(b => b.busId || b.id || '').filter(Boolean);

    if (busIds.length === 0) {
      return NextResponse.json({
        success: true,
        requests: []
      });
    }

    const { data: students, error } = await supabase
      .from('student_profiles')
      .select('uid, full_name, profile_photo_url, bus_id, pending_profile_update')
      .in('bus_id', busIds)
      .not('pending_profile_update', 'is', null);

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    const requests: any[] = [];
    for (const student of students || []) {
      if (!student.pending_profile_update) continue;
      try {
        const req = JSON.parse(student.pending_profile_update);
        if (req && req.status === 'pending') {
          requests.push(req);
        }
      } catch {
        requests.push({
          requestId: student.pending_profile_update,
          studentUid: student.uid,
          studentName: student.full_name,
          currentImageUrl: student.profile_photo_url,
          newImageUrl: null,
          currentName: student.full_name,
          newName: student.full_name,
          busId: student.bus_id,
          status: 'pending',
          createdAt: null
        });
      }
    }

    return NextResponse.json({
      success: true,
      requests
    });
  },
  {
    requiredRoles: ['driver', 'moderator', 'admin'],
    schema: EmptySchema,
    rateLimit: RateLimits.READ
  }
);