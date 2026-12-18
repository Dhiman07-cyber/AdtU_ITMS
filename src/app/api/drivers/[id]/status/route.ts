import { getDriverById, updateDriver } from '@/domains/identity';
import { invalidateActiveTripCache } from '@/domains/gps/services/gps-persistence.service';
import { adminAuth } from '@/lib/firebase-admin';
import { withSecurity } from '@/lib/security/api-security';
import { invalidateDriverStatusCache } from '@/lib/security/driver-status';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { invalidateCachedRole } from '@/lib/security/role-cache';
import { invalidateCachedDeviceSession } from '@/lib/services/device-session-cache';
import { UIDSchema, validateInput } from '@/lib/security/validation-schemas';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextResponse } from 'next/server';
import { z } from 'zod';

const DriverStatusSchema = z.object({
  status: z.enum(['active', 'suspended', 'inactive']),
});

/**
 * PATCH /api/drivers/[id]/status
 * Update a driver's active/suspended status (admin only)
 */
export const PATCH = withSecurity(
  async (request, { auth, body, requestId }) => {
    try {
      const permissionDenied = await requireModeratorPermission(auth, 'drivers', 'canRevoke', requestId);
      if (permissionDenied) return permissionDenied;

      const url = new URL(request.url);
      const pathParts = url.pathname.split('/');
      // /api/drivers/[id]/status -> pathParts[length - 2] is [id]
      const id = pathParts[pathParts.length - 2];

      const uidValidation = validateInput(UIDSchema, id);
      if (!uidValidation.success) {
        return NextResponse.json({ error: 'Invalid driver ID' }, { status: 400 });
      }

      const bodyValidation = validateInput(DriverStatusSchema, body);
      if (!bodyValidation.success) {
        return NextResponse.json({ error: 'Invalid status. Must be active, suspended, or inactive' }, { status: 400 });
      }

      const existingDriver = await getDriverById(id);
      if (!existingDriver) {
        return NextResponse.json({ error: 'Driver not found' }, { status: 404 });
      }

      const { status } = body as { status: 'active' | 'suspended' | 'inactive' };

      await updateDriver(id, {
        status,
        updatedAt: new Date().toISOString(),
      });

      invalidateCachedRole(id);
      invalidateDriverStatusCache(id);

      // F-DRV-01: On suspension/deactivation, immediately revoke sessions, active trips & caches
      if (status === 'suspended' || status === 'inactive') {
        const supabase = getSupabaseServer();
        try {
          const { data: activeTrip } = await supabase
            .from('active_trips')
            .select('trip_id, bus_id')
            .eq('driver_id', id)
            .eq('status', 'active')
            .maybeSingle();

          if (activeTrip?.trip_id) {
            await supabase.rpc('end_trip_atomically', {
              p_trip_id: activeTrip.trip_id,
              p_bus_id: activeTrip.bus_id,
              p_driver_id: id,
              p_min_duration_seconds: 0,
              p_ended_reason: `driver_${status}`,
            });
            invalidateActiveTripCache(activeTrip.bus_id, id);
          }
          await supabase.from('device_sessions').delete().eq('user_id', id);
          invalidateCachedDeviceSession(id);
        } catch (cleanupErr) {
          console.error(`[drivers/${id}/status] Active trip/session revocation warning:`, cleanupErr);
        }

        if (adminAuth) {
          await adminAuth.revokeRefreshTokens(id).catch((err) => {
            console.warn(`[drivers/${id}/status] Failed to revoke Firebase refresh tokens:`, err);
          });
        }
      }

      console.log(`Driver ${id} status updated to ${status} by admin ${auth.uid}`);

      return NextResponse.json({
        success: true,
        status,
        message: `Driver status updated to ${status} successfully`,
      });
    } catch (error: any) {
      console.error('Error updating driver status:', error);
      return NextResponse.json({ error: 'Failed to update driver status' }, { status: 500 });
    }
  },
  {
    requiredRoles: ['admin', 'moderator'],
  }
);
