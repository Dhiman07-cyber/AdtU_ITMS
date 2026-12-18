"use client";

import { isFreshBusFix } from "@/lib/maps/location-display-guards";

import ErrorBoundary from "@/components/ErrorBoundary";
import LocationPermissionGate from "@/components/LocationPermissionGate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuth } from "@/contexts/auth-context";
import { useToast } from "@/contexts/toast-context";
import { WebSocketClient } from '@/domains/realtime/ws-client';
import { getClientWsUrl } from '@/domains/realtime';
import { authApiFetch } from "@/lib/secure-api-client";
import {
  checkDeviceSession,
  getOrCreateDeviceId,
  heartbeatDeviceSession,
  registerDeviceSession,
  releaseDeviceSession
} from "@/lib/session-device-service";
import { formatIdForDisplay } from "@/lib/utils";
import { Activity, AlertCircle, Bus, CheckCircle, Clock, Flag, Loader2, MapPin, Moon, Navigation, PlayCircle, Scan, StopCircle, Sun, Users, XCircle } from "lucide-react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";

// Dynamically import components to avoid SSR issues
const BrowserCompatibilityBanner = dynamic(() => import('@/components/BrowserCompatibilityBanner'), {
  ssr: false,
});
const PWAInstallPrompt = dynamic(() => import('@/components/PWAInstallPrompt'), {
  ssr: false,
});

const LiveTrackingDriverMap = dynamic(() => import('@/components/maps/LiveTrackingDriverMap'), {
  ssr: false,
  loading: () => <div className="w-full h-full bg-gradient-to-br from-gray-100 to-gray-200 rounded-3xl animate-pulse" />
});

// Dynamically import BusPassScannerModal
const BusPassScannerModal = dynamic(() => import('@/components/BusPassScannerModal'), {
  ssr: false
});


interface WaitingFlag {
  id: string;
  student_uid: string;
  studentUid?: string;
  student_name: string;
  studentName?: string;
  student_profile_photo?: string | null; // Cloudinary profile photo URL
  bus_id: string;
  busId?: string;
  route_id?: string;
  routeId?: string;
  stop_lat?: number;  // Supabase uses stop_lat/stop_lng
  stop_lng?: number;
  lat?: number;  // Keep for backward compatibility
  lng?: number;
  stop_name?: string;
  message?: string;
  status: 'waiting' | 'acknowledged' | 'boarded' | 'raised' | 'picked_up';
  created_at: string;
  createdAt?: string;
  queue_number?: number; // Assigned queue number (1, 2, 3, etc.)
  distance?: number; // Distance from bus in km
  ackByDriverUid?: string;
}

interface QueuedGpsPoint {
  tripId: string;
  busId: string;
  routeId: string;
  lat: number;
  lng: number;
  accuracy?: number;
  speed?: number;
  heading?: number;
  timestamp: string;
  createdAtMs: number;
}

const OFFLINE_QUEUE_KEY = 'itms_driver_offline_gps_queue';
const MAX_OFFLINE_QUEUE_POINTS = 20;
const OFFLINE_POINT_TTL_MS = 5 * 60 * 1000; // 5 minutes

function getOfflineQueue(activeTripId?: string | null): QueuedGpsPoint[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY) || localStorage.getItem('itms_offline_gps_queue');
    if (!raw) return [];
    const list: QueuedGpsPoint[] = JSON.parse(raw);
    const now = Date.now();
    return list.filter(p => (now - p.createdAtMs <= OFFLINE_POINT_TTL_MS) && (!activeTripId || p.tripId === activeTripId) && isFreshBusFix(Date.parse(p.timestamp), now));
  } catch {
    return [];
  }
}

function enqueueOfflinePoint(point: QueuedGpsPoint) {
  if (typeof window === 'undefined') return;
  try {
    const queue = getOfflineQueue(point.tripId);
    if (queue.some(p => p.timestamp === point.timestamp)) return;
    queue.push(point);
    while (queue.length > MAX_OFFLINE_QUEUE_POINTS) {
      queue.shift();
    }
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
  } catch (err) {
    console.warn('[OfflineGPS] Failed to buffer to localStorage:', err);
  }
}

function clearOfflineQueue() {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(OFFLINE_QUEUE_KEY);
    localStorage.removeItem('itms_offline_gps_queue');
  } catch {}
}

