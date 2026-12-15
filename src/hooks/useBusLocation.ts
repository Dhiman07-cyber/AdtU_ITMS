import { WebSocketClient } from '@/domains/realtime/ws-client';
import { getClientWsUrl } from '@/domains/realtime';
import { decideLocationPacket, parseTimestampMs } from '@/domains/realtime/location-packet-guard';
import { isValidLatLng } from '@/lib/maps/location-display-guards';
import { useEffect, useRef, useState } from 'react';

interface BusLocation {
  busId: string;
  driverUid: string;
  lat: number;
  lng: number;
  speed: number;
  heading: number;
  accuracy?: number;
  timestamp: string;
  tripId?: string;
}

export const useBusLocation = (busId: string, token?: string | null, externalClient?: WebSocketClient | null) => {
  const [currentLocation, setCurrentLocation] = useState<BusLocation | null>(null);
  const historyRef = useRef<BusLocation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const isMountedRef = useRef(true);
  const clientRef = useRef<WebSocketClient | null>(null);

  const isTripActiveRef = useRef(true);
  const lastTimestampRef = useRef<number>(0);
  // Tracks the authoritative tripId for the current tracking session.
  // Packets from a different tripId are rejected to prevent stale-data resurrection.
  const activeTripIdRef = useRef<string | null>(null);
  // tripId of the most recently *ended* trip. Packets claiming this tripId are
  // dead forever — they must never resurrect a location after trip_ended.
  const endedTripIdRef = useRef<string | null>(null);

  const applyIncomingLocation = (newLocation: BusLocation) => {
    if (!isMountedRef.current) return;
    const lat = Number(newLocation.lat);
    const lng = Number(newLocation.lng);
    if (!isValidLatLng(lat, lng)) return;

    const decision = decideLocationPacket(
      { tripId: newLocation.tripId, timestamp: newLocation.timestamp },
      {
        isTripActive: isTripActiveRef.current,
        activeTripId: activeTripIdRef.current,
        endedTripId: endedTripIdRef.current,
        lastTimestampMs: lastTimestampRef.current,
      }
    );

    if (!decision.apply) {
      console.warn('[useBusLocation] Rejected packet:', decision.rejectReason, {
        received: newLocation.tripId,
      });
      return;
    }

    isTripActiveRef.current = decision.isTripActive;
    activeTripIdRef.current = decision.activeTripId;
    endedTripIdRef.current = decision.endedTripId;
    lastTimestampRef.current = decision.lastTimestampMs;

    const cleanLocation: BusLocation = {
      ...newLocation,
      lat,
      lng,
      speed: Number(newLocation.speed || 0),
      heading: Number(newLocation.heading || 0),
      timestamp: new Date(decision.incomingTsMs).toISOString(),
    };

    setCurrentLocation(cleanLocation);
    // Fix 12: Cap sliding window ring buffer to 100 points for 24-hour continuous trip endurance
    historyRef.current = [...historyRef.current, cleanLocation].slice(-100);
    setLoading(false);
    // E2E observability hook (dev only): mirrors the post-guard state the map
    // effect consumes, so automated tests can assert the marker would move.
    if (typeof window !== 'undefined') {
      (window as any).__itmsLastBusLocation = { ...cleanLocation, appliedAtMs: Date.now() };
      (window as any).__itmsBusLocationHistory = ((window as any).__itmsBusLocationHistory || []).concat([cleanLocation]).slice(-100);
    }
  };

  const handleBusLocationUpdate = (locationData: any) => {
    if (!locationData || !isMountedRef.current) return;

    const data = locationData.payload || locationData;
    const eventType = data.event || locationData.event || data.type || locationData.type;

    if (eventType === 'trip_started' || eventType === 'TRIP_STARTED' || data.status === 'active') {
      isTripActiveRef.current = true;
      endedTripIdRef.current = null;
      activeTripIdRef.current = data.tripId || data.trip_id || null;
      lastTimestampRef.current = 0;
      return;
    }

    if (eventType === 'trip_ended' || eventType === 'TRIP_ENDED' || data.status === 'ended') {
      const ended = data.tripId || data.trip_id;
      if (ended && activeTripIdRef.current && activeTripIdRef.current !== ended) return;
      isTripActiveRef.current = false;
      // Tombstone the ended trip: any later packet still carrying this tripId
      // is stale and must be rejected.
      endedTripIdRef.current = data.tripId || data.trip_id || activeTripIdRef.current || null;
      activeTripIdRef.current = null;
      lastTimestampRef.current = 0;
      setCurrentLocation(null);
      if (typeof window !== 'undefined') {
        (window as any).__itmsLastBusLocation = null;
        (window as any).__itmsMarkerPosition = null;
      }
      return;
    }

    const lat = Number(data.lat);
    const lng = Number(data.lng);
    if (isNaN(lat) || isNaN(lng) || (lat === 0 && lng === 0)) return;

    const newLocation: BusLocation = {
      busId: data.busId || busId,
      driverUid: data.driverUid || '',
      lat,
      lng,
      speed: data.speed !== undefined ? Number(data.speed) : 0,
      heading: data.heading !== undefined ? Number(data.heading) : 0,
      accuracy: data.accuracy !== undefined ? Number(data.accuracy) : undefined,
      timestamp: data.timestamp ?? data.ts,
      tripId: data.tripId || data.trip_id || undefined,
    };
    applyIncomingLocation(newLocation);
  };

  // The student page owns HTTP reconciliation when it supplies a shared client.
  const sharedClientMode = externalClient !== undefined;
  useEffect(() => {
    isMountedRef.current = true;
    lastTimestampRef.current = 0;
    activeTripIdRef.current = null;
    endedTripIdRef.current = null;

    if (!busId) {
      setCurrentLocation(null);
      historyRef.current = [];
      setLoading(false);
      return;
    }
    setCurrentLocation(null);
    historyRef.current = [];
    setLoading(!sharedClientMode);
    if (sharedClientMode) return () => { isMountedRef.current = false; };

    let isSubscribed = true;

    fetch(`/api/student/trip-status?busId=${encodeURIComponent(busId)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!isSubscribed) return;

        if (data?.tripActive) {
          isTripActiveRef.current = true;
          const tripId = data.tripData?.tripId || data.tripData?.trip_id || null;
          if (tripId) activeTripIdRef.current = tripId;

          const loc = data.tripData?.current_location;
          if (loc && loc.lat && loc.lng) {
            handleBusLocationUpdate({
              busId: loc.busId || busId,
              driverUid: loc.driverUid || data.tripData?.driverUid || '',
              lat: Number(loc.lat),
              lng: Number(loc.lng),
              speed: loc.speed || 0,
              heading: loc.heading || 0,
              accuracy: loc.accuracy,
              timestamp: loc.timestamp,
              tripId: tripId ?? undefined,
            });
          }
        } else if (data && !data.tripActive) {
          isTripActiveRef.current = false;
          activeTripIdRef.current = null;
          // HTTP fallback: clear location globals if trip is confirmed ended.
          // The WS trip_ended event is the primary path, but if it is delayed
          // or missed the HTTP poll must act as the safety net.
          setCurrentLocation(null);
          if (typeof window !== 'undefined') {
            (window as any).__itmsLastBusLocation = null;
            (window as any).__itmsMarkerPosition = null;
          }
        }

        if (isSubscribed) setLoading(false);
      })
      .catch((err) => {
        console.warn('[useBusLocation] Failed to fetch initial location:', err);
        if (isSubscribed) setLoading(false);
      });

    return () => {
      isMountedRef.current = false;
      isSubscribed = false;
    };
  }, [busId, token, sharedClientMode]);

  useEffect(() => {
    if (!busId || (sharedClientMode && !externalClient)) return;

    // Self-managed clients reconcile here. The shared client has a single poller on the page.
    let disposed = false;
    let lastResumeFetchMs = 0;
    const handleResume = () => {
      if (sharedClientMode) return;
      if ((typeof document === 'undefined' || document.visibilityState === 'visible') && busId) {
        const now = Date.now();
        if (now - lastResumeFetchMs < 3000) {
          return;
        }
        lastResumeFetchMs = now;

        console.log('[useBusLocation] Screen awake / app resumed / WS reconnected — re-syncing bus location');

        const activeClient = externalClient || clientRef.current;
        if (activeClient) {
          activeClient.setPresence({ busId });
          // Only attempt connect() if this is a self-managed client that is NOT already connected.
          // Never call connect() on externalClient (lifecycle owned by parent),
          // and never call connect() on an already-connected client (avoids infinite loop).
          if (!externalClient && clientRef.current && !clientRef.current.isConnected()) {
            try { clientRef.current.connect(); } catch (_) {}
          }
        }

        // Do NOT reset lastTimestampRef — that would disarm the monotonic
        // guard and allow an older DB snapshot to overwrite newer GPS state.

        fetch(`/api/student/trip-status?busId=${encodeURIComponent(busId)}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        })
          .then((res) => (res.ok ? res.json() : null))
          .then((data) => {
            if (disposed || !isMountedRef.current || typeof data?.tripActive !== 'boolean') return;
            if (data.tripActive) {
              // Update trip state metadata (authoritative regardless of timestamp).
              isTripActiveRef.current = true;
              const resumeTripId = data.tripData?.tripId || data.tripData?.trip_id || null;
              if (resumeTripId) activeTripIdRef.current = resumeTripId;

              // Only apply location if it is newer than what we already know.
              // This prevents a DB snapshot (which lags the GPS pipeline) from
              // regressing the client's known position.
              const loc = data.tripData?.current_location;
              if (loc && loc.lat && loc.lng) {
                const snapshotTs = parseTimestampMs(loc.timestamp);
                if (snapshotTs > lastTimestampRef.current) {
                  handleBusLocationUpdate({
                    busId: loc.busId || busId,
                    driverUid: loc.driverUid || data.tripData?.driverUid || '',
                    lat: Number(loc.lat),
                    lng: Number(loc.lng),
                    speed: loc.speed || 0,
                    heading: loc.heading || 0,
                    accuracy: loc.accuracy,
                    timestamp: loc.timestamp,
                    tripId: resumeTripId ?? undefined,
                  });
                }
              }
            } else {
              // Trip is no longer active — update metadata and clear location.
              isTripActiveRef.current = false;
              activeTripIdRef.current = null;
              setCurrentLocation(null);
              if (typeof window !== 'undefined') {
                (window as any).__itmsLastBusLocation = null;
                (window as any).__itmsMarkerPosition = null;
              }
            }
          })
          .catch(() => {});
      }
    };

    const setupSubscriptions = (ws: WebSocketClient) => {
      const unsubs: (() => void)[] = [];

      // Queue presence BEFORE subscribing — the server requires busId to be
      // set (via presence) before a student/driver can subscribe to bus channels.
      ws.setPresence({ busId });

      // Subscribe to live location updates on the dedicated bus_location_* channel
      unsubs.push(
        ws.subscribe(`bus_location_${busId}`, (payload: any) => {
          handleBusLocationUpdate(payload);
        })
      );
      // Subscribe to trip status events (trip_started, trip_ended)
      unsubs.push(
        ws.subscribe(`trip-status-${busId}`, (payload: any) => {
          handleBusLocationUpdate(payload);
        })
      );
      // Re-sync position immediately when WebSocket reconnects
      unsubs.push(
        ws.onStatus((status) => {
          if (status === 'connected') {
            handleResume();
          }
        })
      );

      return () => {
        unsubs.forEach((unsub) => unsub());
      };
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('online', handleResume);

    if (externalClient) {
      // externalClient is owned by the parent — don't disconnect it on cleanup.
      const unsub = setupSubscriptions(externalClient);
      return () => {
        disposed = true;
        document.removeEventListener('visibilitychange', handleResume);
        window.removeEventListener('online', handleResume);
        unsub();
      };
    }

    if (!token) {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('online', handleResume);
      return;
    }

    const url = getClientWsUrl();
    const client = new WebSocketClient({ url, token });
    clientRef.current = client;
    client.connect();

    const unsub = setupSubscriptions(client);

    return () => {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('online', handleResume);
      disposed = true;
      unsub();
      client.disconnect();
      clientRef.current = null;
    };
  }, [busId, token, externalClient, sharedClientMode]);

  return { currentLocation, history: historyRef.current, loading, error };
};
