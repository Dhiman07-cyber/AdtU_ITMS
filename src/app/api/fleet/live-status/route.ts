import { getLastLocationForBusAsync } from '@/domains/gps/services/gps-pipeline.service';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { handleApiError } from '@/lib/security/safe-error';
import { getSupabaseServer } from '@/lib/supabase-server';
import { getBusIdVariations } from '@/lib/utils';
import { NextRequest, NextResponse } from 'next/server';

export interface FleetBusLiveStatus {
  busId: string;
  busNumber: string;
  model?: string | null;
  capacity?: number | null;
  currentMembers?: number | null;
  routeId?: string | null;
  routeName?: string | null;
  stops?: any[] | null;
  tripStatus: 'active' | 'inactive';
  tripId?: string | null;
  driverId?: string | null;
  driverName?: string | null;
  driverPhone?: string | null;
  shift?: string | null;
  startTime?: string | null;
  locationStatus: 'LIVE' | 'STALE' | 'NO_SIGNAL' | 'INACTIVE';
  location: {
    lat: number;
    lng: number;
    accuracy?: number | null;
    speed?: number | null;
    heading?: number | null;
    timestamp: string;
    ageSeconds: number;
  } | null;
}

interface FleetStatusResult {
  buses: FleetBusLiveStatus[];
  summary: {
    totalFleet: number;
    activeTrips: number;
    liveSignal: number;
    staleSignal: number;
    noSignal: number;
    inactiveUnits: number;
  };
  timestamp: string;
}

const FLEET_CACHE_TTL_MS = 3000;
const FLEET_CACHE_MAX_ENTRIES = 50;
const fleetCache = new Map<string, { data: FleetStatusResult; expiresAtMs: number }>();
const inFlightFleetFetches = new Map<string, Promise<FleetStatusResult>>();

function setFleetCache(key: string, value: { data: FleetStatusResult; expiresAtMs: number }) {
  if (fleetCache.size >= FLEET_CACHE_MAX_ENTRIES) {
    const oldestKey = fleetCache.keys().next().value;
    if (oldestKey) fleetCache.delete(oldestKey);
  }
  fleetCache.set(key, value);
}