export default function DriverLiveTrackingPage() {
  const { currentUser, userData, loading: authLoading } = useAuth();
  const router = useRouter();
  const { addToast } = useToast();

  // Core data
  const [driverData, setDriverData] = useState<any>(null);
  const [busData, setBusData] = useState<any>(null);
  const [routeData, setRouteData] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  // Trip state
  const [tripActive, setTripActive] = useState(false);
  const [wsClientReady, setWsClientReady] = useState(false);
  const [tripId, setTripId] = useState<string | null>(null);
  const [currentLocation, setCurrentLocation] = useState<{ lat: number; lng: number; accuracy: number; capturedAt?: number; heading?: number; isFallback?: boolean } | null>(null);
  const [speed, setSpeed] = useState(0);
  const [accuracy, setAccuracy] = useState(0);

  // Waiting flags
  const [waitingFlags, setWaitingFlags] = useState<WaitingFlag[]>([]);

  // Refs
  const locationIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const watchIdRef = useRef<number | null>(null);
  const wsClientRef = useRef<WebSocketClient | null>(null);
  // Holds the latest broadcast inputs so the broadcast interval can read fresh
  // values without being torn down / recreated on every GPS tick (prevents interval churn).
  const broadcastInputsRef = useRef<any>(null);
  const gpsGeneration = useRef(0);
  const manuallyEndedTripRef = useRef<boolean>(false); // Track if trip was manually ended
  // Ref to track resolved busId so WS subscription can read latest value without stale closure
  const resolvedBusIdRef = useRef<string | null>(null);
  const wakeLockRef = useRef<any>(null); // Screen wake lock to prevent screen from turning off
  const [isNetworkOffline, setIsNetworkOffline] = useState(false);
  const latestOfflineCoordRef = useRef<QueuedGpsPoint | null>(null);
  const inFlightLocationAbortRef = useRef<AbortController | null>(null);

  // Active Trip View Mode: 'map' (Interactive Navigation Map) or 'cockpit' (Telemetry & Pickup Queue Cockpit)
  const [tripViewMode, setTripViewMode] = useState<'cockpit' | 'map'>('map');
  // End Trip Confirmation Dialog State
  const [showEndTripConfirm, setShowEndTripConfirm] = useState(false);
  // Map Full Screen State - Automatically syncs with trip status
  const [isFullScreenMap, setIsFullScreenMap] = useState(false);

  // Automatically sync with trip status
  useEffect(() => {
    setIsFullScreenMap(tripActive);
    if (tripActive) {
      setTripViewMode('map');
    }
  }, [tripActive]);

  // Scanner Modal State
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  // Track if location channel is subscribed and ready

  // Device Session Management (Multi-device conflict detection)
  const [deviceConflict, setDeviceConflict] = useState<{
    hasConflict: boolean;
    otherDeviceId?: string;
    sessionAge?: number;
  }>({ hasConflict: false });
  const deviceSessionHeartbeatRef = useRef<NodeJS.Timeout | null>(null);
  const currentDeviceId = useRef<string>('');

  // Multi-driver lock state - blocks UI when another driver is operating the bus
  const [busLockedByOther, setBusLockedByOther] = useState(false);
  const [lockInfo, setLockInfo] = useState<{
    lockedByDriver?: string;
    tripId?: string;
    since?: string;
  } | null>(null);
  const lastSentFixRef = useRef<{ tripId: string; timestamp: number } | null>(null);

  // Mirror frequently-changing state into refs so the periodic checkActiveTrip effect
  // can read fresh values WITHOUT listing them as deps. Previously currentLocation/
  // tripActive/tripId were effect deps, so the effect tore down + recreated its 10s
  // interval — and fired /api/driver/check-active-trip — on every GPS tick (~1s).
  const tripIdRef = useRef<string | null>(null);
  const busLockedByOtherRef = useRef(false);
  const currentLocationRef = useRef<typeof currentLocation>(null);

  // WAIT REQUEST STATE
  const [activeWaitRequest, setActiveWaitRequest] = useState<{
    studentId: string;
    studentName: string;
    stop_name: string;
    timestamp: number;
  } | null>(null);
  const [waitRequestTimer, setWaitRequestTimer] = useState(10);
  const [sendingResponse, setSendingResponse] = useState(false);

  // START TRIP SELECTION MODAL STATE
  const [showStartTripModal, setShowStartTripModal] = useState(false);
  const [availableBuses, setAvailableBuses] = useState<any[]>([]);
  const [selectedBusId, setSelectedBusId] = useState<string>('');
  const [selectedShift, setSelectedShift] = useState<'Morning' | 'Evening'>('Morning');
  const [initiatingTrip, setInitiatingTrip] = useState(false);
  const [fetchingBuses, setFetchingBuses] = useState(false);

  // Fetch available buses for selection card
  const fetchAvailableBusesForSelection = useCallback(async () => {
    if (!currentUser) return;
    setFetchingBuses(true);
    try {
      const res = await authApiFetch(currentUser, '/api/driver/available-buses');
      if (res.ok) {
        const data = await res.json();
        const list = data.buses || [];
        setAvailableBuses(list);
        if (list.length > 0) {
          // Prioritize driver's own assigned bus first, then first available unoccupied bus
          const assignedId = resolvedBusIdRef.current || busData?.busId || busData?.id || driverData?.busId;
          const assignedMatch = assignedId
            ? list.find((b: any) => b.id === assignedId && b.status !== 'inactive')
            : null;
          const firstAvailable = list.find((b: any) => !b.is_operated_by_other && b.status !== 'inactive');
          setSelectedBusId(assignedMatch ? assignedMatch.id : (firstAvailable ? firstAvailable.id : list[0].id));
        } else {
          const fallbackBusId = resolvedBusIdRef.current || busData?.busId || busData?.id || driverData?.busId || '';
          if (fallbackBusId) setSelectedBusId(fallbackBusId);
        }
      }
    } catch (e) {
      console.error('Failed to fetch available buses for selection:', e);
    } finally {
      setFetchingBuses(false);
    }
  }, [currentUser]);

  // Open modal if URL contains ?initiate=true
  useEffect(() => {
    if (typeof window !== 'undefined' && currentUser && !tripActive) {
      const params = new URLSearchParams(window.location.search);
      if (params.get('initiate') === 'true') {
        setShowStartTripModal(true);
        fetchAvailableBusesForSelection();
      }
    }
  }, [currentUser, tripActive, fetchAvailableBusesForSelection]);

  // Helper to handle wait request response
  const handleRespondToWaitRequest = async (response: 'accepted' | 'rejected') => {
    if (!activeWaitRequest || !currentUser) return;

    setSendingResponse(true);
    try {
      const idToken = await currentUser.getIdToken();

      const res = await fetch('/api/driver/respond-wait', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          idToken,
          studentId: activeWaitRequest.studentId,
          response,
          busId: busData?.busId
        })
      });

      if (!res.ok) throw new Error(`Wait response failed (${res.status})`);
      // Clear request
      setActiveWaitRequest(null);
      setWaitRequestTimer(10);

      if (response === 'accepted') {
        addToast(`Accepted wait request for ${activeWaitRequest.studentName}`, "success");
      } else {
        addToast("Rejected wait request", "info");
      }
    } catch (error) {
      console.error("Error responding to wait request:", error);
      addToast("Failed to send response", "error");
    } finally {
      setSendingResponse(false);
    }
  };

  // Subscribe to wait requests
  useEffect(() => {
    if (!busData?.busId || !currentUser || !wsClientReady) return;

    console.log("👂 Subscribing to wait requests via WS for bus:", busData.busId);

    const wsClient = wsClientRef.current;
    if (wsClient) {
      wsClient.setPresence({ busId: busData.busId });
      wsClient.subscribe(`driver_wait_request_${busData.busId}`, (payload: any) => {
        console.log("📣 Received wait request:", payload);
        setActiveWaitRequest({
          studentId: payload.studentId,
          studentName: payload.studentName,
          stop_name: payload.stop_name,
          timestamp: payload.timestamp,
        });
        setWaitRequestTimer(10);
        try {
          const audio = new Audio('/sounds/notification.mp3');
          audio.play().catch(() => {
            try {
              const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
              const osc = ctx.createOscillator();
              const gain = ctx.createGain();
              osc.connect(gain);
              gain.connect(ctx.destination);
              osc.type = 'sine';
              osc.frequency.setValueAtTime(880, ctx.currentTime);
              gain.gain.setValueAtTime(0.1, ctx.currentTime);
              osc.start();
              osc.stop(ctx.currentTime + 0.2);
            } catch {}
          });
        } catch {
          try {
            const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.type = 'sine';
            osc.frequency.setValueAtTime(880, ctx.currentTime);
            gain.gain.setValueAtTime(0.1, ctx.currentTime);
            osc.start();
            osc.stop(ctx.currentTime + 0.2);
          } catch {}
        }
      });
    }

    return () => {
      if (wsClient) wsClient.unsubscribe(`driver_wait_request_${busData.busId}`);
    };
  }, [busData?.busId, currentUser, wsClientReady]);

  // Handle countdown
  useEffect(() => {
    let interval: NodeJS.Timeout;

    if (activeWaitRequest && waitRequestTimer > 0) {
      interval = setInterval(() => {
        setWaitRequestTimer(prev => prev - 1);
      }, 1000);
    } else if (activeWaitRequest && waitRequestTimer === 0) {
      // Auto-reject on timeout
      console.log("⏱️ Wait request timed out - Auto rejecting");
      handleRespondToWaitRequest('rejected');
    }

    return () => clearInterval(interval);
  }, [activeWaitRequest, waitRequestTimer]);

  // Start location tracking with better error handling and fallback
  const startLocationTracking = useCallback(() => {
    if (!navigator.geolocation) {
      addToast("Geolocation not supported by your browser", "error");
      return;
    }

    const generation = ++gpsGeneration.current;
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    // Detect if on desktop/laptop for development fallback
    const isDesktop = !(/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent));

    if (isDesktop) {
      console.log("💻 Desktop detected - will use best available location");
      addToast("Desktop mode: Click 'Allow' when browser asks for location permission.", "info");
      // Continue with GPS attempt - browsers can still provide network-based location
    } else {
      addToast("Acquiring GPS location... Please allow location access.", "info");
    }

    console.log("🌍 Starting GPS tracking...");

    // Try with lower accuracy first if high accuracy fails
    const tryLowerAccuracy = () => {
      console.log("🔄 Trying with lower accuracy settings...");

      navigator.geolocation.getCurrentPosition(
        (position) => {
          if (generation !== gpsGeneration.current) return;
          const { latitude, longitude, speed: gpsSpeed, accuracy: gpsAccuracy } = position.coords;
          const speedKmh = gpsSpeed != null && gpsSpeed >= 0 ? Math.round(gpsSpeed * 3.6 * 10) / 10 : 0;

          setCurrentLocation({ lat: latitude, lng: longitude, accuracy: gpsAccuracy, capturedAt: position.timestamp });
          setSpeed(speedKmh);
          setAccuracy(gpsAccuracy);

          console.log("✅ Location obtained (lower accuracy):", { gpsAccuracy, speedKmh });
          addToast("GPS tracking started (using network location)", "warning");

          // Start watching with lower accuracy
          watchIdRef.current = navigator.geolocation.watchPosition(
            (position) => {
              if (generation !== gpsGeneration.current) return;
              const { latitude, longitude, speed: gpsSpeed, accuracy: gpsAccuracy } = position.coords;
              const speedKmh = gpsSpeed != null && gpsSpeed >= 0 ? Math.round(gpsSpeed * 3.6 * 10) / 10 : 0;

              setCurrentLocation({ lat: latitude, lng: longitude, accuracy: gpsAccuracy, capturedAt: position.timestamp });
              setSpeed((prev) => (Math.abs(prev - speedKmh) > 0.5 ? speedKmh : prev));
              setAccuracy((prev) => (Math.abs(prev - gpsAccuracy) > 3 ? gpsAccuracy : prev));
            },
            (error) => {
              if (generation !== gpsGeneration.current) return;
              console.warn("⚠️ Watch error (lower accuracy):", error.code, error.message);
            },
            {
              enableHighAccuracy: false,
              maximumAge: 0, // Always get fresh location
              timeout: 15000, // Increased timeout for better accuracy
            }
          );
        },
        (error) => {
          if (generation !== gpsGeneration.current) return;
          console.log("💡 Network location unavailable - using default location");

          // Use default location as last resort (ADTU Campus UI display placeholder)
          const defaultLat = 26.2019;
          const defaultLng = 91.8615;
          setCurrentLocation({ lat: defaultLat, lng: defaultLng, accuracy: 500, isFallback: true } as any);
          setAccuracy(500);
          addToast("⚠️ Location access denied or unavailable. UI showing campus placeholder. Real GPS required to start broadcast.", "warning");
        },
        {
          enableHighAccuracy: false,
          timeout: 60000,
          maximumAge: 10000,
        }
      );
    };

    // First try with high accuracy
    navigator.geolocation.getCurrentPosition(
      (initialPosition) => {
        if (generation !== gpsGeneration.current) return;
        const { latitude, longitude, speed: gpsSpeed, accuracy: gpsAccuracy } = initialPosition.coords;
        const speedKmh = gpsSpeed != null && gpsSpeed >= 0 ? Math.round(gpsSpeed * 3.6 * 10) / 10 : 0;

        // Set initial location (real device GPS)
        setCurrentLocation({ lat: latitude, lng: longitude, accuracy: gpsAccuracy, capturedAt: initialPosition.timestamp });
        setSpeed(speedKmh);
        setAccuracy(gpsAccuracy);

        console.log("✅ Initial location obtained (high accuracy):", { gpsAccuracy, speedKmh });
        addToast("GPS tracking started", "success");

        // Now start continuous tracking
        watchIdRef.current = navigator.geolocation.watchPosition(
          (position) => {
            if (generation !== gpsGeneration.current) return;
            const { latitude, longitude, speed: gpsSpeed, accuracy: gpsAccuracy, heading: gpsHeading } = position.coords;
            const speedKmh = gpsSpeed != null && gpsSpeed >= 0 ? Math.round(gpsSpeed * 3.6 * 10) / 10 : 0;

            setCurrentLocation({ lat: latitude, lng: longitude, accuracy: gpsAccuracy, heading: gpsHeading ?? 0, capturedAt: position.timestamp });
            setSpeed((prev) => (Math.abs(prev - speedKmh) > 0.5 ? speedKmh : prev));
            setAccuracy((prev) => (Math.abs(prev - gpsAccuracy) > 3 ? gpsAccuracy : prev));
          },
          (error) => {
            if (generation !== gpsGeneration.current) return;
            console.error("❌ Geolocation watch error:", { code: error.code, message: error.message });

            // Handle specific errors
            if (error.code === 1) { // PERMISSION_DENIED
              addToast("Location permission denied. Please allow location access.", "error");
            }
            else if (error.code === 2 || error.code === 3) { // POSITION_UNAVAILABLE or TIMEOUT
              console.log("⚠️ High accuracy watch failed, switching to lower accuracy...");

              // Clear the failing watch
              if (watchIdRef.current !== null) {
                navigator.geolocation.clearWatch(watchIdRef.current);
                watchIdRef.current = null;
              }

              // Try fallback
              tryLowerAccuracy();

              // Notify user if it's a persistent issue (optional, maybe skip to avoid spam)
              // addToast("GPS signal weak, switching to network location...", "warning");
            } else {
              console.warn("⚠️ GPS watch transient pause:", error.message);
            }
          },
          {
            enableHighAccuracy: true,
            timeout: 30000,
            maximumAge: 0, // Always get fresh, accurate location
          }
        );
      },
      (error) => {
        if (generation !== gpsGeneration.current) return;
        console.warn("⚠️ High accuracy geolocation unavailable:", error.code, error.message);

        if (error.code === error.PERMISSION_DENIED) {
          // Permission denied - show clear instructions
          addToast("Location permission denied. Please enable location access in your browser.", "error");
        } else if (error.code === error.POSITION_UNAVAILABLE || error.code === error.TIMEOUT) {
          // Position unavailable or timeout - try lower accuracy fallback
          console.log(" Trying network-based location...");
          addToast("GPS unavailable, trying network location...", "warning");
          tryLowerAccuracy();
        } else {
          // Use default location (ADTU Campus)
          console.log(" GPS unavailable, using default location");
          const defaultLat = 26.2019;
          const defaultLng = 91.8615;
          setCurrentLocation({ lat: defaultLat, lng: defaultLng, accuracy: 500, isFallback: true } as any);
          setAccuracy(500);
          addToast(" GPS timeout. Map updated to campus default.", "warning");
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 30000,
        maximumAge: 0, // Don't use cached location for initial request
      }
    );
  }, [addToast]);


  // Stop location tracking
  const stopLocationTracking = useCallback(() => {
    gpsGeneration.current++;
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
      console.log("🛑 GPS tracking stopped");
    }

    if (locationIntervalRef.current) {
      clearInterval(locationIntervalRef.current);
      locationIntervalRef.current = null;
      console.log("🛑 Location broadcast stopped");
    }
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopLocationTracking();
    };
  }, [stopLocationTracking]);


  // NOTE: Cache clearing removed for production - caching is now enabled

  // Create shared WebSocket client (single connection owner for all subscriptions)
  useEffect(() => {
    if (!currentUser) return;
    let cancelled = false;
    (async () => {
      try {
        const token = await currentUser.getIdToken();
        if (cancelled) return;
        const url = getClientWsUrl();
        const client = new WebSocketClient({
          url,
          token,
          getNewToken: async () => {
            return (await currentUser.getIdToken(true)) || '';
          },
        });
        wsClientRef.current = client;
        setWsClientReady(true);
        client.connect();
      } catch (err) {
        console.warn('[Driver] Failed to create WS client:', err);
      }
    })();
    return () => {
      cancelled = true;
      if (wsClientRef.current) {
        wsClientRef.current.disconnect();
        wsClientRef.current = null;
      }
      setWsClientReady(false);
    };
  }, [currentUser]);

  // Fetch driver, bus, and route data
  useEffect(() => {
    const fetchData = async () => {
      // Wait for auth to load before checking
      if (authLoading) {
        console.log("⏳ Waiting for auth to load...");
        return; // Still loading, don't redirect yet
      }

      // Now check if user is authenticated and is a driver
      if (!currentUser?.uid || userData?.role !== "driver") {
        console.log("🚫 Not authenticated or not a driver after loading, redirecting to login");

        // Save current URL for redirect after login
        if (typeof window !== 'undefined') {
          sessionStorage.setItem('returnUrl', window.location.pathname);
        }
        router.push("/login");
        return;
      }

      try {
        const response = await authApiFetch(currentUser, '/api/driver/dashboard-data');
        if (response.ok) {
          const result = await response.json();
          const resolvedBusId = result.bus?.busId || result.bus?.id || result.driver?.busId || null;
          if (resolvedBusId) {
            resolvedBusIdRef.current = resolvedBusId;
            if (result.activeRoster && typeof window !== 'undefined') {
              try {
                localStorage.setItem(`itms_offline_roster_${resolvedBusId}`, JSON.stringify(result.activeRoster));
              } catch (rosterErr) {
                console.warn('[OfflineRoster] Failed to cache roster:', rosterErr);
              }
            }
          }

          if (result.bus?.status === 'inactive') {
            addToast("Your assigned bus is currently Inactive. You cannot start a trip.", "error");
            router.push("/driver");
            return;
          }

          startTransition(() => {
            if (result.driver) setDriverData(result.driver);
            if (result.bus) setBusData(result.bus);
            if (result.route) setRouteData(result.route);
            if (result.waitingFlags) setWaitingFlags(result.waitingFlags);
            if (result.tripActive) {
              setTripActive(true);
              setIsFullScreenMap(true);
              setTripId(result.tripData?.tripId || result.tripData?.trip_id || null);
              if (result.tripData?.current_location) {
                const loc = result.tripData.current_location;
                if (loc.lat && loc.lng) {
                  setCurrentLocation({ lat: loc.lat, lng: loc.lng, accuracy: loc.accuracy || 10 });
                }
              }
              startLocationTracking();
            }
          });
        }
      } catch (error) {
        console.error("Error fetching driver live tracking data:", error);
        addToast("Failed to load driver data", "error");
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, [currentUser, userData, router, addToast]);

  // Screen Wake Lock API for Driver
  useEffect(() => {
    let wakeLock: WakeLockSentinel | null = null;

    const requestWakeLock = async () => {
      try {
        if ('wakeLock' in navigator) {
          wakeLock = await navigator.wakeLock.request('screen');
          console.log('💡 Screen Wake Lock active (Driver)');

          wakeLock.addEventListener('release', () => {
            console.log('💡 Screen Wake Lock released (Driver)');
          });
        }
      } catch (err: any) {
        if (err.name !== 'NotAllowedError') {
          console.error(`❌ Wake Lock error: ${err.name}, ${err.message}`);
        }
      }
    };

    if (tripActive) {
      requestWakeLock();
    }

    const handleVisibilityChange = async () => {
      if (document.visibilityState === 'visible' && tripActive) {
        await requestWakeLock();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (wakeLock) {
        wakeLock.release().catch(e => console.error('Wake Lock release error', e));
        wakeLock = null;
      }
    };
  }, [tripActive]);

  // Check for active trip on mount / page refresh
  useEffect(() => {
    if (!currentUser) return;

    let disposed = false;
    let checking = false;
    const checkActiveTrip = async () => {
      if (!currentUser?.uid) {
        console.log("⚠️ Cannot check active trip - missing user");
        return;
      }

      // CRITICAL: Don't override state if trip was manually ended
      if (manuallyEndedTripRef.current) {
        console.log("🛑 Skipping active trip check - trip was manually ended");
        return;
      }

      if (checking) return;
      checking = true;
      const originalTripId = tripIdRef.current;
      try {
        console.log("🔍 Checking for active trip...");
        const idToken = await currentUser.getIdToken();
        const response = await fetch("/api/driver/check-active-trip", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            idToken,
            // Only query specific busId if the driver is ALREADY actively tracking that bus
            busId: tripActiveRef.current ? (busData?.busId || busData?.id || undefined) : undefined,
          }),
        });

        if (disposed || manuallyEndedTripRef.current) return;
        if (!response.ok) {
          console.error("❌ Check active trip API error:", response.status, response.statusText);
          // A transient server failure leaves the last known trip in effect.
          if ((response.status === 401 || response.status === 403) && tripActiveRef.current) {
            setTripActive(false);
            setTripId(null);
            stopLocationTracking();
          }
          return;
        }

        const result = await response.json();
        if (disposed || manuallyEndedTripRef.current || tripIdRef.current !== originalTripId) return;
        console.log("📊 Active trip check result:", result);

        // =====================================================
        // MULTI-DRIVER LOCK CHECK
        // Only block if this driver was actively operating this bus
        // =====================================================
        if (result.busLockedByOther && tripActiveRef.current) {
          console.log("🔒 Active bus is locked by another driver!", result.lockInfo);
          setBusLockedByOther(true);
          setLockInfo(result.lockInfo || null);
          setTripActive(false);
          setTripId(null);
          stopLocationTracking();
          return; // Don't continue with trip check
        } else if (!result.busLockedByOther) {
          // Clear lock state if previously locked
          if (busLockedByOtherRef.current) {
            console.log("🔓 Bus lock released, driver can now operate");
            setBusLockedByOther(false);
            setLockInfo(null);
          }
        }

        if (result.hasActiveTrip) {
          // Only update if state changed
          if (!tripActiveRef.current || tripIdRef.current !== result.tripData?.tripId) {
            setTripActive(true);
            setTripId(result.tripData?.tripId || null);
            console.log("✅ Active trip found/updated:", result.tripData);

            // CRITICAL: Start location tracking to restore marker on page refresh
            // This ensures the bus marker is rendered immediately when an active trip is detected
            if (!currentLocationRef.current) {
              console.log("📍 Starting location tracking to restore marker...");
              startLocationTracking();
            }
          }
        } else if (result.hasActiveTrip === false) {
          // Server says no active trip - only update if currently active
          if (tripActiveRef.current) {
            setTripActive(false);
            setTripId(null);
            stopLocationTracking(); // Stop GPS when trip is inactive
            console.log("ℹ️ No active trip found - state reset");
          }
        }
      } catch (error: any) {
        console.error("Error checking active trip:", error);
      } finally {
        checking = false;
      }
    };
    const checkWhenVisible = () => {
      if (document.visibilityState === 'visible') void checkActiveTrip();
    };
    void checkActiveTrip();
    document.addEventListener('visibilitychange', checkWhenVisible);
    window.addEventListener('online', checkWhenVisible);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', checkWhenVisible);
      window.removeEventListener('online', checkWhenVisible);
    };
  }, [currentUser, busData?.busId, startLocationTracking, stopLocationTracking]);

  // ==========================================
  // WEBSOCKET-BASED ZERO-WAIT TRIP HANDOVER & SUPERSESSION LISTENER (Fix 111)
  // Replaces 3 redundant HTTP polling loops: 15s check-active-trip, 10s device-session, and 60s heartbeat.
  // ==========================================
  const tripActiveRef = useRef(tripActive);
  useEffect(() => {
    tripActiveRef.current = tripActive;
    if (wsClientRef.current) {
      wsClientRef.current.setKeepAliveInBackground(tripActive);
    }
  }, [tripActive]);

  // Keep refs in sync for handlers without triggering re-renders
  useEffect(() => {
    tripIdRef.current = tripId;
    busLockedByOtherRef.current = busLockedByOther;
    currentLocationRef.current = currentLocation;
  });

  // Listen for trip handover / supersession over WebSocket
  useEffect(() => {
    const targetBus = busData?.busId || busData?.id || selectedBusId;
    if (!targetBus || !currentUser || !wsClientReady) return;

    const wsClient = wsClientRef.current;
    if (!wsClient) return;

    const channel = `trip-status-${targetBus}`;
    const handleTripStatusEvent = (payload: any) => {
      if (!payload) return;
      const isSuperSeded = (payload.event === 'trip_started' || payload.event === 'trip_superseded') &&
        payload.driverUid &&
        payload.driverUid !== currentUser.uid;

      if (isSuperSeded && tripActiveRef.current) {
        console.log('🔄 Trip superseded by another driver:', payload);
        manuallyEndedTripRef.current = true;
        setTripActive(false);
        setTripId(null);
        stopLocationTracking();
        addToast('Bus handed over to next shift driver', 'info');
      }
    };

    const unsub = wsClient.subscribe(channel, handleTripStatusEvent);

    return () => {
      unsub();
    };
  }, [busData?.busId, busData?.id, selectedBusId, currentUser, wsClientReady, stopLocationTracking, addToast]);

  // NOTE: mapCenter is set directly inside watchPosition/getCurrentPosition callbacks above.
  // It must NOT be reset to a hardcoded constant here — doing so would override the
  // real GPS coordinate with a fixed campus placeholder on every location update.
  // This effect is intentionally empty; it exists only as a comment guard.

  // ===================================================
  // WAITING FLAGS — WebSocket subscription
  // Runs whenever wsClientReady flips true AND a busId is resolved.
  // busId is synced into resolvedBusIdRef by fetchData so it is always
  // available even when busData state hasn't propagated yet.
  // ===================================================
  const targetBusId = busData?.busId || busData?.id || driverData?.busId || selectedBusId || resolvedBusIdRef.current;

  useEffect(() => {
    if (!wsClientReady || !targetBusId || !currentUser) return;

    const wsClient = wsClientRef.current;
    if (!wsClient) return;

    // Queue presence before subscribing — server requires busId set
    // before a driver can subscribe to bus-scoped channels.
    wsClient.setPresence({ busId: targetBusId });

    const handleWaitingFlagPayload = (payload: any) => {
      const evt = payload.event ||
        (payload.status === 'raised' || payload.status === 'waiting'
          ? 'waiting_flag_created'
          : payload.status === 'acknowledged'
            ? 'waiting_flag_acknowledged'
            : payload.status === 'cancelled' || payload.status === 'boarded' || payload.status === 'picked_up'
              ? 'waiting_flag_removed'
              : 'unknown');

      if (evt === 'waiting_flag_created') {
        setWaitingFlags((prev) => {
          const flagId = payload.id || payload.flagId;
          if (!flagId) return prev;
          if (prev.some(f => f.id === flagId)) return prev;
          const newFlag: WaitingFlag = {
            id: flagId,
            student_uid: payload.student_uid || payload.studentUid,
            studentUid: payload.student_uid || payload.studentUid,
            student_name: payload.student_name || payload.studentName || 'Student',
            studentName: payload.student_name || payload.studentName || 'Student',
            student_profile_photo: payload.student_profile_photo || null,
            bus_id: payload.bus_id || payload.busId || targetBusId,
            busId: payload.bus_id || payload.busId || targetBusId,
            route_id: payload.route_id || payload.routeId,
            stop_name: payload.stop_name || 'Pickup Point',
            stop_lat: payload.stop_lat || payload.stopLat || payload.lat,
            stop_lng: payload.stop_lng || payload.stopLng || payload.lng,
            lat: payload.stop_lat || payload.stopLat || payload.lat,
            lng: payload.stop_lng || payload.stopLng || payload.lng,
            status: payload.status || 'raised',
            created_at: payload.created_at || payload.createdAt || new Date().toISOString(),
            message: payload.message || null,
          };
          return [...prev, newFlag];
        });
        addToast(
          `🚩 ${payload.student_name || payload.studentName || 'A student'} is waiting for pickup!`,
          "info"
        );
      } else if (evt === 'waiting_flag_acknowledged') {
        const targetId = payload.flagId || payload.id;
        setWaitingFlags((prev) =>
          prev.map((f) =>
            f.id === targetId ? { ...f, status: 'acknowledged', ackByDriverUid: payload.driverUid } : f
          )
        );
      } else if (evt === 'waiting_flag_removed') {
        const targetId = payload.flagId || payload.id;
        setWaitingFlags((prev) => prev.filter((f) => f.id !== targetId));
      }
    };

    // Subscribe and keep the unsubscribe function
    const unsubscribe = wsClient.subscribe(`waiting_flags_${targetBusId}`, handleWaitingFlagPayload);

    // Also reload flags from API periodically (every 30s) as safety fallback
    const fetchFlags = async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      try {
        const idToken = await currentUser.getIdToken();
        const res = await fetch('/api/driver/dashboard-data', {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.waitingFlags)) {
            setWaitingFlags(data.waitingFlags);
          }
        }
      } catch (err) {
        console.warn('[WaitingFlags] Failed to poll flags:', err);
      }
    };

    fetchFlags();
    const pollInterval = setInterval(fetchFlags, 30000);

    const handleFlagsVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        fetchFlags();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleFlagsVisibility);
    }

    return () => {
      console.log("🔕 [WAITING_FLAG_PIPELINE Step 6/6] Unsubscribing from:", `waiting_flags_${targetBusId}`);
      clearInterval(pollInterval);
      unsubscribe();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleFlagsVisibility);
      }
    };
  }, [wsClientReady, targetBusId, currentUser]);

  // Screen Wake Lock is actively managed by the wakeLock effect above when tripActive is true.

  // Auto pickup logic is handled below in the "Distance-based auto-pickup" effect.

  // Keep the latest broadcast inputs in a ref every render. This lets the broadcast
  // interval read fresh GPS values WITHOUT the effect (and its setInterval) being
  // recreated each tick. Runs after every commit; only assigns a ref (cheap).
  useEffect(() => {
    broadcastInputsRef.current = { currentLocation, accuracy, speed, busData, routeData, tripId, currentUser };
  });



  const isFlushingRef = useRef(false);

  // Flushes queued offline points upon network recovery.
  // Fix 1: Drop items on 4xx (400, 403, 404, 409) immediately to break infinite retry storms.
  const flushOfflineQueue = useCallback(async (activeTripId: string | null) => {
    if (!activeTripId || isFlushingRef.current || !currentUser) return;
    const queue = getOfflineQueue(activeTripId);
    if (queue.length === 0) return;

    // Cap flush batch to at most MAX_OFFLINE_QUEUE_POINTS
    const pointsToFlush = queue.slice(-MAX_OFFLINE_QUEUE_POINTS);

    isFlushingRef.current = true;
    try {
      let idToken = await currentUser.getIdToken();
      const deviceId = currentDeviceId.current || getOrCreateDeviceId();
      const remaining: QueuedGpsPoint[] = [];

      for (let i = 0; i < pointsToFlush.length; i++) {
        const item = pointsToFlush[i];
        if (tripIdRef.current !== activeTripId) return;
        if (!isFreshBusFix(Date.parse(item.timestamp))) continue;
        try {
          let res = await fetch("/api/location/update", {
            method: "POST",
            signal: AbortSignal.timeout(4500),
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${idToken}`,
              "x-device-id": deviceId,
            },
            body: JSON.stringify({
              idToken,
              deviceId,
              busId: item.busId,
              routeId: item.routeId,
              lat: item.lat,
              lng: item.lng,
              accuracy: item.accuracy,
              speed: item.speed,
              heading: item.heading,
              timestamp: item.timestamp,
              tripId: item.tripId,
              isFallback: false,
            }),
          });

          // Fix 11: Handle token expiration during offline queue replay
          if (res.status === 401) {
            idToken = await currentUser.getIdToken(true);
            res = await fetch("/api/location/update", {
              method: "POST",
              signal: AbortSignal.timeout(4500),
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${idToken}`,
                "x-device-id": deviceId,
              },
              body: JSON.stringify({
                idToken,
                deviceId,
                busId: item.busId,
                routeId: item.routeId,
                lat: item.lat,
                lng: item.lng,
                accuracy: item.accuracy,
                speed: item.speed,
                heading: item.heading,
                timestamp: item.timestamp,
                tripId: item.tripId,
                isFallback: false,
              }),
            });
          }

          if (!res.ok) {
            if (res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408) {
              // 4xx client error (e.g. 400 stale_raw, 403, 404, 409) -> Drop point immediately, do NOT retry
              console.warn(`[OfflineGPS] Dropping point due to ${res.status}:`, item.timestamp);
              continue;
            }
            if (res.status >= 500 || res.status === 429 || res.status === 408) {
              // 5xx server error -> Retain remaining items and retry next cycle
              remaining.push(...pointsToFlush.slice(i));
              break;
            }
          }
        } catch {
          // Network error during send -> retain remaining points
          remaining.push(...pointsToFlush.slice(i));
          break;
        }
      }
      if (typeof window !== 'undefined' && tripIdRef.current === activeTripId) {
        const delivered = new Set(pointsToFlush.slice(0, pointsToFlush.length - remaining.length).map(p => p.timestamp));
        const pending = getOfflineQueue(activeTripId).filter(p => !delivered.has(p.timestamp));
        if (pending.length > 0) {
          localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(pending));
        } else {
          clearOfflineQueue();
        }
      }
    } finally {
      isFlushingRef.current = false;
    }
  }, [currentUser]);

  // Stable across renders (empty deps): reads the latest inputs from broadcastInputsRef so the
  // broadcast interval never needs to be recreated to pick up new GPS positions.
  const broadcastLocation = useCallback(async () => {
    const inputs = broadcastInputsRef.current;
    if (!inputs) return;
    const { currentLocation, accuracy, speed, busData, routeData, tripId, currentUser } = inputs;
    const capturedAt = currentLocation?.capturedAt;
    if (!tripId || !currentUser || !capturedAt || currentLocation.isFallback ||
        !isFreshBusFix(capturedAt) || inFlightLocationAbortRef.current) return;
    const lastSent = lastSentFixRef.current;
    if (lastSent?.tripId === tripId && lastSent.timestamp >= capturedAt) return;

    const resolvedBus = busData?.busId || busData?.id || selectedBusId;
    const currentHeading = currentLocation.heading ?? 0;
    const currentIsoTimestamp = new Date(capturedAt).toISOString();
    const currentRouteId = routeData?.routeId || routeData?.id || busData?.route_id || 'unassigned';

    const abortController = new AbortController();
    inFlightLocationAbortRef.current = abortController;
    const timeoutId = setTimeout(() => {
      abortController.abort();
    }, 4500);

    // Authoritative HTTP path for GPS pipeline, DB breadcrumbs, and PostgreSQL heartbeat
    try {
      let idToken = await currentUser?.getIdToken();
      const deviceId = currentDeviceId.current || getOrCreateDeviceId();
      let response = await fetch("/api/location/update", {
        method: "POST",
        signal: abortController.signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
          "x-device-id": deviceId,
        },
        body: JSON.stringify({
          idToken,
          deviceId,
          busId: resolvedBus,
          routeId: currentRouteId,
          lat: currentLocation.lat,
          lng: currentLocation.lng,
          accuracy: accuracy,
          speed: speed,
          heading: currentHeading,
          timestamp: currentIsoTimestamp,
          tripId: tripId,
          isFallback: false,
        }),
      });

      // Fix 11: 24-hour continuous endurance - refresh token on 401 Unauthorized
      if (response.status === 401 && currentUser) {
        console.warn("⚠️ Token expired (401), force-refreshing Firebase ID token...");
        idToken = await currentUser.getIdToken(true);
        response = await fetch("/api/location/update", {
          method: "POST",
          signal: abortController.signal,
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`,
            "x-device-id": deviceId,
          },
          body: JSON.stringify({
            idToken,
            deviceId,
            busId: resolvedBus,
            routeId: currentRouteId,
            lat: currentLocation.lat,
            lng: currentLocation.lng,
            accuracy: accuracy,
            speed: speed,
            heading: currentHeading,
            timestamp: currentIsoTimestamp,
            tripId: tripId,
            isFallback: false,
          }),
        });
      }

      if (!tripActiveRef.current || tripIdRef.current !== tripId) return;
      if (!response.ok) {
        console.warn("⚠️ Location update failed:", response.status);
        if (response.status >= 500 || response.status === 429) {
          setIsNetworkOffline(true);
        }
      } else {
        lastSentFixRef.current = { tripId, timestamp: capturedAt };
        // Successful response - clear offline indicator and pending slot
        setIsNetworkOffline(false);
        latestOfflineCoordRef.current = null;
        // Fix 1: Live coordinate accepted; purge older queued points so stale ticks never fire 400
        clearOfflineQueue();
      }
    } catch (error: any) {
      if (!tripActiveRef.current || tripIdRef.current !== tripId) return;
      console.warn("⚠️ Error broadcasting location (buffering offline):", error);
      setIsNetworkOffline(true);
      const point: QueuedGpsPoint = {
        tripId: tripId || 'unknown',
        busId: resolvedBus,
        routeId: currentRouteId,
        lat: currentLocation.lat,
        lng: currentLocation.lng,
        accuracy,
        speed,
        heading: currentHeading,
        timestamp: currentIsoTimestamp,
        createdAtMs: Date.now(),
      };
      // Single-slot in-memory ref for next-tick / online immediate flush
      latestOfflineCoordRef.current = point;
      if (tripId) {
        enqueueOfflinePoint(point);
      }
    } finally {
      clearTimeout(timeoutId);
      if (inFlightLocationAbortRef.current === abortController) {
        inFlightLocationAbortRef.current = null;
      }
    }
  }, [selectedBusId]);

  const workerRef = useRef<Worker | null>(null);

  // Send location to /api/location/update every 3s via Web Worker background ticker (Fix 112).
  // Foreground resume rechecks GPS after mobile browsers suspend the page.
  useEffect(() => {
    if (!tripActive) {
      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
      }
      if (locationIntervalRef.current) {
        clearInterval(locationIntervalRef.current);
        locationIntervalRef.current = null;
      }
      return;
    }

    console.log("🚀 Starting background-resilient location broadcasting for active trip");

    // Send immediately
    broadcastLocation();

    let workerStarted = false;
    if (typeof window !== 'undefined' && typeof Worker !== 'undefined') {
      try {
        const worker = new Worker('/workers/driver-tracker-worker.js');
        worker.onmessage = (e) => {
          if (e.data === 'tick') {
            broadcastLocation();
          }
        };
        worker.onerror = () => {
          worker.terminate();
          workerRef.current = null;
          if (!locationIntervalRef.current) {
            locationIntervalRef.current = setInterval(broadcastLocation, 3000);
          }
        };
        worker.postMessage('start');
        workerRef.current = worker;
        workerStarted = true;
      } catch (err) {
        console.warn('⚠️ Web Worker ticker unavailable, falling back to setInterval:', err);
      }
    }

    if (!workerStarted) {
      locationIntervalRef.current = setInterval(broadcastLocation, 3000);
    }

    return () => {
      if (workerRef.current) {
        workerRef.current.postMessage('stop');
        workerRef.current.terminate();
        workerRef.current = null;
      }
      if (locationIntervalRef.current) {
        clearInterval(locationIntervalRef.current);
        locationIntervalRef.current = null;
      }
      inFlightLocationAbortRef.current?.abort();
      console.log("🛑 Location broadcasting stopped");
    };
  }, [tripActive, broadcastLocation]);

  // Comprehensive Mobile App Resume & Lock/Unlock Auto-Recovery
  useEffect(() => {
    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        console.log("📱 [MobileResume] Screen turned ON / App back in foreground — restoring state");

        // Immediately re-acquire wake lock if released by OS while sleeping
        if ('wakeLock' in navigator && tripActiveRef.current) {
          try {
            navigator.wakeLock.request('screen').then((lock) => {
              wakeLockRef.current = lock;
            }).catch(() => {});
          } catch (_) {}
        }

        // Reconnect WebSocket if disconnected during phone sleep
        if (wsClientRef.current) {
          try {
            wsClientRef.current.connect();
          } catch (_) { }
        }

        // Restart GPS watch if OS dropped it during screen off
        if (tripActiveRef.current) {
          if (watchIdRef.current === null || !isFreshBusFix(currentLocationRef.current?.capturedAt ?? 0)) {
            console.log("🔄 Re-starting location tracking after screen wake...");
            startLocationTracking();
          }
          // Send immediate location / heartbeat transmission upon return
          broadcastLocation();
        }
      }
    };

    const handleOnline = () => {
      console.log("🌐 [Network] Connectivity restored — flushing buffered location");
      setIsNetworkOffline(false);
      if (tripActiveRef.current) {
        if (tripIdRef.current) {
          flushOfflineQueue(tripIdRef.current).catch(() => {});
        }
        broadcastLocation();
      }
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('focus', handleResume);
    window.addEventListener('online', handleOnline);

    return () => {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('focus', handleResume);
      window.removeEventListener('online', handleOnline);
    };
  }, [broadcastLocation, startLocationTracking, flushOfflineQueue]);

  // CRIT-01: Auto-boarding removed. Boarding requires explicit manual driver confirmation
  // via handleMarkBoarded or digital QR pass verification. Automatic proximity-based
  // auto-pickup was falsely marking waiting students as boarded when buses drove past at speed.

  // Start trip button click -> opens selection card
  const handleStartTrip = () => {
    if (loading || tripActive) return;
    setShowStartTripModal(true);
    fetchAvailableBusesForSelection();
  };

  // Confirm selection in small card -> initiates trip directly on live location page
  const handleConfirmInitiateTrip = async () => {
    if (!currentUser || !selectedBusId || initiatingTrip) return;

    setInitiatingTrip(true);

    try {
      const res = await authApiFetch(currentUser, '/api/driver/initiate-trip', {
        method: 'POST',
        body: JSON.stringify({
          busId: selectedBusId,
          shift: selectedShift,
          deviceId: getOrCreateDeviceId(),
        }),
      });

      if (res.ok) {
        const data = await res.json();
        manuallyEndedTripRef.current = false;
        setTripActive(true);
        setTripViewMode('map');
        setIsFullScreenMap(true);
        setTripId(data.tripId);
        setShowStartTripModal(false);

        // Sync bus and route details
        const dashRes = await authApiFetch(currentUser, '/api/driver/dashboard-data');
        if (dashRes.ok) {
          const dashData = await dashRes.json();
          if (dashData.bus) setBusData(dashData.bus);
          if (dashData.route) setRouteData(dashData.route);
          const currentBusId = selectedBusId || dashData.bus?.busId || dashData.bus?.id || resolvedBusIdRef.current;
          if (dashData.activeRoster && currentBusId && typeof window !== 'undefined') {
            try {
              localStorage.setItem(`itms_offline_roster_${currentBusId}`, JSON.stringify(dashData.activeRoster));
            } catch (rosterErr) {
              console.warn('[OfflineRoster] Failed to cache roster on trip start:', rosterErr);
            }
          }
        }

        const defaultLat = 26.2019;
        const defaultLng = 91.8615;
        if (!currentLocation) {
          setCurrentLocation({ lat: defaultLat, lng: defaultLng, accuracy: 500, isFallback: true } as any);
          setAccuracy(500);
        }

        startLocationTracking();

        if (!currentLocation || (currentLocation as any).isFallback) {
          addToast(`🚀 Trip started! Waiting for authentic device GPS fix before broadcasting.`, 'warning');
        } else {
          addToast(`🚀 Trip started successfully for ${selectedShift} shift!`, 'success');
        }
      } else {
        const err = await res.json();
        addToast(err.error || 'Failed to start trip', 'error');
        fetchAvailableBusesForSelection();
      }
    } catch (e) {
      console.error('Error starting trip:', e);
      addToast('Network error starting trip', 'error');
    } finally {
      setInitiatingTrip(false);
    }
  };

  // End trip
  const handleEndTrip = async () => {
    if (loading) return;
    const targetBusId = busData?.busId || busData?.id || selectedBusId;

    if (!currentUser || !targetBusId) {
      addToast("Missing required bus or user session to end trip", "error");
      return;
    }

    try {
      setLoading(true);
      const idToken = await currentUser.getIdToken();
      console.log("🏁 Ending trip with data:", {
        busId: targetBusId,
        routeId: routeData?.routeId || routeData?.id,
        driverUid: currentUser.uid
      });

      // Add timeout to prevent infinite loading
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000); // 15s timeout

      try {
        const response = await fetch("/api/driver/end-journey-v2", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            idToken,
            busId: targetBusId,
            tripId: tripId || undefined,
            routeId: routeData?.routeId || routeData?.id,
          }),
          signal: controller.signal,
        });
        clearTimeout(timeoutId);

        let result;
        try {
          const text = await response.text();
          result = text ? JSON.parse(text) : {};
        } catch (e) {
          console.warn("Failed to parse response as JSON", e);
          result = {};
        }

        if (!response.ok || result?.success !== true) {
          console.error("❌ End trip API failed:", result?.error);
          throw new Error(result?.error || result?.message || `Failed to end trip (${response.status})`);
        }

        // Response is OK
        console.log("✅ End trip API returned success");

        // CRITICAL: Set flag to prevent checkActiveTrip from overriding
        manuallyEndedTripRef.current = true;
        stopLocationTracking();
        clearOfflineQueue();

        // IMPORTANT: Set states immediately
        setTripActive(false);
        setTripId(null);
        setCurrentLocation(null);
        setWaitingFlags([]);

        // Auto-exit fullscreen when trip ends
        setIsFullScreenMap(false);

        addToast(`Trip for ${formatIdForDisplay(busData?.busId || 'Bus')} ended successfully! 🏁`, "success");

        // Clear the bus marker
        console.log("🗺️ Clearing map markers and resetting view");

        console.log("✅ Trip ended - map cleared (broadcast sent server-side)");

        // Ensure UI updates by forcing a small delay if needed or just letting React handle it

      } catch (fetchError: any) {
        clearTimeout(timeoutId);
        if (fetchError.name === 'AbortError') {
          throw new Error("Request timed out. Please try again.");
        }
        throw fetchError;
      }

      console.log("✅ Trip ended successfully. Ready for next trip.");

    } catch (error: any) {
      console.error("❌ Error ending trip:", error);
      addToast("Failed to end trip: " + error.message, "error");

      // Even on error, if it was a timeout/network issue, we might want to force stop locally
      // to render the UI usable again. But safer to let user retry.
    } finally {
      // Small delay to ensure state updates propagate before removing loading screen
      setTimeout(() => setLoading(false), 500);
    }
  };

  // Acknowledge waiting flag - updates status but keeps flag visible until pickup
  const handleAcknowledgeFlag = async (flagId: string) => {
    try {
      const idToken = await currentUser?.getIdToken();
      const response = await fetch("/api/driver/ack-flag", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          idToken,
          flagId,
        }),
      });

      if (response.ok) {
        // Update status to acknowledged but DON'T remove from list
        // Flag will be removed when distance closes to near zero
        setWaitingFlags((prev) =>
          prev.map((flag) =>
            flag.id === flagId
              ? { ...flag, status: 'acknowledged' as const }
              : flag
          )
        );
        addToast("Flag acknowledged - student location tracked until pickup", "success");
      }
    } catch (error) {
      console.error("Error acknowledging flag:", error);
    }
  };

  // Mark student as boarded
  const handleMarkBoarded = useCallback(async (studentId: string) => {
    try {
      const idToken = await currentUser?.getIdToken();
      const response = await fetch("/api/driver/mark-boarded", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          idToken,
          flagId: studentId,
        }),
      });

      if (response.ok) {
        setWaitingFlags((prev) => prev.filter((flag) => flag.id !== studentId));
        addToast("Student marked as boarded", "success");
      }
    } catch (error) {
      console.error("Error marking student as boarded:", error);
      addToast("Failed to mark student as boarded", "error");
    }
  }, [currentUser, addToast]);

  // Memoized waiting students list with Haversine distance to prevent heavy recalculations on every render frame
  const formattedWaitingStudents = useMemo(() => {
    if (!waitingFlags || waitingFlags.length === 0) return [];
    const curLat = currentLocation?.lat;
    const curLng = currentLocation?.lng;

    return waitingFlags
      .map((flag) => {
        const targetLat = flag.stop_lat || flag.lat;
        const targetLng = flag.stop_lng || flag.lng;
        let distance: number | undefined = undefined;

        if (curLat && curLng && targetLat && targetLng) {
          const R = 6371; // km
          const dLat = ((targetLat - curLat) * Math.PI) / 180;
          const dLon = ((targetLng - curLng) * Math.PI) / 180;
          const a =
            Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos((curLat * Math.PI) / 180) *
              Math.cos((targetLat * Math.PI) / 180) *
              Math.sin(dLon / 2) *
              Math.sin(dLon / 2);
          const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
          distance = R * c;
        }

        return {
          ...flag,
          distance,
          stop_lat: targetLat,
          stop_lng: targetLng,
          accuracy: 50,
          stop_name: flag.stop_name || undefined,
          status: flag.status as 'waiting' | 'acknowledged' | 'boarded' | 'raised',
        };
      })
      .sort((a, b) => (a.distance ?? 9999) - (b.distance ?? 9999));
  }, [waitingFlags, currentLocation?.lat, currentLocation?.lng]);


  if (loading && !busData) {
    return (
      <div className="flex-1 w-full h-full overflow-hidden bg-slate-50 dark:bg-[#0A0D16] p-4 text-slate-900 dark:text-white flex items-center justify-center">
        <div className="w-full max-w-sm rounded-3xl bg-white/5 p-6 animate-pulse space-y-4">
          <div className="h-16 bg-white/5 rounded-2xl" />
          <div className="h-48 bg-white/5 rounded-2xl" />
        </div>
      </div>
    );
  }

  // Zero-Wait Handover Architecture:
  // Drivers are never locked out by stale locks or multi-device conflicts. Broadcaster authority hands over cleanly.

  return (
    <LocationPermissionGate role="driver">
      <ErrorBoundary>
        <div className="flex-1 w-full h-full max-h-full overflow-hidden bg-slate-50 dark:bg-[#0A0D16] text-slate-900 dark:text-white font-sans flex flex-col">
        {/* WAIT REQUEST OVERLAY */}
        {activeWaitRequest && (
          <div className="fixed inset-0 z-[10001] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in zoom-in duration-200">
            <Card className="max-w-md w-full border-0 shadow-2xl bg-white dark:bg-gray-900 rounded-3xl overflow-hidden relative">
              {sendingResponse && (
                <div className="absolute inset-0 bg-white/50 dark:bg-black/50 z-10 flex items-center justify-center">
                  <Loader2 className="w-10 h-10 animate-spin text-blue-600" />
                </div>
              )}

              <div className="relative p-6 pb-8 bg-gradient-to-r from-purple-600 to-blue-600">
                <div className="absolute inset-0 bg-[url('/noise.png')] opacity-20" />

                {/* Animated Timer Ring */}
                <div className="absolute top-4 right-4 w-12 h-12 rounded-full border-4 border-white/30 flex items-center justify-center">
                  <span className="text-xl font-bold text-white">{waitRequestTimer}</span>
                  <svg className="absolute inset-0 w-full h-full -rotate-90">
                    <circle
                      className="text-white"
                      strokeWidth="4"
                      strokeDasharray={100}
                      strokeDashoffset={100 - (waitRequestTimer / 10) * 100}
                      strokeLinecap="round"
                      stroke="currentColor"
                      fill="transparent"
                      r="20" cx="24" cy="24"
                    />
                  </svg>
                </div>

                <div className="relative z-10 mt-4">
                  <div className="w-16 h-16 bg-white rounded-full flex items-center justify-center shadow-lg mb-4 mx-auto animate-bounce">
                    <img
                      src={`https://api.dicebear.com/7.x/avataaars/svg?seed=${activeWaitRequest.studentName}`}
                      alt={activeWaitRequest.studentName}
                      className="w-12 h-12 rounded-full"
                    />
                  </div>
                  <h2 className="text-2xl font-bold text-center text-white mb-1">
                    {activeWaitRequest.studentName}
                  </h2>
                  <p className="text-blue-100 text-center text-sm font-medium uppercase tracking-wide">
                    Waiting Request • <span className="text-white font-bold">{activeWaitRequest.stop_name}</span>
                  </p>
                  <p className="text-white/80 text-center text-xs mt-2">
                    Bus is nearby! Waiting for you to accept...
                  </p>
                </div>
              </div>

              <CardContent className="p-6 pt-8 -mt-6 bg-white dark:bg-gray-900 rounded-t-3xl relative z-0">
                <p className="text-center text-gray-600 dark:text-gray-400 mb-6 font-medium">
                  Has stopped near {activeWaitRequest.stop_name}. Can you wait 2 minutes?
                </p>

                <div className="grid grid-cols-2 gap-4">
                  <Button
                    onClick={() => handleRespondToWaitRequest('rejected')}
                    variant="outline"
                    className="h-14 rounded-xl border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700 hover:border-red-300 font-bold text-lg"
                  >
                    Reject
                  </Button>
                  <Button
                    onClick={() => handleRespondToWaitRequest('accepted')}
                    className="h-14 rounded-xl bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-600 hover:to-emerald-700 text-white font-bold text-lg shadow-lg shadow-green-500/30"
                  >
                    Accept
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        )}
        {/* Active Trip Mode: Display Driver Cockpit HUD or Interactive Live Map */}
        {tripActive ? (
          <div className="flex-1 w-full h-full flex flex-col min-h-0 relative overflow-hidden bg-slate-50 dark:bg-[#0a0f1f]">
            {/* Static ambient gradient — zero blur filter */}
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background:
                  'radial-gradient(600px circle at 10% 10%, rgba(37,99,235,0.10), transparent 60%), radial-gradient(600px circle at 90% 90%, rgba(79,70,229,0.10), transparent 60%)',
              }}
            />

            {/* Standardized Active Trip Header Bar */}
            <div className="relative z-20 px-3 sm:px-6 pt-3 pb-2.5 flex items-center justify-between gap-3 border-b border-white/10 bg-slate-50 dark:bg-[#0a0f1f]/90 backdrop-blur-md shrink-0">
              {/* Left: Live Broadcast Pulse */}
              <div className="flex items-center gap-2.5">
                <span className="relative flex h-3 w-3">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-3 w-3 bg-emerald-500 shadow-sm shadow-emerald-500/50"></span>
                </span>
                <div className="flex flex-col">
                  <span className="text-[11px] font-black text-emerald-400 tracking-widest uppercase flex items-center gap-1.5">
                    Live GPS Broadcast
                  </span>
                  <span className="text-[9px] text-slate-400 font-mono">
                    AdtU ITMS Engine • {accuracy ? `±${Math.round(accuracy)}m` : '3s Broadcast'}
                  </span>
                </div>
              </div>

              {/* Right: Integrated Segmented Switcher (Cockpit vs Map) */}
              <div className="flex items-center gap-1 p-1 rounded-xl bg-[#0c101d] border border-white/10 shadow-inner">
                <button
                  type="button"
                  onClick={() => setTripViewMode('cockpit')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                    tripViewMode === 'cockpit'
                      ? 'bg-blue-600 text-white shadow-md shadow-blue-600/30 font-black'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <Activity className="w-3.5 h-3.5" />
                  <span>Cockpit</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTripViewMode('map')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                    tripViewMode === 'map'
                      ? 'bg-blue-600 text-white shadow-md shadow-blue-600/30 font-black'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <MapPin className="w-3.5 h-3.5" />
                  <span>Live Map</span>
                </button>
              </div>
            </div>

            {/* View Mode 1: Cockpit HUD */}
            {tripViewMode === 'cockpit' ? (
              <div className="flex-1 w-full min-h-0 overflow-y-auto px-3 sm:px-6 py-3 space-y-3.5 custom-scrollbar flex flex-col justify-between">
                <div className="space-y-3.5">
                  {/* Hero Vehicle & Speedometer Card */}
                  <div className="bg-[#0c101d]/90 backdrop-blur-xl border border-white/10 rounded-2xl sm:rounded-3xl p-4 sm:p-5 shadow-xl relative overflow-hidden">
                    <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-blue-500 via-cyan-400 to-indigo-500" />
                    
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                      {/* Left: Bus & Corridor Details */}
                      <div className="space-y-2">
                        <div className="flex items-center gap-2.5">
                          <div className="p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-400">
                            <Bus className="h-5 w-5" />
                          </div>
                          <div>
                            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Active Vehicle</p>
                            <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight">
                              Bus {formatIdForDisplay(busData?.busNumber || busData?.bus_number || 'N/A')}
                            </h2>
                          </div>
                        </div>

                        <div className="p-3 rounded-xl bg-white/[0.02] border border-white/5 flex items-center justify-between">
                          <div className="truncate mr-2">
                            <p className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">Corridor</p>
                            <p className="text-xs sm:text-sm font-bold text-blue-400 truncate">
                              {routeData?.routeName || routeData?.route_name || 'Active Transit Corridor'}
                            </p>
                          </div>
                          <span className="shrink-0 text-[10px] font-semibold px-2.5 py-0.5 rounded-full bg-blue-500/10 text-blue-400 border border-blue-500/20">
                            {busData?.shift || selectedShift || 'Regular'} Shift
                          </span>
                        </div>
                      </div>

                      {/* Right: Modern Digital Speedometer */}
                      <div className="p-3 sm:p-4 rounded-xl sm:rounded-2xl bg-gradient-to-br from-blue-950/20 to-slate-900/60 border border-white/10 flex items-center justify-between">
                        <div>
                          <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                            <Activity className="w-3.5 h-3.5 text-blue-400" />
                            <span>Current Speed</span>
                          </p>
                          <div className="flex items-baseline gap-1.5 mt-1">
                            <span className="text-3xl sm:text-4xl font-black text-white font-mono tracking-tight">
                              {speed ? Math.round(speed) : 0}
                            </span>
                            <span className="text-xs font-bold text-blue-400">km/h</span>
                          </div>
                        </div>

                        <div className="text-right space-y-1">
                          <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
                            speed && speed > 55
                              ? "bg-amber-500/10 text-amber-400 border border-amber-500/20"
                              : "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                          }`}>
                            {speed && speed > 55 ? "Slow Down" : "Safe Speed"}
                          </span>
                          <p className="text-[9px] text-slate-500 font-mono">
                            Assam Transit Corridor
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Waiting Students Queue Card */}
                  <div className="bg-[#0c101d]/90 backdrop-blur-xl border border-white/10 rounded-2xl sm:rounded-3xl p-4 sm:p-5 shadow-xl flex flex-col">
                    <div className="flex items-center justify-between mb-3">
                      <div className="flex items-center gap-2">
                        <Users className="w-4 h-4 text-amber-400" />
                        <h3 className="text-xs font-black text-white uppercase tracking-wider">
                          Waiting Students Queue ({formattedWaitingStudents.length})
                        </h3>
                      </div>
                      {formattedWaitingStudents.length > 0 ? (
                        <span className="text-[10px] font-bold text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded-full border border-amber-500/20">
                          Live Pickup Queue
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
                          Corridor Clear
                        </span>
                      )}
                    </div>

                    <div className="space-y-2 overflow-y-auto max-h-[35vh] pr-1">
                      {formattedWaitingStudents.length === 0 ? (
                        <div className="py-8 px-4 flex flex-col items-center justify-center text-center rounded-2xl bg-white/[0.02] border border-white/5">
                          <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 flex items-center justify-center mb-3 shadow-inner">
                            <CheckCircle className="w-6 h-6" />
                          </div>
                          <p className="text-sm font-bold text-white">All Corridor Stops Clear</p>
                          <p className="text-xs text-slate-400 mt-1 max-w-sm leading-relaxed">
                            No students are currently signaling for pickup along {routeData?.routeName || 'this corridor'}. Student pickup requests will alert you with audio chimes.
                          </p>
                        </div>
                      ) : (
                        formattedWaitingStudents.map((st) => (
                          <div
                            key={st.id}
                            className="bg-white/[0.03] border border-white/10 rounded-2xl p-3 sm:p-3.5 flex items-center justify-between gap-3 hover:bg-white/[0.05] transition-all"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-black text-white truncate">
                                  {st.student_name || 'Student'}
                                </span>
                                {st.status === 'acknowledged' && (
                                  <span className="text-[9px] font-bold text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded border border-emerald-500/20">
                                    Acked
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-slate-400 flex items-center gap-1 mt-0.5 truncate">
                                <MapPin className="w-3 h-3 shrink-0 text-blue-400" />
                                <span>{st.stop_name || 'Corridor Stop'}</span>
                              </p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              {st.status !== 'acknowledged' && st.status !== 'boarded' && (
                                <Button
                                  size="sm"
                                  onClick={() => handleAcknowledgeFlag(st.student_uid || st.studentUid || st.id)}
                                  className="bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs h-9 px-3 rounded-xl border border-amber-400/30 cursor-pointer active:scale-95 shadow-sm"
                                >
                                  Ack
                                </Button>
                              )}
                              <Button
                                size="sm"
                                onClick={() => handleMarkBoarded(st.student_uid || st.studentUid || st.id)}
                                className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs h-9 px-3 rounded-xl border border-emerald-400/30 cursor-pointer active:scale-95 shadow-sm"
                              >
                                Boarded
                              </Button>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>

                {/* Bottom Action Area */}
                <div className="space-y-2.5 pt-3 border-t border-white/10">
                  <div className="grid grid-cols-2 gap-3">
                    <Button
                      onClick={() => setIsScannerOpen(true)}
                      className="h-14 bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 text-white rounded-2xl font-black text-base flex items-center justify-center gap-2 shadow-lg shadow-blue-500/25 active:scale-95 transition-all border border-blue-400/30 cursor-pointer"
                    >
                      <Scan className="w-5 h-5" />
                      <span>Scan Pass</span>
                    </Button>
                    <Button
                      onClick={() => setShowEndTripConfirm(true)}
                      className="h-14 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white rounded-2xl font-black text-base flex items-center justify-center gap-2 shadow-lg shadow-red-600/30 active:scale-95 transition-all border border-red-500/30 cursor-pointer"
                    >
                      <StopCircle className="w-5 h-5" />
                      <span>End Trip</span>
                    </Button>
                  </div>

                  <Button
                    onClick={() => setTripViewMode('map')}
                    variant="outline"
                    className="w-full h-11 bg-white/5 border-white/10 hover:bg-white/10 text-slate-300 hover:text-white font-bold text-xs rounded-xl cursor-pointer flex items-center justify-center gap-2"
                  >
                    <MapPin className="w-4 h-4 text-blue-400" />
                    <span>Switch to Interactive Live Map View</span>
                  </Button>
                </div>
              </div>
            ) : (
              /* View Mode 2: Interactive Live Map */
              <div className="flex-1 w-full h-full min-h-[420px] relative flex flex-col">
                <LiveTrackingDriverMap
                  driverLocation={currentLocation}
                  waitingStudents={formattedWaitingStudents}
                  tripActive={true}
                  busNumber={busData?.busNumber || busData?.bus_number}
                  routeName={routeData?.routeName || routeData?.route_name}
                  speed={speed}
                  accuracy={accuracy}
                  onQrScan={() => setIsScannerOpen(true)}
                  onAcknowledgeStudent={handleAcknowledgeFlag}
                  onMarkBoarded={handleMarkBoarded}
                  isFullScreen={true}
                  onToggleFullScreen={() => {}}
                  showStatsOnMobile={true}
                  primaryActionLabel="End Trip"
                  primaryActionColor="red"
                  onPrimaryAction={() => setShowEndTripConfirm(true)}
                  onSwitchToCockpit={() => setTripViewMode('cockpit')}
                />
              </div>
            )}
          </div>
        ) : (
          /* Inactive Mode: Show Start Trip card centered, unscrollable */
          <div className="w-full h-full flex-1 flex items-center justify-center p-3 sm:p-6 overflow-hidden animate-fade-in">
            <div className="w-full max-w-sm sm:max-w-md mx-auto rounded-3xl border border-gray-200/60 dark:border-white/10 bg-white/80 dark:bg-[#12141c]/90 backdrop-blur-xl shadow-xl p-5 sm:p-8 text-center flex flex-col items-center">
              <div className="w-16 h-16 rounded-2xl bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center mb-4">
                <Bus className="h-8 w-8" />
              </div>

              <h1 className="text-xl sm:text-2xl font-bold text-gray-900 dark:text-white tracking-tight">Start Your Trip</h1>
              <p className="text-xs sm:text-sm text-gray-500 dark:text-gray-400 mt-1 font-medium">Ready to broadcast live location to students</p>

              <div className="w-full my-6 p-4 rounded-2xl bg-gray-50/70 dark:bg-white/[0.03] border border-gray-100 dark:border-white/5 space-y-3 text-left">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-500 dark:text-gray-400 font-medium">Assigned Bus</span>
                  <span className="text-sm font-bold text-gray-900 dark:text-white">{busData?.busNumber || busData?.bus_number || 'Bus Assigned'}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-500 dark:text-gray-400 font-medium">Assigned Route</span>
                  <span className="text-sm font-bold text-gray-900 dark:text-white truncate max-w-[200px]">{routeData?.routeName || routeData?.route_name || 'Campus Corridor'}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-500 dark:text-gray-400 font-medium">Shift</span>
                  <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400">
                    {busData?.shift || 'Scheduled'}
                  </span>
                </div>
              </div>

              <Button
                onClick={handleStartTrip}
                disabled={loading}
                className="w-full py-3.5 h-auto text-base font-bold rounded-2xl bg-blue-600 hover:bg-blue-700 text-white shadow-lg shadow-blue-500/20 active:scale-[0.98] transition-all cursor-pointer flex items-center justify-center gap-2"
              >
                <PlayCircle className="h-5 w-5" />
                <span>Start Trip</span>
              </Button>

              <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-3 font-medium">
                Telemetry and GPS broadcast begin immediately upon start
              </p>
            </div>
          </div>
        )}

        {/* Browser Compatibility Banner */}
        <BrowserCompatibilityBanner />

        {/* Reconnecting Network Banner */}
        {tripActive && isNetworkOffline && (
          <div className="fixed top-16 left-0 right-0 z-[9999] mx-auto max-w-md px-4 pointer-events-none">
            <div className="bg-amber-500/95 text-white text-xs font-semibold px-4 py-2.5 rounded-2xl shadow-xl flex items-center justify-center gap-2 backdrop-blur-md border border-white/20 animate-pulse pointer-events-auto">
              <AlertCircle className="w-4 h-4 shrink-0 text-white" />
              <span>Reconnecting network — trip still active</span>
            </div>
          </div>
        )}

        {/* PWA Install Prompt */}
        <PWAInstallPrompt />

        {/* Notification Permission Banner */}


        {/* Fullscreen overlay to cover navbar when scanner is open */}
        {isScannerOpen && isFullScreenMap && (
          <div className="fixed inset-0 z-[10001] bg-black/60 backdrop-blur-sm pointer-events-none" />
        )}

        <BusPassScannerModal
          isOpen={isScannerOpen}
          onClose={() => setIsScannerOpen(false)}
          onScanSuccess={(result) => {
            // Toast removed as per request
          }}
        />

        {/* END TRIP CONFIRMATION MODAL */}
        {showEndTripConfirm && (
          <div className="fixed inset-0 z-[10003] flex items-center justify-center p-4 bg-black/70 backdrop-blur-md animate-in fade-in duration-200">
            <Card className="max-w-sm w-full border border-white/10 bg-[#0c101d] text-white rounded-3xl overflow-hidden shadow-2xl relative">
              <div className="p-6 text-center space-y-4">
                <div className="w-16 h-16 mx-auto rounded-2xl bg-red-500/10 border border-red-500/20 text-red-400 flex items-center justify-center">
                  <StopCircle className="w-8 h-8" />
                </div>
                <div>
                  <h3 className="text-xl font-black text-white">End Current Trip?</h3>
                  <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                    This will finalize stop dwell proofs, stop live GPS broadcasting for <span className="text-white font-bold">Bus {formatIdForDisplay(busData?.busNumber || busData?.bus_number || 'N/A')}</span>, and release the bus session.
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-3 pt-2">
                  <Button
                    onClick={() => setShowEndTripConfirm(false)}
                    variant="outline"
                    className="h-12 rounded-xl bg-white/5 border-white/10 text-slate-300 hover:text-white hover:bg-white/10 font-bold text-sm cursor-pointer"
                  >
                    Cancel
                  </Button>
                  <Button
                    onClick={() => {
                      setShowEndTripConfirm(false);
                      handleEndTrip();
                    }}
                    disabled={loading}
                    className="h-12 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white font-bold text-sm shadow-lg shadow-red-600/30 cursor-pointer"
                  >
                    {loading ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : "Yes, End Trip"}
                  </Button>
                </div>
              </div>
            </Card>
          </div>
        )}

        {/* START TRIP SELECTION MODAL / CARD */}
        {showStartTripModal && !tripActive && (
          <div className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-black/60">
            <Card className="w-full max-w-md bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 shadow-lg rounded-2xl overflow-hidden">
              <CardHeader className="bg-emerald-600 text-white p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="p-2 bg-white/20 rounded-xl">
                      <Bus className="h-5 w-5 text-white" />
                    </div>
                    <div>
                      <CardTitle className="text-lg font-bold text-white">Start New Trip</CardTitle>
                      <p className="text-xs text-emerald-100 font-normal">Select bus & shift to begin tracking</p>
                    </div>
                  </div>
                  <button
                    onClick={() => setShowStartTripModal(false)}
                    className="p-1 rounded-full hover:bg-white/20 text-white/80 hover:text-white transition-colors"
                  >
                    <XCircle className="h-5 w-5" />
                  </button>
                </div>
              </CardHeader>

              <CardContent className="p-5 space-y-5">
                {/* BUS SELECTION */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 flex items-center gap-1.5">
                    <Bus className="h-4 w-4 text-emerald-600" />
                    Select Bus
                  </label>

                  {fetchingBuses ? (
                    <div className="flex items-center justify-center p-3 bg-gray-50 dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700">
                      <Loader2 className="h-4 w-4 text-emerald-600 animate-spin mr-2" />
                      <span className="text-xs text-gray-500">Loading buses...</span>
                    </div>
                  ) : availableBuses.length > 0 ? (
                    <select
                      value={selectedBusId}
                      onChange={(e) => setSelectedBusId(e.target.value)}
                      className="w-full px-3 py-2.5 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl text-sm font-medium text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    >
                      {availableBuses.map((bus: any) => {
                        const isInTrip = !!bus.isInTrip || !!bus.is_in_trip;
                        return (
                          <option key={bus.id} value={bus.id}>
                            Bus {bus.bus_number || bus.busNumber} — {bus.route_name || bus.routeName || 'Standard Route'}
                            {isInTrip ? ' 🔄 (Ready for Handover)' : ''}
                          </option>
                        );
                      })}
                    </select>
                  ) : (
                    <div className="p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-xl text-xs text-amber-700 dark:text-amber-400">
                      No active buses found. Defaulting to assigned bus.
                    </div>
                  )}
                </div>

                {/* SHIFT SELECTION */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 flex items-center gap-1.5">
                    <Clock className="h-4 w-4 text-emerald-600" />
                    Select Shift
                  </label>

                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setSelectedShift('Morning')}
                      className={`flex items-center justify-center gap-2 p-3 rounded-xl font-medium text-sm border ${selectedShift === 'Morning'
                          ? 'bg-amber-500 text-white border-amber-500 font-semibold'
                          : 'bg-gray-50 dark:bg-gray-800 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-700'
                        }`}
                    >
                      <Sun className="h-4 w-4" />
                      Morning Shift
                    </button>

                    <button
                      type="button"
                      onClick={() => setSelectedShift('Evening')}
                      className={`flex items-center justify-center gap-2 p-3 rounded-xl font-medium text-sm border ${selectedShift === 'Evening'
                          ? 'bg-indigo-600 text-white border-indigo-600 font-semibold'
                          : 'bg-gray-50 dark:bg-gray-800 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-700'
                        }`}
                    >
                      <Moon className="h-4 w-4" />
                      Evening Shift
                    </button>
                  </div>
                </div>

                {/* ACTION BUTTONS */}
                <div className="flex items-center gap-3 pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setShowStartTripModal(false)}
                    className="flex-1 py-5 rounded-xl font-medium border-gray-300 dark:border-gray-700"
                  >
                    Cancel
                  </Button>

                  <Button
                    type="button"
                    onClick={handleConfirmInitiateTrip}
                    disabled={initiatingTrip || !selectedBusId}
                    className="flex-1 py-5 rounded-xl font-semibold bg-emerald-600 hover:bg-emerald-700 text-white"
                  >
                    {initiatingTrip ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin mr-2" />
                        Initiating...
                      </>
                    ) : (
                      <>
                        <PlayCircle className="h-4 w-4 mr-2" />
                        Confirm & Start
                      </>
                    )}
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        )}
      </div>
    </ErrorBoundary>
    </LocationPermissionGate>
  );
}
