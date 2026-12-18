import { getById } from '@/domains/student';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { getBusIdVariations } from '@/lib/utils';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextResponse } from 'next/server';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await verifyApiAuth(request, ['admin', 'moderator', 'student', 'driver']);
    if (!auth.authenticated) return auth.response;

    if (auth.role === 'moderator') {
      const permissionDenied = await requireModeratorPermission(auth, 'students', 'canView');
      if (permissionDenied) return permissionDenied;
    }

    const { id } = await params;
    const cleanId = decodeURIComponent(id || '').trim();
    const student = await getById(cleanId);

    if (!student) {
      return NextResponse.json({ error: 'Student not found' }, { status: 404 });
    }

    // Student self-access check: students can only access their own profile
    if (auth.role === 'student' && auth.uid !== student.uid && auth.uid !== student.id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    // Driver access check: drivers may only view students assigned to a bus
    // on which they hold an active trip OR are assigned as primary driver (F-PRV-01).
    if (auth.role === 'driver') {
      const studentBusId = student.busId || (student as any).bus_id;
      if (!studentBusId) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }
      const supabase = getSupabaseServer();
      const busVariations = getBusIdVariations(studentBusId);

      // Tier 1: Check active_trips for on-duty live trip
      const { data: activeTrip } = await supabase
        .from('active_trips')
        .select('trip_id')
        .eq('driver_id', auth.uid)
        .in('bus_id', busVariations)
        .eq('status', 'active')
        .gt('expires_at', new Date().toISOString())
        .maybeSingle();

      let isAuthorizedDriver = Boolean(activeTrip);

      // Tier 2: Off-duty primary bus fallback (matches /api/driver/students)
      if (!isAuthorizedDriver) {
        const { data: driverProfile } = await supabase
          .from('driver_profiles')
          .select('bus_id')
          .eq('uid', auth.uid)
          .maybeSingle();

        if (driverProfile?.bus_id && busVariations.includes(driverProfile.bus_id)) {
          isAuthorizedDriver = true;
        } else {
          const { data: primaryBus } = await supabase
            .from('buses')
            .select('id')
            .in('id', busVariations)
            .or(`primary_driver_uid.eq.${auth.uid},driver_uid.eq.${auth.uid}`)
            .maybeSingle();
          if (primaryBus) {
            isAuthorizedDriver = true;
          }
        }
      }

      if (!isAuthorizedDriver) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }

      // F-PRV-01: Privacy-minimal boarding payload for drivers (no phone, email, DOB, bloodGroup, address, parentPhone, or payments)
      return NextResponse.json({
        id: student.id || student.uid,
        uid: student.uid || student.id,
        name: student.fullName || student.name || '',
        fullName: student.fullName || student.name || '',
        enrollmentId: student.enrollmentId || '',
        gender: student.gender || '',
        busId: studentBusId,
        routeId: student.routeId || (student as any).route_id || '',
        shift: student.shift || '',
        stop_name: student.stop_name || (student as any).pickupPoint || '',
        pickupPoint: student.stop_name || (student as any).pickupPoint || '',
        status: student.status || 'active',
        validUntil: student.validUntil || (student as any).valid_until || null,
        profilePhotoUrl: student.profilePhotoUrl || '',
      });
    }

    // Format the date of birth to ensure it's in YYYY-MM-DD format (if present)
    let formattedDob = '';
    if (student.dob) {
      if (typeof student.dob === 'string') {
        formattedDob = student.dob;
      } else {
        formattedDob = new Date(student.dob).toISOString().split('T')[0];
      }
    }

    const supabase = getSupabaseServer();

    // Query latest payment record for this student from authoritative payments table
    let latestPayment: any = null;
    try {
      const studentUid = student.uid || student.id || cleanId;
      const { data: paymentRecord } = await supabase
        .from('payments')
        .select('amount, status, created_at, transaction_date')
        .eq('student_uid', studentUid)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      latestPayment = paymentRecord;
    } catch (payErr) {
      console.warn('Failed to query payment for student profile:', payErr);
    }

    // Mapped response matching the expected interface exactly
    const responseData = {
      id: student.id || student.uid,
      uid: student.uid || student.id,
      name: student.fullName || student.name || '',
      fullName: student.fullName || student.name || '',
      email: student.email || '',
      phone: student.phone || (student as any).phoneNumber || '',
      phoneNumber: student.phone || (student as any).phoneNumber || '',
      altPhone: student.altPhone || (student as any).alternatePhone || '',
      alternatePhone: student.altPhone || (student as any).alternatePhone || '',
      enrollmentId: student.enrollmentId || '',
      gender: student.gender || '',
      dob: formattedDob,
      faculty: student.faculty || '',
      department: student.department || '',
      semester: student.semester || '',
      bloodGroup: student.bloodGroup || (student as any).blood_group || '',
      address: student.address || '',
      parentName: student.parentName || '',
      parentPhone: student.parentPhone || '',
      busId: student.busId || (student as any).bus_id || '',
      routeId: student.routeId || (student as any).route_id || '',
      shift: student.shift || '',
      stop_name: student.stop_name || (student as any).pickupPoint || '',
      pickupPoint: student.stop_name || (student as any).pickupPoint || '',
      status: student.status || 'active',
      validUntil: student.validUntil || (student as any).valid_until || null,
      softBlock: student.softBlock || (student as any).soft_block || null,
      hardBlock: student.hardBlock || (student as any).hard_block || null,
      sessionStartYear: student.sessionStartYear || (student as any).session_start_year || null,
      sessionEndYear: student.sessionEndYear || (student as any).session_end_year || null,
      sessionDuration: student.sessionDuration || (student as any).session_duration || null,
      approvedBy: student.approvedBy || (student as any).approved_by || '',
      approvedAt: student.approvedAt || (student as any).approved_at || null,
      profilePhotoUrl: student.profilePhotoUrl || '',
      createdAt: student.createdAt || (student as any).created_at || '',
      paymentAmount: latestPayment?.amount ? Number(latestPayment.amount) : 0,
      paid_on: latestPayment?.transaction_date || latestPayment?.created_at || null,
      paymentStatus: latestPayment?.status || 'Approved',
    };

    return NextResponse.json(responseData);
  } catch (error) {
    console.error('Error fetching student:', error);
    return NextResponse.json({ error: 'Failed to fetch student' }, { status: 500 });
  }
}
