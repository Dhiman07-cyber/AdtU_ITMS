"use client";

import ErrorBoundary from "@/components/ErrorBoundary";
import { MapContainerSkeleton } from "@/components/LoadingSpinner";
import LocationPermissionGate from "@/components/LocationPermissionGate";
import TransportEntitlementGuard from "@/components/transport/TransportEntitlementGuard";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuth } from "@/contexts/auth-context";
import { useToast } from "@/contexts/toast-context";
import { WebSocketClient } from '@/domains/realtime/ws-client';
import { getClientWsUrl } from '@/domains/realtime';
import { BUS_FIX_MAX_AGE_MS, isFreshBusFix } from "@/lib/maps/location-display-guards";
import { parseTimestampMs } from '@/domains/realtime/location-packet-guard';
import { useBusLocation } from '@/hooks/useBusLocation';
import {
  getBusById,
  getRouteById
} from "@/lib/dataService";
import { getCachedStudentDashboard, setCachedStudentDashboard } from "@/lib/student-cache";
import { formatIdForDisplay, isShiftCompatible } from "@/lib/utils";
import {
  AlertCircle,
  Bus,
  ChevronDown,
  ChevronUp,
  Clock,
  Flag,
  MoreVertical,
  Navigation,
  QrCode,
  X,
  XCircle
} from "lucide-react";
import dynamic from "next/dynamic";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

const LiveTrackingBusMap = dynamic(() => import("@/components/maps/LiveTrackingBusMap"), {
  ssr: false,
  loading: () => <div className="h-full bg-gradient-to-br from-gray-100 to-gray-200 dark:from-gray-800 dark:to-gray-900 rounded-3xl animate-pulse" />
});

// Dynamically import QRCodeCanvas for inline QR display
const QRCodeCanvas = dynamic(
  () => import('qrcode.react').then((mod) => mod.QRCodeCanvas),
  { ssr: false }
);

// Default map center for Guwahati (Panikhaiti / ADTU campus)
const DEFAULT_CENTER: [number, number] = [
  parseFloat(process.env.NEXT_PUBLIC_DEFAULT_MAP_CENTER_LAT || "26.1440"),
  parseFloat(process.env.NEXT_PUBLIC_DEFAULT_MAP_CENTER_LNG || "91.7360")
];

import { useScreenWakeLock } from '@/hooks/useScreenWakeLock';

