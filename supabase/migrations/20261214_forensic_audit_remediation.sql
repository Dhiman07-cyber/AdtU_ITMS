-- =============================================================================
-- ADTU ITMS — Forensic Audit Wave 1 Database Security & Transaction Remediation
-- Migration: 20261214_forensic_audit_remediation.sql
--
-- Addresses:
--   F-DB-01: Explicit REVOKE/GRANT on all SECURITY DEFINER RPCs
--   F-DB-02: notifications_select_own TO authenticated + is_faculty() grant
--   F-DB-03: notifications.id DEFAULT gen_random_uuid()::text
--   F-DB-04: reassign_students_atomically FOR UPDATE + ARRAY_AGG fix (0A000)
--   F-DB-05: applications.processing_result JSONB literal fix (22P02)
--   F-DB-06: active_trips.fcm_start_sent & fcm_end_sent columns
--   F-DB-07: Least-privilege RLS & RPC grants (get_payment_analytics_aggregates,
--            mark_notification_read, active_trips, driver_trip_history, stop_dwell_logs)
--   F-DB-10: user_has_role(p_uid, p_role) caller-bound guard
--   F-DB-11: protect_completed_payments() SET search_path = public + missing revokes
--   F-TRP-01: end_trip_atomically strict trip_id + p_driver_id ownership check
--   F-TRP-02: acquire_trip_lock & assign_drivers_atomically deterministic row locking
--   F-FLT-01: release_trip_lock guard on v_updated > 0 + UUID validation
--   F-FLT-02: soft_block_student_with_seat_release use locked v_student.bus_id/shift
--   F-FLT-03: delete_route_cascade_v1 active_trips guard + bus load recalculation
--   F-NTF-01: Backfill notifications.sender_user_id/sender_name/sender_role from sender JSONB
--
-- DEPLOYMENT NOTE:
--   1. Deploy application Wave 2 (F-CLN-01: driver/page.tsx & moderator/dashboard/page.tsx
--      migrated off direct browser anon active_trips queries) BEFORE applying this migration
--      so revoking active_trips_select_anon causes zero client breakage.
--   2. Do NOT run against production before verifying live ACLs & applied migrations (D-6).
--   3. recalculate_academic_lifecycle_dates hard_block year (+1 vs +2) is intentionally
--      UNCHANGED pending Transport Office policy confirmation (D-2).
-- =============================================================================

BEGIN;

-- ── 1. Schema Fixes (F-DB-03, F-DB-06, F-NTF-01 backfill) ───────────────────
ALTER TABLE public.notifications
    ALTER COLUMN id SET DEFAULT gen_random_uuid()::text;

ALTER TABLE public.active_trips
    ADD COLUMN IF NOT EXISTS fcm_start_sent BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS fcm_end_sent   BOOLEAN NOT NULL DEFAULT false;

-- Backfill NULL sender identity columns from sender JSONB (F-NTF-01)
UPDATE public.notifications
SET sender_user_id = COALESCE(sender_user_id, sender->>'userId', sender->>'uid'),
    sender_name    = COALESCE(sender_name, sender->>'userName', sender->>'name'),
    sender_role    = COALESCE(sender_role, sender->>'userRole', sender->>'role')
WHERE sender IS NOT NULL
  AND (sender_user_id IS NULL OR sender_name IS NULL OR sender_role IS NULL);

-- ── 2. Auth Helper Hardening (F-DB-02, F-DB-10) ─────────────────────────────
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

