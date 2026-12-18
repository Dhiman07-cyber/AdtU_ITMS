BEGIN;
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
COMMIT;
