import { getDriverById,updateDriver } from '@/domains/identity';
import { deleteUserAndData } from '@/lib/cleanup-helpers';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { invalidateDriverStatusCache } from '@/lib/security/driver-status';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { NextResponse } from 'next/server';

// D6 Fleet — Driver CRUD API. Runtime owner: PostgreSQL (driver_profiles table).

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await verifyApiAuth(request, ['admin', 'moderator', 'driver', 'student']);
    if (!auth.authenticated) return auth.response;

    if (auth.role === 'moderator') {
      const permissionDenied = await requireModeratorPermission(auth, 'drivers', 'canView');
      if (permissionDenied) return permissionDenied;
    }

    const { id } = await params;
    if (!id) return NextResponse.json({ error: 'Driver ID is required' }, { status: 400 });

    const driver = await getDriverById(id);
    if (!driver) return NextResponse.json({ error: 'Driver not found' }, { status: 404 });

    const isStaffOrOwner = ['admin', 'moderator'].includes(auth.role) || auth.uid === id;
    if (!isStaffOrOwner) {
      const { aadharNumber, licenseNumber, dob, address, emergencyContact, bankDetails, ...safeDriver } = driver as any;
      return NextResponse.json({ driver: safeDriver });
    }

    return NextResponse.json({ driver });
  } catch (error) {
    console.error('Error fetching driver:', error);
    return NextResponse.json({ error: 'Failed to fetch driver' }, { status: 500 });
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await verifyApiAuth(request, ['admin', 'moderator']);
    if (!auth.authenticated) return auth.response;

    const permissionDenied = await requireModeratorPermission(auth, 'drivers', 'canEdit');
    if (permissionDenied) return permissionDenied;

    const { id } = await params;
    if (!id) return NextResponse.json({ error: 'Driver ID is required' }, { status: 400 });

    // FIELD ALLOW-LIST (mirrors drivers/[id]/update): only safe profile
    // fields may be updated. Operational/security fields (busId, routeId,
    // role, status, ...) are never writable via this endpoint even though
    // the repository field-map would drop most of them anyway.
    const ALLOWED_FIELDS = new Set([
      'fullName', 'name', 'email', 'phone', 'employeeId', 'profilePhotoUrl', 'phone_number',
      'alternatePhone', 'altPhone', 'address', 'licenseNumber', 'aadharNumber',
      'joiningDate', 'dob',
    ]);
    const rawData = await request.json();
    const data: Record<string, any> = {};
    for (const [key, value] of Object.entries(rawData)) {
      if (ALLOWED_FIELDS.has(key)) {
        data[key] = value;
      }
    }
    await updateDriver(id, data);

    const updated = await getDriverById(id);
    return NextResponse.json({ driver: updated });
  } catch (error) {
    console.error('Error updating driver:', error);
    return NextResponse.json({ error: 'Failed to update driver' }, { status: 500 });
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await verifyApiAuth(request, ['admin', 'moderator']);
    if (!auth.authenticated) return auth.response;

    const permissionDenied = await requireModeratorPermission(auth, 'drivers', 'canDelete');
    if (permissionDenied) return permissionDenied;

    const { id } = await params;
    if (!id) return NextResponse.json({ error: 'Driver ID is required' }, { status: 400 });

    // F-DRV-02: Delegate to canonical atomic deletion (PG driver_profiles + users + bus unassign + Firebase Auth)
    const result = await deleteUserAndData(id, 'driver');
    invalidateDriverStatusCache(id);
    if (!result.success) {
      return NextResponse.json({ error: result.error || 'Failed to delete driver' }, { status: 500 });
    }

    return NextResponse.json({ success: true, message: 'Driver deleted successfully' });
  } catch (error) {
    console.error('Error deleting driver:', error);
    return NextResponse.json({ error: 'Failed to delete driver' }, { status: 500 });
  }
}
