"use client";

import Image from "next/image";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card,CardContent,CardHeader } from "@/components/ui/card";
import { useAuth } from "@/contexts/auth-context";
import { WebSocketClient } from '@/domains/realtime/ws-client';
import { getClientWsUrl } from '@/domains/realtime';
import { authApiFetch } from "@/lib/secure-api-client";
import { supabase } from "@/lib/supabase-client";
import { formatIdForDisplay } from "@/lib/utils";
import {
	Activity,
	ArrowRight,
	Award,
	Bell,
	Bus,
	CheckCircle,
	Clock,
	CreditCard,
	Hash,
	Info,
	MapPin,
	MapPinned,
	Monitor,
	Navigation,
	PlayCircle,
	QrCode,
	Shield,
	Sparkles,
	Star,
	StopCircle,
	TrendingUp,
	User,
	Users
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { startTransition, useEffect, useState } from "react";

// In-memory 60s TTL cache scoped by uid to prevent redundant re-fetching and cross-user bleed
interface CachedDriverDashboard {
  uid: string;
  data: any;
  timestamp: number;
}
let cachedDriverDashboard: CachedDriverDashboard | null = null;
const CACHE_TTL_MS = 60_000;

export default function DriverDashboard() {
  const { userData, currentUser } = useAuth();
  const router = useRouter();

  const activeUid = currentUser?.uid || userData?.uid || '';
  const isCacheFresh = Boolean(
    cachedDriverDashboard &&
    cachedDriverDashboard.uid === activeUid &&
    (Date.now() - cachedDriverDashboard.timestamp < CACHE_TTL_MS)
  );

  // Initialize trip state based on cache or default to false, will sync with DB
  const [hasActiveTrip, setHasActiveTrip] = useState<boolean>(() => isCacheFresh ? (cachedDriverDashboard?.data?.tripActive ?? false) : false);
  const [driverDataFirestore, setDriverDataFirestore] = useState<any>(() => isCacheFresh ? (cachedDriverDashboard?.data?.driver ?? null) : null);
  const [assignedBusData, setAssignedBusData] = useState<any>(() => isCacheFresh ? (cachedDriverDashboard?.data?.bus ?? null) : null);
  const [assignedRouteData, setAssignedRouteData] = useState<any>(() => isCacheFresh ? (cachedDriverDashboard?.data?.route ?? null) : null);
  const [studentCount, setStudentCount] = useState<number>(() => isCacheFresh ? (cachedDriverDashboard?.data?.studentCount ?? 0) : 0);
  const [loading, setLoading] = useState(!isCacheFresh);
  const [tripData, setTripData] = useState<any>(() => isCacheFresh ? (cachedDriverDashboard?.data?.tripData ?? null) : null);

  // CONSOLIDATED DATA FETCH WITH TTL CACHE
  useEffect(() => {
    if (!currentUser?.uid) return;

    const isFresh = cachedDriverDashboard &&
      cachedDriverDashboard.uid === currentUser.uid &&
      (Date.now() - cachedDriverDashboard.timestamp < CACHE_TTL_MS);
    if (isFresh) {
      // Data is already fresh in memory, no need to hit DB or trigger loading skeleton
      return;
    }

    const fetchDashboardData = async () => {
      try {
        const response = await authApiFetch(currentUser, '/api/driver/dashboard-data');
        
        if (response.ok) {
          const result = await response.json();
          cachedDriverDashboard = {
            uid: currentUser.uid,
            data: result,
            timestamp: Date.now()
          };

          startTransition(() => {
            setDriverDataFirestore(result.driver);
            setAssignedBusData(result.bus);
            setAssignedRouteData(result.route);
            setStudentCount(result.studentCount);
            setHasActiveTrip(result.tripActive);
            setTripData(result.tripData);
          });
        }
      } catch (error) {
        console.error('Error fetching driver dashboard:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchDashboardData();
  }, [currentUser]);

  const [routes, setRoutes] = useState<any[]>([]);
  const [students, setStudents] = useState<any[]>([]);

  useEffect(() => {
    if (assignedRouteData) setRoutes([assignedRouteData]);
  }, [assignedRouteData]);

  // Use Firestore data
  const driverData = driverDataFirestore;

  const busData = assignedBusData || null;

  // Sync hasActiveTrip strictly with current driver's active trip in Supabase
  useEffect(() => {
    if (!currentUser?.uid) return;

    console.log('🔄 Setting up robust trip status sync for driver:', currentUser.uid);

    // 1. Initial Status Sync - F-CLN-01: Use authenticated Next.js API instead of anon browser Supabase query
    const fetchCurrentStatus = async () => {
      try {
        const token = await currentUser.getIdToken();
        const res = await fetch('/api/driver/dashboard-data', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const json = await res.json();
        const activeTrip = json?.activeTrip;

        if (activeTrip?.tripId || activeTrip?.trip_id) {
          setHasActiveTrip(true);
          setTripData({
            tripId: activeTrip.tripId || activeTrip.trip_id,
            busId: activeTrip.busId || activeTrip.bus_id,
            routeId: activeTrip.routeId || activeTrip.route_id,
            shift: activeTrip.shift,
            startTime: activeTrip.startTime || activeTrip.start_time,
          });
        } else {
          console.log('ℹ️ Driver has no active trip');
          setHasActiveTrip(false);
          setTripData(null);
        }
      } catch (err) {
        console.error('❌ Error fetching direct trip status:', err);
      }
    };

    fetchCurrentStatus();

    // 2. Broadcast Listener via WebSocket
    // Trip events are pushed from server API routes via emitEvent → WS server.
    let tripWsClient: WebSocketClient | null = null;
    const initTripWs = async () => {
      const activeBusId = tripData?.busId || busData?.busId || busData?.id;
      if (!activeBusId || !currentUser) return;
      const token = await currentUser.getIdToken();
      const url = getClientWsUrl();
      tripWsClient = new WebSocketClient({ url, token });
      tripWsClient.connect();
      tripWsClient.subscribe(`trip-status-${activeBusId}`, (payload: any) => {
        console.log('🚦 Trip status broadcast received:', payload.event, payload);
        if (payload.event === 'trip_started') {
          // Strictly verify this event belongs to the current driver
          if (payload.driverUid && payload.driverUid === currentUser.uid) {
            setHasActiveTrip(true);
          }
        } else if (payload.event === 'trip_ended') {
          if (!payload.driverUid || payload.driverUid === currentUser.uid) {
            setHasActiveTrip(false);
            setTripData(null);
          }
        }
      });
    };
    initTripWs();

    return () => {
      if (tripWsClient) tripWsClient.disconnect();
    };
  }, [currentUser?.uid, busData?.busId, busData?.id, tripData?.busId]);

  const routeData = (() => {
    // First try to use directly fetched assigned route data
    if (assignedRouteData) {
      if (typeof window !== 'undefined') console.log('🗺️ Using directly fetched assigned route data:', assignedRouteData);
      return assignedRouteData;
    }

    if (typeof window !== 'undefined') {
      console.log('🔍 Route data calculation - busData:', !!busData);
      console.log('🔍 Route data calculation - driverData:', !!driverData);
      console.log('🔍 Available routes:', routes.length);
    }

    // First priority: Check if bus has embedded route data
    if (busData?.route) {
      if (typeof window !== 'undefined') console.log('📍 Using embedded route data from bus:', busData.route);
      return busData.route;
    }

    // Second priority: Check if bus has routeId and find in routes collection
    if (busData?.routeId && routes.length) {
      if (typeof window !== 'undefined') console.log('🔍 Looking for route with ID:', busData.routeId);
      const route = routes.find(r =>
        r.routeId === busData.routeId ||
        r.id === busData.routeId ||
        r.routeName === busData.routeId
      );
      if (route) {
        if (typeof window !== 'undefined') console.log('📍 Using route data from routes collection:', route);
        return route;
      }
    }

    // Third priority: Try driver's assigned route
    if (!driverData || !routes.length) return null;

    let routeId = driverData.routeId || driverData.routeId || driverData.routed ||
      (Array.isArray(driverData.routeIds) ? driverData.routeIds[0] : driverData.routeIds) ||
      (Array.isArray(driverData.routeId) ? driverData.routeId[0] : driverData.routeId);

    if (typeof window !== 'undefined') console.log('🔍 Looking for driver route with ID:', routeId);

    // Clean up the route ID if it has special formatting
    if (routeId) {
      if (routeId.includes('(')) {
        routeId = routeId.split('(')[0].trim();
      }
      if (routeId.startsWith('bus_')) {
        routeId = routeId.replace('bus_', 'route_');
      }
    }

    if (routeId) {
      const route = routes.find(r =>
        r.routeId === routeId ||
        r.id === routeId ||
        r.routeName === routeId
      );
      if (route) {
        if (typeof window !== 'undefined') console.log('📍 Using route data from driver assignment:', route);
        return route;
      }
    }

    if (typeof window !== 'undefined') console.log('❌ No route data found');
    return null;
  })();


  // Calculate bus capacity information
  const busCapacityInfo = (() => {
    if (!busData) return { current: 0, total: 50, percentage: 0, capacityString: '0%' };

    const current = busData?.currentMembers || studentCount || 0;
    const total = busData?.totalCapacity || 50;
    const percentage = Math.min((current / total) * 100, 100);
    const capacityString = `${percentage.toFixed(0)}%`;

    return { current, total, percentage, capacityString };
  })();

  const routeStopCount = routeData?.totalStops ?? (Array.isArray(routeData?.stops) ? routeData.stops.length : 0);

  // Calculate route distance information
  const routeDistanceInfo = (() => {
    if (!busData && !routeData) return { distance: 0, percentage: 0, distanceString: '0km' };

    // Try multiple sources for distance in order of preference
    const rawDistance =
      busData?.routeDistance ||
      busData?.route?.routeDistance ||
      busData?.route?.distance ||
      routeData?.routeDistance ||
      routeData?.distance ||
      routeData?.totalDistance ||
      0;

    const distance = Math.round(rawDistance); // Round off decimal values
    const percentage = Math.min((distance / 100) * 100, 100); // Max 100km for bar
    const distanceString = `${distance}km`;

    return { distance, percentage, distanceString };
  })();


  // Extract key information with better fallbacks
  const driverName = driverData?.fullName || driverData?.name || userData?.name || 'Driver';
  const driverShift = driverData?.shift || busData?.shift || 'Not Set';
  const licenseNumber = driverData?.licenseNumber || 'Not Provided';
  const driverId = driverData?.driverId || driverData?.employeeId || 'Not Set';

  useEffect(() => {
    if (userData && userData.role !== "driver") {
      router.push(`/${userData.role}`);
    }
  }, [userData, router]);



  return (
    <div className="flex-1 bg-gradient-to-br from-gray-50 via-blue-50/30 to-purple-50/30 dark:from-gray-950 dark:via-slate-900 dark:to-gray-950 relative overflow-hidden pb-24 md:pb-12">
      {/* Static ambient gradient — zero blur filter, zero per-frame animation */}
      <div
        className="fixed inset-0 pointer-events-none"
        style={{
          background:
            'radial-gradient(700px circle at 25% 0%, rgba(59,130,246,0.08), transparent 60%), radial-gradient(700px circle at 75% 100%, rgba(139,92,246,0.08), transparent 60%)',
        }}
      />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-3 sm:pt-6 pb-12 sm:pb-16 lg:pb-24 space-y-3 sm:space-y-6 relative z-10">

        {/* Clean Modern Header */}
        <div className="relative overflow-hidden rounded-3xl animate-fade-in">
          <div className="relative bg-white dark:bg-[#0c101d]/90 backdrop-blur-xl rounded-3xl p-5 md:p-8 border border-slate-200 dark:border-white/10 shadow-xl dark:shadow-2xl overflow-hidden">
            {/* Subtle Campus Theme Background */}
            <div className="absolute right-0 top-0 w-72 sm:w-96 md:w-[480px] h-full pointer-events-none opacity-30 dark:opacity-20 overflow-hidden [mask-image:linear-gradient(to_left,rgba(0,0,0,1)_0%,rgba(0,0,0,0.6)_45%,transparent_100%)]">
              <Image
                src="/bg/theme-bg.png"
                alt="Campus Theme"
                fill
                sizes="(max-width: 640px) 288px, (max-width: 768px) 384px, 480px"
                className="object-cover object-right"
                loading="lazy"
              />
            </div>
            <div className="relative z-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
              <div className="space-y-4">
                <div className="flex items-center gap-4">
                  <div className="p-3 sm:p-4 rounded-2xl bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/20 text-blue-600 dark:text-blue-400 shadow-sm">
                    <Bus className="h-6 w-6 sm:h-7 sm:w-7" />
                  </div>

                  <div>
                    <h1 className="text-2xl md:text-3xl lg:text-4xl font-bold text-slate-900 dark:text-white mb-0.5">
                      {(() => {
                        const rawDriverName = driverData?.fullName || driverData?.name || userData?.name || 'Driver';
                        const driverFirstName = rawDriverName.trim().split(/\s+/)[0];
                        return (
                          <>
                            <span className="hidden md:inline">Welcome back, {driverFirstName}!</span>
                            <span className="inline md:hidden">Welcome {driverFirstName}!</span>
                          </>
                        );
                      })()}
                    </h1>
                    <p className="text-[11px] sm:text-xs text-slate-400 mt-0.5 font-medium">
                      {new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
                    </p>
                  </div>
                </div>

                {/* Enhanced Live Status Badges - Compact Row on Mobile */}
                <div className="flex items-center gap-2 flex-wrap">
                  <div className="relative group flex-shrink-0">
                    <div className={`absolute inset-0 rounded-full blur-md ${hasActiveTrip ? 'bg-green-500/50' : 'bg-gray-400/30'} group-hover:blur-lg transition-all duration-300 bg-transparent`} />
                    <Badge className={`relative px-2.5 py-1 sm:px-4 sm:py-2 text-[10px] sm:text-xs font-black border-2 ${hasActiveTrip ? 'bg-gradient-to-r from-green-500 to-emerald-600 text-white border-green-300/50 shadow-lg shadow-green-500/30' : 'bg-gradient-to-r from-gray-100 to-gray-200 dark:from-gray-800 dark:to-gray-700 text-gray-700 dark:text-gray-300 border-gray-300 dark:border-gray-600'}`}>
                      <span className="flex items-center gap-1.5">
                        <span className={`w-1.5 h-1.5 rounded-full ${hasActiveTrip ? 'bg-white animate-pulse' : 'bg-gray-400'}`} />
                        {hasActiveTrip ? 'LIVE' : 'IDLE'}
                      </span>
                    </Badge>
                  </div>
                  {driverShift && (
                    <Badge className="flex-shrink-0 px-2.5 py-1 sm:px-4 sm:py-2 text-[10px] sm:text-xs bg-gradient-to-r from-blue-50 to-purple-50 dark:from-blue-900/30 dark:to-purple-900/30 text-blue-700 dark:text-blue-300 border-2 border-blue-200 dark:border-blue-700/50 font-black shadow-md whitespace-nowrap">
                      <Clock className="h-3 w-3 mr-1" />
                      {driverShift} Shift
                    </Badge>
                  )}
                </div>
              </div>

              {/* Premium Action Buttons - Horizontal Row on Mobile to save space */}
              <div className="grid grid-cols-2 sm:flex sm:flex-row gap-2.5 w-full md:w-auto">
                {hasActiveTrip ? (
                  <Button
                    onClick={() => router.push('/driver/live-tracking')}
                    disabled={false}
                    className="group relative overflow-hidden bg-gradient-to-r from-red-600 via-red-500 to-pink-600 hover:from-red-700 hover:via-red-600 hover:to-pink-700 text-white font-bold shadow-xl shadow-red-500/20 hover:shadow-red-600/40 transform active:scale-95 transition-all duration-300 px-3 py-6 sm:px-6 sm:py-3 rounded-2xl border border-red-400/30"
                  >
                    <span className="relative flex flex-col sm:flex-row items-center justify-center gap-1">
                      <StopCircle className="h-5 w-5 sm:mr-1 group-hover:rotate-180 transition-transform duration-500" />
                      <span className="text-[11px] sm:text-sm">End Trip</span>
                    </span>
                  </Button>
                ) : (
                  <Button
                    onClick={() => router.push('/driver/live-tracking?initiate=true')}
                    disabled={busData?.status === 'inactive'}
                    className={`group relative overflow-hidden font-bold shadow-xl transform transition-all duration-300 px-3 py-6 sm:px-6 sm:py-3 rounded-2xl border ${busData?.status === 'inactive'
                      ? 'bg-gray-600 text-gray-300 border-gray-500 cursor-not-allowed opacity-70'
                      : 'bg-gradient-to-r from-green-600 via-emerald-500 to-teal-600 hover:from-green-700 hover:via-emerald-600 hover:to-teal-700 text-white border-green-400/30 shadow-green-500/20 hover:shadow-green-600/40 active:scale-95'
                      }`}
                  >
                    <span className="relative flex flex-col sm:flex-row items-center justify-center gap-1">
                      <PlayCircle className="h-5 w-5 sm:mr-1 group-hover:scale-110 transition-transform duration-300" />
                      <span className="text-[11px] sm:text-sm">Start Trip</span>
                    </span>
                  </Button>
                )}
                <Link href="/driver/scan-pass" className="flex-1">
                  <Button className="w-full group relative overflow-hidden bg-gradient-to-r from-purple-600 via-pink-600 to-rose-600 hover:from-purple-700 hover:via-pink-700 hover:to-rose-700 text-white font-bold shadow-xl shadow-purple-500/20 hover:shadow-purple-600/40 transform active:scale-95 transition-all duration-300 px-3 py-6 sm:px-6 sm:py-3 rounded-2xl border border-purple-400/30">
                    <span className="relative flex flex-col sm:flex-row items-center justify-center gap-1">
                      <QrCode className="h-5 w-5 sm:mr-1 group-hover:rotate-6 transition-transform duration-300" />
                      <span className="text-[11px] sm:text-sm">Scan Pass</span>
                    </span>
                  </Button>
                </Link>
              </div>
            </div>
          </div>
        </div>

        {/* Premium Trip Status Alert with Glass Effect */}
        {hasActiveTrip && (
          <div className="relative overflow-hidden rounded-2xl animate-slide-in-up">
            <div className="absolute inset-0 bg-gradient-to-r from-green-500 to-emerald-600 opacity-10 blur-2xl" />
            <div className="relative bg-gradient-to-br from-green-50 to-emerald-50 dark:from-green-900/20 dark:to-emerald-900/20 backdrop-blur-xl border-2 border-green-200 dark:border-green-700 rounded-2xl p-4 shadow-lg shadow-green-500/20">
              <div className="flex items-start gap-4">
                <div className="relative">
                  <div className="absolute inset-0 bg-green-500 rounded-full blur-md opacity-50 animate-pulse" />
                  <div className="relative p-3 rounded-full bg-gradient-to-br from-green-500 to-emerald-600 shadow-lg">
                    <Activity className="h-6 w-6 text-white" />
                  </div>
                </div>
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-1">
                    <p className="text-base font-bold text-green-900 dark:text-green-100">
                      Trip is Active
                    </p>
                    <Badge className="bg-green-600 text-white px-2 py-0.5 text-xs font-bold animate-pulse">
                      LIVE
                    </Badge>
                  </div>
                  <p className="text-sm text-green-700 dark:text-green-300 font-medium">
                    Students are tracking your location in real-time
                  </p>
                </div>
                <div className="hidden md:block">
                  <div className="flex items-center gap-1">
                    <div className="w-2 h-2 rounded-full bg-green-500 animate-ping" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Enhanced KPI Stats Grid - 2x2 on Mobile */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-6 animate-slide-in-up">
          {/* Students Count Card */}
          <Card className="group relative overflow-hidden border-0 shadow-lg hover:shadow-2xl transition-all duration-300 hover:scale-[1.02] hover:-translate-y-1 bg-gradient-to-br from-blue-50 to-cyan-50 dark:from-blue-950/30 dark:to-cyan-950/30 border-2 border-blue-100 dark:border-blue-900/30">
            {/* Gradient glow on hover */}
            <div className="absolute -inset-1 bg-gradient-to-r from-blue-500 to-cyan-500 rounded-2xl opacity-0 group-hover:opacity-20 blur-xl transition-all duration-300" />

            {/* Top accent line */}
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-blue-500 to-cyan-500" />

            <CardContent className="relative p-2.5 sm:p-6">
              <div className="flex items-start justify-between mb-4">
                <div className="flex-1">
                  <p className="text-[10px] sm:text-xs font-bold text-blue-600 dark:text-blue-400 mb-1 sm:mb-2">Total Students</p>
                  <div className="flex items-baseline gap-1 sm:gap-2">
                    <p className="text-2xl sm:text-4xl font-black text-gray-900 dark:text-white group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors duration-300">
                      {studentCount}
                    </p>
                    <TrendingUp className="h-3 w-3 sm:h-5 sm:w-5 text-blue-500 opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
                  </div>
                </div>

                <div className="p-2 sm:p-3 rounded-xl bg-gradient-to-br from-blue-500 to-cyan-600 shadow-lg group-hover:scale-105 transition-all duration-300">
                  <Users className="h-4 w-4 sm:h-6 sm:w-6 text-white" />
                </div>
              </div>

              <p className="text-[10px] sm:text-xs text-gray-600 dark:text-gray-400 font-medium mb-2 sm:mb-3">Assigned to your bus</p>

              <div className="space-y-2">
                <div className="p-2 sm:p-3 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-100 dark:border-gray-700/50">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-2 w-full">
                    <div className="flex items-center justify-between sm:justify-start gap-2 text-[10px] sm:text-xs">
                      <div className="flex items-center gap-1.5">
                        <span className="text-gray-600 dark:text-gray-300 font-medium whitespace-nowrap">Morning:</span>
                      </div>
                      <span className="font-bold text-gray-900 dark:text-white">{busData?.load?.morningCount || 0}</span>
                    </div>
                    <div className="hidden sm:block w-px h-3 bg-gray-300 dark:bg-gray-600 opacity-50"></div>
                    <div className="w-full sm:hidden h-px bg-gray-200 dark:bg-gray-700 my-0.5"></div>
                    <div className="flex items-center justify-between sm:justify-start gap-2 text-[10px] sm:text-xs">
                      <div className="flex items-center gap-2">
                        <span className="text-gray-600 dark:text-gray-300 font-medium whitespace-nowrap">Evening:</span>
                      </div>
                      <span className="font-bold text-gray-900 dark:text-white">{busData?.load?.eveningCount || 0}</span>
                    </div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Route Stops Card */}
          <Card className="group relative overflow-hidden border-0 shadow-lg hover:shadow-2xl transition-all duration-300 sm:hover:scale-[1.02] sm:hover:-translate-y-1 bg-gradient-to-br from-purple-50 to-pink-50 dark:from-purple-950/30 dark:to-pink-950/30 border-2 border-purple-100 dark:border-purple-900/30">
            <div className="absolute -inset-1 bg-gradient-to-r from-purple-500 to-pink-500 rounded-2xl opacity-0 group-hover:opacity-20 blur-xl transition-all duration-300" />
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-purple-500 to-pink-500" />

            <CardContent className="relative p-2.5 sm:p-6">
              <div className="flex items-start justify-between mb-4">
                <div className="flex-1">
                  <p className="text-[10px] sm:text-xs font-bold text-purple-600 dark:text-purple-400 mb-1 sm:mb-2">Route Stops</p>
                  <div className="flex items-baseline gap-1 sm:gap-2">
                    <p className="text-2xl sm:text-4xl font-black text-gray-900 dark:text-white group-hover:text-purple-600 dark:group-hover:text-purple-400 transition-colors duration-300">
                      {routeStopCount}
                    </p>
                    <MapPinned className="h-3 w-3 sm:h-5 sm:w-5 text-purple-500 opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
                  </div>
                </div>

                <div className="p-2 sm:p-3 rounded-xl bg-gradient-to-br from-purple-500 to-pink-600 shadow-lg group-hover:scale-105 transition-all duration-300">
                  <MapPin className="h-4 w-4 sm:h-6 sm:w-6 text-white" />
                </div>
              </div>

              <p className="text-[10px] sm:text-xs text-gray-600 dark:text-gray-400 font-medium mb-2 sm:mb-3">Total stops on route</p>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[10px] sm:text-xs">
                  <span className="text-gray-500 dark:text-gray-400 font-medium">Assigned Route</span>
                  <span className="text-purple-600 dark:text-purple-400 font-bold max-w-[60%] truncate text-right">
                    {routeData?.routeName || routeData?.id || formatIdForDisplay(busData?.routeId) || 'N/A'}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-1 border-t border-purple-100 dark:border-purple-800/30 text-[10px] sm:text-xs">
                  <span className="text-gray-500 dark:text-gray-400 font-medium">Start</span>
                  <span className="text-purple-600 dark:text-purple-400 font-bold text-right truncate max-w-[60%]">
                    {routeData?.stops && routeData.stops.length > 0
                      ? (typeof routeData.stops[0] === 'string' ? routeData.stops[0] : routeData.stops[0].name || 'Unknown')
                      : 'N/A'}
                  </span>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Shift Timing Card */}
          <Card className="group relative overflow-hidden border-0 shadow-lg hover:shadow-2xl transition-all duration-300 sm:hover:scale-[1.02] sm:hover:-translate-y-1 bg-gradient-to-br from-orange-50 to-amber-50 dark:from-orange-950/30 dark:to-amber-950/30 border-2 border-orange-100 dark:border-orange-900/30">
            <div className="absolute -inset-1 bg-gradient-to-r from-orange-500 to-amber-500 rounded-2xl opacity-0 group-hover:opacity-20 blur-xl transition-all duration-300" />
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-orange-500 to-amber-500" />

            <CardContent className="relative p-2.5 sm:p-6">
              <div className="flex items-start justify-between mb-4">
                <div className="flex-1">
                  <p className="text-[10px] sm:text-xs font-bold text-orange-600 dark:text-orange-400 mb-1 sm:mb-2">Shift Timing</p>
                  <div className="flex items-baseline gap-1 sm:gap-2">
                    <p className="text-2xl sm:text-4xl font-black text-gray-900 dark:text-white group-hover:text-orange-600 dark:group-hover:text-orange-400 transition-colors duration-300">
                      {driverShift === 'Both' ? 'M+E' : driverShift?.split(' ')[0] || 'N/A'}
                    </p>
                  </div>
                </div>

                <div className="p-2 sm:p-3 rounded-xl bg-gradient-to-br from-orange-500 to-amber-600 shadow-lg group-hover:scale-105 transition-all duration-300">
                  <Clock className="h-4 w-4 sm:h-6 sm:w-6 text-white" />
                </div>
              </div>

              <p className="text-[10px] sm:text-xs text-gray-600 dark:text-gray-400 font-medium mb-2 sm:mb-3 truncate">
                {driverShift === 'Morning' ? '7:00 AM - 1:00 PM' : driverShift === 'Evening' ? '1:00 PM - 7:00 PM' : 'Flexible timing'}
              </p>

              <div className="flex items-center gap-2 px-3 py-2 bg-orange-100 dark:bg-orange-900/20 rounded-lg">
                <Clock className="h-4 w-4 text-orange-600 dark:text-orange-400" />
                <span className="text-xs font-bold text-orange-700 dark:text-orange-300">Regular Shift</span>
              </div>
            </CardContent>
          </Card>

          {/* Trip Status Card */}
          <Card className="group relative overflow-hidden border-0 shadow-lg hover:shadow-2xl transition-all duration-300 sm:hover:scale-[1.02] sm:hover:-translate-y-1 bg-gradient-to-br from-green-50 to-emerald-50 dark:from-green-950/30 dark:to-emerald-950/30 border-2 border-green-100 dark:border-green-900/30">
            <div className="absolute -inset-1 bg-gradient-to-r from-green-500 to-emerald-500 rounded-2xl opacity-0 group-hover:opacity-20 blur-xl transition-all duration-300" />
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-green-500 to-emerald-500" />

            <CardContent className="relative p-2.5 sm:p-6">
              <div className="flex items-start justify-between mb-4">
                <div className="flex-1">
                  <p className="text-[10px] sm:text-xs font-bold text-green-600 dark:text-green-400 mb-1 sm:mb-2">Trip Status</p>
                  <div className="flex items-baseline gap-1 sm:gap-2">
                    <p className="text-2xl sm:text-4xl font-black text-gray-900 dark:text-white group-hover:text-green-600 dark:group-hover:text-green-400 transition-colors duration-300">
                      {hasActiveTrip ? 'EnRoute' : 'Idle'}
                    </p>
                  </div>
                </div>

                <div className="p-2 sm:p-3 rounded-xl bg-gradient-to-br from-green-500 to-emerald-600 shadow-lg group-hover:scale-105 transition-all duration-300">
                  <Activity className="h-4 w-4 sm:h-6 sm:w-6 text-white" />
                </div>
              </div>

              <p className="text-[10px] sm:text-xs text-gray-600 dark:text-gray-400 font-medium mb-2 sm:mb-3">
                {hasActiveTrip ? 'Trip in progress' : 'Ready to start'}
              </p>

              <div className={`flex items-center gap-2 px-3 py-2 rounded-lg ${hasActiveTrip ? 'bg-green-100 dark:bg-green-900/30' : 'bg-gray-100 dark:bg-gray-800'}`}>
                <span className={`text-xs font-bold ${hasActiveTrip ? 'text-green-700 dark:text-green-300' : 'text-gray-600 dark:text-gray-400'}`}>
                  {hasActiveTrip ? 'ON ROUTE' : 'INACTIVE'}
                </span>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Modern Bus & Route Information Section */}
        <div className="animate-slide-in-up">
          <Card className="group relative overflow-hidden bg-white dark:bg-[#0c101d]/90 border border-slate-200 dark:border-white/10 rounded-2xl shadow-lg dark:shadow-xl transition-all duration-300">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-blue-500 to-cyan-500" />

            <CardHeader className="pb-3 sm:pb-4 relative">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 rounded-xl bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/20 text-blue-600 dark:text-blue-400">
                    <Bus className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">Bus & Route Details</h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">Assigned vehicle & transit route</p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                  <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                    {busData?.status
                      ? busData.status.charAt(0).toUpperCase() + busData.status.slice(1).toLowerCase()
                      : 'Active'}
                  </span>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {(busData || routeData) ? (
                <div className="space-y-4">
                  {/* Clean Details Grid */}
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4 mb-3">
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-white/[0.02] border border-slate-200/80 dark:border-white/5 space-y-1">
                      <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                        <Navigation className="h-3 w-3 text-blue-500 dark:text-blue-400" />
                        Route
                      </p>
                      <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white truncate">
                        {routeData?.routeName || (busData ? `Route-${busData?.id?.replace('bus_', '') || busData?.busId?.replace('bus_', '') || '1'}` : 'N/A')}
                      </p>
                    </div>

                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-white/[0.02] border border-slate-200/80 dark:border-white/5 space-y-1">
                      <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                        <Bus className="h-3 w-3 text-cyan-600 dark:text-cyan-400" />
                        Bus Vehicle
                      </p>
                      <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white truncate">
                        {busData?.busNumber || (busData ? `Bus-${busData?.busId?.replace('bus_', '') || '1'}` : 'Assigned')}
                      </p>
                    </div>

                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-white/[0.02] border border-slate-200/80 dark:border-white/5 space-y-1">
                      <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                        <Users className="h-3 w-3 text-teal-600 dark:text-teal-400" />
                        Capacity
                      </p>
                      <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white truncate">
                        {busData?.totalCapacity ? `${busData.currentMembers || 0}/${busData.totalCapacity} Seats` : `${busData?.capacity || 50} Seats`}
                      </p>
                    </div>

                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-white/[0.02] border border-slate-200/80 dark:border-white/5 space-y-1">
                      <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                        <Clock className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
                        Shift
                      </p>
                      <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white truncate capitalize">
                        {driverShift === 'M+E' || driverShift === 'Both' ? 'Morning & Evening' : driverShift}
                      </p>
                    </div>
                  </div>

                  {/* All Stops */}
                  {routeData?.stops && routeData.stops.length > 0 ? (
                    <div>
                      <div className="flex items-center gap-1.5 sm:gap-2 mb-2 sm:mb-3 pt-2">
                        <MapPin className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-blue-400" />
                        <p className="text-xs sm:text-sm font-medium text-slate-300">Route Waypoints</p>
                        <Badge variant="secondary" className="text-[10px] bg-blue-500/10 text-blue-400 border border-blue-500/20 px-1.5 py-0.5">
                          {routeData.stops.length} stops
                        </Badge>
                      </div>

                      <div className="relative">
                        <div className="flex gap-2 overflow-x-auto pb-2 scrollbar-thin scrollbar-thumb-white/20 scrollbar-track-transparent">
                          {(typeof routeData.stops[0] === 'object' ?
                            routeData.stops.map((stop: any, idx: number) => (
                              <div key={idx} className="flex-shrink-0">
                                <div className="flex items-center gap-2 bg-white/[0.03] border border-white/5 rounded-lg px-3 py-1.5 min-w-fit">
                                  <div className="flex items-center justify-center w-5 h-5 bg-blue-500 text-white text-[10px] font-bold rounded-full">
                                    {idx + 1}
                                  </div>
                                  <span className="text-xs font-medium text-slate-200 whitespace-nowrap">
                                    {stop.name || stop}
                                  </span>
                                </div>
                              </div>
                            )) :
                            routeData.stops.map((stop: any, idx: number) => (
                              <div key={idx} className="flex-shrink-0">
                                <div className="flex items-center gap-2 bg-white/[0.03] border border-white/5 rounded-lg px-3 py-1.5 min-w-fit">
                                  <div className="flex items-center justify-center w-5 h-5 bg-blue-500 text-white text-[10px] font-bold rounded-full">
                                    {idx + 1}
                                  </div>
                                  <span className="text-xs font-medium text-slate-200 whitespace-nowrap">
                                    {typeof stop === 'string' ? stop : stop.name || stop.stop_name || `Stop ${idx + 1}`}
                                  </span>
                                </div>
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="text-center py-4">
                      <Bus className="h-8 w-8 text-slate-600 mx-auto mb-2" />
                      <p className="text-sm text-slate-400">No stop sequence assigned yet</p>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-center py-8 space-y-3">
                  <div className="mx-auto w-12 h-12 rounded-2xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-400">
                    <Bus className="h-6 w-6" />
                  </div>
                  <div>
                    <h4 className="text-base font-bold text-white">Ready for Departure</h4>
                    <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
                      Select an available bus and start your authorized transit route.
                    </p>
                  </div>
                  <Button
                    onClick={() => router.push('/driver/live-tracking?initiate=true')}
                    className="mt-2 bg-blue-600 hover:bg-blue-500 text-white font-semibold rounded-xl px-5 py-2 shadow-lg"
                  >
                    <PlayCircle className="h-4 w-4 mr-2" />
                    Select Bus & Start Trip
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Driver Performance Metrics */}
        <div className="w-full">
          <Card className="rounded-2xl border border-gray-200/60 dark:border-white/10 bg-white/70 dark:bg-[#12141c]/80 backdrop-blur-md shadow-sm overflow-hidden">
            <CardHeader className="relative pb-2 sm:pb-3 pt-3 sm:pt-6 px-3 sm:px-6">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-xl bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400">
                  <Award className="h-4 w-4 sm:h-5 sm:w-5" />
                </div>
                <div>
                  <h3 className="text-sm sm:text-base font-bold text-gray-900 dark:text-white">Performance Metrics</h3>
                  <p className="text-[10px] sm:text-xs text-gray-500 dark:text-gray-400 font-medium">Your driving stats</p>
                </div>
              </div>
            </CardHeader>

            <CardContent className="relative pt-0 px-3 sm:px-6 pb-4 sm:pb-6">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 sm:gap-4">

                {/* Employee ID Card */}
                <div className="p-3 sm:p-4 bg-emerald-50/60 dark:bg-emerald-950/20 rounded-xl border border-emerald-100/80 dark:border-emerald-900/30 flex flex-col justify-between h-32 sm:h-36">
                  <div>
                    <div className="flex items-center gap-2 mb-2">
                      <div className="p-1 rounded-md bg-emerald-100 dark:bg-emerald-500/20">
                        <Hash className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      </div>
                      <p className="text-[10px] sm:text-xs font-bold text-emerald-900 dark:text-emerald-300">Employee ID</p>
                    </div>
                    <p className="text-base sm:text-xl font-bold text-emerald-700 dark:text-emerald-400 break-all mt-1">
                      {driverData?.driverId || driverData?.employeeId || 'N/A'}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <div className="w-1.5 h-1.5 rounded-full bg-emerald-500"></div>
                    <p className="text-[10px] sm:text-xs font-medium text-emerald-700 dark:text-emerald-300/80">Official ID</p>
                  </div>
                </div>

                {/* Experience Card */}
                <div className="p-3 sm:p-4 bg-blue-50/60 dark:bg-blue-950/20 rounded-xl border border-blue-100/80 dark:border-blue-900/30 flex flex-col justify-between h-32 sm:h-36">
                  <div>
                    <div className="flex items-center gap-2 mb-2">
                      <div className="p-1 rounded-md bg-blue-100 dark:bg-blue-500/20">
                        <Clock className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                      </div>
                      <p className="text-[10px] sm:text-xs font-bold text-blue-900 dark:text-blue-300">Experience</p>
                    </div>
                    <p className="text-base sm:text-xl font-bold text-blue-700 dark:text-blue-400 leading-tight mt-1">
                      {(() => {
                        if (!driverData?.joiningDate) return 'N/A';
                        const now = new Date();
                        const joiningDate = new Date(driverData.joiningDate);
                        const diff = now.getTime() - joiningDate.getTime();
                        const years = Math.floor(diff / (1000 * 60 * 60 * 24 * 365));
                        const months = Math.floor((diff % (1000 * 60 * 60 * 24 * 365)) / (1000 * 60 * 60 * 24 * 30));

                        let text = '';
                        if (years > 0) text += `${years} year${years !== 1 ? 's' : ''} `;
                        if (months > 0) text += `${months} month${months !== 1 ? 's' : ''}`;
                        if (!text) return '0 months';
                        return text.trim();
                      })()}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <div className="w-1.5 h-1.5 rounded-full bg-blue-500"></div>
                    <p className="text-[10px] sm:text-xs font-medium text-blue-700 dark:text-blue-300/80">Total service</p>
                  </div>
                </div>

                {/* License Number Card */}
                <div className="p-3 sm:p-4 bg-slate-50/80 dark:bg-slate-800/40 rounded-xl border border-slate-200/80 dark:border-slate-700/50 flex flex-col justify-between h-32 sm:h-36">
                  <div>
                    <div className="flex items-center gap-2 mb-2">
                      <div className="p-1 rounded-md bg-slate-200 dark:bg-slate-700">
                        <CreditCard className="h-3.5 w-3.5 text-slate-700 dark:text-slate-300" />
                      </div>
                      <p className="text-[10px] sm:text-xs font-bold text-slate-900 dark:text-slate-200">License ID</p>
                    </div>
                    <p className="text-sm sm:text-base font-bold text-slate-800 dark:text-slate-100 mt-1 break-all" title={licenseNumber}>
                      {licenseNumber}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <div className="w-1.5 h-1.5 rounded-full bg-slate-400"></div>
                    <p className="text-[10px] sm:text-xs font-medium text-slate-600 dark:text-slate-400">Official Document</p>
                  </div>
                </div>

                {/* Seats Left Card */}
                <div className="p-3 sm:p-4 bg-amber-50/60 dark:bg-amber-950/20 rounded-xl border border-amber-100/80 dark:border-amber-900/30 flex flex-col justify-between h-32 sm:h-36">
                  <div>
                    <div className="flex items-center gap-2 mb-1.5">
                      <div className="p-1 rounded-md bg-amber-100 dark:bg-amber-500/20">
                        <Users className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                      </div>
                      <p className="text-[10px] sm:text-xs font-bold text-amber-900 dark:text-amber-300">Seats Left</p>
                    </div>

                    <div className="space-y-1">
                      {!busData ? (
                        <div className="flex justify-between items-center text-xs">
                          <span className="text-amber-700 dark:text-amber-300/80 font-medium">Status</span>
                          <span className="font-bold text-amber-700 dark:text-amber-400 text-xs">Reserved</span>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-1 w-full pt-0.5">
                          {(busData?.shift === 'Morning' || busData?.shift === 'Both' || !busData?.shift) && (
                            <div className="flex items-center justify-between text-xs">
                              <span className="text-amber-700 dark:text-amber-300/80 font-medium">Morning:</span>
                              <span className="font-bold text-amber-800 dark:text-amber-300">
                                {Math.max(0, (busData?.capacity || 50) - (busData?.load?.morningCount || 0))}
                              </span>
                            </div>
                          )}

                          {(busData?.shift === 'Evening' || busData?.shift === 'Both') ? (
                            <div className="flex items-center justify-between text-xs">
                              <span className="text-amber-700 dark:text-amber-300/80 font-medium">Evening:</span>
                              <span className="font-bold text-amber-800 dark:text-amber-300">
                                {Math.max(0, (busData?.capacity || 50) - (busData?.load?.eveningCount || 0))}
                              </span>
                            </div>
                          ) : (
                            (busData?.shift === 'Morning') && (
                              <div className="flex items-center justify-between text-xs">
                                <span className="text-amber-700 dark:text-amber-300/80 font-medium">Evening:</span>
                                <span className="font-medium text-amber-600/50 dark:text-amber-400/50 text-[10px]">None</span>
                              </div>
                            )
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 pt-1.5 border-t border-amber-200/50 dark:border-amber-500/10">
                    <span className="text-[10px] sm:text-xs font-medium text-amber-600 dark:text-amber-300 opacity-80">
                      Capacity: <span className="font-bold">{busData?.capacity || 50}</span>
                    </span>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
