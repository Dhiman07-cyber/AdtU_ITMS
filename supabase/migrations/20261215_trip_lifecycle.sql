BEGIN;
CREATE OR REPLACE FUNCTION public.acquire_trip_lock(
    p_trip_id TEXT,
    p_bus_id TEXT,
    p_driver_id TEXT,
    p_route_id TEXT,
    p_shift TEXT,
    p_ttl_seconds INTEGER DEFAULT 1800,
    p_device_id TEXT DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_now TIMESTAMPTZ := NOW();
    v_expires_at TIMESTAMPTZ := NOW() + (p_ttl_seconds || ' seconds')::INTERVAL;
    v_existing RECORD;
    v_bus_status TEXT;
    v_bus_id TEXT;
    v_handover_occurred BOOLEAN := false;
    v_previous_driver_id TEXT := NULL;
    v_previous_trip_id TEXT := NULL;
BEGIN
    -- 0. Resolve the CANONICAL buses.id from whatever bus identifier was passed in.
    --    The app's preflight (tripStartPreflight) resolves the bus via the tolerant
    --    getBusIdVariations() helper, so callers legitimately send 'bus_6', bare '6',
    --    or a padded form. This RPC previously matched WHERE id = p_bus_id EXACTLY, so
    --    preflight would authorize the trip but this function then returned
    --    "Bus not found" — the root cause of the production "Bus not found" toast on
    --    trip start. Resolve once here and use the canonical id for every lookup/write.
    SELECT b.id, b.status INTO v_bus_id, v_bus_status
    FROM buses b
    WHERE b.id IN (
        p_bus_id,
        REPLACE(p_bus_id, 'bus_', ''),
        'bus_' || REPLACE(p_bus_id, 'bus_', '')
    )
    ORDER BY (b.id = p_bus_id) DESC
    LIMIT 1
    FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'Bus not found'); END IF;
    IF v_bus_status IN ('inactive', 'maintenance') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Bus is currently ' || v_bus_status || ' and cannot start a trip');
    END IF;

    -- 1. Check if the calling driver ALREADY has an active trip on this bus (Idempotent re-entry)
    SELECT trip_id, device_id, route_id, shift INTO v_existing FROM active_trips
    WHERE bus_id = v_bus_id AND driver_id = p_driver_id AND status = 'active' AND expires_at > v_now;
    IF FOUND THEN
        IF v_existing.device_id IS NOT NULL AND v_existing.device_id IS DISTINCT FROM p_device_id THEN
            RETURN jsonb_build_object('success', false, 'error', 'DEVICE_SESSION_CONFLICT');
        END IF;
        RETURN jsonb_build_object('success', true, 'tripId', v_existing.trip_id::text, 'alreadyActive', true, 'handover', false, 'routeId', v_existing.route_id, 'shift', v_existing.shift);
    END IF;

    -- 3. Zero-Wait Instant Driver Handover:
    -- If ANY other driver has an unended active trip on this bus, atomically archive it into driver_trip_history
    -- so Driver 2 is NEVER blocked and NEVER waits.
    FOR v_existing IN
        SELECT trip_id, bus_id, driver_id, route_id, shift, start_time
        FROM active_trips
        WHERE bus_id = v_bus_id AND status = 'active' AND driver_id <> p_driver_id
    LOOP
        v_handover_occurred := true;
        v_previous_driver_id := v_existing.driver_id;
        v_previous_trip_id := v_existing.trip_id::text;

        INSERT INTO driver_trip_history (
            trip_id, bus_id, driver_id, route_id, shift, status, ended_reason, start_time, end_time, duration_seconds
        ) VALUES (
            v_existing.trip_id, v_existing.bus_id, v_existing.driver_id, v_existing.route_id, v_existing.shift,
            'completed', 'completed_stale', v_existing.start_time, v_now,
            GREATEST(0, EXTRACT(EPOCH FROM (v_now - v_existing.start_time))::INTEGER)
        ) ON CONFLICT (trip_id) DO NOTHING;

        UPDATE driver_profiles
        SET trip_active = false, active_trip_id = NULL, updated_at = v_now
        WHERE uid = v_existing.driver_id;

        DELETE FROM active_trips WHERE trip_id = v_existing.trip_id;
    END LOOP;

    -- 4. Clean up any stale active trip by THIS driver on another bus (if expired)
    FOR v_existing IN
        SELECT trip_id, bus_id, driver_id, route_id, shift, start_time
        FROM active_trips
        WHERE driver_id = p_driver_id AND status = 'active'
          AND expires_at <= v_now
    LOOP
        INSERT INTO driver_trip_history (
            trip_id, bus_id, driver_id, route_id, shift, status, ended_reason, start_time, end_time, duration_seconds
        ) VALUES (
            v_existing.trip_id, v_existing.bus_id, v_existing.driver_id, v_existing.route_id, v_existing.shift,
            'completed', 'completed_stale', v_existing.start_time, v_now,
            GREATEST(0, EXTRACT(EPOCH FROM (v_now - v_existing.start_time))::INTEGER)
        ) ON CONFLICT (trip_id) DO NOTHING;

        DELETE FROM active_trips WHERE trip_id = v_existing.trip_id;
    END LOOP;

        INSERT INTO active_trips (trip_id, bus_id, driver_id, route_id, shift, device_id, status, start_time, last_heartbeat, expires_at)
        VALUES (p_trip_id::uuid, v_bus_id, p_driver_id, p_route_id, p_shift, p_device_id, 'active', v_now, v_now, v_expires_at);

        -- FIX 4: Purge leftover public.waiting_flags inside public.acquire_trip_lock
        DELETE FROM public.waiting_flags
        WHERE bus_id IN (
            v_bus_id,
            REPLACE(v_bus_id, 'bus_', ''),
            'bus_' || REPLACE(v_bus_id, 'bus_', '')
        )
        AND (trip_id IS NULL OR trip_id <> p_trip_id);

        -- Update driver_profiles active trip pointer
        UPDATE driver_profiles
        SET trip_active = true, active_trip_id = p_trip_id, updated_at = v_now
        WHERE uid = p_driver_id;

        -- Update buses record with active driver and device session
        UPDATE buses
        SET driver_device_session = COALESCE(p_device_id, driver_device_session),
            active_driver_id = p_driver_id,
            active_trip_id = p_trip_id,
            last_started_at = v_now,
            updated_at = v_now
        WHERE id = v_bus_id;

        RETURN jsonb_build_object(
            'success', true,
            'tripId', p_trip_id,
            'alreadyActive', false,
            'handover', v_handover_occurred,
            'previousDriverId', v_previous_driver_id,
            'previousTripId', v_previous_trip_id
        );
EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('success', false, 'error', 'LOCKED_BY_OTHER');
END;
$$;

-- The counter lives exactly as long as its active trip. Failed inserts roll back the increment.
ALTER TABLE public.active_trips ADD COLUMN IF NOT EXISTS flag_raise_counts jsonb NOT NULL DEFAULT '{}';

WITH counts AS (
    SELECT trip_id, student_uid, count(*) AS raises
    FROM public.waiting_flags WHERE trip_id IS NOT NULL AND student_uid IS NOT NULL
    GROUP BY trip_id, student_uid
), prior AS (
    SELECT trip_id, jsonb_object_agg(student_uid, raises) AS counts FROM counts GROUP BY trip_id
)
UPDATE public.active_trips t SET flag_raise_counts = prior.counts || t.flag_raise_counts
FROM prior WHERE t.trip_id::text = prior.trip_id;

CREATE OR REPLACE FUNCTION public.count_trip_waiting_flag() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    UPDATE public.active_trips
       SET flag_raise_counts = jsonb_set(flag_raise_counts, ARRAY[NEW.student_uid],
           to_jsonb(coalesce((flag_raise_counts ->> NEW.student_uid)::int, 0) + 1))
     WHERE trip_id::text = NEW.trip_id AND bus_id = NEW.bus_id
       AND status = 'active' AND expires_at > clock_timestamp()
       AND coalesce((flag_raise_counts ->> NEW.student_uid)::int, 0) < 2;
    IF FOUND THEN RETURN NEW; END IF;
    IF EXISTS (SELECT 1 FROM public.active_trips WHERE trip_id::text = NEW.trip_id
               AND bus_id = NEW.bus_id AND status = 'active' AND expires_at > clock_timestamp()) THEN
        RAISE EXCEPTION USING ERRCODE = 'PT429', MESSAGE = 'Waiting flag quota reached';
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'Trip no longer active';
END;
$$;
DROP TRIGGER IF EXISTS count_trip_waiting_flag ON public.waiting_flags;
CREATE TRIGGER count_trip_waiting_flag AFTER INSERT ON public.waiting_flags
FOR EACH ROW EXECUTE FUNCTION public.count_trip_waiting_flag();
COMMIT;
