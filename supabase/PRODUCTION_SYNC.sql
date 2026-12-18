-- =============================================================================
-- ASSAM DOWN TOWN UNIVERSITY INTELLIGENT TRANSPORT MANAGEMENT SYSTEM (ADTU ITMS)
-- PRODUCTION SYNCHRONIZATION SCRIPT (supabase/PRODUCTION_SYNC.sql)
-- Idempotent, Zero-Downtime Migration Script for Live Supabase PostgreSQL
-- =============================================================================

-- ── 0. Schema Drift Normalization & Missing Helpers (Pre-flight) ─────────────
--
-- ROOT CAUSE OF "operator does not exist: jsonb @> text[]" (SQLSTATE 42883):
-- In the live database the following notifications columns were created as JSONB,
-- but every consumer (COMPLETE_SCHEMA.sql, docs, GIN array index, the TypeScript
-- repository types `string[]`, and its PostgREST array-literal filters such as
-- `auto_injected_recipient_ids.cs.{uid}`) treats them as TEXT[].
--   auto_injected_recipient_ids  -> jsonb  (should be text[])
--   read_by_user_ids             -> jsonb  (should be text[])
--   hidden_for_user_ids          -> jsonb  (should be text[])
-- That drift makes `col @> ARRAY[...]` and `array_append(col, ...)` fail with 42883
-- in both the RLS policy (Section 3) and mark_notification_read (Section 6).
-- We normalize the columns back to their intended TEXT[] type here so that all
-- downstream DDL/RPCs in this script (and the app's runtime queries) are correct.
-- Idempotent: only converts columns that are still jsonb. The table is empty, so
-- the conversion is lossless and instantaneous (no rewrite lock concern).
-- NOTE: ALTER COLUMN ... TYPE disallows a subquery in its USING transform, so we
-- create a small IMMUTABLE helper to perform the jsonb-array -> text[] conversion.
CREATE OR REPLACE FUNCTION public._itms_jsonb_to_text_array(j jsonb)
RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(array_agg(e), '{}'::text[])
    FROM jsonb_array_elements_text(COALESCE(j, '[]'::jsonb)) AS e;
$$;

DO $$
DECLARE
    v_col RECORD;
BEGIN
    FOR v_col IN
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name   = 'notifications'
          AND column_name  IN ('auto_injected_recipient_ids', 'read_by_user_ids', 'hidden_for_user_ids')
          AND data_type    = 'jsonb'
    LOOP
        EXECUTE format(
            'ALTER TABLE public.notifications ALTER COLUMN %I TYPE text[] USING public._itms_jsonb_to_text_array(%I)',
            v_col.column_name, v_col.column_name
        );
        RAISE NOTICE 'Normalized public.notifications.% from jsonb to text[]', v_col.column_name;
    END LOOP;
END $$;

-- Drop the temporary helper (no longer needed once columns are text[]).
DROP FUNCTION IF EXISTS public._itms_jsonb_to_text_array(jsonb);

-- is_faculty(): referenced by the notifications SELECT policy (Section 3) but was
-- never defined anywhere (neither in the live DB nor in COMPLETE_SCHEMA.sql), which
-- would abort CREATE POLICY with "function public.is_faculty() does not exist".
-- Mirrors the existing public.user_has_role() helper. The current role model is
-- student/driver/moderator/admin (no 'faculty' role exists yet), so this is a safe
-- no-op today that becomes active if a 'faculty' role is ever provisioned.
CREATE OR REPLACE FUNCTION public.is_faculty()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.users
        WHERE uid = auth.uid()::text AND role = 'faculty'
    );
$$;

-- ── 1. DDL: Table Columns & Defaults (Fixes 10, 12, 13, 14) ─────────────────

-- Student Profiles Lifecycle Columns (Fix 14)
ALTER TABLE public.student_profiles
    ADD COLUMN IF NOT EXISTS seat_released_at timestamptz,
    ADD COLUMN IF NOT EXISTS last_processed_application_id text,
    ADD COLUMN IF NOT EXISTS expiry_reminder_count integer DEFAULT 0,
    ADD COLUMN IF NOT EXISTS last_expiry_reminder_sent_at timestamptz,
    ADD COLUMN IF NOT EXISTS soft_block timestamptz,
    ADD COLUMN IF NOT EXISTS hard_block timestamptz,
    ADD COLUMN IF NOT EXISTS session_start_year integer,
    ADD COLUMN IF NOT EXISTS session_end_year integer,
    ADD COLUMN IF NOT EXISTS valid_until timestamptz,
    ADD COLUMN IF NOT EXISTS stop_id text,
    ADD COLUMN IF NOT EXISTS stop_name text;

-- Driver Profiles Operational Columns (Fix 12)
ALTER TABLE public.driver_profiles
    ADD COLUMN IF NOT EXISTS bus_id text,
    ADD COLUMN IF NOT EXISTS route_id text,
    ADD COLUMN IF NOT EXISTS assigned_bus_id text,
    ADD COLUMN IF NOT EXISTS assigned_route_id text,
    ADD COLUMN IF NOT EXISTS shift text DEFAULT 'Both',
    ADD COLUMN IF NOT EXISTS trip_active boolean DEFAULT false,
    ADD COLUMN IF NOT EXISTS active_trip_id text,
    ADD COLUMN IF NOT EXISTS is_reserved boolean DEFAULT false,
    ADD COLUMN IF NOT EXISTS status text DEFAULT 'active';

-- Buses Driver & Capacity Columns (Fix 13)
ALTER TABLE public.buses
    ADD COLUMN IF NOT EXISTS primary_driver_uid text,
    ADD COLUMN IF NOT EXISTS assigned_driver_id text,
    ADD COLUMN IF NOT EXISTS active_driver_id text,
    ADD COLUMN IF NOT EXISTS active_trip_id text,
    ADD COLUMN IF NOT EXISTS morning_load integer DEFAULT 0,
    ADD COLUMN IF NOT EXISTS evening_load integer DEFAULT 0,
    ADD COLUMN IF NOT EXISTS current_members integer DEFAULT 0,
    ADD COLUMN IF NOT EXISTS driver_device_session text;

-- Active Trips Device ID (Fix 101)
ALTER TABLE public.active_trips
    ADD COLUMN IF NOT EXISTS device_id text;

-- FCM Tokens UUID Default & Auto-Healing (Fix 10)
ALTER TABLE public.fcm_tokens ALTER COLUMN id SET DEFAULT gen_random_uuid()::text;
UPDATE public.fcm_tokens SET id = gen_random_uuid()::text WHERE id IS NULL;

-- Waiting Flags Structure Verification
ALTER TABLE public.waiting_flags
    ADD COLUMN IF NOT EXISTS bus_id text,
    ADD COLUMN IF NOT EXISTS trip_id text,
    ADD COLUMN IF NOT EXISTS stop_id text,
    ADD COLUMN IF NOT EXISTS student_id text,
    ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();

-- ── 2. Unique Composite Index on public.fcm_tokens (Fix 9) ───────────────────
DELETE FROM public.fcm_tokens a USING public.fcm_tokens b
WHERE a.ctid < b.ctid
  AND a.user_id = b.user_id
  AND a.token_hash = b.token_hash
  AND a.token_hash IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_fcm_tokens_user_token_hash
    ON public.fcm_tokens(user_id, token_hash);

-- ── 3. Notifications RLS Policy Update (Fix 11) ──────────────────────────────
DROP POLICY IF EXISTS "notifications_select_own" ON public.notifications;
CREATE POLICY "notifications_select_own" ON public.notifications FOR SELECT TO authenticated USING (
    COALESCE(is_deleted_globally, false) = false
    AND COALESCE(is_deleted, false) = false
    AND NOT (COALESCE(hidden_for_user_ids, '{}') @> ARRAY[auth.uid()::text])
    AND (
        sender_user_id = auth.uid()::text
        OR recipient_ids @> ARRAY[auth.uid()::text]
        OR auto_injected_recipient_ids @> ARRAY[auth.uid()::text]
        OR target->>'type' = 'all_users'
        OR public.user_has_role(auth.uid()::text, 'admin')
        OR public.user_has_role(auth.uid()::text, 'moderator')
        OR public.is_faculty()
    )
);

-- ── 4. Trip Lock & Lifecycle Functions (Fixes 1, 2, 3, 4, 5, 8, 15) ──────────

-- Drop legacy overloaded signatures for end_trip_atomically (Fix 1)
DROP FUNCTION IF EXISTS public.end_trip_atomically(text, text, text);
DROP FUNCTION IF EXISTS public.end_trip_atomically(text, text, text, integer);
DROP FUNCTION IF EXISTS public.end_trip_atomically(text, text, text, integer, text);

