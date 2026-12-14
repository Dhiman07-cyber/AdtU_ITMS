import { getDriverById,updateDriver } from '@/domains/identity';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { getSupabaseServer } from '@/lib/supabase-server';
import { getBusIdVariations } from '@/lib/utils';
import { NextRequest,NextResponse } from 'next/server';

/**
 * Set a driver as "Reserved" (not assigned to any bus)
 * 
 * Body: { driverUID: string }
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await verifyApiAuth(req, ['admin', 'moderator']);
    if (!auth.authenticated) return auth.response;

    const permissionDenied = await requireModeratorPermission(auth, 'drivers', 'canReassign');
    if (permissionDenied) return permissionDenied;

    const { driverUID } = await req.json();

    if (!driverUID) {
      return NextResponse.json(
        { success: false, error: 'driverUID is required' },
        { status: 400 }
      );
    }

    // Get driver from PostgreSQL (canonical source of truth)
    const driverData = await getDriverById(driverUID);
    
    if (!driverData) {
      return NextResponse.json(
        { success: false, error: 'Driver not found' },
        { status: 404 }
      );
    }

    const supabase = getSupabaseServer();

    // F-FLT-04: Block setting a driver to reserved while they have a non-expired active trip
    const { data: activeTrip } = await supabase
      .from('active_trips')
      .select('trip_id, bus_id')
      .eq('driver_id', driverUID)
      .eq('status', 'active')
      .gt('expires_at', new Date().toISOString())
      .maybeSingle();

    if (activeTrip) {
      return NextResponse.json(
        { success: false, error: 'Cannot set driver to Reserved while an active trip is in progress.' },
        { status: 409 }
      );
    }

    const oldBusId = driverData.busId || (driverData as any).bus_id || null;
    console.log(`🔄 Setting driver ${driverUID.substring(0,8)}... as Reserved`);
    await updateDriver(driverUID, {
      is_reserved: true,
      status: 'reserved',
      busId: null as any,
      routeId: null as any,
    });

    // Clear bus driver pointers on the previous bus if still pointing to this driver
    if (oldBusId) {
      await supabase
        .from('buses')
        .update({ primary_driver_uid: null, driver_uid: null, updated_at: new Date().toISOString() })
        .in('id', getBusIdVariations(oldBusId))
        .or(`primary_driver_uid.eq.${driverUID},driver_uid.eq.${driverUID}`);
    }

    console.log(`✅ Driver ${driverUID.substring(0,8)}... is now Reserved`);

    return NextResponse.json({
      success: true,
      message: `${driverData?.fullName || 'Driver'} is now Reserved`,
      driver: {
        uid: driverUID,
        name: driverData?.fullName,
        oldBusId,
        newStatus: 'Reserved'
      }
    });

  } catch (error: any) {
    console.error('❌ Error setting driver as reserved:', error);
    return NextResponse.json(
      { success: false, error: 'An unexpected error occurred' },
      { status: 500 }
    );
  }
}
