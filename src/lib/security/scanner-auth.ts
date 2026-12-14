import { getDriverById,getUserById } from '@/domains/identity';
import { getModeratorPermissions } from '@/lib/security/moderator-permissions';
import { getSupabaseServer } from '@/lib/supabase-server';
import { getBusIdVariations } from '@/lib/utils';
import { NextResponse } from 'next/server';

type ScannerAuth = {
  uid: string;
  role: string;
};

function addBusId(ids: Set<string>, value: unknown) {
  if (typeof value === 'string' && value.trim()) {
    ids.add(value.trim());
  }
}

function collectAssignedBusIds(data: Record<string, unknown> | undefined): Set<string> {
  const ids = new Set<string>();
  if (!data) return ids;

  addBusId(ids, data.busId);
  addBusId(ids, data.bus_id);
  addBusId(ids, data.activeBusId);
  addBusId(ids, data.currentBusId);

  const busIds = data.busIds;
  if (Array.isArray(busIds)) {
    busIds.forEach((busId) => addBusId(ids, busId));
  }

  return ids;
}

export function scannerBusMatchesStudent(scannerBusId: unknown, busId: unknown): boolean {
  // If scannerBusId is not specified (e.g. Admin or Moderator desk verification), there is no vehicle-specific mismatch
  if (scannerBusId === undefined || scannerBusId === null || (typeof scannerBusId === 'string' && !scannerBusId.trim())) {
    return true;
  }
  if (typeof busId !== 'string' || !busId.trim()) return false;
  const sStr = String(scannerBusId).trim().toLowerCase();
  const bStr = busId.trim().toLowerCase();
  if (sStr === bStr) return true;
  const sVariations = getBusIdVariations(sStr).map(v => v.toLowerCase());
  return sVariations.includes(bStr);
}

export async function validateStudentScannerContext(
  auth: ScannerAuth,
  scannerBusId: unknown
): Promise<NextResponse | null> {
  const role = (auth.role || '').toLowerCase();

  if (role === 'admin') return null;

  if (role === 'moderator') {
    const permissions = await getModeratorPermissions(auth.uid);
    if (permissions?.students?.canView === true) return null;

    return NextResponse.json(
      { status: 'invalid', message: 'Moderator student verification permission is required.' },
      { status: 403 }
    );
  }

  if (role !== 'driver') {
    return NextResponse.json(
      { status: 'invalid', message: 'Only authorized personnel can verify students' },
      { status: 403 }
    );
  }

  // F-SCN-01: Driver role MUST hold an active non-expired trip, and any supplied scannerBusId
  // MUST match that active trip's bus_id (never blindly trust caller-supplied scannerBusId).
  const normalizedInput = typeof scannerBusId === 'string' && scannerBusId.trim()
    ? scannerBusId.trim()
    : null;

  try {
    const supabase = getSupabaseServer();
    const { data: activeTrip, error } = await supabase
      .from('active_trips')
      .select('trip_id, bus_id, expires_at')
      .eq('driver_id', auth.uid)
      .eq('status', 'active')
      .gt('expires_at', new Date().toISOString())
      .limit(1)
      .maybeSingle();

    if (error) {
      console.error('[scanner-auth] Failed to query active_trips for driver scanner validation:', error);
      return NextResponse.json(
        { status: 'invalid', message: 'Unable to verify active trip for scanner authorization.' },
        { status: 503 }
      );
    }

    if (!activeTrip?.bus_id) {
      return NextResponse.json(
        { status: 'invalid', message: 'An active trip is required to scan student bus passes.' },
        { status: 403 }
      );
    }

    if (normalizedInput && !scannerBusMatchesStudent(normalizedInput, activeTrip.bus_id)) {
      return NextResponse.json(
        { status: 'invalid', message: 'Scanner bus does not match your active trip.' },
        { status: 403 }
      );
    }

    return null;
  } catch (err) {
    console.error('[scanner-auth] Unexpected error validating driver scanner context:', err);
    return NextResponse.json(
      { status: 'invalid', message: 'Unable to verify scanner authorization.' },
      { status: 503 }
    );
  }
}

export interface ResolvedScannerContext {
  scannerBusId: string | null;
  activeTripId: string | null;
  tripShift: string | null;
  isTripStale: boolean;
}

const SCANNER_BUS_CACHE_TTL_MS = 15 * 1000; // 15 seconds
const MAX_SCANNER_BUS_CACHE = 500;

interface CachedScannerBus {
  context: ResolvedScannerContext;
  expiresAtMs: number;
}

const scannerBusCache = new Map<string, CachedScannerBus>();

export function invalidateScannerBusCache(driverUid?: string): void {
  if (driverUid) {
    scannerBusCache.delete(driverUid);
    for (const k of Array.from(scannerBusCache.keys())) {
      if (k.startsWith(`${driverUid}:`)) {
        scannerBusCache.delete(k);
      }
    }
  } else {
    scannerBusCache.clear();
  }
}

export async function resolveScannerBusId(
  auth: { uid: string; role: string },
  inputScannerBusId?: string | null
): Promise<ResolvedScannerContext> {
  const normalizedInput = typeof inputScannerBusId === 'string' && inputScannerBusId.trim()
    ? inputScannerBusId.trim()
    : null;

  // 1. Non-driver role (desk verification / admin / moderator)
  if (auth.role !== 'driver') {
    return {
      scannerBusId: normalizedInput,
      activeTripId: null,
      tripShift: null,
      isTripStale: false,
    };
  }

  // 2. Driver role: check L1 15-second cache
  const cacheKey = `${auth.uid}:${normalizedInput || 'auto'}`;
  const now = Date.now();
  const cached = scannerBusCache.get(cacheKey);
  if (cached && now < cached.expiresAtMs) {
    return cached.context;
  }

  // F-SCN-01: Never default driver scannerBusId to untrusted caller input.
  // Authoritative bus comes strictly from the driver's own non-expired active trip.
  const supabase = getSupabaseServer();
  let scannerBusId: string | null = null;
  let activeTripId: string | null = null;
  let tripShift: string | null = null;
  let isTripStale = false;

  try {
    const { data: driverActiveTrip } = await supabase
      .from('active_trips')
      .select('trip_id, bus_id, status, created_at, shift, expires_at')
      .eq('driver_id', auth.uid)
      .eq('status', 'active')
      .gt('expires_at', new Date().toISOString())
      .maybeSingle();

    if (driverActiveTrip?.bus_id) {
      scannerBusId = driverActiveTrip.bus_id;
      const createdAt = new Date(driverActiveTrip.created_at).getTime();
      const isExpired = Date.now() - createdAt > 12 * 60 * 60 * 1000;
      if (isExpired) {
        isTripStale = true;
      } else {
        activeTripId = driverActiveTrip.trip_id;
        tripShift = driverActiveTrip.shift || null;
      }
    }
  } catch (e) {
    console.warn('Failed to resolve active trip for driver scanner:', e);
  }

  const result: ResolvedScannerContext = {
    scannerBusId,
    activeTripId,
    tripShift,
    isTripStale,
  };

  if (scannerBusCache.size >= MAX_SCANNER_BUS_CACHE) {
    const oldestKey = scannerBusCache.keys().next().value;
    if (oldestKey) scannerBusCache.delete(oldestKey);
  }
  scannerBusCache.set(cacheKey, { context: result, expiresAtMs: now + SCANNER_BUS_CACHE_TTL_MS });

  return result;
}

