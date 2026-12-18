BEGIN;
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
COMMIT;
