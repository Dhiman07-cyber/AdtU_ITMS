import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextResponse } from 'next/server';

/**
 * POST /api/driver/check-active-trip
 *
 * Body: { busId }
 *
 * Checks if there's an active trip for the driver and bus
 * Returns trip data if found, null if not
 */
export const POST = withSecurity(
  async (_request, { auth }) => {
    const driverUid = auth.uid;

    const supabase = getSupabaseServer();

    // 1. Check if driver has an active trip in active_trips (primary check)
    // IMPORTANT: Do NOT filter by inputBusId here! Any driver can start any bus, so if this
    // driver has an active trip on ANY bus, we must return that active trip immediately.
    const now = new Date().toISOString();
    const { data: myTrip, error } = await supabase
      .from('active_trips')
      .select('trip_id, driver_id, bus_id, route_id, shift, start_time')
      .eq('driver_id', driverUid)
      .eq('status', 'active')
      .gt('expires_at', now)
      .maybeSingle();

    if (error) {
      console.error('[check-active-trip] Active trip lookup failed', error.code);
      return NextResponse.json({ error: 'Trip status temporarily unavailable' }, { status: 503 });
    }

    if (myTrip) {
      const nowMs = Date.now();
      const startTime = myTrip.start_time ? new Date(myTrip.start_time).getTime() : nowMs;
      return NextResponse.json({
        hasActiveTrip: true,
        busLockedByOther: false,
        tripData: {
          tripId: myTrip.trip_id,
          startTime: startTime,
          busId: myTrip.bus_id,
          routeId: myTrip.route_id,
          shift: myTrip.shift,
          driverUid: driverUid,
          busStatus: 'enroute'
        }
      });
    }

    // 2. Driver has NO active trip.
    // Zero-Wait Handover Architecture: even if another driver has an unended trip on this bus,
    // Driver 2 is NEVER blocked. They can start their shift immediately.
    return NextResponse.json({
      hasActiveTrip: false,
      tripData: null,
      busLockedByOther: false,
      canHandover: true,
    });
  },
  {
    requiredRoles: ['driver'],
    rateLimit: RateLimits.READ,
    allowBodyToken: true
  }
);
