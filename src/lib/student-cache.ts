/**
 * Client-side stale-while-revalidate cache for the Student module.
 * Stores semi-static student/bus/route/settings data per UID in memory + sessionStorage
 * so navigating across Student pages renders the layout & static content immediately
 * while dynamic fields (tripActive, waiting flags, live status) revalidate in the background.
 */

const DASHBOARD_CACHE_TTL_MS = 3 * 60 * 1000; // 3 minutes
const SETTINGS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

export interface CachedStudentDashboardPayload {
  student?: any;
  bus?: any;
  route?: any;
  driver?: any;
  tripActive?: boolean;
  activeWaitingFlag?: any;
}

interface CacheEntry<T> {
  data: T;
  timestamp: number;
  uid?: string;
}

const memoryDashboardCache = new Map<string, CacheEntry<CachedStudentDashboardPayload>>();
const memorySettingsCache = new Map<string, CacheEntry<any>>();

function readSessionJson<T>(key: string): CacheEntry<T> | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as CacheEntry<T>;
  } catch {
    return null;
  }
}

function writeSessionJson<T>(key: string, entry: CacheEntry<T>): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    window.sessionStorage.setItem(key, JSON.stringify(entry));
  } catch {
    // Quota or private mode failure is non-fatal
  }
}

/**
 * Retrieve cached student dashboard payload for a specific UID if within TTL.
 */
export function getCachedStudentDashboard(
  uid: string | undefined | null
): { data: CachedStudentDashboardPayload; isFresh: boolean } | null {
  if (!uid) return null;

  const mem = memoryDashboardCache.get(uid);
  if (mem) {
    const isFresh = Date.now() - mem.timestamp < DASHBOARD_CACHE_TTL_MS;
    return { data: mem.data, isFresh };
  }

  const key = `itms_student_dash_${uid}`;
  const stored = readSessionJson<CachedStudentDashboardPayload>(key);
  if (stored && stored.uid === uid) {
    const isFresh = Date.now() - stored.timestamp < DASHBOARD_CACHE_TTL_MS;
    if (isFresh) {
      memoryDashboardCache.set(uid, stored);
      return { data: stored.data, isFresh: true };
    }
    try {
      window.sessionStorage.removeItem(key);
    } catch {}
  }

  return null;
}

/**
 * Persist student dashboard payload for a specific UID.
 */
export function setCachedStudentDashboard(
  uid: string | undefined | null,
  data: CachedStudentDashboardPayload
): void {
  if (!uid || !data) return;
  const entry: CacheEntry<CachedStudentDashboardPayload> = {
    data,
    timestamp: Date.now(),
    uid,
  };
  memoryDashboardCache.set(uid, entry);
  writeSessionJson(`itms_student_dash_${uid}`, entry);
}

/**
 * F-FE-03: Clear cached student dashboard entries on sign-out or revocation
 * so shared devices or revoked sessions cannot observe stale entitlement/bus data.
 */
export function clearStudentCache(uid?: string): void {
  if (uid) {
    memoryDashboardCache.delete(uid);
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        window.sessionStorage.removeItem(`itms_student_dash_${uid}`);
      }
    } catch {}
    return;
  }
  memoryDashboardCache.clear();
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const toRemove: string[] = [];
      for (let i = 0; i < window.sessionStorage.length; i++) {
        const k = window.sessionStorage.key(i);
        if (k && k.startsWith('itms_student_dash_')) toRemove.push(k);
      }
      toRemove.forEach((k) => window.sessionStorage.removeItem(k));
    }
  } catch {}
}

/**
 * Retrieve cached public/semi-static settings (e.g. 'bus-fees', 'deadline-config').
 */
export function getCachedStudentSetting<T = any>(settingKey: string): T | null {
  const mem = memorySettingsCache.get(settingKey);
  if (mem && Date.now() - mem.timestamp < SETTINGS_CACHE_TTL_MS) {
    return mem.data as T;
  }

  const key = `itms_student_setting_${settingKey}`;
  const stored = readSessionJson<T>(key);
  if (stored && Date.now() - stored.timestamp < SETTINGS_CACHE_TTL_MS) {
    memorySettingsCache.set(settingKey, stored);
    return stored.data;
  }

  return null;
}

/**
 * Persist semi-static settings data for quick navigation across student pages.
 */
export function setCachedStudentSetting<T = any>(settingKey: string, data: T): void {
  if (!settingKey || data == null) return;
  const entry: CacheEntry<T> = {
    data,
    timestamp: Date.now(),
  };
  memorySettingsCache.set(settingKey, entry);
  writeSessionJson(`itms_student_setting_${settingKey}`, entry);
}
