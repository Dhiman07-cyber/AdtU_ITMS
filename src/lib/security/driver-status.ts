import { getSupabaseServer } from '@/lib/supabase-server';

const DRIVER_STATUS_CACHE_TTL_MS = 15 * 1000;
const MAX_CACHE_SIZE = 500;

interface CachedDriverStatus {
  active: boolean;
  expiresAt: number;
}

const driverStatusCache = new Map<string, CachedDriverStatus>();

export function invalidateDriverStatusCache(uid?: string): void {
  if (uid) {
    driverStatusCache.delete(uid);
  } else {
    driverStatusCache.clear();
  }
}

/**
 * F-DRV-01: Authoritative driver active-status check against PostgreSQL `driver_profiles`.
 * Returns true only if the driver profile exists and status is 'active' or 'reserved'
 * (blocking 'suspended', 'inactive', or deleted profiles).
 */
export async function isDriverActive(uid: string): Promise<boolean> {
  if (!uid) return false;

  const now = Date.now();
  const cached = driverStatusCache.get(uid);
  if (cached && now < cached.expiresAt) {
    return cached.active;
  }

  try {
    const supabase = getSupabaseServer();
    const { data, error } = await supabase
      .from('driver_profiles')
      .select('status')
      .eq('uid', uid)
      .maybeSingle();

    if (error || !data) {
      return false;
    }

    const status = String(data.status || '').toLowerCase().trim();
    const active = status === 'active' || status === 'reserved';

    if (driverStatusCache.size >= MAX_CACHE_SIZE) {
      const oldestKey = driverStatusCache.keys().next().value;
      if (oldestKey) driverStatusCache.delete(oldestKey);
    }
    driverStatusCache.set(uid, { active, expiresAt: now + DRIVER_STATUS_CACHE_TTL_MS });
    return active;
  } catch (err) {
    console.error('[driver-status] Failed to verify driver status:', err);
    return false;
  }
}
