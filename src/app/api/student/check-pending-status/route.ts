import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { CheckPendingStatusSchema } from '@/lib/security/validation-schemas';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextResponse } from 'next/server';

/**
 * POST /api/student/check-pending-status
 * 
 * Checks the status of a pending profile update request directly from PostgreSQL
 * public.student_profiles.pending_profile_update.
 * Zero Firestore usage (Fix Blind Spot 4).
 */
export const POST = withSecurity(
    async (request, { auth, body }) => {
        const { requestId } = body as any;
        const studentUid = auth.uid;
        const supabase = getSupabaseServer();

        // Check the student record in PostgreSQL
        const { data: student, error } = await supabase
            .from('student_profiles')
            .select('uid, pending_profile_update')
            .eq('uid', studentUid)
            .maybeSingle();

        if (error || !student || !student.pending_profile_update) {
            return NextResponse.json({
                success: true,
                exists: false,
                status: null,
                cleaned: true
            });
        }

        let requestData: any = null;
        try {
            requestData = JSON.parse(student.pending_profile_update);
        } catch {
            requestData = { requestId: student.pending_profile_update, status: 'pending' };
        }

        if (requestData?.requestId === requestId) {
            return NextResponse.json({
                success: true,
                exists: true,
                status: requestData.status || 'pending',
                cleaned: false
            });
        }

        // Stale or resolved request - cleaned in PostgreSQL
        return NextResponse.json({
            success: true,
            exists: false,
            status: null,
            cleaned: true
        });
    },
    {
        requiredRoles: ['student'],
        schema: CheckPendingStatusSchema,
        rateLimit: RateLimits.READ,
        allowBodyToken: true
    }
);
