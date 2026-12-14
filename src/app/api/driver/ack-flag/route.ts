import { emitEvent } from '@/domains/realtime/event-emitter';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { MarkBoardedSchema } from '@/lib/security/validation-schemas';
import { getSupabaseServer } from '@/lib/supabase-server';
import { isWaitingFlagExpired } from '@/lib/waiting-flag-helpers';
import { updateRedisActiveFlag } from '@/domains/gps/services/gps-redis-guard';
import { invalidateBusTripSnapshot } from '@/lib/services/trip-snapshot-cache';
import { getBusIdVariations } from '@/lib/utils';
import { NextResponse } from 'next/server';

/**
 * POST /api/driver/ack-flag
 * 
 * Body: { flagId }
 * 
 * Validates:
 * - Driver is authenticated and holds an active trip lock on the flag's bus
 * 
 * Actions:
 * - Update waiting_flags.status = "acknowledged"
 * - Set ackBy_driver_uid
 * - Broadcast update to route channel
 */
export const POST = withSecurity(
  async (request, { auth, body }) => {
    const { flagId } = body as any;
    const driverUid = auth.uid;

    const supabase = getSupabaseServer();

    // 1. Fetch the flag first — we need its bus_id to scope the trip check.
    const { data: flagData, error: flagError } = await supabase
      .from('waiting_flags').select('id, bus_id, status, student_uid, created_at, expires_at').eq('id', flagId).single();

    if (flagError || !flagData) {
      return NextResponse.json(
        { error: 'Waiting flag not found' },
        { status: 404 }
      );
    }

    // 2. Verify the driver holds an active trip on THIS bus.
    //    The trip lock is the authoritative runtime signal of bus ownership.
    const { data: activeTrip } = await supabase
      .from('active_trips')
      .select('trip_id')
      .eq('driver_id', driverUid)
      .in('bus_id', getBusIdVariations(flagData.bus_id))
      .eq('status', 'active')
      .gt('expires_at', new Date().toISOString())
      .maybeSingle();

    if (!activeTrip) {
      console.error('Driver assignment validation failed:', { driverUid, busId: flagData.bus_id });
      return NextResponse.json(
        { error: 'Driver is not assigned to this bus' },
        { status: 403 }
      );
    }

    // Check current flag status for idempotency and state guards
    if (flagData.status === 'acknowledged') {
      return NextResponse.json({
        success: true,
        message: 'Flag already acknowledged',
        data: { flagId, studentUid: flagData.student_uid, ackByDriverUid: driverUid }
      });
    }
    if (['boarded', 'picked_up', 'cancelled', 'expired'].includes(flagData.status)) {
      return NextResponse.json({ error: `Cannot acknowledge flag that is already ${flagData.status}` }, { status: 400 });
    }
    if (isWaitingFlagExpired(flagData)) {
      return NextResponse.json({ error: 'Cannot acknowledge flag that has expired' }, { status: 400 });
    }

    // Update waiting flag status atomically
    const { data: updatedData, error: updateError } = await supabase
      .from('waiting_flags')
      .update({
        status: 'acknowledged',
        ack_sent: true,
        ack_by_driver_uid: driverUid
      })
      .eq('id', flagId)
      .in('status', ['raised', 'waiting'])
      .select('id');

    if (updateError) {
      console.error('Error acknowledging flag:', updateError);
      return NextResponse.json(
        { error: 'Failed to acknowledge flag' },
        { status: 500 }
      );
    }

    if (!updatedData || updatedData.length === 0) {
      return NextResponse.json(
        { success: true, message: 'Flag already processed or acknowledged', data: { flagId, studentUid: flagData.student_uid, ackByDriverUid: driverUid } }
      );
    }

    // Synchronize Redis active waiting flags and bus snapshot cache (Fix 5)
    await updateRedisActiveFlag(flagData.bus_id, flagId, { ackSent: true }).catch(() => {});
    invalidateBusTripSnapshot(flagData.bus_id);

    // Broadcast via WebSocket
    try {
      const ts = new Date().toISOString();
      await Promise.allSettled([
        emitEvent(`waiting_flags_${flagData.bus_id}`, 'waiting_flag_acknowledged', { flagId, studentUid: flagData.student_uid, status: 'acknowledged', driverUid }),
        emitEvent(`student_${flagData.student_uid}`, 'flag_acknowledged', { flagId, busId: flagData.bus_id, ackByDriverUid: driverUid, timestamp: ts, message: 'Driver has acknowledged your waiting flag!' }),
      ]);
    } catch (broadcastError) {
      console.error('Broadcast error (non-critical):', broadcastError);
    }

    console.log('✅ Flag acknowledged - student will see in-app toast via broadcast');

    return NextResponse.json({
      success: true,
      message: 'Flag acknowledged successfully',
      data: {
        flagId,
        studentUid: flagData.student_uid,
        ackByDriverUid: driverUid
      }
    });
  },
  {
    requiredRoles: ['driver'],
    schema: MarkBoardedSchema,
    rateLimit: RateLimits.CREATE,
    allowBodyToken: true
  }
);