function TrackBusLive() {
  const { currentUser, userData, loading } = useAuth();
  const router = useRouter();

  const { addToast } = useToast();

  const initialCache = typeof window !== 'undefined' ? getCachedStudentDashboard(currentUser?.uid || userData?.uid) : null;
  const [studentData, setStudentData] = useState<any>(() => initialCache?.data?.student ?? userData ?? null);
  const [busData, setBusData] = useState<any>(() => initialCache?.data?.bus ?? null);
  const [routeData, setRouteData] = useState<any>(() => initialCache?.data?.route ?? null);
  const [busLocation, setBusLocation] = useState<any>(null);
  const [studentLocation, setStudentLocation] = useState<any>(null);
  const [mapCenter, setMapCenter] = useState<[number, number]>(DEFAULT_CENTER);
  const [dataLoading, setDataLoading] = useState(() => !(initialCache?.data?.bus && initialCache?.data?.route));
  const [submittingFlag, setSubmittingFlag] = useState(false);
  const [isWaiting, setIsWaiting] = useState(false);
  const [currentFlagId, setCurrentFlagId] = useState<string | null>(null);
  const [eta, setEta] = useState<string | null>(null);
  const [distanceToBus, setDistanceToBus] = useState<number | null>(null);
  const [tripActive, setTripActive] = useState<boolean | null>(null);
  const fixTime = parseTimestampMs(busLocation?.timestamp);
  const [expiredFixTime, setExpiredFixTime] = useState(0);
  const hasFreshFix = fixTime !== expiredFixTime && isFreshBusFix(fixTime);
  useEffect(() => {
    if (!isFreshBusFix(fixTime)) return;
    const expire = () => setExpiredFixTime(fixTime);
    const timer = setTimeout(expire, Math.max(0, fixTime + BUS_FIX_MAX_AGE_MS - Date.now()));
    const onResume = () => { if (!isFreshBusFix(fixTime)) expire(); };
    document.addEventListener('visibilitychange', onResume);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [fixTime]);
  const [wsClientReady, setWsClientReady] = useState(false);

  const [showManualLocation, setShowManualLocation] = useState(false);
  const [isFullScreenMap, setIsFullScreenMap] = useState(false);
  const [showQrCode, setShowQrCode] = useState(false); // Show student's QR code
  const [showHowItWorks, setShowHowItWorks] = useState(true);

  // Keep screen awake ONLY when actively tracking a live trip, waiting, or in full-screen map mode
  useScreenWakeLock(tripActive || isWaiting || isFullScreenMap);

  // New state for the 10s countdown
  const [pendingRaise, setPendingRaise] = useState(false);
  const [countdown, setCountdown] = useState(5);

  const handleRaiseWaitingFlagRef = useRef<(() => Promise<void>) | null>(null);
  const isSubmittingFlagRef = useRef(false);

  // Exit full screen mode automatically when trip ends
  useEffect(() => {
    if (!tripActive && isFullScreenMap) {
      setIsFullScreenMap(false);
    }
  }, [tripActive, isFullScreenMap]);

  // Handle countdown timer - using ref to avoid dependency on handleRaiseWaitingFlag
  useEffect(() => {
    let interval: NodeJS.Timeout | undefined;

    if (pendingRaise && countdown > 0) {
      interval = setInterval(() => {
        setCountdown((prev) => prev - 1);
      }, 1000);
    } else if (pendingRaise && countdown === 0) {
      // Countdown finished, trigger the actual raise using ref
      if (handleRaiseWaitingFlagRef.current) {
        handleRaiseWaitingFlagRef.current();
      }
      setPendingRaise(false);
    }

    return () => {
      if (interval) clearInterval(interval);
    };
  }, [pendingRaise, countdown]);

  const locationWatchIdRef = useRef<number | null>(null);
  const hasShownLocationErrorRef = useRef(false);
  const intervalRef = useRef<NodeJS.Timeout | null>(null);
  const hasShownArrivalToastRef = useRef(false); // Track if 100m arrival toast shown
  const wsClientRef = useRef<WebSocketClient | null>(null);
  const lastWsTelemetryMsRef = useRef<number>(0);
  // wsClient is a STATE mirror of wsClientRef so effects that depend on the
  // client re-run when it becomes available. Refs are not reactive — passing
  // wsClientRef.current to useBusLocation always gives null on first render.
  const [wsClient, setWsClient] = useState<WebSocketClient | null>(null);




  // Get student's current location with low-accuracy fallback
  useEffect(() => {
    if (!navigator.geolocation) {
      console.warn("Geolocation not supported");
      return;
    }

    console.log("Starting location tracking for student...");

    const handleLocationSuccess = (position: GeolocationPosition) => {
      const locationData = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        accuracy: position.coords.accuracy,
      };
      setStudentLocation(locationData);
    };

    const handleLocationError = (err: GeolocationPositionError) => {
      console.warn("High-accuracy location failed, falling back to low-accuracy:", err.message);
      navigator.geolocation.getCurrentPosition(
        handleLocationSuccess,
        (fallbackErr) => {
          console.warn("Low-accuracy location failed:", fallbackErr.message);
        },
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }
      );
    };

    // Get initial position with 5s timeout fallback
    navigator.geolocation.getCurrentPosition(
      handleLocationSuccess,
      handleLocationError,
      { enableHighAccuracy: true, timeout: 5000, maximumAge: 10000 }
    );

    const startWatch = () => {
      if (locationWatchIdRef.current !== null || !navigator.geolocation) return;
      locationWatchIdRef.current = navigator.geolocation.watchPosition(
        handleLocationSuccess,
        (error) => {
          console.debug("Location watch error:", error.message);
        },
        {
          enableHighAccuracy: true,
          timeout: 10000,
          maximumAge: 10000,
        }
      );
    };

    const stopWatch = () => {
      if (locationWatchIdRef.current !== null) {
        navigator.geolocation.clearWatch(locationWatchIdRef.current);
        locationWatchIdRef.current = null;
      }
    };

    // Watch position continuously while tab/screen is visible
    startWatch();

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined') {
        if (document.visibilityState === 'visible') {
          startWatch();
        } else {
          stopWatch();
        }
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      stopWatch();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, []); // Run once on mount

  // Use the assigned stop when device GPS is unavailable.
  useEffect(() => {
    if (studentLocation) return;

    if (studentData?.stop_lat && studentData?.stop_lng) {
      setStudentLocation({
        lat: Number(studentData.stop_lat),
        lng: Number(studentData.stop_lng),
        accuracy: 100,
      });
      return;
    }

    const stopName = (studentData?.stop_name || studentData?.assignedStop || studentData?.stopName || studentData?.pickupPoint || studentData?.pickup_stop || '').toLowerCase();

    if (routeData?.stops && Array.isArray(routeData.stops) && stopName) {
      const matchedStop = routeData.stops.find((s: any) =>
        (s.name && s.name.toLowerCase().includes(stopName)) ||
        (s.stop_name && s.stop_name.toLowerCase().includes(stopName)) ||
        (s.id && s.id.toLowerCase().includes(stopName))
      );
      if (matchedStop && (matchedStop.lat || matchedStop.stop_lat) && (matchedStop.lng || matchedStop.stop_lng)) {
        setStudentLocation({
          lat: Number(matchedStop.lat || matchedStop.stop_lat),
          lng: Number(matchedStop.lng || matchedStop.stop_lng),
          accuracy: 100,
        });
        return;
      }
    }

  }, [studentLocation, studentData, routeData]);



  // Fetch student data
  useEffect(() => {
    const fetchData = async () => {
      // Wait for auth to finish loading before checking
      if (loading) {
        console.log("⏳ Auth still loading, waiting...");
        return; // Still loading, don't redirect yet
      }

      // Now check if user is authenticated and is a student
      if (!currentUser?.uid || userData?.role !== "student") {
        console.log("🚫 Not authenticated or not a student, redirecting to login");
        router.push("/login");
        return;
      }

      try {
        // Hydrate immediately from shared student cache if present for this UID
        const cached = getCachedStudentDashboard(currentUser.uid);
        if (cached?.data) {
          if (cached.data.student) setStudentData(cached.data.student);
          if (cached.data.bus) setBusData(cached.data.bus);
          if (cached.data.route) setRouteData(cached.data.route);
          if (cached.data.bus && cached.data.route) {
            setDataLoading(false);
          }
        }

        // Optimization: Use userData from context + dashboard-data fallback
        const student = cached?.data?.student || userData;
        setStudentData(student);

        const targetBusId = student?.busId || student?.bus_id;
        const targetRouteId = student?.routeId || student?.route_id;

        const queries = [];

        let fetchedBus: any = cached?.data?.bus || null;
        let fetchedRoute: any = cached?.data?.route || null;

        if (targetBusId && !cached?.isFresh) {
          const busPromise = getBusById(targetBusId).then(bus => {
            if (bus) {
              fetchedBus = bus;
              setBusData(bus);
            }
            return bus;
          });
          queries.push(busPromise);
        }

        if (targetRouteId && !cached?.isFresh) {
          const routePromise = getRouteById(targetRouteId).then(route => {
            if (route) {
              fetchedRoute = route;
              setRouteData(route);
            }
            return route;
          });
          queries.push(routePromise);
        }

        // Check for existing waiting flag
        const idToken = await currentUser.getIdToken();
        const waitingFlagPromise = fetch(`/api/student/waiting-flag?studentUid=${currentUser.uid}`, {
          headers: {
            'Authorization': `Bearer ${idToken}`
          }
        })
          .then(res => res.json())
          .then((result) => {
            const existingFlags = result.data;
            if (existingFlags) {
              setIsWaiting(true);
              setCurrentFlagId(existingFlags.id);
              if (existingFlags && existingFlags.stop_lat && existingFlags.stop_lng) {
                setStudentLocation({ lat: existingFlags.stop_lat, lng: existingFlags.stop_lng, accuracy: 50 });
              }
              console.log("✅ Existing waiting flag found:", existingFlags);
            }
          })
          .catch(err => {
            console.error("Error fetching wait flag via api:", err);
          });
        queries.push(waitingFlagPromise);

        // Fetch all independently
        await Promise.all(queries);

        // Fallback: If bus or route is still missing, fetch comprehensive dashboard data from Supabase API
        if (!fetchedBus || !fetchedRoute) {
          try {
            const dashRes = await fetch('/api/student/dashboard-data', {
              headers: { 'Authorization': `Bearer ${idToken}` }
            });
            if (dashRes.ok) {
              const dash = await dashRes.json();
              if (dash.student) setStudentData(dash.student);
              if (dash.bus) {
                fetchedBus = dash.bus;
                setBusData(dash.bus);
              }
              if (dash.route) {
                fetchedRoute = dash.route;
                setRouteData(dash.route);
              }
              setCachedStudentDashboard(currentUser.uid, dash);
            }
          } catch (dashErr) {
            console.error("Dashboard data fallback error:", dashErr);
          }
        } else if (!cached?.isFresh) {
          setCachedStudentDashboard(currentUser.uid, {
            ...(cached?.data || {}),
            student,
            bus: fetchedBus,
            route: fetchedRoute,
          });
        }

        setDataLoading(false);
      } catch (error) {
        console.error("Error fetching data:", error);
        addToast("Failed to load tracking data", "error");
        setDataLoading(false);
      }
    };

    fetchData();

    // Re-fetch data on window focus to handle bus reassignments
    const handleFocus = () => {
      if (document.visibilityState === 'visible') {
        fetchData();
      }
    };

    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [loading, currentUser, userData, router, addToast]);

  const targetBusId = busData?.id || busData?.busId || busData?.bus_id || studentData?.bus_id || studentData?.busId || '';

  // Create shared WebSocket client (single connection owner for all subscriptions)
  useEffect(() => {
    if (!currentUser) return;
    let cancelled = false;
    (async () => {
      try {
        const token = await currentUser.getIdToken();
        if (cancelled) return;
        const url = getClientWsUrl();
        const client = new WebSocketClient({ url, token });
        if (targetBusId) {
          client.setPresence({ busId: targetBusId });
        }
        wsClientRef.current = client;
        // Connect FIRST so the WS handshake starts, then expose the client
        // to React state so dependent effects (useBusLocation, subscription
        // effects) receive a real connected client instead of null.
        client.connect();
        if (!cancelled) {
          setWsClient(client);
          setWsClientReady(true);
        }
      } catch (err) {
        console.warn('[TrackBus] Failed to create WS client:', err);
      }
    })();
    return () => {
      cancelled = true;
      if (wsClientRef.current) {
        wsClientRef.current.disconnect();
        wsClientRef.current = null;
      }
      setWsClient(null);
      setWsClientReady(false);
    };
  }, [currentUser]);

  const [wsConnected, setWsConnected] = useState(false);
  const wsConnectedRef = useRef(wsConnected);
  useEffect(() => {
    wsConnectedRef.current = wsConnected;
  }, [wsConnected]);

  const activeTripIdRef = useRef<string | null>(null);
  const tripRevision = useRef(0);
  useEffect(() => {
    setBusLocation(null);
    setTripActive(null);
    lastWsTelemetryMsRef.current = 0;
  }, [targetBusId, currentUser?.uid]);
  const tripActiveRef = useRef(tripActive);
  useEffect(() => {
    tripActiveRef.current = tripActive;
  }, [tripActive]);

  // Keep presence in sync on shared wsClient whenever targetBusId becomes available
  useEffect(() => {
    if (!wsClient || !targetBusId) return;
    wsClient.setPresence({ busId: targetBusId });
  }, [wsClient, targetBusId]);

  // Track live WebSocket connection health and reconcile state on reconnect
  useEffect(() => {
    if (!wsClient) {
      setWsConnected(false);
      return;
    }
    setWsConnected(wsClient.isConnected());

    return wsClient.onStatus((status) => setWsConnected(status === 'connected'));
  }, [wsClient, targetBusId, currentUser]);


  // Subscribe to per-student events (ack broadcasts, trip-end teardown)
  useEffect(() => {
    if (!currentUser?.uid) return;
    const client = wsClientRef.current;
    if (!client) return;

    const unsub = client.subscribe(`student_${currentUser.uid}`, (payload: any) => {
      const evt = payload.event;

      if (evt === 'wait_response') {
        const msg = payload.response === 'accepted' ? 'Driver will wait for you!' : 'Driver could not wait. Please proceed to the stop.';
        addToast(msg, payload.response === 'accepted' ? 'success' : 'info');
        return;
      }

      if (evt === 'flag_acknowledged') {
        // Driver acknowledged the flag — toast only, do NOT clear isWaiting yet
        addToast("👋 Driver has acknowledged your waiting flag!", "success");
        return;
      }

      if (evt === 'waiting_flag_removed' || payload.status === 'cancelled' || payload.status === 'boarded') {
        setIsWaiting(false);
        setCurrentFlagId(null);
        addToast("🎉 You've been picked up! Have a safe journey.", "success");
        return;
      }
    });

    return () => { unsub(); };
  }, [currentUser?.uid, wsClientReady, addToast]);

  // Live packets and periodic authenticated snapshots share the same display timestamp guard.
  const {
    currentLocation: hookBusLocation,
    loading: busLocationLoading
  } = useBusLocation(targetBusId, undefined, wsClient);


  // Update local busLocation state whenever hook location changes (monotonic guard)
  useEffect(() => {
    if (!hookBusLocation) return;
    lastWsTelemetryMsRef.current = Date.now();
    setBusLocation((prev: any) => {
      if (!prev) return hookBusLocation;
      const prevTs = parseTimestampMs(prev.timestamp);
      const hookTs = parseTimestampMs(hookBusLocation.timestamp);
      if (hookTs >= prevTs) return hookBusLocation;
      return prev;
    });
  }, [hookBusLocation]);

  // Subscribe to trip status events via WebSocket
  useEffect(() => {
    if (!targetBusId || !wsClient) return;

    wsClient.setPresence({ busId: targetBusId });
    const unsub = wsClient.subscribe(`trip-status-${targetBusId}`, (payload: any) => {
      console.log("🚦 Trip status broadcast:", payload);
      lastWsTelemetryMsRef.current = Date.now();
      const data = payload.payload || payload;
      const eventType = data.event || payload.event;
      if (eventType === "trip_started" || data.status === "active") {
        const studentShift = studentData?.shift || studentData?.student_shift;
        if (!studentShift || (data.shift && !isShiftCompatible(studentShift, data.shift))) {
          tripRevision.current++;
          setTripActive(false);
          setBusLocation(null);
          console.log(`ℹ️ Ignoring trip_started broadcast for bus ${targetBusId} due to shift mismatch (student: ${studentShift}, trip: ${data.shift})`);
          return;
        }
        tripRevision.current++;
        setBusLocation(null);
        activeTripIdRef.current = data.tripId || data.trip_id || null;
        setTripActive(true);
        addToast(`🚌 Trip started for ${formatIdForDisplay(data.routeId || data.busId || targetBusId)}!`, "success");
      } else if (eventType === "trip_ended" || data.status === "ended") {
        const ended = data.tripId || data.trip_id;
        if (ended && activeTripIdRef.current && activeTripIdRef.current !== ended) return;
        activeTripIdRef.current = null;
        tripRevision.current++;
        setTripActive(false);
        setBusLocation(null);
        setIsFullScreenMap(false);
        setIsWaiting(false);
        setCurrentFlagId(null);
        setPendingRaise(false);
        setCountdown(5);
        isSubmittingFlagRef.current = false;
        setSubmittingFlag(false);
        if (typeof window !== 'undefined') {
          (window as any).__itmsLastBusLocation = null;
          (window as any).__itmsMarkerPosition = null;
        }
        addToast(`🏁 Trip for ${formatIdForDisplay(data.busNumber || data.busId || targetBusId)} has ended`, "success");
      }
    });

    return () => {
      unsub();
    };
  }, [targetBusId, wsClient, studentData, addToast]);

  // Optimization 2: Smart WebSocket-Aware Polling Suppression
  // - WebSocket healthy & receiving 2s frames: background safety poll slows to 120s (2 minutes),
  //   cutting steady-state HTTP polling load by 80%+.
  // - WebSocket disconnected/reconnecting: 10s recovery poll.
  // - WebSocket connected but silent (>20s): 25s check.
  // - Instant out-of-band sync on mount, tab wake (visibilitychange), and WS reconnect.
  useEffect(() => {
    if (!targetBusId || !currentUser) return;

    let isMounted = true;
    let timerId: NodeJS.Timeout | null = null;
    let inFlight = false;
    let lastCheckTime = 0;

    const checkActiveTrip = async (force = false) => {
      if (!isMounted || inFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        if (isMounted) {
          timerId = setTimeout(checkActiveTrip, 5000);
        }
        return;
      }

      const now = Date.now();
      const hasRecentTelemetry = wsConnectedRef.current && (now - lastWsTelemetryMsRef.current < 20000);

      // If WebSocket is actively receiving live 2s telemetry and trip is known active,
      // skip redundant HTTP poll to trip-status and schedule next check in 120s.
      if (!force && hasRecentTelemetry && tripActiveRef.current) {
        if (isMounted) {
          timerId = setTimeout(checkActiveTrip, 120000);
        }
        return;
      }

      // Throttle rapid consecutive calls
      if (now - lastCheckTime < 2500) {
        if (isMounted) {
          timerId = setTimeout(checkActiveTrip, 3000);
        }
        return;
      }

      const requestRevision = tripRevision.current;
      inFlight = true;
      lastCheckTime = now;

      try {
        const token = await currentUser?.getIdToken();
        const response = await fetch(`/api/student/trip-status?busId=${encodeURIComponent(targetBusId)}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          signal: AbortSignal.timeout(10_000),
        });

        if (!isMounted || requestRevision !== tripRevision.current) return;
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) {
            setBusLocation(null);
            setTripActive(null);
          }
          return;
        }

        const result = await response.json();
        if (!isMounted || tripRevision.current !== requestRevision || typeof result.tripActive !== 'boolean') return;
        if (force) {
          setIsWaiting(Boolean(result.activeWaitingFlag));
          setCurrentFlagId(result.activeWaitingFlag?.id ?? null);
        }

        if (result.tripActive) {
          activeTripIdRef.current = result.tripData?.tripId || null;
          setTripActive(true);
          if (!result.tripData?.current_location) {
            setBusLocation((prev: any) => prev?.tripId === result.tripData?.tripId ? prev : null);
          } else {
            const loc = result.tripData.current_location;
            if (loc && loc.lat && loc.lng && parseTimestampMs(loc.timestamp) > 0) {
              const newLoc = {
                busId: loc.busId || targetBusId,
                driverUid: loc.driverUid || result.tripData.driverUid || '',
                lat: Number(loc.lat),
                lng: Number(loc.lng),
                speed: loc.speed !== undefined ? Number(loc.speed) : 0,
                heading: loc.heading !== undefined ? Number(loc.heading) : 0,
                accuracy: loc.accuracy,
                timestamp: loc.timestamp,
                tripId: result.tripData.tripId,
              };

              setBusLocation((prev: any) => {
                if (!prev || (prev.tripId && prev.tripId !== newLoc.tripId)) return newLoc;
                const prevTs = parseTimestampMs(prev.timestamp);
                const newTs = parseTimestampMs(newLoc.timestamp);
                if (newTs > prevTs) return newLoc;
                return prev;
              });

              if (typeof window !== 'undefined') {
                const prev = (window as any).__itmsLastBusLocation;
                const prevTs = prev ? parseTimestampMs(prev.timestamp) : 0;
                const newTs = parseTimestampMs(newLoc.timestamp);
                if (newTs > prevTs) {
                  (window as any).__itmsLastBusLocation = { ...newLoc, appliedAtMs: Date.now() };
                }
              }
            }
          }
        } else {
          setTripActive(false);
          setBusLocation(null);
          if (typeof window !== 'undefined') {
            (window as any).__itmsLastBusLocation = null;
            (window as any).__itmsMarkerPosition = null;
          }
        }
      } catch (error) {
        if (isMounted && typeof document !== 'undefined' && document.visibilityState === 'visible') {
          console.warn("⚠️ Non-fatal issue checking active trip:", (error as Error)?.message || error);
        }
      } finally {
        inFlight = false;
        if (isMounted) {
          const nextDelay = wsConnectedRef.current ? (hasRecentTelemetry ? 120000 : 25000) : 10000;
          timerId = setTimeout(checkActiveTrip, nextDelay);
        }
      }
    };

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && isMounted) {
        if (timerId) clearTimeout(timerId);
        checkActiveTrip(true);
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    window.addEventListener('online', handleVisibilityChange);
    checkActiveTrip(true);

    return () => {
      isMounted = false;
      window.removeEventListener('online', handleVisibilityChange);
      if (timerId) clearTimeout(timerId);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [targetBusId, currentUser, wsConnected]);

  // Calculate distance and ETA between bus and student
  useEffect(() => {
    if (!tripActive || !hasFreshFix || !busLocation) {
      setDistanceToBus(null);
      setEta(null);
      return;
    }

    // Haversine formula to calculate distance between two lat/lng points
    const calculateDistance = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
      const R = 6371; // Earth's radius in km
      const dLat = (lat2 - lat1) * Math.PI / 180;
      const dLon = (lon2 - lon1) * Math.PI / 180;
      const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
      const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      return R * c; // Distance in km
    };

    const busLat = busLocation.lat;
    const busLng = busLocation.lng;

    // Rule CRIT-09: Calculate ETA to the student's assigned bus stop, NOT their phone GPS coordinates.
    // If a student is at home eating breakfast, phone GPS yields misleading "bedroom ETA" while the
    // bus may already be approaching their physical stop.
    const assignedStopName = studentData?.stop_name || studentData?.stopName;
    const assignedStop = routeData?.stops?.find((s: any) =>
      (s.stop_name || s.name)?.trim().toLowerCase() === assignedStopName?.trim().toLowerCase()
    );
    const targetLat = assignedStop?.lat ?? studentData?.stop_lat ?? studentLocation?.lat;
    const targetLng = assignedStop?.lng ?? studentData?.stop_lng ?? studentLocation?.lng;

    if (busLat && busLng && targetLat && targetLng) {
      const distance = calculateDistance(busLat, busLng, targetLat, targetLng);
      setDistanceToBus(distance);

      // Calculate ETA assuming average speed of 25 km/h in city traffic
      const avgSpeedKmh = busLocation.speed && busLocation.speed > 5 ? busLocation.speed : 25;
      const timeHours = distance / avgSpeedKmh;
      const timeMinutes = Math.round(timeHours * 60);

      if (timeMinutes < 1) {
        setEta("< 1 min");
      } else if (timeMinutes === 1) {
        setEta("1 min");
      } else if (timeMinutes < 60) {
        setEta(`${timeMinutes} mins`);
      } else {
        const hours = Math.floor(timeMinutes / 60);
        const mins = timeMinutes % 60;
        setEta(`${hours}h ${mins}m`);
      }

      // Show toast when bus is within 100m (0.1 km) of the designated stop
      if (distance <= 0.1 && !hasShownArrivalToastRef.current && tripActive) {
        hasShownArrivalToastRef.current = true;
        addToast("🚌 Your bus is about to arrive at your stop! Be ready.", "success");
      }

      // Reset the toast flag when bus is more than 500m away (so it can show again on next approach)
      if (distance > 0.5) {
        hasShownArrivalToastRef.current = false;
      }
    }
  }, [busLocation, studentLocation, studentData, routeData, tripActive, hasFreshFix, addToast]);

  // Subscribe to waiting flag changes via WebSocket (bus-level channel)
  useEffect(() => {
    if (!currentUser?.uid || !targetBusId) return;
    const client = wsClientRef.current;
    if (!client) return;

    const unsub = client.subscribe(`waiting_flags_${targetBusId}`, (payload: any) => {
      const flagStudentUid = payload.student_uid || payload.studentUid;
      if (flagStudentUid !== currentUser.uid) return;
      console.log("📡 Waiting flag change received:", payload);

      const evt = payload.event;

      if (
        evt === 'waiting_flag_removed' ||
        payload.status === 'boarded' ||
        payload.status === 'cancelled' ||
        payload.status === 'picked_up'
      ) {
        setIsWaiting(false);
        setCurrentFlagId(null);
        const reason = payload.reason;
        if (reason === 'trip_ended') {
          addToast("🚌 Trip has ended. Your waiting flag was cleared.", "info");
        } else if (evt === 'waiting_flag_removed' || payload.status === 'boarded' || payload.status === 'picked_up') {
          addToast("🎉 You've been picked up! Have a safe journey.", "success");
        } else {
          addToast("Your waiting flag has been cleared.", "info");
        }
      } else if (payload.status === "acknowledged" || evt === 'waiting_flag_acknowledged') {
        addToast("👋 Driver has acknowledged your waiting flag!", "success");
      }
    });

    return () => { unsub(); };
  }, [currentUser?.uid, targetBusId, wsClientReady, addToast]);



  // Raise waiting flag
  const handleRaiseWaitingFlag = async () => {
    if (isSubmittingFlagRef.current) return;

    if (!currentUser || !busData) {
      addToast("Unable to raise flag - missing data", "error");
      return;
    }

    // Check if there's an active trip
    if (!tripActive) {
      addToast("Cannot raise waiting flag - no active trip. Please wait for the driver to start the trip.", "error");
      return;
    }

    isSubmittingFlagRef.current = true;
    setSubmittingFlag(true);

    try {
      // Get current position with multiple fallback attempts
      let position = null;
      if (navigator.geolocation) {
        try {
          console.log("🌍 Attempting to get current position...");

          // Try with network-based location first (faster and more reliable)
          position = await new Promise<GeolocationPosition>((resolve, reject) => {
            navigator.geolocation.getCurrentPosition(
              (pos) => {
                console.log("✅ Location obtained:", {
                  lat: pos.coords.latitude,
                  lng: pos.coords.longitude,
                  accuracy: pos.coords.accuracy
                });
                resolve(pos);
              },
              reject,
              {
                enableHighAccuracy: false, // Network/WiFi location (faster, less battery)
                timeout: 15000, // 15 second timeout
                // Cap cached fixes at 30s. The server rejects coordinates whose
                // timestamp is > 60s from server time (FIX 40). A 5-minute cache
                // produced stale fixes that failed that gate ("clock drifted").
                // 30s keeps geolocation fast yet guarantees the fix passes with headroom.
                maximumAge: 30000
              }
            );
          });
        } catch (geoError: any) {
          console.error("Geolocation error details:", {
            code: geoError?.code,
            message: geoError?.message || "No message",
            name: geoError?.name,
          });

          // Handle specific geolocation errors with helpful messages
          if (geoError.code === 1) { // PERMISSION_DENIED
            addToast("📍 Location permission denied. Please enable location in your browser settings.", "error");
            setShowManualLocation(true);
            setSubmittingFlag(false);
            return;
          } else if (geoError.code === 2) { // POSITION_UNAVAILABLE
            addToast("📍 Location unavailable. Please ensure location services are enabled on your device.", "warning");
            setShowManualLocation(true);
            setSubmittingFlag(false);
            return;
          } else if (geoError.code === 3) { // TIMEOUT
            addToast("📍 Location request timed out. Please try again.", "warning");
            setSubmittingFlag(false);
            return;
          } else {
            addToast("📍 Unable to get your location. Please check your device settings.", "error");
            setShowManualLocation(true);
            setSubmittingFlag(false);
            return;
          }
        }
      } else {
        addToast("Geolocation is not supported by your browser.", "error");
        setSubmittingFlag(false);
        return;
      }

      const currentLocation = position ? {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        accuracy: position.coords.accuracy,
      } : null;

      if (currentLocation) {
        setStudentLocation(currentLocation);
        setMapCenter([position.coords.latitude, position.coords.longitude]);
      }

      // Ensure we have location before proceeding
      if (!currentLocation || !currentLocation.lat || !currentLocation.lng) {
        addToast("Unable to get your location. Please ensure location services are enabled.", "error");
        setSubmittingFlag(false);
        return;
      }

      // Get Firebase ID token
      const idToken = await currentUser.getIdToken();

      // Prepare flag data with location
      const flagData: any = {
        idToken,
        busId: busData.busId,
        routeId: routeData?.routeId || studentData?.routeId,
        lat: currentLocation.lat,
        lng: currentLocation.lng,
        // stopLat/stopLng: explicit coordinate fields for the student marker on the driver map.
        // The server also accepts lat/lng as fallback, but we send both for clarity.
        stopLat: currentLocation.lat,
        stopLng: currentLocation.lng,
        accuracy: position?.coords.accuracy || 50,
        // FIX: send the GPS fix time. Without it, the server's freshness gate (FIX 40)
        // treats coords-without-timestamp as stale and rejects with "clock drifted > 60s".
        // position.timestamp is the real fix time and is guaranteed <= 30s old thanks to
        // the maximumAge cap above, so it always clears the 60s check.
        timestamp: position.timestamp,
      };



      // Call API to raise waiting flag.
      // Abort after 25s so a slow serverless cold start can never leave the
      // button stuck on "Processing..." indefinitely.
      const raiseController = new AbortController();
      const raiseTimeout = setTimeout(() => raiseController.abort(), 25000);
      let response: Response;
      try {
        response = await fetch('/api/student/waiting-flag', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${idToken}`
          },
          body: JSON.stringify(flagData),
          signal: raiseController.signal
        });
      } finally {
        clearTimeout(raiseTimeout);
      }

      let result;
      try {
        const text = await response.text();
        result = text ? JSON.parse(text) : {};
      } catch (e) {
        console.warn("Failed to parse response as JSON", e);
        result = {};
      }

      if (response.ok && result.success) {
        setIsWaiting(true);
        setCurrentFlagId(result.flagId);
        addToast("✅ Waiting flag raised! Driver has been notified.", "success");
      } else if (response.status === 409 && result.existingFlagId) {
        // Handle existing flag (conflict) gracefully - restore state
        console.log("⚠️ Flag already exists, restoring state:", result);
        setIsWaiting(true);
        setCurrentFlagId(result.existingFlagId);
        addToast("You already have an active waiting flag for this bus.", "info");
      } else {
        console.error("❌ Error raising waiting flag:", result);
        addToast(result.error || result.message || `Failed to raise waiting flag (${response.status})`, "error");
      }
    } catch (error: any) {
      if (error?.name === 'AbortError') {
        addToast("⏱️ The request timed out. Please check your connection and try again.", "error");
        return;
      }
      console.error("❌ Error raising waiting flag:", error);
      console.error("❌ Error details:", {
        message: error.message,
        code: error.code,
        details: error.details,
        hint: error.hint,
        statusCode: error.statusCode
      });

      if (error.code === 1) {
        addToast("Location permission denied. Please enable location access.", "error");
      } else if (error.code === 2) {
        addToast("Location unavailable. Please check your GPS settings.", "error");
      } else if (error.code === 3) {
        addToast("Location request timed out. Please try again.", "error");
      } else if (error.message) {
        addToast("Failed to raise waiting flag: " + error.message, "error");
      } else {
        addToast("Failed to raise waiting flag. Please try again.", "error");
      }
    } finally {
      isSubmittingFlagRef.current = false;
      setSubmittingFlag(false);
    }
  };

  // Keep ref in sync with the latest handleRaiseWaitingFlag
  useEffect(() => {
    handleRaiseWaitingFlagRef.current = handleRaiseWaitingFlag;
  }, [currentUser, busData, routeData, studentData, tripActive, addToast]);

  // Remove waiting flag via API
  const handleRemoveWaitingFlag = async () => {
    if (!currentFlagId || !currentUser) return;

    try {
      setSubmittingFlag(true);
      const token = await currentUser.getIdToken();
      const response = await fetch('/api/student/waiting-flag', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: token, flagId: currentFlagId, busId: busData?.busId }),
      });

      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || `Failed to cancel waiting flag (${response.status})`);
      }

      setIsWaiting(false);
      setCurrentFlagId(null);
      setEta(null);
      setDistanceToBus(null);
      sessionStorage.removeItem(`notified_arrival_${currentFlagId}`);
      addToast("Waiting flag removed", "success");

    } catch (error: any) {
      console.error("Error removing waiting flag:", error);
      addToast("Failed to remove waiting flag", "error");
    } finally {
      setSubmittingFlag(false);
    }
  };

  // Toggle waiting flag
  const handleToggleWaitingFlag = () => {
    if (isWaiting) {
      // If actually waiting, button is disabled per requirement, so this shouldn't be reached usually.
      return;
    } else if (pendingRaise) {
      // If pending (in 10s window), cancel the countdown
      setPendingRaise(false);
      setCountdown(5);
      addToast("Waiting flag request cancelled", "info");
    } else {
      // Start the countdown
      setPendingRaise(true);
      setCountdown(5);
    }
  };


  const isInitialLoading = loading || (dataLoading && (!busData || !routeData));

  if (isInitialLoading) {
    return (
      <div className="flex-1 w-full max-w-full min-w-0 flex flex-col bg-[#FFF6F3] dark:bg-[#0a0f1f] text-slate-800 dark:text-white transition-colors duration-200">
        <div className="container mx-auto px-3.5 sm:px-6 pb-16 sm:pb-24 pt-16 sm:pt-20 space-y-5">
          {/* Skeleton 1: Header Tracker Card */}
          <div className="relative overflow-hidden rounded-3xl md:rounded-[2rem] p-[1px] bg-gradient-to-r from-rose-200 via-amber-200 to-rose-300 dark:from-blue-500/30 dark:via-purple-500/30 dark:to-pink-500/30 shadow-xl">
            <div className="relative bg-white dark:bg-[#0c101d] rounded-3xl md:rounded-[2rem] p-4 md:p-5 space-y-4 border border-rose-100/60 dark:border-white/10">
              <div className="flex items-center gap-4">
                <div className="w-11 h-11 md:w-12 md:h-12 rounded-2xl bg-rose-500/10 dark:bg-white/10 animate-pulse shrink-0" />
                <div className="space-y-1.5 flex-1 min-w-0">
                  <div className="h-6 w-44 bg-slate-200 dark:bg-white/15 rounded-lg animate-pulse" />
                  <div className="h-3 w-56 bg-slate-100 dark:bg-white/5 rounded-md animate-pulse" />
                </div>
              </div>

              {/* 2-Column Grid Mirroring Live Status & Bus Details */}
              <div className="grid grid-cols-2 gap-x-4 md:gap-x-12 gap-y-3">
                <div className="flex flex-col gap-3">
                  <div className="h-10 md:h-12 rounded-xl md:rounded-2xl bg-slate-200/70 dark:bg-white/10 animate-pulse" />
                  <div className="h-10 md:h-12 rounded-xl md:rounded-2xl bg-slate-200/70 dark:bg-white/10 animate-pulse" />
                </div>
                <div className="flex flex-col gap-3">
                  <div className="h-10 md:h-12 rounded-xl md:rounded-2xl bg-slate-100 dark:bg-white/5 border border-slate-200/50 dark:border-white/5 animate-pulse" />
                  <div className="h-10 md:h-12 rounded-xl md:rounded-2xl bg-slate-100 dark:bg-white/5 border border-slate-200/50 dark:border-white/5 animate-pulse" />
                </div>
              </div>
            </div>
          </div>

          {/* Skeleton 2: Live Map Viewport */}
          <div className="relative rounded-3xl md:rounded-[2rem] overflow-hidden border border-rose-100/70 dark:border-white/10 bg-white/80 dark:bg-[#0c101d] h-[440px] md:h-[540px] shadow-2xl flex flex-col items-center justify-center p-6">
            <div className="absolute inset-0 bg-gradient-to-b from-rose-500/5 dark:from-blue-600/5 via-transparent to-amber-500/5 dark:to-cyan-500/5" />
            <div className="relative flex flex-col items-center gap-3">
              <div className="w-16 h-16 rounded-full bg-rose-500/10 dark:bg-blue-500/10 border border-rose-200 dark:border-blue-500/20 flex items-center justify-center animate-pulse">
                <Navigation className="h-7 w-7 text-rose-500 dark:text-blue-400" />
              </div>
              <span className="text-xs font-bold text-slate-500 dark:text-slate-300 uppercase tracking-widest animate-pulse">
                Loading Live Transit Map...
              </span>
            </div>
          </div>

          {/* Skeleton 3: Waiting For Bus Card */}
          <div className="relative rounded-2xl md:rounded-3xl border border-rose-100/70 dark:border-white/10 bg-white/90 dark:bg-[#0c101d]/90 p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between pb-3 border-b border-rose-100/50 dark:border-white/5">
              <div className="space-y-1">
                <div className="h-5 w-36 bg-slate-200 dark:bg-white/10 rounded-md animate-pulse" />
                <div className="h-3 w-48 bg-slate-100 dark:bg-white/5 rounded-md animate-pulse" />
              </div>
              <div className="h-7 w-20 rounded-full bg-slate-200 dark:bg-white/10 animate-pulse" />
            </div>
            <div className="h-24 rounded-xl bg-slate-50 dark:bg-white/[0.02] border border-slate-100 dark:border-white/5 animate-pulse" />
            <div className="h-12 w-full rounded-xl bg-slate-200 dark:bg-white/10 animate-pulse" />
          </div>
        </div>
      </div>
    );
  }

  if (!busData || !routeData) {
    return (
      <div className="container mx-auto p-6">
        <Card>
          <CardHeader>
            <CardTitle>No Bus Assigned</CardTitle>
          </CardHeader>
          <CardContent>
            <p>You haven't been assigned to a bus yet. Please contact your admin.</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <ErrorBoundary>
      <div className="flex-1 w-full max-w-full min-w-0 flex flex-col bg-[#FFF6F3] dark:bg-[#0a0f1f] text-slate-800 dark:text-white transition-colors duration-200">
        <div className="container mx-auto px-3.5 sm:px-6 pb-16 sm:pb-24 pt-16 sm:pt-20 space-y-5">
          {/* Optimized Header */}
          <div className="group relative overflow-hidden rounded-3xl md:rounded-[2rem] p-[1px] bg-gradient-to-r from-rose-400 via-amber-300 to-rose-500 dark:from-blue-500 dark:via-purple-500 dark:to-pink-500 shadow-xl">
            <div className="absolute inset-0 bg-gradient-to-r from-rose-400 via-amber-300 to-rose-500 dark:from-blue-500 dark:via-purple-500 dark:to-pink-500 opacity-60 group-hover:opacity-100 transition-opacity duration-300" />

            {/* Card container */}
            <div className="relative bg-white dark:bg-gray-900 rounded-3xl md:rounded-[2rem] p-4 md:p-5 border border-rose-100/60 dark:border-white/10 overflow-hidden">
              {/* Subtle Campus Theme Background for Light Mode */}
              <div className="absolute right-0 top-0 w-72 sm:w-96 md:w-[480px] h-full pointer-events-none opacity-30 dark:hidden overflow-hidden [mask-image:linear-gradient(to_left,rgba(0,0,0,1)_0%,rgba(0,0,0,0.6)_45%,transparent_100%)]">
                <Image
                  src="/bg/theme-bg.png"
                  alt="Campus Theme"
                  fill
                  sizes="(max-width: 640px) 288px, (max-width: 768px) 384px, 480px"
                  className="object-cover object-right"
                  loading="lazy"
                />
              </div>
              <div className="relative z-10 flex flex-col md:flex-row items-center justify-between gap-5">
                <div className="space-y-3 w-full">
                  {/* Title Section */}
                  <div className="flex items-center gap-3 md:gap-4">
                    <div className="relative p-2.5 md:p-3 rounded-2xl bg-gradient-to-br from-rose-500 to-red-600 dark:from-blue-500 dark:to-pink-500 shadow-lg shadow-rose-500/20 shrink-0">
                      <Navigation className="h-5 md:h-6 w-5 md:w-6 text-white" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <h1 className="text-xl md:text-2xl lg:text-3xl font-extrabold bg-gradient-to-r from-rose-900 via-red-800 to-amber-700 dark:from-blue-400 dark:via-purple-400 dark:to-pink-400 bg-clip-text text-transparent leading-tight truncate">
                        Live Bus Tracker
                      </h1>
                      <p className="text-xs md:text-sm text-slate-500 dark:text-gray-400 mt-0.5 font-medium truncate">
                        Real-time transit telemetry • Instant corridor tracking
                      </p>
                    </div>
                  </div>

                  {/* Metadata Badges Row - Matching Dashboard Welcome Card Design */}
                  <div className="flex flex-wrap items-center gap-2 md:gap-2.5 pt-1">
                    <Badge className={`px-2.5 py-1 md:px-3 md:py-1.5 text-xs md:text-sm font-semibold shadow-xs ${tripActive
                      ? 'bg-gradient-to-r from-emerald-100 to-green-100 text-emerald-700 dark:from-green-900/40 dark:to-emerald-900/40 dark:text-green-400 border border-emerald-200 dark:border-green-800'
                      : 'bg-gradient-to-r from-amber-100 to-orange-100 text-amber-700 dark:from-amber-900/40 dark:to-orange-900/40 dark:text-amber-400 border border-amber-200 dark:border-amber-800'
                      }`}>
                      <span className={`inline-block w-1.5 h-1.5 md:w-2 md:h-2 rounded-full mr-1.5 md:mr-2 ${tripActive ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'}`} />
                      {tripActive === null ? 'Awaiting trip status' : tripActive ? 'Trip Active' : 'Trip Inactive'}
                    </Badge>

                    {busData?.busNumber && (
                      <Badge variant="outline" className="px-2.5 py-1 md:px-3 md:py-1.5 text-xs md:text-sm bg-rose-50 dark:bg-gray-800 border-rose-200/60 dark:border-gray-700 text-slate-700 dark:text-slate-200 shadow-xs">
                        <Bus className="h-3 w-3 mr-1 md:mr-1.5 text-rose-500 dark:text-gray-300" />
                        {busData.busNumber}
                      </Badge>
                    )}

                    {routeData?.routeName && (
                      <Badge variant="outline" className="px-2.5 py-1 md:px-3 md:py-1.5 text-xs md:text-sm bg-rose-50 dark:bg-gray-800 border-rose-200/60 dark:border-gray-700 text-slate-700 dark:text-slate-200 shadow-xs">
                        <Navigation className="h-3 w-3 mr-1 md:mr-1.5 text-blue-500 dark:text-gray-300" />
                        {routeData.routeName}
                      </Badge>
                    )}


                  </div>
                </div>
              </div>
            </div>
          </div>


          {/* Optimized Map Layout */}
          <div className="flex flex-col lg:flex-row gap-6">
            {/* Dimmer for Full Screen Mode */}
            {isFullScreenMap && (
              <div className="fixed inset-0 bg-black/80 z-40 transition-opacity duration-200 pointer-events-none" />
            )}

            {/* Map Section */}
            <div className={`transition-all duration-300 ${isFullScreenMap ? "fixed inset-0 z-[10000] p-0" : "flex-1"}`}>
              <div className={`relative overflow-hidden shadow-xl ring-1 ring-black/5 dark:ring-white/10 transition-all duration-300 ${isFullScreenMap
                ? "h-[100dvh] w-screen rounded-none"
                : "h-[420px] md:h-[550px] lg:h-full rounded-3xl md:rounded-[2rem]"
                }`}>
                <LiveTrackingBusMap
                  busId={targetBusId}
                  busNumber={busData?.busNumber || busData?.bus_number || targetBusId}
                  routeId={routeData?.routeId || routeData?.id || busData?.route_id || undefined}
                  routeName={routeData?.routeName || routeData?.route_name || busData?.route_name}
                  journeyActive={tripActive === true}
                  statusUnknown={tripActive === null}
                  lastFixLabel={busLocation && !hasFreshFix && fixTime > 0 ? new Date(fixTime).toLocaleTimeString() : undefined}
                  isFullScreen={isFullScreenMap}
                  onToggleFullScreen={() => setIsFullScreenMap(!isFullScreenMap)}
                  showStatsOnMobile={isFullScreenMap}
                  studentLocation={studentLocation}
                  onShowQrCode={() => setShowQrCode(true)}
                  currentLocation={hasFreshFix ? busLocation : null}
                  speed={hasFreshFix ? busLocation?.speed : undefined}
                  loading={busLocationLoading}
                  route_stops={routeData?.stops?.map((s: { name: string; lat: number; lng: number; sequence?: number }) => ({
                    name: s.name,
                    lat: s.lat,
                    lng: s.lng,
                    sequence: s.sequence,
                  }))}
                  primaryActionLabel={
                    submittingFlag
                      ? "Processing..."
                      : isWaiting
                        ? "Waiting flag already raised"

                        : pendingRaise
                          ? `Cancel (${countdown}s)`
                          : !tripActive
                            ? "Trip not active"

                            : "Raise waiting flag"


                  }
                  primaryActionColor={isWaiting ? 'yellow' : !tripActive ? 'blue' : 'orange'}
                  primaryActionDisabled={isWaiting || submittingFlag}
                  onPrimaryAction={(!tripActive && !isWaiting) ? undefined : (isWaiting ? undefined : handleToggleWaitingFlag)}
                />
              </div>
            </div>

            {/* Optimized Info Sidebar */}
            <div className="w-full lg:w-96 space-y-5">
              {/* Bus Info Card - Hidden on Mobile */}
              <div className="hidden lg:block group relative overflow-hidden rounded-2xl p-[1px] bg-gradient-to-br from-blue-400 via-cyan-400 to-teal-400 shadow-lg hover:scale-[1.02] transition-transform duration-300">

                <Card className="relative bg-white dark:bg-gray-900 border-0">
                  <CardHeader className="pb-4">
                    <CardTitle className="flex items-center gap-3">
                      <div className="p-2.5 rounded-xl bg-gradient-to-br from-blue-500 to-cyan-500 shadow-lg transition-transform duration-200">
                        <Bus className="h-5 w-5 text-white" />
                      </div>
                      <span className="bg-gradient-to-r from-blue-600 to-cyan-600 dark:from-blue-400 dark:to-cyan-400 bg-clip-text text-transparent font-bold">
                        Bus Information
                      </span>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <div className="flex bg-slate-50 dark:bg-slate-800/50 rounded-xl p-4 border border-slate-100 dark:border-slate-700/50">
                      <div className="flex-1">
                        <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Bus Number</p>
                        <p className="font-bold text-lg text-slate-800 dark:text-white">{busData.busNumber}</p>
                      </div>
                      <div className="w-[1px] bg-slate-200 dark:bg-slate-700 mx-4" />
                      <div className="flex-1">
                        <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Route</p>
                        <p className="font-bold text-lg text-slate-800 dark:text-white">{routeData.routeName}</p>
                      </div>
                    </div>
                  </CardContent>

                </Card>
              </div>

              {/* Waiting Flag Card - Matching Mockup 3 */}
              <div className="group relative overflow-hidden rounded-3xl p-[1px] bg-gradient-to-br from-rose-200 via-amber-200 to-rose-300 dark:from-orange-400/40 dark:via-red-400/30 dark:to-pink-400/30 shadow-lg transition-transform duration-300">
                <div className="relative bg-white dark:bg-[#0c101d] rounded-3xl p-5 md:p-6 space-y-4">
                  {/* Header matching Mockup 3 */}
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="p-2.5 rounded-2xl bg-gradient-to-br from-[#FF6B6B] to-[#FF8E53] shadow-md shadow-rose-500/20 flex items-center justify-center shrink-0">
                        <Flag className="h-5 w-5 text-white" />
                      </div>
                      <div>
                        <h3 className="text-base font-bold text-slate-900 dark:text-white leading-tight">Waiting Status</h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Let your driver know you're waiting</p>
                      </div>
                    </div>
                  </div>

                  {/* 4-Column Quick Stats Row matching Mockup 3 */}
                  <div className="grid grid-cols-4 gap-1.5 md:gap-2 bg-[#FFF9F6] dark:bg-slate-800/40 rounded-2xl p-3 border border-rose-100/70 dark:border-white/5">
                    <div className="text-center">
                      <p className="text-[8px] md:text-[9px] font-bold text-slate-400 uppercase tracking-wider mb-1">TRIP</p>
                      <div className={`text-[11px] md:text-xs font-black ${tripActive ? 'text-emerald-500' : 'text-slate-400'}`}>
                        {tripActive === null ? "UNKNOWN" : tripActive ? "ACTIVE" : "OFFLINE"}
                      </div>
                    </div>
                    <div className="text-center border-l border-rose-100/80 dark:border-slate-700/60 pl-1">
                      <p className="text-[8px] md:text-[9px] font-bold text-slate-400 uppercase tracking-wider mb-1">ETA</p>
                      <div className="text-[11px] md:text-xs font-black text-slate-800 dark:text-white truncate">
                        {tripActive && hasFreshFix && eta ? eta : "--"}
                      </div>
                    </div>
                    <div className="text-center border-l border-rose-100/80 dark:border-slate-700/60 pl-1">
                      <p className="text-[8px] md:text-[9px] font-bold text-slate-400 uppercase tracking-wider mb-1">DISTANCE</p>
                      <div className="text-[11px] md:text-xs font-black text-slate-800 dark:text-white truncate">
                        {tripActive && hasFreshFix && distanceToBus !== null ? `${distanceToBus.toFixed(1)} km` : "--"}
                      </div>
                    </div>
                    <div className="text-center border-l border-rose-100/80 dark:border-slate-700/60 pl-1">
                      <p className="text-[7px] md:text-[8px] font-bold text-slate-400 uppercase tracking-wider mb-1 leading-none truncate">DRIVER ETA</p>
                      <div className="text-[11px] md:text-xs font-black text-blue-600 dark:text-blue-400 truncate">
                        {tripActive && hasFreshFix && eta ? `~ ${eta}` : "Unavailable"}
                      </div>
                    </div>
                  </div>

                  {isWaiting && (
                    <div className="bg-blue-500/10 border border-blue-500/20 rounded-xl p-3 flex items-center justify-between">
                      <p className="text-xs text-blue-600 dark:text-blue-400 font-bold flex items-center gap-2">
                        <Flag className="h-3.5 w-3.5" />
                        Driver Notified (Flag Active)
                      </p>
                      <span className="text-[10px] bg-blue-500 text-white px-2 py-0.5 rounded-full font-bold">Active</span>
                    </div>
                  )}

                  {/* Full-width Raise Waiting Flag Button matching Mockup 3 */}
                  <div>
                    <Button
                      onClick={handleToggleWaitingFlag}
                      className={`
                      relative w-full py-6 md:py-6.5 text-sm md:text-base font-bold rounded-2xl shadow-lg overflow-hidden
                      transition-all duration-200 active:scale-[0.98]
                      disabled:opacity-60 disabled:cursor-not-allowed
                      ${isWaiting
                          ? 'bg-slate-500 text-white cursor-not-allowed'
                          : pendingRaise
                            ? 'bg-gradient-to-r from-red-500 via-rose-500 to-red-500 text-white shadow-red-500/40'
                            : !tripActive
                              ? 'bg-slate-200 dark:bg-slate-800/80 text-slate-400 dark:text-slate-500 cursor-not-allowed shadow-none border border-slate-300/40 dark:border-white/5'
                              : 'bg-gradient-to-r from-[#FF6B6B] to-[#FF8E53] hover:from-[#f85c5c] hover:to-[#f07e40] text-white shadow-rose-500/30'
                        }
                    `}
                      size="lg"
                      disabled={!tripActive || submittingFlag || (isWaiting && !pendingRaise)}
                    >
                      <span className="relative z-10 flex items-center justify-center gap-2">
                        {submittingFlag ? (
                          <>
                            <div className="h-5 w-5 animate-spin rounded-full border-[3px] border-current border-t-transparent"></div>
                            <span>{pendingRaise ? "Cancelling..." : "Processing..."}</span>
                          </>
                        ) : isWaiting ? (
                          <>
                            <Flag className="h-5 w-5" />
                            <span>Flag Raised</span>
                          </>
                        ) : pendingRaise ? (
                          <>
                            <XCircle className="h-5 w-5" />
                            <span>Cancel ({countdown}s)</span>
                          </>
                        ) : !tripActive ? (
                          <>
                            <Flag className="h-5 w-5 opacity-40" />
                            <span>No Active Trip</span>
                          </>
                        ) : (
                          <>
                            <Flag className="h-5 w-5" />
                            <span>Raise Waiting Flag</span>
                          </>
                        )}
                      </span>
                    </Button>
                  </div>

                  {/* Collapsible How It Works Guide matching Mockup 3 */}
                  <div className="pt-2 border-t border-rose-100/60 dark:border-white/5">
                    <div className="flex items-center justify-between pb-2">
                      <div className="flex items-center gap-2">
                        <div className="w-5 h-5 rounded-full bg-amber-500 text-white flex items-center justify-center text-[10px] font-bold shrink-0">
                          i
                        </div>
                        <span className="text-xs font-bold text-slate-800 dark:text-white">How it Works</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowHowItWorks(!showHowItWorks)}
                        className="text-xs text-slate-500 hover:text-slate-800 dark:text-slate-400 hover:dark:text-white flex items-center gap-1 font-semibold"
                      >
                        {showHowItWorks ? 'Hide' : 'Show'}
                        {showHowItWorks ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                      </button>
                    </div>

                    {showHowItWorks && (
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 pt-1 animate-in fade-in duration-200">
                        <div className="flex flex-col gap-1.5 p-2 rounded-xl bg-slate-50/80 dark:bg-white/[0.03] border border-slate-100 dark:border-white/5">
                          <div className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-[10px] font-bold shrink-0">1</div>
                          <p className="text-[10px] md:text-[11px] leading-tight text-slate-600 dark:text-slate-300 font-medium">
                            Click &quot;Raise Waiting Flag&quot; when ready
                          </p>
                        </div>
                        <div className="flex flex-col gap-1.5 p-2 rounded-xl bg-slate-50/80 dark:bg-white/[0.03] border border-slate-100 dark:border-white/5">
                          <div className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-[10px] font-bold shrink-0">2</div>
                          <p className="text-[10px] md:text-[11px] leading-tight text-slate-600 dark:text-slate-300 font-medium">
                            Your driver will be notified instantly
                          </p>
                        </div>
                        <div className="flex flex-col gap-1.5 p-2 rounded-xl bg-slate-50/80 dark:bg-white/[0.03] border border-slate-100 dark:border-white/5">
                          <div className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-[10px] font-bold shrink-0">3</div>
                          <p className="text-[10px] md:text-[11px] leading-tight text-slate-600 dark:text-slate-300 font-medium">
                            Driver will come to your location
                          </p>
                        </div>
                        <div className="flex flex-col gap-1.5 p-2 rounded-xl bg-slate-50/80 dark:bg-white/[0.03] border border-slate-100 dark:border-white/5">
                          <div className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-[10px] font-bold shrink-0">4</div>
                          <p className="text-[10px] md:text-[11px] leading-tight text-slate-600 dark:text-slate-300 font-medium">
                            Flag expires automatically in 20 minutes
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

            </div>
          </div>



          {/* Fullscreen QR Code Overlay - Shows on map when QR button is clicked */}
          {
            showQrCode && isFullScreenMap && studentData && (
              <>
                {/* Blur overlay - clickable to close */}
                <div
                  className="fixed inset-0 z-[10001] bg-black/75"
                  onClick={() => setShowQrCode(false)}
                />

                {/* Premium QR Code Card - Centered on screen */}
                <div className="fixed inset-0 z-[10002] flex items-center justify-center p-4 pointer-events-none">
                  <div className="pointer-events-auto w-full max-w-[340px] bg-[#0a0b14] rounded-[28px] overflow-hidden shadow-2xl border border-white/10 animate-in zoom-in-95 fade-in duration-200">
                    {/* Header with university branding */}
                    <div className="relative px-5 py-4 bg-gradient-to-r from-[#1a1b2e] to-[#0f1019] border-b border-white/5">
                      <div className="flex items-center gap-3">
                        <Image src="/adtu-new-logo.svg" alt="AdtU" width={112} height={28} priority loading="eager" className="h-7 w-auto" style={{ width: 'auto', height: 'auto' }} />
                        <div>
                          <span className="text-xs font-bold text-white/80 block">Assam down town University</span>
                          <span className="text-[10px] font-medium text-white/40">Digital Bus Pass</span>
                        </div>
                      </div>
                      {/* Close button */}
                      <button
                        onClick={() => setShowQrCode(false)}
                        className="absolute top-3 right-3 w-8 h-8 bg-white/10 hover:bg-white/20 rounded-full flex items-center justify-center text-white/60 hover:text-white transition-all"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    {/* Student Info */}
                    <div className="px-5 pt-4 pb-2">
                      <div className="flex items-center justify-between">
                        <div>
                          <span className="text-[9px] font-bold text-white/40 uppercase tracking-widest block mb-0.5">Student</span>
                          <h3 className="text-lg font-black text-white tracking-tight">{studentData.fullName || 'Student'}</h3>
                        </div>
                        <div className={`px-3 py-1 rounded-full text-[10px] font-bold ${studentData.status === 'active'
                          ? 'bg-green-500/20 text-green-400 border border-green-500/30'
                          : 'bg-red-500/20 text-red-400 border border-red-500/30'
                          }`}>
                          {studentData.status === 'active' ? 'ACTIVE' : 'INACTIVE'}
                        </div>
                      </div>
                    </div>

                    {/* QR Code */}
                    <div className="flex justify-center py-5">
                      <div className="relative p-4 bg-white rounded-2xl shadow-xl">
                        <QRCodeCanvas
                          value={currentUser?.uid || ''}
                          size={160}
                          level="H"
                          includeMargin={false}
                        />
                        {/* Corner accents */}
                        <div className="absolute -top-1 -left-1 w-4 h-4 border-t-2 border-l-2 border-blue-500 rounded-tl-lg" />
                        <div className="absolute -top-1 -right-1 w-4 h-4 border-t-2 border-r-2 border-blue-500 rounded-tr-lg" />
                        <div className="absolute -bottom-1 -left-1 w-4 h-4 border-b-2 border-l-2 border-blue-500 rounded-bl-lg" />
                        <div className="absolute -bottom-1 -right-1 w-4 h-4 border-b-2 border-r-2 border-blue-500 rounded-br-lg" />
                      </div>
                    </div>

                    {/* Enrollment ID */}
                    <div className="mx-5 mb-5 bg-white/5 rounded-xl p-3 border border-white/10">
                      <div className="flex flex-col items-center">
                        <span className="text-[8px] font-bold text-white/30 uppercase tracking-[0.2em] mb-1">Enrollment ID</span>
                        <span className="text-base font-bold text-blue-400 tracking-widest font-mono">
                          {studentData.enrollmentId || 'N/A'}
                        </span>
                      </div>
                    </div>

                    {/* Bus Info Bar */}
                    <div className="mx-5 mb-5 flex items-center justify-between bg-[#1a1b2e] rounded-xl px-4 py-2.5 border border-white/5">
                      <div className="flex items-center gap-2">
                        <Bus className="w-4 h-4 text-blue-400" />
                        <span className="text-sm font-bold text-white">Bus-{busData?.busNumber?.replace('bus_', '') || 'N/A'}</span>
                      </div>
                      <div className="text-xs text-white/50">
                        Route: {routeData?.routeName || busData?.busNumber?.replace('bus_', '') || 'N/A'}
                      </div>
                    </div>

                    {/* Footer instruction */}
                    <div className="px-5 pb-5 text-center">
                      <p className="text-[10px] text-white/30">Show this QR code to the driver for verification</p>
                    </div>
                  </div>
                </div>
              </>
            )
          }
        </div>
      </div>
    </ErrorBoundary>
  );
}

/**
 * Phase 3 — entitlement is decided BEFORE the live tracking UI mounts.
 * `TrackBusLive` (which holds every Supabase channel, Firestore listener, and
 * geolocation watcher) is rendered only when the canonical guard confirms the
 * student currently owns transport access. Ineligible students never open a
 * single transport subscription.
 */
export default function StudentTrackBusPage() {
  return (
    <TransportEntitlementGuard>
      <LocationPermissionGate role="student">
        <TrackBusLive />
      </LocationPermissionGate>
    </TransportEntitlementGuard>
  );
}