async function getCoalescedFleetStatus(showAll: boolean): Promise<FleetStatusResult> {
  const cacheKey = showAll ? 'all' : 'active_only';
  const now = Date.now();

  const cached = fleetCache.get(cacheKey);
  if (cached && now < cached.expiresAtMs) {
    return cached.data;
  }

  const inFlight = inFlightFleetFetches.get(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  const fetchPromise = (async (): Promise<FleetStatusResult> => {
    try {
      const supabase = getSupabaseServer();
      const [busesRes, routesRes, activeTripsRes, activeDriversRes] = await Promise.all([
        supabase
          .from('buses')
          .select('id, bus_number, model, capacity, current_members, driver_uid, driver_name, route_id, route_name, status')
          .order('bus_number', { ascending: true }),
        supabase
          .from('routes')
          .select('id, route_name, stops, total_stops'),
        supabase
          .from('active_trips')
          .select('trip_id, bus_id, driver_id, route_id, shift, status, start_time, last_heartbeat, expires_at')
          .eq('status', 'active'),
        supabase
          .from('driver_profiles')
          .select('uid, full_name, phone, status')
          .neq('status', 'inactive'),
      ]);

      for (const result of [busesRes, routesRes, activeTripsRes, activeDriversRes]) {
        if (result.error) throw result.error;
      }

      const buses = busesRes.data || [];
      const routes = routesRes.data || [];
      const activeTrips = activeTripsRes.data || [];
      const activeDrivers = activeDriversRes.data || [];

      const routeMap = new Map<string, { id: string; route_name: string; stops?: any; total_stops?: number }>();
      for (const r of routes) {
        if (r.id) routeMap.set(r.id, r);
      }

      const activeTripMap = new Map<string, any>();
      for (const trip of activeTrips) {
        const isStillActive = trip.expires_at ? new Date(trip.expires_at).getTime() > now : true;
        if (isStillActive && trip.bus_id) {
          const variations = getBusIdVariations(trip.bus_id);
          for (const v of variations) {
            activeTripMap.set(v, trip);
          }
        }
      }

      const driverProfileByUid = new Map<string, any>();
      for (const d of activeDrivers) {
        if (d.uid) {
          driverProfileByUid.set(d.uid, d);
        }
      }

      const targetBuses = showAll
        ? buses
        : buses.filter((b: any) => {
            const busVariations = [
              ...getBusIdVariations(b.id || ''),
              ...getBusIdVariations(b.bus_number || ''),
            ];
            return busVariations.some((v) => activeTripMap.has(v));
          });

      let liveCount = 0;
      let staleCount = 0;
      let noSignalCount = 0;

      const enrichedBuses: FleetBusLiveStatus[] = await Promise.all(targetBuses.map(async (b: any) => {
        const busId = b.id;
        const busVariations = [
          ...getBusIdVariations(b.id || ''),
          ...getBusIdVariations(b.bus_number || ''),
        ];
        let activeTrip: any = null;
        for (const v of busVariations) {
          if (activeTripMap.has(v)) {
            activeTrip = activeTripMap.get(v);
            break;
          }
        }
        const resolvedDriverUid = activeTrip?.driver_id || b.driver_uid || null;
        const driverProfile = resolvedDriverUid ? driverProfileByUid.get(resolvedDriverUid) : null;
        const isTripActive = Boolean(activeTrip);

        let chosenLoc: any = null;
        for (const v of busVariations) {
          if (v) {
            const loc = await getLastLocationForBusAsync(v);
            const fixTime = loc ? Date.parse(loc.timestamp) : NaN;
            const tripStart = activeTrip?.start_time ? Date.parse(activeTrip.start_time) : NaN;
            if (loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lng) &&
                Number.isFinite(fixTime) && fixTime <= now + 5000 &&
                (!isTripActive || (Number.isFinite(tripStart) && fixTime >= tripStart)) &&
                (!chosenLoc || fixTime > Date.parse(chosenLoc.timestamp))) {
              chosenLoc = loc;
            }
          }
        }

        let locationStatus: 'LIVE' | 'STALE' | 'NO_SIGNAL' | 'INACTIVE' = 'INACTIVE';
        let locationObj: FleetBusLiveStatus['location'] = null;

        if (isTripActive) {
          if (!chosenLoc || !chosenLoc.lat || !chosenLoc.lng) {
            locationStatus = 'NO_SIGNAL';
            noSignalCount++;
          } else {
            const locTime = new Date(chosenLoc.timestamp).getTime();
            const ageMs = Math.max(0, now - locTime);
            const ageSeconds = Math.round(ageMs / 1000);

            if (ageMs <= 15000) {
              locationStatus = 'LIVE';
              liveCount++;
            } else if (ageMs <= 60000) {
              locationStatus = 'STALE';
              staleCount++;
            } else {
              locationStatus = 'NO_SIGNAL';
              noSignalCount++;
            }

            locationObj = {
              lat: Number(chosenLoc.lat),
              lng: Number(chosenLoc.lng),
              accuracy: chosenLoc.accuracy != null ? Number(chosenLoc.accuracy) : null,
              speed: chosenLoc.speed != null ? Number(chosenLoc.speed) : null,
              heading: chosenLoc.heading != null ? Number(chosenLoc.heading) : null,
              timestamp: chosenLoc.timestamp,
              ageSeconds,
            };
          }
        } else {
          locationStatus = 'INACTIVE';
          if (chosenLoc && chosenLoc.lat && chosenLoc.lng) {
            const locTime = new Date(chosenLoc.timestamp).getTime();
            const ageSeconds = Math.max(0, Math.round((now - locTime) / 1000));
            locationObj = {
              lat: Number(chosenLoc.lat),
              lng: Number(chosenLoc.lng),
              accuracy: chosenLoc.accuracy != null ? Number(chosenLoc.accuracy) : null,
              speed: chosenLoc.speed != null ? Number(chosenLoc.speed) : null,
              heading: chosenLoc.heading != null ? Number(chosenLoc.heading) : null,
              timestamp: chosenLoc.timestamp,
              ageSeconds,
            };
          }
        }

        const assignedRouteId = activeTrip?.route_id || b.route_id;
        const matchedRoute = assignedRouteId ? routeMap.get(assignedRouteId) : null;

        return {
          busId,
          busNumber: b.bus_number,
          model: b.model || null,
          capacity: b.capacity || 55,
          currentMembers: b.current_members || 0,
          routeId: assignedRouteId || null,
          routeName: matchedRoute?.route_name || b.route_name || 'Unassigned Route',
          stops: matchedRoute?.stops || null,
          tripStatus: isTripActive ? 'active' : 'inactive',
          tripId: activeTrip?.trip_id || null,
          driverId: resolvedDriverUid || null,
          driverName: driverProfile?.full_name || b.driver_name || (isTripActive ? 'Active Driver' : 'Assigned Driver'),
          driverPhone: driverProfile?.phone || null,
          shift: activeTrip?.shift || b.shift || null,
          startTime: activeTrip?.start_time || null,
          locationStatus,
          location: locationObj,
        };
      }));

      const result: FleetStatusResult = {
        buses: enrichedBuses,
        summary: {
          totalFleet: buses.length,
          activeTrips: enrichedBuses.filter((b) => b.tripStatus === 'active').length,
          liveSignal: liveCount,
          staleSignal: staleCount,
          noSignal: noSignalCount,
          inactiveUnits: buses.length - enrichedBuses.length,
        },
        timestamp: new Date().toISOString(),
      };

      setFleetCache(cacheKey, {
        data: result,
        expiresAtMs: Date.now() + FLEET_CACHE_TTL_MS,
      });

      return result;
    } finally {
      inFlightFleetFetches.delete(cacheKey);
    }
  })();

  inFlightFleetFetches.set(cacheKey, fetchPromise);
  return fetchPromise;
}

export async function GET(request: NextRequest) {
  try {
    // 1. Authorize admin or moderator
    const auth = await verifyApiAuth(request, ['admin', 'moderator']);
    if (!auth.authenticated) return auth.response;

    // 2. Rate limiting
    const rl = await applyRateLimit(
      createRateLimitId(auth.uid, 'fleet-live-status'),
      RateLimits.READ
    );
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
    }

    const showAll = request.nextUrl.searchParams.get('all') === 'true';
    const data = await getCoalescedFleetStatus(showAll);

    return NextResponse.json(
      {
        success: true,
        data,
      },
      { headers: rl.headers }
    );
  } catch (error: any) {
    console.error('Unhandled error in fleet-live-status:', error);
    return NextResponse.json(
      handleApiError(error, 'fleet-live-status', 'Failed to fetch fleet status'),
      { status: 500 }
    );
  }
}