-- end_trip_atomically with bus variations, 5 params with defaults, and waiting_flags purge (Fixes 1, 2, 5)
CREATE OR REPLACE FUNCTION public.end_trip_atomically(
    p_trip_id text,
    p_bus_id text,
    p_driver_id text DEFAULT NULL,
    p_min_duration_seconds integer DEFAULT 0,
    p_ended_reason text DEFAULT 'completed'
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_trip          RECORD;
    v_now           TIMESTAMPTZ := NOW();
    v_dur_sec       INTEGER;
    v_status        TEXT := 'completed';
    v_reason        TEXT := COALESCE(NULLIF(p_ended_reason, ''), 'completed');
    v_is_valid_uuid BOOLEAN;
BEGIN
    v_is_valid_uuid := (p_trip_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');

    -- F-TRP-01: When p_trip_id is provided, match STRICTLY by trip_id (never OR bus_id)
    IF p_trip_id IS NOT NULL AND p_trip_id <> '' THEN
        SELECT * INTO v_trip FROM public.active_trips
        WHERE (trip_id::text = p_trip_id OR (v_is_valid_uuid AND trip_id = p_trip_id::uuid))
        LIMIT 1
        FOR UPDATE;
    ELSE
        SELECT * INTO v_trip FROM public.active_trips
        WHERE bus_id IN (
            p_bus_id,
            REPLACE(p_bus_id, 'bus_', ''),
            'bus_' || REPLACE(p_bus_id, 'bus_', '')
        )
        LIMIT 1
        FOR UPDATE;
    END IF;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', true, 'alreadyEnded', true);
    END IF;

    -- F-TRP-01: Validate driver ownership when p_driver_id is supplied
    IF p_driver_id IS NOT NULL AND p_driver_id <> '' AND v_trip.driver_id <> p_driver_id THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Forbidden: trip is owned by a different driver',
            'status', 403
        );
    END IF;

    v_dur_sec := GREATEST(0, EXTRACT(EPOCH FROM (v_now - v_trip.start_time))::INTEGER);
    IF p_min_duration_seconds > 0 AND v_dur_sec < p_min_duration_seconds THEN
        v_status := 'cancelled';
    END IF;

    DELETE FROM public.active_trips WHERE trip_id = v_trip.trip_id;

    DELETE FROM public.waiting_flags WHERE trip_id = v_trip.trip_id;

    UPDATE public.driver_profiles
    SET trip_active = false, active_trip_id = NULL, updated_at = v_now
    WHERE uid = v_trip.driver_id;

    UPDATE public.buses
    SET active_driver_id = NULL,
        active_trip_id   = NULL,
        last_ended_at    = v_now,
        updated_at       = v_now
    WHERE id = v_trip.bus_id
       OR id = REPLACE(v_trip.bus_id, 'bus_', '')
       OR id = 'bus_' || REPLACE(v_trip.bus_id, 'bus_', '');

    INSERT INTO public.driver_trip_history (
        trip_id, bus_id, driver_id, route_id, shift, status,
        started_at, ended_at, duration_seconds, ended_reason, created_at
    ) VALUES (
        v_trip.trip_id, v_trip.bus_id, v_trip.driver_id, v_trip.route_id, v_trip.shift,
        v_status, v_trip.start_time, v_now, v_dur_sec, v_reason, v_now
    ) ON CONFLICT (trip_id) DO NOTHING;

    RETURN jsonb_build_object(
        'success', true,
        'tripId', v_trip.trip_id,
        'busId', v_trip.bus_id,
        'driverId', v_trip.driver_id,
        'durationSeconds', v_dur_sec,
        'status', v_status
    );
END;
$$;

-- Drop the legacy 6-param overload (no p_device_id). Leaving it alongside the 7-param
-- version makes PostgREST fail to disambiguate when p_device_id is omitted, returning
-- HTTP 300 PGRST203 ("Could not choose the best candidate function"). The 7-param
-- version below replaces it and keeps p_device_id DEFAULT NULL.
DROP FUNCTION IF EXISTS public.acquire_trip_lock(text, text, text, text, text, integer);

-- acquire_trip_lock: zero-wait driver handover, per-bus driver_device_session, device_id (Fixes 101, 102)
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

-- extend_trip_lock: match bus_id variations (Fix 15)
CREATE OR REPLACE FUNCTION public.extend_trip_lock(
    p_trip_id TEXT, p_driver_id TEXT, p_bus_id TEXT, p_ttl_seconds INTEGER DEFAULT 600
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_expires_at TIMESTAMPTZ := NOW() + (p_ttl_seconds || ' seconds')::INTERVAL;
    v_updated INTEGER;
    v_is_valid_uuid BOOLEAN;
BEGIN
    v_is_valid_uuid := (p_trip_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');

    UPDATE active_trips
    SET last_heartbeat = NOW(), expires_at = v_expires_at
    WHERE (trip_id::text = p_trip_id OR (v_is_valid_uuid AND trip_id = p_trip_id::uuid))
      AND driver_id = p_driver_id
      AND bus_id IN (
          p_bus_id,
          REPLACE(p_bus_id, 'bus_', ''),
          'bus_' || REPLACE(p_bus_id, 'bus_', '')
      )
      AND status = 'active';
    GET DIAGNOSTICS v_updated = ROW_COUNT;
    IF v_updated >= 1 THEN RETURN jsonb_build_object('success', true);
    ELSE RETURN jsonb_build_object('success', false, 'error', 'Active trip not found'); END IF;
END;
$$;

-- cleanup_stale_locks: FOR UPDATE SKIP LOCKED and waiting_flags purge (Fixes 3, 8)
CREATE OR REPLACE FUNCTION public.cleanup_stale_locks(p_heartbeat_timeout_seconds INTEGER DEFAULT 600)
RETURNS TABLE(
  cleaned_trip_id UUID,
  cleaned_bus_id TEXT,
  cleaned_driver_id TEXT
) AS $$
DECLARE
  v_trip RECORD;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  -- FIX 8: Add FOR UPDATE SKIP LOCKED
  FOR v_trip IN
    SELECT at.trip_id, at.bus_id, at.driver_id, at.route_id, at.shift, at.start_time
    FROM public.active_trips at
    WHERE at.status = 'active'
      AND at.last_heartbeat < (v_now - make_interval(secs => p_heartbeat_timeout_seconds))
    ORDER BY at.trip_id ASC
    FOR UPDATE SKIP LOCKED
  LOOP
    INSERT INTO public.driver_trip_history (
      trip_id, bus_id, driver_id, route_id, shift, status, ended_reason, start_time, end_time, duration_seconds
    ) VALUES (
      v_trip.trip_id, v_trip.bus_id, v_trip.driver_id, v_trip.route_id, v_trip.shift,
      'completed', 'completed_stale', v_trip.start_time, v_now,
      GREATEST(0, EXTRACT(EPOCH FROM (v_now - v_trip.start_time))::INTEGER)
    )
    ON CONFLICT (trip_id) DO NOTHING;

    UPDATE driver_profiles
    SET trip_active = false, active_trip_id = NULL, updated_at = v_now
    WHERE uid = v_trip.driver_id;

    DELETE FROM public.active_trips
    WHERE active_trips.trip_id = v_trip.trip_id;

    -- FIX 3: Purge public.waiting_flags inside public.cleanup_stale_locks
    DELETE FROM public.waiting_flags
    WHERE bus_id IN (
        v_trip.bus_id,
        REPLACE(v_trip.bus_id, 'bus_', ''),
        'bus_' || REPLACE(v_trip.bus_id, 'bus_', '')
    )
    OR trip_id = v_trip.trip_id::text;

    -- Clear live operational pointers on buses
    UPDATE public.buses
    SET active_driver_id = NULL,
        active_trip_id = NULL,
        last_ended_at = v_now,
        updated_at = v_now
    WHERE id = v_trip.bus_id
       OR id = REPLACE(v_trip.bus_id, 'bus_', '')
       OR id = 'bus_' || REPLACE(v_trip.bus_id, 'bus_', '');
    
    RETURN QUERY SELECT v_trip.trip_id, v_trip.bus_id, v_trip.driver_id;
  END LOOP;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- release_trip_lock: clear active trip lock and live bus pointers
CREATE OR REPLACE FUNCTION public.release_trip_lock(p_trip_id TEXT, p_bus_id TEXT, p_driver_id TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_updated INTEGER := 0;
    v_is_valid_uuid BOOLEAN;
BEGIN
    v_is_valid_uuid := (p_trip_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
    IF NOT v_is_valid_uuid THEN
        RETURN jsonb_build_object('success', false, 'released', false, 'error', 'Invalid trip_id UUID');
    END IF;

    DELETE FROM public.active_trips
    WHERE trip_id = p_trip_id::uuid
      AND bus_id IN (
          p_bus_id,
          REPLACE(p_bus_id, 'bus_', ''),
          'bus_' || REPLACE(p_bus_id, 'bus_', '')
      )
      AND driver_id = p_driver_id
      AND status = 'active';
    GET DIAGNOSTICS v_updated = ROW_COUNT;

    -- F-FLT-01: Only clear driver/bus pointers when this caller actually owned & deleted the active lock
    IF v_updated > 0 THEN
        UPDATE public.driver_profiles
        SET trip_active = false, active_trip_id = NULL, updated_at = NOW()
        WHERE uid = p_driver_id;

        UPDATE public.buses
        SET active_driver_id = NULL,
            active_trip_id   = NULL,
            last_ended_at    = NOW(),
            updated_at       = NOW()
        WHERE id = p_bus_id
           OR id = REPLACE(p_bus_id, 'bus_', '')
           OR id = 'bus_' || REPLACE(p_bus_id, 'bus_', '');
    END IF;

    RETURN jsonb_build_object('success', true, 'released', v_updated > 0);
END;
$$;

-- ── 5. Deadlock-Free Fleet & Seat Allocations (Fixes 6, 7, 16) ────────────────

-- reassign_students_atomically: deterministic lock hierarchy student_profiles ASC -> buses ASC (Fix 6)
CREATE OR REPLACE FUNCTION public.reassign_students_atomically(p_plans JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_plan           JSONB;
    v_student        RECORD;
    v_old_shift      TEXT;
    v_new_shift      TEXT;
    v_target_route_id TEXT;
    v_stop_name      TEXT;
    v_student_id     TEXT;
    v_from_bus_id    TEXT;
    v_to_bus_id      TEXT;
    v_bus_id_item    TEXT;
    v_processed      INTEGER := 0;
    v_cap_result     JSONB;
    v_affected_buses TEXT[] := ARRAY[]::TEXT[];
    v_morning_load   INTEGER;
    v_evening_load   INTEGER;
    v_bus_capacity   INTEGER;
BEGIN
    -- 1. Lock all target student_profiles rows in deterministic ascending uid order first
    PERFORM 1 FROM public.student_profiles
    WHERE uid IN (
        SELECT DISTINCT COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id')
        FROM jsonb_array_elements(p_plans) AS elem
        WHERE COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id') IS NOT NULL
    )
    ORDER BY uid ASC
    FOR UPDATE;

    -- 2. Lock all affected buses in deterministic ascending id order second
    PERFORM id
    FROM buses
    WHERE id IN (
        SELECT DISTINCT COALESCE(plan->>'toBusId', plan->>'to_bus_id')
        FROM jsonb_array_elements(p_plans) AS plan
        WHERE COALESCE(plan->>'toBusId', plan->>'to_bus_id') IS NOT NULL
          AND COALESCE(plan->>'toBusId', plan->>'to_bus_id') <> ''
        UNION
        SELECT DISTINCT bus_id
        FROM public.student_profiles
        WHERE uid IN (
            SELECT DISTINCT COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id')
            FROM jsonb_array_elements(p_plans) AS elem
            WHERE COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id') IS NOT NULL
        )
        AND bus_id IS NOT NULL
    )
    ORDER BY id ASC
    FOR UPDATE;

    SELECT ARRAY_AGG(id ORDER BY id ASC)
    INTO v_affected_buses
    FROM buses
    WHERE id IN (
        SELECT DISTINCT COALESCE(plan->>'toBusId', plan->>'to_bus_id')
        FROM jsonb_array_elements(p_plans) AS plan
        WHERE COALESCE(plan->>'toBusId', plan->>'to_bus_id') IS NOT NULL
          AND COALESCE(plan->>'toBusId', plan->>'to_bus_id') <> ''
        UNION
        SELECT DISTINCT bus_id
        FROM public.student_profiles
        WHERE uid IN (
            SELECT DISTINCT COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id')
            FROM jsonb_array_elements(p_plans) AS elem
            WHERE COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id') IS NOT NULL
        )
        AND bus_id IS NOT NULL
    );

    FOR v_plan IN SELECT * FROM jsonb_array_elements(p_plans) LOOP
        v_student_id  := COALESCE(v_plan->>'studentUid', v_plan->>'studentId', v_plan->>'student_id');
        v_from_bus_id := COALESCE(v_plan->>'fromBusId', v_plan->>'from_bus_id');
        v_to_bus_id   := COALESCE(v_plan->>'toBusId', v_plan->>'to_bus_id');

        IF v_student_id IS NULL OR v_student_id = '' THEN CONTINUE; END IF;

        SELECT uid, shift, bus_id, stop_name, seat_released_at
        INTO v_student
        FROM student_profiles
        WHERE uid = v_student_id
        FOR UPDATE;

        IF NOT FOUND THEN CONTINUE; END IF;

        v_old_shift := LOWER(TRIM(COALESCE(v_student.shift, 'Morning')));
        IF v_old_shift NOT IN ('morning', 'evening') THEN v_old_shift := 'morning'; END IF;

        v_new_shift := LOWER(TRIM(COALESCE(v_plan->>'studentShift', v_plan->>'shift', v_student.shift, 'Morning')));
        IF v_new_shift NOT IN ('morning', 'evening') THEN v_new_shift := 'morning'; END IF;

        v_stop_name := COALESCE(v_plan->>'stopName', v_plan->>'stop_name', v_student.stop_name);

        -- Lookup route_id of destination bus
        SELECT route_id INTO v_target_route_id FROM buses WHERE id = v_to_bus_id;

        -- Update student assignment
        UPDATE student_profiles SET
            bus_id           = v_to_bus_id,
            route_id         = COALESCE(v_target_route_id, route_id),
            shift            = CASE WHEN v_new_shift = 'evening' THEN 'Evening' ELSE 'Morning' END,
            stop_name        = v_stop_name,
            updated_at       = NOW()
        WHERE uid = v_student_id;

        v_processed := v_processed + 1;
    END LOOP;

    -- Recalculate loads for all locked buses
    IF v_affected_buses IS NOT NULL AND array_length(v_affected_buses, 1) > 0 THEN
        FOREACH v_bus_id_item IN ARRAY v_affected_buses LOOP
            SELECT
                COUNT(*) FILTER (WHERE LOWER(TRIM(shift)) = 'morning' AND seat_released_at IS NULL AND status = 'active'),
                COUNT(*) FILTER (WHERE LOWER(TRIM(shift)) = 'evening' AND seat_released_at IS NULL AND status = 'active')
            INTO v_morning_load, v_evening_load
            FROM student_profiles
            WHERE bus_id = v_bus_id_item;

            SELECT capacity INTO v_bus_capacity FROM buses WHERE id = v_bus_id_item;

            IF v_bus_capacity IS NOT NULL THEN
                IF v_morning_load > v_bus_capacity OR v_evening_load > v_bus_capacity THEN
                    RAISE EXCEPTION 'CAPACITY_EXCEEDED: Bus % capacity is % but reassignment results in Morning: %, Evening: %',
                        v_bus_id_item, v_bus_capacity, v_morning_load, v_evening_load;
                END IF;
            END IF;

            UPDATE buses
            SET morning_load    = v_morning_load,
                evening_load    = v_evening_load,
                current_members = v_morning_load + v_evening_load,
                updated_at      = NOW()
            WHERE id = v_bus_id_item;
        END LOOP;
    END IF;

    RETURN jsonb_build_object('success', true, 'processed', v_processed);
END;
$$;

-- execute_reassignment_rollback: deterministic lock hierarchy student_profiles ASC -> buses ASC (Fix 7)
CREATE OR REPLACE FUNCTION public.execute_reassignment_rollback(
    p_operation_id TEXT,
    p_actor_id TEXT,
    p_actor_label TEXT,
    p_changes JSONB
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_orig_status     TEXT;
    v_orig_changes    JSONB;
    v_changes_array   JSONB;
    v_change          JSONB;
    v_collection      TEXT;
    v_doc_id          TEXT;
    v_before          JSONB;
    v_after           JSONB;
    v_student_row     RECORD;
    v_target_route_id TEXT;
    v_reverted_docs   TEXT[] := ARRAY[]::TEXT[];
    v_affected_buses  TEXT[] := ARRAY[]::TEXT[];
    v_bus_id_item     TEXT;
    v_row_updated     INTEGER;
    v_morning_load    INTEGER;
    v_evening_load    INTEGER;
    v_bus_capacity    INTEGER;
    v_rolled_back_count INTEGER := 0;
BEGIN
    IF jsonb_typeof(p_changes) = 'string' THEN
        v_changes_array := (p_changes#>>'{}')::jsonb;
    ELSE
        v_changes_array := p_changes;
    END IF;

    SELECT status, changes INTO v_orig_status, v_orig_changes
    FROM public.reassignment_logs
    WHERE operation_id = p_operation_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Original reassignment log not found');
    END IF;

    IF v_orig_status = 'rolled_back' THEN
        RETURN jsonb_build_object('success', true, 'message', 'Reassignment already rolled back', 'reverted_docs', '[]'::jsonb);
    END IF;

    IF v_orig_status <> 'committed' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only committed reassignments can be rolled back');
    END IF;

    -- Collect all affected bus IDs across before and after snapshots
    FOR v_change IN SELECT jsonb_array_elements(v_changes_array) LOOP
        v_before := v_change->'before';
        v_after := v_change->'after';
        IF v_before ? 'busId' OR v_before ? 'bus_id' THEN
            v_affected_buses := array_append(v_affected_buses, COALESCE(v_before->>'busId', v_before->>'bus_id'));
        END IF;
        IF v_after ? 'busId' OR v_after ? 'bus_id' THEN
            v_affected_buses := array_append(v_affected_buses, COALESCE(v_after->>'busId', v_after->>'bus_id'));
        END IF;
    END LOOP;

    -- FIX 7: Step 3 (Lock Students First): Lock all affected student_profiles rows in ascending uid order
    PERFORM uid
    FROM public.student_profiles
    WHERE uid IN (
        SELECT DISTINCT elem->>'docId'
        FROM jsonb_array_elements(v_changes_array) AS elem
        WHERE elem->>'collection' = 'students' AND elem->>'docId' IS NOT NULL
    )
    ORDER BY uid ASC
    FOR UPDATE;

    -- FIX 7: Step 4 (Lock Buses Second): Lock all affected buses rows in ascending id order
    IF v_affected_buses IS NOT NULL AND array_length(v_affected_buses, 1) > 0 THEN
        PERFORM id
        FROM buses
        WHERE id IN (SELECT DISTINCT x FROM unnest(v_affected_buses) AS x WHERE x IS NOT NULL AND x <> '')
        ORDER BY id ASC
        FOR UPDATE;
    END IF;

    -- Verify preconditions for all target students
    FOR v_change IN SELECT jsonb_array_elements(v_changes_array) LOOP
        v_collection := v_change->>'collection';
        v_doc_id := v_change->>'docId';
        v_after := v_change->'after';

        IF v_collection = 'students' THEN
            SELECT bus_id, shift INTO v_student_row
            FROM public.student_profiles
            WHERE uid = v_doc_id
            FOR UPDATE;

            IF NOT FOUND THEN
                RETURN jsonb_build_object('success', false, 'error', 'Precondition failed: Student ' || v_doc_id || ' no longer exists');
            END IF;

            IF (v_after ? 'busId' OR v_after ? 'bus_id') AND COALESCE(v_student_row.bus_id, '') <> COALESCE(v_after->>'busId', v_after->>'bus_id', '') THEN
                RETURN jsonb_build_object('success', false, 'error', 'Precondition failed: Student ' || v_doc_id || ' busId has changed since the reassignment');
            END IF;
        END IF;
    END LOOP;

    -- Perform rollback on student records
    FOR v_change IN SELECT jsonb_array_elements(v_changes_array) LOOP
        v_collection := v_change->>'collection';
        v_doc_id := v_change->>'docId';
        v_before := v_change->'before';

        IF v_collection = 'students' THEN
            SELECT route_id INTO v_target_route_id FROM buses WHERE id = COALESCE(v_before->>'busId', v_before->>'bus_id');

            UPDATE public.student_profiles
            SET bus_id = COALESCE(v_before->>'busId', v_before->>'bus_id'),
                route_id = COALESCE(v_target_route_id, v_before->>'routeId', v_before->>'route_id', route_id),
                shift = COALESCE(v_before->>'shift', shift),
                stop_name = COALESCE(v_before->>'stopName', v_before->>'stop_name', stop_name),
                updated_at = NOW()
            WHERE uid = v_doc_id;

            GET DIAGNOSTICS v_row_updated = ROW_COUNT;
            IF v_row_updated > 0 THEN
                v_reverted_docs := array_append(v_reverted_docs, v_doc_id);
                v_rolled_back_count := v_rolled_back_count + 1;
            END IF;
        END IF;
    END LOOP;

    -- Recalculate capacity loads for all affected buses
    IF v_affected_buses IS NOT NULL AND array_length(v_affected_buses, 1) > 0 THEN
        FOREACH v_bus_id_item IN ARRAY (SELECT ARRAY_AGG(DISTINCT x) FROM unnest(v_affected_buses) AS x WHERE x IS NOT NULL AND x <> '') LOOP
            SELECT
                COUNT(*) FILTER (WHERE LOWER(TRIM(shift)) = 'morning' AND seat_released_at IS NULL AND status = 'active'),
                COUNT(*) FILTER (WHERE LOWER(TRIM(shift)) = 'evening' AND seat_released_at IS NULL AND status = 'active')
            INTO v_morning_load, v_evening_load
            FROM public.student_profiles
            WHERE bus_id = v_bus_id_item;

            SELECT capacity INTO v_bus_capacity FROM public.buses WHERE id = v_bus_id_item;

            UPDATE public.buses
            SET morning_load = v_morning_load,
                evening_load = v_evening_load,
                current_members = v_morning_load + v_evening_load,
                updated_at = NOW()
            WHERE id = v_bus_id_item;
        END LOOP;
    END IF;

    -- Mark reassignment log as rolled_back
    UPDATE public.reassignment_logs
    SET status = 'rolled_back',
        rolled_back_at = NOW(),
        rolled_back_by = p_actor_id,
        meta = jsonb_set(
            jsonb_set(COALESCE(meta, '{}'::jsonb), '{rolledBackAt}', to_jsonb(NOW())),
            '{actorLabel}', to_jsonb(p_actor_label)
        ),
        updated_at = NOW()
    WHERE operation_id = p_operation_id;

    RETURN jsonb_build_object(
        'success', true,
        'rolled_back_count', v_rolled_back_count,
        'reverted_docs', to_jsonb(v_reverted_docs)
    );
END;
$$;

-- approve_renewal_with_seat: check if student holds active unreleased seat before incrementing (Fix 16)
CREATE OR REPLACE FUNCTION public.approve_renewal_with_seat(
    p_application_id    TEXT,
    p_student_uid       TEXT,
    p_bus_id            TEXT,
    p_shift             TEXT,
    p_valid_until       TIMESTAMPTZ,
    p_session_end_year  INTEGER,
    p_session_duration  TEXT,
    p_approver_uid      TEXT DEFAULT NULL,
    p_approved_by       TEXT DEFAULT NULL,
    p_soft_block        TIMESTAMPTZ DEFAULT NULL,
    p_hard_block        TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_normalized_shift TEXT;
    v_bus              RECORD;
    v_student          RECORD;
    v_new_morning      INTEGER;
    v_new_evening      INTEGER;
    v_student_updated  INTEGER;
    v_app_updated      INTEGER;
    v_effective_actor  TEXT;
    v_skip_increment   BOOLEAN := false;
BEGIN
    v_effective_actor := COALESCE(p_approver_uid, p_approved_by, 'system');

    -- 1. Validate shift
    v_normalized_shift := LOWER(TRIM(COALESCE(p_shift, 'Morning')));
    IF v_normalized_shift NOT IN ('morning', 'evening', 'both') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Invalid shift: ' || COALESCE(p_shift, 'NULL'));
    END IF;

    -- 2. Lock student profile row to preserve exact original state for rollback compensation
    SELECT uid, status, valid_until, session_end_year, session_duration, soft_block, hard_block, seat_released_at, last_processed_application_id, bus_id, shift
    INTO v_student
    FROM student_profiles
    WHERE uid = p_student_uid
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Student profile not found: ' || p_student_uid);
    END IF;

    -- 3. Lock bus row and check capacity atomically
    SELECT id, capacity, morning_load, evening_load
    INTO v_bus
    FROM buses
    WHERE id = p_bus_id OR bus_number = p_bus_id
    FOR UPDATE
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Bus ' || p_bus_id || ' not found');
    END IF;

    -- FIX 16: Check whether the student already holds an unreleased active seat on the target bus and shift
    IF (
        v_student.status = 'active'
        AND v_student.seat_released_at IS NULL
        AND (v_student.bus_id = v_bus.id OR v_student.bus_id = p_bus_id)
        AND LOWER(COALESCE(v_student.shift, 'morning')) = v_normalized_shift
    ) THEN
        v_skip_increment := true;
        v_new_morning := v_bus.morning_load;
        v_new_evening := v_bus.evening_load;
    END IF;

    IF NOT v_skip_increment THEN
        -- 4. Verify capacity has room
        IF v_normalized_shift = 'morning' THEN
            IF v_bus.morning_load >= v_bus.capacity THEN
                RETURN jsonb_build_object('success', false, 'error', 'CAPACITY_FULL', 'busId', p_bus_id, 'shift', p_shift);
            END IF;
            v_new_morning := v_bus.morning_load + 1;
            v_new_evening := v_bus.evening_load;
        ELSIF v_normalized_shift = 'evening' THEN
            IF v_bus.evening_load >= v_bus.capacity THEN
                RETURN jsonb_build_object('success', false, 'error', 'CAPACITY_FULL', 'busId', p_bus_id, 'shift', p_shift);
            END IF;
            v_new_morning := v_bus.morning_load;
            v_new_evening := v_bus.evening_load + 1;
        ELSE -- 'both'
            IF v_bus.morning_load >= v_bus.capacity OR v_bus.evening_load >= v_bus.capacity THEN
                RETURN jsonb_build_object('success', false, 'error', 'CAPACITY_FULL', 'busId', p_bus_id, 'shift', p_shift);
            END IF;
            v_new_morning := v_bus.morning_load + 1;
            v_new_evening := v_bus.evening_load + 1;
        END IF;

        -- 5. Increment bus capacity
        UPDATE buses
        SET morning_load = v_new_morning,
            evening_load = v_new_evening,
            current_members = v_new_morning + v_new_evening,
            updated_at = NOW()
        WHERE id = v_bus.id;
    END IF;

    -- 6. Update student profile (re-activate, extend validity, clear seat_released_at)
    UPDATE student_profiles SET
        status           = 'active',
        valid_until      = p_valid_until,
        session_end_year = p_session_end_year,
        session_duration = p_session_duration,
        soft_block       = p_soft_block,
        hard_block       = p_hard_block,
        seat_released_at = NULL,
        last_processed_application_id = p_application_id,
        updated_at       = NOW()
    WHERE uid = p_student_uid;
    GET DIAGNOSTICS v_student_updated = ROW_COUNT;

    IF v_student_updated <> 1 THEN
        IF NOT v_skip_increment THEN
            -- Compensate bus capacity
            UPDATE buses
            SET morning_load = v_bus.morning_load,
                evening_load = v_bus.evening_load,
                current_members = v_bus.morning_load + v_bus.evening_load,
                updated_at = NOW()
            WHERE id = v_bus.id;
        END IF;
        RETURN jsonb_build_object('success', false, 'error', 'Student profile not found or not updated: ' || p_student_uid);
    END IF;

    -- 7. Finalize application → approved using the actual application schema
    UPDATE public.applications SET
        state                       = 'approved',
        approved_at                 = NOW(),
        approved_by                 = v_effective_actor,
        approved_by_id              = v_effective_actor,
        processing_lock             = NULL,
        processing_started_at       = NULL,
        processing_lease_expires_at = NULL,
        processing_result           = to_jsonb('success'::text),
        processing_completed_at     = NOW(),
        updated_at                  = NOW()
    WHERE application_id = p_application_id;
    GET DIAGNOSTICS v_app_updated = ROW_COUNT;

    IF v_app_updated <> 1 THEN
        -- Rollback compensation: restore exact previous values
        UPDATE student_profiles SET
            status                        = v_student.status,
            valid_until                   = v_student.valid_until,
            session_end_year              = v_student.session_end_year,
            session_duration              = v_student.session_duration,
            soft_block                    = v_student.soft_block,
            hard_block                    = v_student.hard_block,
            seat_released_at              = v_student.seat_released_at,
            last_processed_application_id = v_student.last_processed_application_id,
            updated_at                    = NOW()
        WHERE uid = p_student_uid;

        IF NOT v_skip_increment THEN
            UPDATE buses
            SET morning_load = v_bus.morning_load,
                evening_load = v_bus.evening_load,
                current_members = v_bus.morning_load + v_bus.evening_load,
                updated_at = NOW()
            WHERE id = v_bus.id;
        END IF;

        RETURN jsonb_build_object('success', false, 'error', 'Application not found or update failed: ' || p_application_id);
    END IF;

    RETURN jsonb_build_object(
        'success',        true,
        'studentUid',     p_student_uid,
        'busId',          v_bus.id,
        'shift',          p_shift,
        'skippedIncrement', v_skip_increment,
        'newMorningLoad', v_new_morning,
        'newEveningLoad', v_new_evening,
        'capacity',       v_bus.capacity
    );
END;
$$;

-- ── 6. Academic Calendar & Notifications RPC (Fixes 17) ──────────────────────

-- recalculate_academic_lifecycle_dates: guard JSONB object extraction (Fix 17)
CREATE OR REPLACE FUNCTION public.recalculate_academic_lifecycle_dates(
    p_start_month INTEGER,
    p_start_day   INTEGER
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_pg_month          INTEGER;
    v_student           RECORD;
    v_app               RECORD;
    v_students_updated  INTEGER := 0;
    v_apps_updated      INTEGER := 0;
    v_year              INTEGER;
    v_day               INTEGER;
    v_hard_year         INTEGER;
    v_hard_day          INTEGER;
    v_soft_block        TIMESTAMPTZ;
    v_expiry            TIMESTAMPTZ;
    v_hard_block        TIMESTAMPTZ;
    v_app_year          INTEGER;
    v_app_day           INTEGER;
    v_app_soft_block    TIMESTAMPTZ;
    v_app_eligible      TIMESTAMPTZ;
    v_is_leap           BOOLEAN;
    v_is_hard_leap      BOOLEAN;
    v_is_app_leap       BOOLEAN;
BEGIN
    IF p_start_month < 0 OR p_start_month > 11 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Invalid start_month: must be 0-11');
    END IF;
    IF p_start_day < 1 OR p_start_day > 31 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Invalid start_day: must be 1-31');
    END IF;

    v_pg_month := p_start_month + 1;

    -- 1. Cascade update to active and soft_blocked students
    FOR v_student IN
        SELECT uid, session_end_year
        FROM public.student_profiles
        WHERE session_end_year IS NOT NULL
          AND status IN ('active', 'soft_blocked')
        FOR UPDATE
    LOOP
        v_year := v_student.session_end_year;
        v_day := p_start_day;

        IF v_pg_month = 2 AND p_start_day = 29 THEN
            v_is_leap := ((v_year % 4 = 0 AND v_year % 100 != 0) OR (v_year % 400 = 0));
            IF NOT v_is_leap THEN
                v_day := 28;
            END IF;
        END IF;

        v_soft_block := make_timestamptz(v_year, v_pg_month, v_day, 0, 0, 0, 'UTC');
        v_expiry := v_soft_block - INTERVAL '1 day';

        v_hard_year := v_year + 1;
        v_hard_day := p_start_day;
        IF v_pg_month = 2 AND p_start_day = 29 THEN
            v_is_hard_leap := ((v_hard_year % 4 = 0 AND v_hard_year % 100 != 0) OR (v_hard_year % 400 = 0));
            IF NOT v_is_hard_leap THEN
                v_hard_day := 28;
            END IF;
        END IF;
        v_hard_block := make_timestamptz(v_hard_year, v_pg_month, v_hard_day, 0, 0, 0, 'UTC');

        UPDATE public.student_profiles
        SET valid_until = v_expiry,
            soft_block = v_soft_block,
            hard_block = v_hard_block,
            updated_at = NOW()
        WHERE uid = v_student.uid;

        v_students_updated := v_students_updated + 1;
    END LOOP;

    -- 2. Cascade update to applications
    FOR v_app IN
        SELECT application_id, session_start_year, target_session, form_data
        FROM public.applications
        WHERE state IN ('submitted', 'verified_upcoming', 'pending_seat_allocation')
          AND (
            application_type = 'future'
            OR session_start_year IS NOT NULL
            OR target_session IS NOT NULL
            OR (form_data->>'sessionStartYear') IS NOT NULL
            OR (form_data->>'startYear') IS NOT NULL
          )
        FOR UPDATE
    LOOP
        -- FIX 17: Safe JSONB Extraction
        v_app_year := COALESCE(
            v_app.session_start_year,
            CASE WHEN v_app.target_session IS NOT NULL AND jsonb_typeof(v_app.target_session) = 'object'
                 THEN COALESCE((v_app.target_session->>'startYear')::INTEGER, (v_app.target_session->>'start_year')::INTEGER)
                 ELSE NULL END,
            (v_app.form_data->>'sessionStartYear')::INTEGER,
            (v_app.form_data->>'startYear')::INTEGER,
            (v_app.form_data->'sessionInfo'->>'sessionStartYear')::INTEGER,
            (v_app.form_data->'sessionInfo'->>'startYear')::INTEGER
        );

        IF v_app_year IS NOT NULL AND v_app_year > 2000 THEN
            v_app_day := p_start_day;
            IF v_pg_month = 2 AND p_start_day = 29 THEN
                v_is_app_leap := ((v_app_year % 4 = 0 AND v_app_year % 100 != 0) OR (v_app_year % 400 = 0));
                IF NOT v_is_app_leap THEN
                    v_app_day := 28;
                END IF;
            END IF;

            v_app_soft_block := make_timestamptz(v_app_year, v_pg_month, v_app_day, 0, 0, 0, 'UTC');
            v_app_eligible := v_app_soft_block + INTERVAL '1 day';

            UPDATE public.applications
            SET eligible_approval = v_app_eligible,
                updated_at = NOW()
            WHERE application_id = v_app.application_id;

            v_apps_updated := v_apps_updated + 1;
        END IF;
    END LOOP;

    RETURN jsonb_build_object(
        'success', true,
        'students_updated', v_students_updated,
        'applications_updated', v_apps_updated
    );
END;
$$;

-- Atomic mark notification read (Fix 100)
CREATE OR REPLACE FUNCTION public.mark_notification_read(
    p_notification_id TEXT,
    p_user_id TEXT
)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_updated INTEGER;
BEGIN
    -- F-DB-07: Enforce caller identity unless invoked by service_role
    IF auth.role() <> 'service_role' AND (auth.uid() IS NULL OR p_user_id <> auth.uid()::text) THEN
        RAISE EXCEPTION 'Forbidden: cannot mark notification read for another user' USING ERRCODE = '42501';
    END IF;

    UPDATE public.notifications
    SET read_by_user_ids = CASE
            WHEN COALESCE(read_by_user_ids, '{}') @> ARRAY[p_user_id] THEN read_by_user_ids
            ELSE array_append(COALESCE(read_by_user_ids, '{}'), p_user_id)
        END,
        read_by = CASE
            WHEN COALESCE(read_by, '{}') @> ARRAY[p_user_id] THEN read_by
            ELSE array_append(COALESCE(read_by, '{}'), p_user_id)
        END,
        updated_at = NOW()
    WHERE id = p_notification_id
      AND NOT (COALESCE(read_by_user_ids, '{}') @> ARRAY[p_user_id]);
    GET DIAGNOSTICS v_updated = ROW_COUNT;
    RETURN v_updated > 0;
END;
$$;

-- ── 7. Live Data Self-Healing Statements (Fix 100) ────────────────────────────

-- Delete orphaned public.waiting_flags rows whose bus_id has no active trip
DELETE FROM public.waiting_flags wf
WHERE NOT EXISTS (
    SELECT 1 FROM public.active_trips at
    WHERE at.status = 'active'
      AND at.bus_id IN (
          wf.bus_id,
          REPLACE(wf.bus_id, 'bus_', ''),
          'bus_' || REPLACE(wf.bus_id, 'bus_', '')
      )
);

-- Auto-sync missing public.users rows for existing public.student_profiles rows
INSERT INTO public.users (uid, email, name, role, created_at, updated_at)
SELECT sp.uid, sp.email, sp.full_name, 'student', COALESCE(sp.created_at, now()), now()
FROM public.student_profiles sp
WHERE sp.email IS NOT NULL
ON CONFLICT (uid) DO NOTHING;

-- Auto-sync missing public.users rows for existing public.driver_profiles rows
INSERT INTO public.users (uid, email, name, role, created_at, updated_at)
SELECT dp.uid, dp.email, dp.full_name, 'driver', COALESCE(dp.created_at, now()), now()
FROM public.driver_profiles dp
WHERE dp.email IS NOT NULL
ON CONFLICT (uid) DO NOTHING;

-- Mark stale 'submitted'/'verified' fresh applications as 'approved' if already active student
UPDATE public.applications a
SET state = 'approved',
    updated_at = now()
FROM public.student_profiles sp
WHERE a.applicant_uid = sp.uid
  AND sp.status = 'active'
  AND a.state IN ('submitted', 'verified', 'awaiting_verification')
  AND COALESCE(a.application_type, 'fresh') NOT IN ('renewal');

-- ── 7.5. Single-Transaction Atomic Fresh Application Approval ─────────────
DROP FUNCTION IF EXISTS public.identity_activate_student_with_capacity(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN);
CREATE OR REPLACE FUNCTION public.identity_activate_student_with_capacity(
    p_bus_id   TEXT,
    p_shift    TEXT,
    p_uid      TEXT,
    p_email    TEXT,
    p_full_name TEXT,
    p_student_data JSONB DEFAULT '{}'::jsonb,
    p_enforce_capacity BOOLEAN DEFAULT true,
    p_application_id TEXT DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_normalized    TEXT := LOWER(TRIM(COALESCE(p_shift, 'Morning')));
    v_bus           RECORD;
    v_existing_student RECORD;
    v_new_morning   INTEGER;
    v_new_evening   INTEGER;
    v_target_load   INTEGER;
    v_capacity      INTEGER;
    v_activate_result JSONB;
    v_last_processed_app_id TEXT;
BEGIN
    -- ── 1. Validate shift ───────────────────────────────────────────────────
    IF v_normalized NOT IN ('morning', 'evening') THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Invalid shift: ' || COALESCE(p_shift, 'NULL') || ' (must be Morning or Evening)'
        );
    END IF;

    -- ── 2. Lock student row FOR UPDATE first to establish consistent global lock hierarchy: STUDENT -> BUS ──
    SELECT bus_id, shift, status, seat_released_at
    INTO v_existing_student
    FROM student_profiles
    WHERE uid = p_uid
    FOR UPDATE;

    -- ── 3. Lock bus row + capacity check (FOR UPDATE prevents concurrent race) ──
    SELECT id, capacity, morning_load, evening_load
    INTO v_bus
    FROM buses
    WHERE id = p_bus_id OR bus_number = p_bus_id
    FOR UPDATE
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Bus ' || p_bus_id || ' not found');
    END IF;

    v_target_load := CASE WHEN v_normalized = 'morning' THEN v_bus.morning_load ELSE v_bus.evening_load END;
    v_capacity    := COALESCE(v_bus.capacity, 0);

    -- ── 4. Check if student already holds an active seat on this bus for this shift (idempotent retry guard) ──
    IF v_existing_student.status = 'active'
       AND v_existing_student.seat_released_at IS NULL
       AND (v_existing_student.bus_id = v_bus.id OR v_existing_student.bus_id = p_bus_id)
       AND LOWER(TRIM(COALESCE(v_existing_student.shift, 'Morning'))) = v_normalized THEN
        v_new_morning := v_bus.morning_load;
        v_new_evening := v_bus.evening_load;
    ELSE
        IF p_enforce_capacity AND v_target_load >= v_capacity THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', 'Bus ' || p_bus_id || ' is at full capacity for ' || v_normalized
                         || ' shift (' || v_target_load || '/' || v_capacity || ')'
            );
        END IF;

        v_new_morning := v_bus.morning_load + CASE WHEN v_normalized = 'morning' THEN 1 ELSE 0 END;
        v_new_evening := v_bus.evening_load + CASE WHEN v_normalized = 'evening' THEN 1 ELSE 0 END;

        UPDATE buses
        SET morning_load   = v_new_morning,
            evening_load   = v_new_evening,
            current_members = v_new_morning + v_new_evening,
            updated_at     = NOW()
        WHERE id = v_bus.id;
    END IF;

    -- ── 4. Activate student identity (users + student_profiles upsert) ──────
    SELECT public.identity_activate_student(p_uid, p_email, p_full_name, p_student_data)
    INTO v_activate_result;

    IF NOT (v_activate_result->>'success')::boolean THEN
        RAISE EXCEPTION 'identity_activate_student failed: %', v_activate_result->>'error';
    END IF;

    UPDATE student_profiles
    SET seat_released_at = NULL, updated_at = NOW()
    WHERE uid = p_uid;

    -- ── 5. Atomic Fresh Application & Staging Cleanup (Single-Transaction Invariant) ──
    v_last_processed_app_id := COALESCE(p_application_id, p_student_data->>'applicationId', p_student_data->>'lastProcessedApplicationId');
    IF v_last_processed_app_id IS NOT NULL AND v_last_processed_app_id <> '' THEN
        DELETE FROM public.applications
        WHERE application_id = v_last_processed_app_id
          AND application_type NOT IN ('renewal', 'renewal_after_soft_block');

        DELETE FROM public.unauth_users
        WHERE uid = p_uid;
    END IF;

    RETURN jsonb_build_object(
        'success',          true,
        'uid',              p_uid,
        'busId',            v_bus.id,
        'shift',            p_shift,
        'morningLoad',      v_new_morning,
        'eveningLoad',      v_new_evening,
        'currentMembers',   v_new_morning + v_new_evening,
        'already_activated', (v_activate_result->>'already_activated')::boolean
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.identity_activate_student_with_capacity(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.identity_activate_student_with_capacity(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, TEXT) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.identity_activate_student_with_capacity(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.identity_activate_student_with_capacity(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, TEXT) TO service_role;

-- F-DB-01: Enforce least-privilege ACLs on ALL SECURITY DEFINER functions after DROP/CREATE
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN (
        SELECT p.oid::regprocedure AS proc_name
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.prosecdef = true
          AND p.proname NOT IN ('user_has_role', 'is_faculty')
    ) LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.proc_name);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.proc_name);
    END LOOP;
END $$;

REVOKE ALL ON FUNCTION public.user_has_role(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.user_has_role(TEXT, TEXT) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.is_faculty() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_faculty() TO authenticated, service_role;

-- ── 8. Schema Cache Invalidation (Fix 18) ────────────────────────────────────
NOTIFY pgrst, 'reload schema';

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

CREATE OR REPLACE FUNCTION public.user_has_role(p_uid TEXT, p_role TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public STABLE AS $$
BEGIN
    -- F-DB-10: Prevent authenticated callers from enumerating arbitrary UIDs
    IF auth.role() <> 'service_role' AND (auth.uid() IS NULL OR p_uid <> auth.uid()::text) THEN
        RETURN FALSE;
    END IF;
    RETURN EXISTS (
        SELECT 1 FROM public.users WHERE uid = p_uid AND role = p_role
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.soft_block_student_with_seat_release(
    p_student_uid      TEXT,
    p_bus_id           TEXT,
    p_shift            TEXT,
    p_release_seat     BOOLEAN,
    p_soft_blocked_at  TIMESTAMPTZ,
    p_seat_released_at TIMESTAMPTZ
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_student          RECORD;
    v_effective_bus_id TEXT;
    v_effective_shift  TEXT;
    v_capacity_result  JSONB := '{}'::jsonb;
    v_should_release   BOOLEAN;
BEGIN
    SELECT uid, status, bus_id, shift, seat_released_at
    INTO v_student
    FROM public.student_profiles
    WHERE uid = p_student_uid
    FOR UPDATE;

    IF v_student IS NULL THEN
        RETURN jsonb_build_object('success', false, 'status', 404, 'error', 'Student not found');
    END IF;

    IF v_student.status <> 'active' THEN
        RETURN jsonb_build_object(
            'success', false, 'status', 409,
            'error', 'Student not active, already blocked or deleted',
            'current_status', v_student.status
        );
    END IF;

    -- F-FLT-02: Always use locked DB bus_id and shift instead of caller-supplied values
    v_effective_bus_id := v_student.bus_id;
    v_effective_shift  := LOWER(TRIM(COALESCE(v_student.shift, 'morning')));
    v_should_release   := p_release_seat AND v_student.seat_released_at IS NULL AND v_effective_bus_id IS NOT NULL;

    IF v_should_release THEN
        IF v_effective_shift = 'both' THEN
            PERFORM public.bus_decrement_capacity(v_effective_bus_id, 'morning');
            SELECT * FROM public.bus_decrement_capacity(v_effective_bus_id, 'evening') INTO v_capacity_result;
        ELSIF v_effective_shift IN ('morning', 'evening') THEN
            SELECT * FROM public.bus_decrement_capacity(v_effective_bus_id, v_effective_shift) INTO v_capacity_result;
        ELSE
            SELECT * FROM public.bus_decrement_capacity(v_effective_bus_id, 'morning') INTO v_capacity_result;
        END IF;
    END IF;

    UPDATE public.student_profiles SET
        status           = 'soft_blocked',
        soft_block       = COALESCE(p_soft_blocked_at, soft_block, NOW()),
        seat_released_at = CASE WHEN v_should_release THEN COALESCE(p_seat_released_at, NOW()) ELSE seat_released_at END,
        updated_at       = NOW()
    WHERE uid = p_student_uid;

    RETURN jsonb_build_object(
        'success',       true,
        'student_uid',   p_student_uid,
        'status',        'soft_blocked',
        'seat_released', v_should_release,
        'bus_id',        v_effective_bus_id,
        'capacity',      v_capacity_result
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_route_cascade_v1(p_route_id TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_buses_cleaned    INTEGER := 0;
    v_students_cleaned INTEGER := 0;
    v_route_deleted    INTEGER := 0;
    v_affected_buses   TEXT[];
    v_bus_id           TEXT;
BEGIN
    IF p_route_id IS NULL OR p_route_id = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'p_route_id is required');
    END IF;

    -- F-FLT-03: Block route deletion while any active trip is running on this route or its buses
    IF EXISTS (
        SELECT 1 FROM public.active_trips t
        WHERE t.status = 'active'
          AND t.expires_at > NOW()
          AND (
              t.route_id = p_route_id
              OR t.bus_id IN (SELECT b.id FROM public.buses b WHERE b.route_id = p_route_id)
          )
    ) THEN
        RETURN jsonb_build_object(
            'success', false,
            'status', 409,
            'error', 'Cannot delete route while an active trip is in progress on this route.'
        );
    END IF;

    SELECT ARRAY_AGG(id) INTO v_affected_buses FROM public.buses WHERE route_id = p_route_id;

    UPDATE public.buses
    SET route_id = NULL, route_name = NULL, updated_at = NOW()
    WHERE route_id = p_route_id;
    GET DIAGNOSTICS v_buses_cleaned = ROW_COUNT;

    UPDATE public.student_profiles
    SET route_id = NULL, bus_id = NULL, stop_name = NULL, updated_at = NOW()
    WHERE route_id = p_route_id;
    GET DIAGNOSTICS v_students_cleaned = ROW_COUNT;

    -- Recalculate loads on affected buses so capacity counters do not stay inflated
    IF v_affected_buses IS NOT NULL THEN
        FOREACH v_bus_id IN ARRAY v_affected_buses LOOP
            UPDATE public.buses b
            SET morning_load = COALESCE((
                    SELECT COUNT(*) FROM public.student_profiles sp
                    WHERE sp.bus_id = b.id AND sp.status = 'active' AND sp.seat_released_at IS NULL
                      AND LOWER(COALESCE(sp.shift, 'morning')) IN ('morning', 'both')
                ), 0),
                evening_load = COALESCE((
                    SELECT COUNT(*) FROM public.student_profiles sp
                    WHERE sp.bus_id = b.id AND sp.status = 'active' AND sp.seat_released_at IS NULL
                      AND LOWER(COALESCE(sp.shift, 'morning')) IN ('evening', 'both')
                ), 0),
                updated_at = NOW()
            WHERE b.id = v_bus_id;

            UPDATE public.buses SET current_members = morning_load + evening_load WHERE id = v_bus_id;
        END LOOP;
    END IF;

    DELETE FROM public.routes WHERE id = p_route_id;
    GET DIAGNOSTICS v_route_deleted = ROW_COUNT;

    IF v_route_deleted = 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Route not found: ' || p_route_id);
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'routeId', p_route_id,
        'busesCleaned', v_buses_cleaned,
        'studentsCleaned', v_students_cleaned
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.cleanup_abandoned_application_locks()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_cleaned INTEGER;
BEGIN
    UPDATE public.applications
    SET processing_lock = NULL,
        processing_started_at = NULL,
        processing_lease_expires_at = NULL,
        processing_result = to_jsonb('expired'::text),
        processing_completed_at = NOW()
    WHERE processing_lock IS NOT NULL
      AND processing_lease_expires_at < NOW()
      AND processing_completed_at IS NULL;
    GET DIAGNOSTICS v_cleaned = ROW_COUNT;
    RETURN jsonb_build_object('cleaned', v_cleaned);
END;
$$;

-- Apply the same policy and function grants as the hardened migration.
DROP POLICY IF EXISTS "notifications_select_own" ON public.notifications;
CREATE POLICY "notifications_select_own" ON public.notifications
FOR SELECT TO authenticated
USING (
    COALESCE(is_deleted_globally, false) = false
    AND COALESCE(is_deleted, false) = false
    AND NOT (COALESCE(hidden_for_user_ids, '{}') @> ARRAY[auth.uid()::text])
    AND (
        sender_user_id = auth.uid()::text
        OR recipient_ids @> ARRAY[auth.uid()::text]
        OR auto_injected_recipient_ids @> ARRAY[auth.uid()::text]
        OR target->>'type' = 'all_users'
        OR public.user_has_role(auth.uid()::text, 'admin')
        OR public.user_has_role(auth.uid()::text, 'moderator')
        OR public.is_faculty()
    )
);

-- F-DB-07: Remove anon access from active_trips (deploy F-CLN-01 UI migration first)
DROP POLICY IF EXISTS "active_trips_select_anon" ON public.active_trips;
DROP POLICY IF EXISTS "active_trips_select_authenticated" ON public.active_trips;
CREATE POLICY "active_trips_select_authenticated" ON public.active_trips
FOR SELECT TO authenticated
USING (status = 'active');

-- F-DB-07: Scope driver_trip_history and stop_dwell_logs to admin/moderator/owning driver
DROP POLICY IF EXISTS "driver_trip_history_select_authenticated" ON public.driver_trip_history;
DROP POLICY IF EXISTS "driver_trip_history_select_scoped" ON public.driver_trip_history;
CREATE POLICY "driver_trip_history_select_scoped" ON public.driver_trip_history
FOR SELECT TO authenticated
USING (
    driver_id = auth.uid()::text
    OR public.user_has_role(auth.uid()::text, 'admin')
    OR public.user_has_role(auth.uid()::text, 'moderator')
);

DROP POLICY IF EXISTS "stop_dwell_logs_select" ON public.stop_dwell_logs;
DROP POLICY IF EXISTS "stop_dwell_logs_select_scoped" ON public.stop_dwell_logs;
CREATE POLICY "stop_dwell_logs_select_scoped" ON public.stop_dwell_logs
FOR SELECT TO authenticated
USING (
    driver_id = auth.uid()::text
    OR public.user_has_role(auth.uid()::text, 'admin')
    OR public.user_has_role(auth.uid()::text, 'moderator')
);


CREATE OR REPLACE FUNCTION public.soft_block_student_with_seat_release(
    p_student_uid      TEXT,
    p_bus_id           TEXT,
    p_shift            TEXT,
    p_release_seat     BOOLEAN,
    p_soft_blocked_at  TIMESTAMPTZ,
    p_seat_released_at TIMESTAMPTZ,
    p_expected_soft_block TIMESTAMPTZ,
    p_expected_valid_until TIMESTAMPTZ
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_student          RECORD;
    v_effective_bus_id TEXT;
    v_effective_shift  TEXT;
    v_capacity_result  JSONB := '{}'::jsonb;
    v_should_release   BOOLEAN;
BEGIN
    SELECT uid, status, bus_id, shift, seat_released_at, soft_block, valid_until
    INTO v_student
    FROM public.student_profiles
    WHERE uid = p_student_uid
    FOR UPDATE;

    IF v_student IS NULL THEN
        RETURN jsonb_build_object('success', false, 'status', 404, 'error', 'Student not found');
    END IF;

    IF v_student.status <> 'active' THEN
        RETURN jsonb_build_object(
            'success', false, 'status', 409,
            'error', 'Student not active, already blocked or deleted',
            'current_status', v_student.status
        );
    END IF;

    IF v_student.soft_block IS DISTINCT FROM p_expected_soft_block
       OR v_student.valid_until IS DISTINCT FROM p_expected_valid_until THEN
        RETURN jsonb_build_object('success', false, 'status', 409, 'error', 'Student entitlement changed');
    END IF;

    -- F-FLT-02: Always use locked DB bus_id and shift instead of caller-supplied values
    v_effective_bus_id := v_student.bus_id;
    v_effective_shift  := LOWER(TRIM(COALESCE(v_student.shift, 'morning')));
    v_should_release   := p_release_seat AND v_student.seat_released_at IS NULL AND v_effective_bus_id IS NOT NULL;

    IF v_should_release THEN
        IF v_effective_shift = 'both' THEN
            PERFORM public.bus_decrement_capacity(v_effective_bus_id, 'morning');
            SELECT * FROM public.bus_decrement_capacity(v_effective_bus_id, 'evening') INTO v_capacity_result;
        ELSIF v_effective_shift IN ('morning', 'evening') THEN
            SELECT * FROM public.bus_decrement_capacity(v_effective_bus_id, v_effective_shift) INTO v_capacity_result;
        ELSE
            SELECT * FROM public.bus_decrement_capacity(v_effective_bus_id, 'morning') INTO v_capacity_result;
        END IF;
    END IF;

    UPDATE public.student_profiles SET
        status           = 'soft_blocked',
        soft_block       = COALESCE(p_soft_blocked_at, soft_block, NOW()),
        seat_released_at = CASE WHEN v_should_release THEN COALESCE(p_seat_released_at, NOW()) ELSE seat_released_at END,
        updated_at       = NOW()
    WHERE uid = p_student_uid;

    RETURN jsonb_build_object(
        'success',       true,
        'student_uid',   p_student_uid,
        'status',        'soft_blocked',
        'seat_released', v_should_release,
        'bus_id',        v_effective_bus_id,
        'capacity',      v_capacity_result
    );
END;
$$;
REVOKE EXECUTE ON FUNCTION public.soft_block_student_with_seat_release(TEXT,TEXT,TEXT,BOOLEAN,TIMESTAMPTZ,TIMESTAMPTZ,TIMESTAMPTZ,TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.soft_block_student_with_seat_release(TEXT,TEXT,TEXT,BOOLEAN,TIMESTAMPTZ,TIMESTAMPTZ,TIMESTAMPTZ,TIMESTAMPTZ) TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN (
        SELECT p.oid::regprocedure AS proc_name
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.prosecdef = true
          AND p.proname NOT IN ('user_has_role', 'is_faculty')
    ) LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.proc_name);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.proc_name);
    END LOOP;
END $$;


CREATE OR REPLACE FUNCTION public.update_student_profile_atomic(p_uid TEXT, p_patch JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_old public.student_profiles%ROWTYPE;
    v_new public.student_profiles%ROWTYPE;
    v_bus TEXT;
    v_columns TEXT;
    v_capacity_changed BOOLEAN;
BEGIN
    IF jsonb_typeof(p_patch) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid profile patch'; END IF;
    SELECT * INTO v_old FROM public.student_profiles WHERE uid = p_uid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Student not found'; END IF;
    p_patch := p_patch - 'uid' - 'created_at';
    SELECT * INTO v_new FROM jsonb_populate_record(v_old, p_patch);
    IF v_old.seat_released_at IS NOT NULL AND v_new.status = 'active' THEN
        RAISE EXCEPTION 'Seat reclaim requires the renewal allocation workflow';
    END IF;
    IF v_new.shift IS DISTINCT FROM v_old.shift AND lower(v_new.shift) NOT IN ('morning','evening') THEN
        RAISE EXCEPTION 'Invalid student shift';
    END IF;
    v_capacity_changed := (v_old.bus_id, v_old.shift, v_old.status, v_old.seat_released_at)
        IS DISTINCT FROM (v_new.bus_id, v_new.shift, v_new.status, v_new.seat_released_at);
    IF v_capacity_changed THEN
        PERFORM id FROM public.buses WHERE id IN (v_old.bus_id, v_new.bus_id) ORDER BY id FOR UPDATE;
    END IF;
    IF v_new.bus_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.buses WHERE id=v_new.bus_id) THEN
        RAISE EXCEPTION 'Assigned bus not found';
    END IF;
    IF v_new.bus_id IS DISTINCT FROM v_old.bus_id THEN
        SELECT route_id INTO v_new.route_id FROM public.buses WHERE id=v_new.bus_id;
        p_patch := p_patch || jsonb_build_object('route_id',v_new.route_id);
    END IF;
    SELECT string_agg(format('%I = candidate.%I', key, key), ', ' ORDER BY key)
    INTO v_columns FROM jsonb_object_keys(p_patch) key
    WHERE key IN (SELECT attname FROM pg_attribute WHERE attrelid='public.student_profiles'::regclass AND attnum>0 AND NOT attisdropped);
    IF v_columns IS NOT NULL THEN
        EXECUTE format('UPDATE public.student_profiles s SET %s FROM jsonb_populate_record(NULL::public.student_profiles, $1) candidate WHERE s.uid=$2',v_columns)
        USING to_jsonb(v_new),p_uid;
    END IF;
    IF NOT v_capacity_changed THEN RETURN jsonb_build_object('success',true); END IF;
    FOR v_bus IN SELECT DISTINCT id FROM public.buses WHERE id IN (v_old.bus_id,v_new.bus_id) ORDER BY id LOOP
        UPDATE public.buses b SET
            morning_load=(SELECT count(*) FROM public.student_profiles s WHERE s.bus_id=b.id AND s.status IN ('active','soft_blocked','pending_deletion') AND s.seat_released_at IS NULL AND lower(s.shift) IN ('morning','both')),
            evening_load=(SELECT count(*) FROM public.student_profiles s WHERE s.bus_id=b.id AND s.status IN ('active','soft_blocked','pending_deletion') AND s.seat_released_at IS NULL AND lower(s.shift) IN ('evening','both'))
        WHERE b.id=v_bus;
        IF EXISTS (SELECT 1 FROM public.buses WHERE id=v_bus AND (morning_load>capacity OR evening_load>capacity)) THEN
            RAISE EXCEPTION 'CAPACITY_EXCEEDED: bus %',v_bus;
        END IF;
        UPDATE public.buses SET current_members=morning_load+evening_load,updated_at=now() WHERE id=v_bus;
    END LOOP;
    RETURN jsonb_build_object('success',true);
END;
$$;
REVOKE ALL ON FUNCTION public.update_student_profile_atomic(TEXT,JSONB) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.update_student_profile_atomic(TEXT,JSONB) TO service_role;