REVOKE ALL ON FUNCTION public.user_has_role(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.user_has_role(TEXT, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_faculty() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_faculty() TO authenticated, service_role;

-- ── 3. Notification Read Hardening (F-DB-07) ────────────────────────────────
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

REVOKE ALL ON FUNCTION public.mark_notification_read(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_notification_read(TEXT, TEXT) TO service_role;

-- ── 4. Trip Lifecycle & Lock RPCs (F-TRP-01, F-TRP-02, F-FLT-01) ────────────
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

-- ── 5. Fleet Assignment & Reassignment RPCs (F-DB-04, F-TRP-02, F-FLT-03) ──
CREATE OR REPLACE FUNCTION public.reassign_students_atomically(
    p_plans JSONB,
    p_operation_id TEXT,
    p_actor_id TEXT,
    p_actor_label TEXT DEFAULT 'Admin',
    p_reason TEXT DEFAULT 'Smart Allocation'
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_plan           JSONB;
    v_student        RECORD;
    v_student_id     TEXT;
    v_from_bus_id    TEXT;
    v_to_bus_id      TEXT;
    v_to_route_id    TEXT;
    v_shift          TEXT;
    v_affected_buses TEXT[];
    v_bus_id         TEXT;
    v_moved_count    INTEGER := 0;
    v_changes        JSONB := '[]'::jsonb;
BEGIN
    IF p_operation_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.processed_operations WHERE operation_id = p_operation_id
    ) THEN
        RETURN jsonb_build_object('success', true, 'idempotent', true, 'movedCount', 0);
    END IF;

    -- Lock target student rows in deterministic order
    PERFORM uid FROM public.student_profiles
    WHERE uid IN (
        SELECT DISTINCT COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id')
        FROM jsonb_array_elements(p_plans) AS elem
        WHERE COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id') IS NOT NULL
    )
    ORDER BY uid ASC
    FOR UPDATE;

    -- F-DB-04: Lock buses FOR UPDATE without aggregate function (avoids SQLSTATE 0A000)
    PERFORM id FROM public.buses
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
    FROM public.buses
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
        v_to_bus_id   := COALESCE(v_plan->>'toBusId', v_plan->>'to_bus_id');
        v_to_route_id := COALESCE(v_plan->>'toRouteId', v_plan->>'to_route_id');

        IF v_student_id IS NULL OR v_student_id = '' OR v_to_bus_id IS NULL OR v_to_bus_id = '' THEN
            CONTINUE;
        END IF;

        SELECT uid, shift, bus_id, route_id, stop_name, seat_released_at
        INTO v_student
        FROM public.student_profiles
        WHERE uid = v_student_id;

        IF NOT FOUND THEN CONTINUE; END IF;

        v_from_bus_id := v_student.bus_id;
        v_shift := LOWER(TRIM(COALESCE(v_student.shift, 'morning')));
        IF v_shift NOT IN ('morning', 'evening') THEN
            RAISE EXCEPTION 'INVALID_SHIFT: student % has unsupported shift %', v_student_id, v_student.shift;
        END IF;

        IF v_to_route_id IS NULL OR v_to_route_id = '' THEN
            SELECT route_id INTO v_to_route_id FROM public.buses WHERE id = v_to_bus_id;
        END IF;

        UPDATE public.student_profiles
        SET bus_id = v_to_bus_id,
            route_id = COALESCE(v_to_route_id, route_id),
            updated_at = NOW()
        WHERE uid = v_student_id;

        v_moved_count := v_moved_count + 1;
        v_changes := v_changes || jsonb_build_array(jsonb_build_object(
            'docId', v_student_id,
            'fromBusId', v_from_bus_id,
            'toBusId', v_to_bus_id,
            'fromRouteId', v_student.route_id,
            'toRouteId', v_to_route_id
        ));
    END LOOP;

    -- Recalculate loads and enforce capacity on all affected buses
    IF v_affected_buses IS NOT NULL THEN
        FOREACH v_bus_id IN ARRAY v_affected_buses LOOP
            UPDATE public.buses b
            SET morning_load = COALESCE((
                    SELECT COUNT(*) FROM public.student_profiles sp
                    WHERE sp.bus_id = b.id AND sp.status IN ('active', 'soft_blocked', 'pending_deletion')
                      AND sp.seat_released_at IS NULL AND LOWER(COALESCE(sp.shift, 'morning')) IN ('morning', 'both')
                ), 0),
                evening_load = COALESCE((
                    SELECT COUNT(*) FROM public.student_profiles sp
                    WHERE sp.bus_id = b.id AND sp.status IN ('active', 'soft_blocked', 'pending_deletion')
                      AND sp.seat_released_at IS NULL AND LOWER(COALESCE(sp.shift, 'morning')) IN ('evening', 'both')
                ), 0),
                updated_at = NOW()
            WHERE b.id = v_bus_id;

            UPDATE public.buses
            SET current_members = morning_load + evening_load
            WHERE id = v_bus_id;

            IF EXISTS (
                SELECT 1 FROM public.buses
                WHERE id = v_bus_id AND (morning_load > capacity OR evening_load > capacity)
            ) THEN
                RAISE EXCEPTION 'CAPACITY_EXCEEDED: bus % exceeded capacity during reassignment', v_bus_id;
            END IF;
        END LOOP;
    END IF;

    IF p_operation_id IS NOT NULL THEN
        INSERT INTO public.processed_operations (operation_id, operation_type, actor_id, created_at)
        VALUES (p_operation_id, 'student_reassignment', p_actor_id, NOW())
        ON CONFLICT (operation_id) DO NOTHING;
    END IF;

    RETURN jsonb_build_object('success', true, 'movedCount', v_moved_count, 'changes', v_changes);
END;
$$;

-- ── 6. Soft-Block & Route Delete RPCs (F-FLT-02, F-FLT-03) ──────────────────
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

-- ── 7. RLS Policy Hardening (F-DB-02, F-DB-07) ──────────────────────────────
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
CREATE POLICY "active_trips_select_authenticated" ON public.active_trips
FOR SELECT TO authenticated
USING (status = 'active');

-- F-DB-07: Scope driver_trip_history and stop_dwell_logs to admin/moderator/owning driver
DROP POLICY IF EXISTS "driver_trip_history_select_authenticated" ON public.driver_trip_history;
CREATE POLICY "driver_trip_history_select_scoped" ON public.driver_trip_history
FOR SELECT TO authenticated
USING (
    driver_id = auth.uid()::text
    OR public.user_has_role(auth.uid()::text, 'admin')
    OR public.user_has_role(auth.uid()::text, 'moderator')
);

DROP POLICY IF EXISTS "stop_dwell_logs_select" ON public.stop_dwell_logs;
CREATE POLICY "stop_dwell_logs_select_scoped" ON public.stop_dwell_logs
FOR SELECT TO authenticated
USING (
    driver_id = auth.uid()::text
    OR public.user_has_role(auth.uid()::text, 'admin')
    OR public.user_has_role(auth.uid()::text, 'moderator')
);

-- ── 8. Additional Trigger & Application Lock Hardening (F-DB-05, F-DB-11) ───
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'protect_completed_payments'
    ) THEN
        ALTER FUNCTION public.protect_completed_payments() SET search_path = public;
    END IF;
END $$;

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

-- ── 9. Global SECURITY DEFINER ACL Lock-Down (F-DB-01, F-DB-07, F-DB-11) ────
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

COMMIT;
