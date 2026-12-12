import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { getSupabaseServer } from '@/lib/supabase-server';
import { getBusIdVariations } from '@/lib/utils';
import { isWaitingFlagExpired } from '@/lib/waiting-flag-helpers';
import { NextResponse } from 'next/server';

/**
 * GET /api/driver/dashboard-data
 * 
 * COMPREHENSIVE DRIVER DASHBOARD DATA FETCH
 * Parallelizes: Driver Profile, Assigned Bus, Route, Student Count, and Trip Status.
 * D9: All reads from Supabase (PostgreSQL) — no Firestore.
 */
export const GET = withSecurity(
    async (request, { auth }) => {
        const uid = auth.uid;
        const supabase = getSupabaseServer();

        // 1 & 2. Fetch Driver Profile and Active Trip in PARALLEL
        const [profileQueryRes, activeTripRes] = await Promise.all([
            supabase
                .from('driver_profiles')
                .select('uid, full_name, license_number, employee_id, joining_date, status, bus_id, route_id')
                .eq('uid', uid)
                .maybeSingle(),
            supabase
                .from('active_trips')
                .select('trip_id, bus_id, route_id, shift, status, start_time')
                .eq('driver_id', uid)
                .eq('status', 'active')
                .maybeSingle()
        ]);

        let driverProfile = profileQueryRes.data;

        // Fallback: If driver_profiles row is missing, check users table and auto-create profile
        if (!driverProfile) {
            const { data: userData } = await supabase
                .from('users')
                .select('uid, name, email, role')
                .eq('uid', uid)
                .maybeSingle();

            const fallbackName = userData?.name || auth.name || 'Driver';
            const fallbackEmail = userData?.email || auth.email || '';

            const newProfile = {
                uid,
                email: fallbackEmail,
                full_name: fallbackName,
                license_number: 'N/A',
                employee_id: 'N/A',
                joining_date: new Date().toISOString(),
                status: 'active',
                bus_id: null,
                route_id: null,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            };

            await supabase
                .from('driver_profiles')
                .upsert(newProfile, { onConflict: 'uid' });

            driverProfile = newProfile;
        }

        const activeTrip = activeTripRes.data;
        const isTripActive = !!activeTrip;

        // 2-Tier Authority Resolution:
        // Tier 1 (On-Duty Active Trip Authority):
        // If an active trip exists, busId, routeId, and shift come 100% from active_trips.
        let busId = activeTrip?.bus_id || null;
        let routeId = activeTrip?.route_id || null;
        let isPrimaryBus = false;
        let isReliefPool = false;

        // Tier 2 (Off-Duty Primary Bus Fallback):
        if (!isTripActive) {
            let primaryBusQuery = null;
            if (driverProfile.bus_id) {
                primaryBusQuery = await supabase.from('buses').select('id, route_id').eq('id', driverProfile.bus_id).maybeSingle();
            }
            if (!primaryBusQuery?.data) {
                primaryBusQuery = await supabase
                    .from('buses')
                    .select('id, route_id')
                    .or(`primary_driver_uid.eq.${uid},driver_uid.eq.${uid}`)
                    .maybeSingle();
            }

            if (primaryBusQuery?.data) {
                busId = primaryBusQuery.data.id;
                routeId = primaryBusQuery.data.route_id;
                isPrimaryBus = true;
            } else {
                isReliefPool = true;
            }
        }

        // 3. Fetch Bus details, Route details, Student counts, Active Waiting Flags, and Fleet Summary
        const now = new Date().toISOString();
        const busVariations = busId ? getBusIdVariations(busId) : [];
        const [busResult, routeResult, totalStudentsRes, morningStudentsRes, eveningStudentsRes, waitingFlagsRes, allBusesRes, allActiveTripsRes, activeRosterRes] = await Promise.all([
            busId
                ? supabase.from('buses').select('id, bus_number, status, current_members, capacity, route_id, morning_load, evening_load').in('id', busVariations).maybeSingle()
                : Promise.resolve({ data: null, error: null }),
            routeId
                ? supabase.from('routes').select('id, route_name, stops, total_stops').eq('id', routeId).maybeSingle()
                : Promise.resolve({ data: null, error: null }),
            busVariations.length > 0
                ? supabase.from('student_profiles').select('uid', { count: 'exact', head: true }).in('bus_id', busVariations).eq('status', 'active')
                : Promise.resolve({ count: 0, error: null }),
            busVariations.length > 0
                ? supabase.from('student_profiles').select('uid', { count: 'exact', head: true }).in('bus_id', busVariations).eq('status', 'active').eq('shift', 'Morning')
                : Promise.resolve({ count: 0, error: null }),
            busVariations.length > 0
                ? supabase.from('student_profiles').select('uid', { count: 'exact', head: true }).in('bus_id', busVariations).eq('status', 'active').eq('shift', 'Evening')
                : Promise.resolve({ count: 0, error: null }),
            busVariations.length > 0
                ? supabase.from('waiting_flags').select('id, student_uid, student_name, student_profile_photo, bus_id, route_id, stop_name, stop_lat, stop_lng, status, created_at, expires_at, message').in('bus_id', busVariations).in('status', ['raised', 'waiting', 'acknowledged']).order('created_at', { ascending: false })
                : Promise.resolve({ data: null, error: null }),
            // Fleet overview for available buses
            supabase.from('buses').select('id, bus_number, status').neq('status', 'inactive'),
            supabase.from('active_trips').select('bus_id').eq('status', 'active').gt('expires_at', now),
            // Offline roster fallback cache for dead-zone boarding (Fix Blind Spot 3)
            busVariations.length > 0
                ? supabase.from('student_profiles').select('uid, full_name, enrollment_id, stop_name, shift, status, valid_until, profile_photo_url').in('bus_id', busVariations).eq('status', 'active')
                : Promise.resolve({ data: [] }),
        ]);

        const bus = busResult.data || null;
        const route = routeResult.data || null;
        const studentCount = totalStudentsRes.count ?? bus?.current_members ?? 0;
        const morningCount = morningStudentsRes.count ?? bus?.morning_load ?? 0;
        const eveningCount = eveningStudentsRes.count ?? bus?.evening_load ?? 0;

        const occupiedBusIds = new Set((allActiveTripsRes.data || []).map((t: any) => t.bus_id));
        const availableBusesCount = (allBusesRes.data || []).filter((b: any) => !occupiedBusIds.has(b.id)).length;
        const totalBusesCount = (allBusesRes.data || []).length;

        const rawFlags = (waitingFlagsRes.data || []).filter((f: any) => !isWaitingFlagExpired(f));
        const waitingFlags = rawFlags.map((f: any) => ({
            id: f.id,
            student_uid: f.student_uid,
            studentUid: f.student_uid,
            student_name: f.student_name || 'Student',
            studentName: f.student_name || 'Student',
            student_profile_photo: f.student_profile_photo || null,
            bus_id: f.bus_id,
            busId: f.bus_id,
            route_id: f.route_id,
            routeId: f.route_id,
            stop_name: f.stop_name || 'Pickup Point',
            stop_lat: f.stop_lat,
            stop_lng: f.stop_lng,
            lat: f.stop_lat,
            lng: f.stop_lng,
            status: f.status,
            created_at: f.created_at,
            createdAt: f.created_at,
            message: f.message || null,
        }));

        const formattedBus = bus ? {
            ...bus,
            busId: bus.id,
            busNumber: bus.bus_number,
            currentMembers: studentCount,
            totalCapacity: bus.capacity,
            load: {
                morningCount,
                eveningCount,
            }
        } : null;

        const formattedRoute = route ? {
            ...route,
            routeId: route.id,
            routeName: route.route_name,
            stops: Array.isArray(route.stops) ? route.stops : [],
            totalStops: Array.isArray(route.stops) ? route.stops.length : (route?.total_stops || 0)
        } : null;

        const activeRoster = ((activeRosterRes as any)?.data || []).map((s: any) => ({
            uid: s.uid,
            fullName: s.full_name || 'Student',
            enrollmentId: s.enrollment_id || '',
            stopName: s.stop_name || '',
            shift: s.shift || 'Morning',
            status: s.status || 'active',
            validUntil: s.valid_until || null,
            profilePhotoUrl: s.profile_photo_url || null,
        }));

        return NextResponse.json({
            driver: {
                ...driverProfile,
                fullName: driverProfile.full_name,
                busId,
                routeId,
                isPrimaryBus,
                isReliefPool,
            },
            bus: formattedBus,
            route: formattedRoute,
            studentCount,
            isPrimaryBus,
            isReliefPool,
            tripActive: isTripActive,
            fleetSummary: {
                availableBusesCount,
                totalBusesCount,
            },
            waitingFlags,
            activeRoster,
            tripData: activeTrip ? {
                tripId: activeTrip.trip_id,
                busId: activeTrip.bus_id,
                routeId: activeTrip.route_id,
                shift: activeTrip.shift,
                startTime: activeTrip.start_time,
            } : null
        });
    },
    {
        requiredRoles: ['driver'],
        rateLimit: RateLimits.READ
    }
);
