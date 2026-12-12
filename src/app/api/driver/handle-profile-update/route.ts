import { getAllBuses, getBusById } from '@/domains/fleet';
import { getStudentById } from '@/domains/identity';
import { invalidateStudentAssignment } from '@/domains/student';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { HandleProfileUpdateSchema } from '@/lib/security/validation-schemas';
import { getSupabaseServer } from '@/lib/supabase-server';
import { v2 as cloudinary } from 'cloudinary';
import { NextResponse } from 'next/server';

// Configure Cloudinary
if (process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET && process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME) {
  cloudinary.config({
    cloud_name: process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
}

/**
 * Helper to process profile update approval/rejection 100% in PostgreSQL.
 * Zero Firestore usage (Fix Blind Spot 4).
 */
export async function processProfileUpdate(
  requestId: string,
  action: 'approve' | 'reject',
  callerUid: string,
  callerRole: string
) {
  const supabase = getSupabaseServer();

  // Find student row holding this pending_profile_update in PostgreSQL
  let student: any = null;

  // 1. Try finding by extracted studentUid if format is profile_update_<uid>_<timestamp>
  if (requestId.startsWith('profile_update_')) {
    const parts = requestId.split('_');
    if (parts.length >= 3) {
      const extractedUid = parts[2];
      const { data } = await supabase
        .from('student_profiles')
        .select('*')
        .eq('uid', extractedUid)
        .maybeSingle();
      if (data && data.pending_profile_update) {
        student = data;
      }
    }
  }

  // 2. Fallback: Query by pending_profile_update matching requestId
  if (!student) {
    const { data: candidates } = await supabase
      .from('student_profiles')
      .select('*')
      .not('pending_profile_update', 'is', null)
      .ilike('pending_profile_update', `%${requestId}%`)
      .limit(1);

    if (candidates && candidates.length > 0) {
      student = candidates[0];
    }
  }

  if (!student || !student.pending_profile_update) {
    return NextResponse.json(
      { error: 'Profile update request not found or already processed' },
      { status: 404 }
    );
  }

  // Parse request JSON payload
  let requestData: any = null;
  try {
    requestData = JSON.parse(student.pending_profile_update);
  } catch {
    requestData = {
      requestId,
      studentUid: student.uid,
      currentImageUrl: student.profile_photo_url,
      newImageUrl: null,
      currentName: student.full_name,
      newName: student.full_name,
      busId: student.bus_id,
      status: 'pending',
    };
  }

  // Verify authorization if caller is a driver (moderator/admin are globally authorized)
  if (callerRole === 'driver') {
    let isAuthorized = false;
    const studentBusId = student.bus_id;

    if (studentBusId) {
      const busData = await getBusById(studentBusId);
      if (busData) {
        if ((busData as any).assignedDriverId === callerUid || busData.driverUID === callerUid) {
          isAuthorized = true;
        }
      }
    }

    if (!isAuthorized) {
      const allBuses = await getAllBuses();
      const driverBuses = allBuses.filter(
        b => (b as any).assignedDriverId === callerUid || b.driverUID === callerUid
      );
      for (const bus of driverBuses) {
        const bId = bus.busId || bus.id || '';
        if (bId && studentBusId && bId === studentBusId) {
          isAuthorized = true;
          break;
        }
      }
    }

    if (!isAuthorized) {
      return NextResponse.json(
        { error: "Unauthorized: You are not assigned to this student's bus" },
        { status: 403 }
      );
    }
  }

  const nowIso = new Date().toISOString();

  if (action === 'approve') {
    // Delete old photo from Cloudinary if needed
    if (requestData.currentImageUrl && requestData.currentImageUrl.includes('cloudinary') && cloudinary.config().api_key) {
      try {
        const url = new URL(requestData.currentImageUrl);
        const pathParts = url.pathname.split('/');
        const uploadIndex = pathParts.indexOf('upload');
        if (uploadIndex !== -1 && pathParts.length > uploadIndex + 2) {
          const relevantParts = pathParts.slice(uploadIndex + 2);
          const fullPath = relevantParts.join('/');
          const publicId = fullPath.replace(/\.[^/.]+$/, '');
          if (publicId) {
            await cloudinary.uploader.destroy(publicId);
          }
        }
      } catch (cloudinaryError) {
        console.error('Error deleting old profile photo from Cloudinary:', cloudinaryError);
      }
    }

    // ── COMMIT TO POSTGRESQL (Canonical Source of Truth) ──
    const newImageUrl = requestData.newImageUrl || student.profile_photo_url;
    const newName = requestData.newName || student.full_name;

    await supabase
      .from('student_profiles')
      .update({
        profile_photo_url: newImageUrl,
        full_name: newName,
        pending_profile_update: null,
        updated_at: nowIso,
      })
      .eq('uid', student.uid);

    if (requestData.newName) {
      await supabase
        .from('users')
        .update({ name: requestData.newName, updated_at: nowIso })
        .eq('uid', student.uid);
    }

    invalidateStudentAssignment(student.uid).catch(() => {});
    console.log(`Profile update approved in PostgreSQL for student ${student.uid}: ${requestId}`);

    return NextResponse.json({
      success: true,
      message: 'Profile update approved successfully',
    });
  } else {
    // action === 'reject'
    // Delete rejected new photo from Cloudinary if needed
    if (requestData.newImageUrl && requestData.newImageUrl.includes('cloudinary') && cloudinary.config().api_key) {
      try {
        const url = new URL(requestData.newImageUrl);
        const pathParts = url.pathname.split('/');
        const uploadIndex = pathParts.indexOf('upload');
        if (uploadIndex !== -1 && pathParts.length > uploadIndex + 2) {
          const relevantParts = pathParts.slice(uploadIndex + 2);
          const fullPath = relevantParts.join('/');
          const publicId = fullPath.replace(/\.[^/.]+$/, '');
          if (publicId) {
            await cloudinary.uploader.destroy(publicId);
          }
        }
      } catch (cloudinaryError) {
        console.error('Error deleting rejected profile photo from Cloudinary:', cloudinaryError);
      }
    }

    // ── COMMIT TO POSTGRESQL ──
    await supabase
      .from('student_profiles')
      .update({
        pending_profile_update: null,
        updated_at: nowIso,
      })
      .eq('uid', student.uid);

    invalidateStudentAssignment(student.uid).catch(() => {});
    console.log(`Profile update rejected in PostgreSQL for student ${student.uid}: ${requestId}`);

    return NextResponse.json({
      success: true,
      message: 'Profile update request rejected',
    });
  }
}

/**
 * POST /api/driver/handle-profile-update
 * 
 * Approves or rejects a student's profile update request in PostgreSQL with 0 Firestore calls.
 */
export const POST = withSecurity(
  async (request, { auth, body }) => {
    const { requestId, action } = body as any;
    const role = (auth as any).role || 'driver';
    return processProfileUpdate(requestId, action, auth.uid, role);
  },
  {
    requiredRoles: ['driver', 'moderator', 'admin'],
    schema: HandleProfileUpdateSchema,
    rateLimit: RateLimits.CREATE,
    allowBodyToken: true,
  }
);