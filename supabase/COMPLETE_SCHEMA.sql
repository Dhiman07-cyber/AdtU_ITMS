-- =============================================================================
-- CANONICAL DATABASE SCHEMA — ADTU ITMS (Institute Transportation Management System)
-- =============================================================================
-- This is the single, authoritative, consolidated schema for the ADTU ITMS platform.
-- It merges all historical migrations, complete domain tables, triggers, RPC functions,
-- row-level security (RLS) policies, and performance indexes into a single source of truth.
--
-- SECTIONS:
--   1. Extensions & Schema Configuration
--   2. Utility & Timestamp Triggers
--   3. Core Tables (19 Active Public Tables)
--   4. Views
--   5. Triggers
--   6. Production Indexes
--   7. Stored Procedures & Atomic RPCs
--   8. Row Level Security (RLS) Policies
--   9. Function Execution Grants & Access Control
--  10. Realtime Publication Setup
-- =============================================================================

-- =============================================================================
-- 1. EXTENSIONS & SCHEMA CONFIGURATION
-- =============================================================================
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Restrict default execution privileges on new functions in public schema
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- =============================================================================
-- 2. UTILITY & TIMESTAMP TRIGGERS
-- =============================================================================
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

CREATE OR REPLACE FUNCTION trg_set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

CREATE OR REPLACE FUNCTION update_payments_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

CREATE OR REPLACE FUNCTION update_reassignment_logs_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

-- =============================================================================
-- 3. CORE TABLES (19 Active Domain Tables)
-- =============================================================================

-- ── 3.1 Identity Domain ───────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS users (
    uid          TEXT PRIMARY KEY,
    email        TEXT NOT NULL,
    name         TEXT NOT NULL,
    role         TEXT NOT NULL CHECK (role IN ('admin', 'moderator', 'driver', 'student')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_login_at TIMESTAMPTZ
);

-- Authorization helper used inside RLS policies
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

CREATE OR REPLACE FUNCTION public.is_faculty()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.users
        WHERE uid = auth.uid()::text AND role = 'faculty'
    );
$$;

CREATE TABLE IF NOT EXISTS student_profiles (
    uid               TEXT PRIMARY KEY,
    email             TEXT,
    full_name         TEXT,
    phone             TEXT,
    alt_phone         TEXT,
    parent_name       TEXT,
    parent_phone      TEXT,
    faculty           TEXT,
    department        TEXT,
    gender            TEXT,
    dob               TEXT,
    enrollment_id     TEXT,
    blood_group       TEXT,
    address           TEXT,
    profile_photo_url TEXT,
    bus_id            TEXT,
    route_id          TEXT,
    stop_id           TEXT,
    stop_name         TEXT,
    shift             TEXT CHECK (shift IN ('Morning', 'Evening')),
    status            TEXT CHECK (status IN ('active', 'inactive', 'suspended', 'soft_blocked', 'pending_deletion', 'expired')),
    session_duration  TEXT,
    session_start_year INTEGER,
    session_end_year  INTEGER,
    semester          TEXT,
    valid_until       TIMESTAMPTZ,
    soft_block        TIMESTAMPTZ,
    hard_block        TIMESTAMPTZ,
    approved_by       TEXT,
    approved_at       TIMESTAMPTZ,
    last_processed_application_id TEXT,
    seat_released_at  TIMESTAMPTZ,
    pending_profile_update TEXT,
    expiry_reminder_count INTEGER DEFAULT 0,
    last_expiry_reminder_sent_at TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS driver_profiles (
    uid                TEXT PRIMARY KEY,
    email              TEXT,
    full_name          TEXT,
    phone              TEXT,
    alternate_phone    TEXT,
    license_number     TEXT,
    aadhar_number      TEXT,
    employee_id        TEXT,
    address            TEXT,
    profile_photo_url  TEXT,
    joining_date       TEXT,
    dob                TEXT,
    approved_by        TEXT,
    bus_id             TEXT,
    route_id           TEXT,
    assigned_bus_id    TEXT,
    assigned_route_id  TEXT,
    shift              TEXT,
    status             TEXT CHECK (status IN ('active', 'inactive', 'suspended', 'reserved')),
    is_reserved        BOOLEAN DEFAULT FALSE,
    trip_active        BOOLEAN DEFAULT FALSE,
    active_trip_id     TEXT,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS moderator_profiles (
    uid                    TEXT PRIMARY KEY,
    email                  TEXT,
    full_name              TEXT,
    phone                  TEXT,
    employee_id            TEXT,
    team_name              TEXT,
    status                 TEXT,
    profile_photo_url      TEXT,
    role                   TEXT,
    created_by             TEXT,
    faculty                TEXT,
    permissions            JSONB DEFAULT '{}'::jsonb,
    permissions_updated_at TIMESTAMPTZ,
    permissions_updated_by TEXT,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS admin_profiles (
    uid               TEXT PRIMARY KEY,
    email             TEXT,
    full_name         TEXT,
    phone             TEXT,
    employee_id       TEXT,
    role              TEXT,
    years_of_service  TEXT,
    alt_phone         TEXT,
    dob               TEXT,
    profile_photo_url TEXT,
    username          TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS unauth_users (
    uid               TEXT PRIMARY KEY,
    email             TEXT,
    display_name      TEXT,
    name              TEXT,
    role              TEXT NOT NULL DEFAULT 'student',
    status            TEXT NOT NULL DEFAULT 'pending',
    photo_url         TEXT,
    needs_application BOOLEAN DEFAULT TRUE,
    last_login_at     TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── 3.2 Fleet Domain ──────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS buses (
    id              TEXT PRIMARY KEY,
    bus_number      TEXT NOT NULL UNIQUE,
    capacity        INTEGER NOT NULL CHECK (capacity > 0),
    morning_load    INTEGER NOT NULL DEFAULT 0 CHECK (morning_load >= 0),
    evening_load    INTEGER NOT NULL DEFAULT 0 CHECK (evening_load >= 0),
    current_members INTEGER NOT NULL DEFAULT 0 CHECK (current_members >= 0),
    model           TEXT,
    year            INTEGER,
    route_id        TEXT,
    route_name      TEXT,
    driver_uid      TEXT,
    driver_name     TEXT,
    primary_driver_uid TEXT,
    assigned_driver_id TEXT,
    active_driver_id   TEXT,
    active_trip_id     TEXT,
    shift           TEXT DEFAULT 'Both',
    last_started_at TIMESTAMPTZ,
    last_ended_at   TIMESTAMPTZ,
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'maintenance')),
    driver_device_session TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS temporary_assignments (
    id          TEXT PRIMARY KEY,
    student_id  TEXT NOT NULL,
    original_bus_id TEXT NOT NULL,
    temporary_bus_id TEXT NOT NULL,
    start_date  DATE NOT NULL,
    end_date    DATE NOT NULL,
    status      TEXT NOT NULL DEFAULT 'active',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── 3.3 Route Domain ──────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS routes (
    id          TEXT PRIMARY KEY,
    route_name  TEXT NOT NULL UNIQUE,
    stops       JSONB NOT NULL DEFAULT '[]',
    buses       JSONB NOT NULL DEFAULT '[]',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed verified ground-level Guwahati route stops
INSERT INTO public.routes (id, route_name, stops, buses, created_at, updated_at)
VALUES
  (
    'route_1',
    'Route-1',
    '[
      {"stop_id": "stop_1_1", "name": "Boragaon", "stop_name": "Boragaon", "lat": 26.1128, "lng": 91.6876, "sequence": 1},
      {"stop_id": "stop_1_2", "name": "Garchuk", "stop_name": "Garchuk", "lat": 26.1122, "lng": 91.7098, "sequence": 2},
      {"stop_id": "stop_1_3", "name": "Lokhra Chariali", "stop_name": "Lokhra Chariali", "lat": 26.1117, "lng": 91.7494, "sequence": 3},
      {"stop_id": "stop_1_4", "name": "Lalmati", "stop_name": "Lalmati", "lat": 26.1132, "lng": 91.7755, "sequence": 4},
      {"stop_id": "stop_1_5", "name": "National Games Village", "stop_name": "National Games Village", "lat": 26.1145, "lng": 91.7868, "sequence": 5},
      {"stop_id": "stop_1_6", "name": "Beltola Tiniali", "stop_name": "Beltola Tiniali", "lat": 26.1241, "lng": 91.7994, "sequence": 6},
      {"stop_id": "stop_1_7", "name": "Last Gate / Dispur", "stop_name": "Last Gate / Dispur", "lat": 26.1438, "lng": 91.7896, "sequence": 7},
      {"stop_id": "stop_1_8", "name": "Ganeshguri Bus Stop", "stop_name": "Ganeshguri Bus Stop", "lat": 26.1518, "lng": 91.7836, "sequence": 8},
      {"stop_id": "stop_1_9", "name": "Zoo Road Tiniali", "stop_name": "Zoo Road Tiniali", "lat": 26.1656, "lng": 91.7812, "sequence": 9},
      {"stop_id": "stop_1_10", "name": "Gitanagar", "stop_name": "Gitanagar", "lat": 26.1738, "lng": 91.7945, "sequence": 10},
      {"stop_id": "stop_1_11", "name": "Noonmati / BG Tiniali", "stop_name": "Noonmati / BG Tiniali", "lat": 26.1825, "lng": 91.8058, "sequence": 11},
      {"stop_id": "stop_1_12", "name": "Narengi Tiniali", "stop_name": "Narengi Tiniali", "lat": 26.1795, "lng": 91.8325, "sequence": 12},
      {"stop_id": "stop_1_13", "name": "Panikhaiti Tiniali", "stop_name": "Panikhaiti Tiniali", "lat": 26.1972, "lng": 91.8575, "sequence": 13},
      {"stop_id": "stop_1_14", "name": "Assam down town University Campus", "stop_name": "Assam down town University Campus", "lat": 26.2019, "lng": 91.8615, "sequence": 14}
    ]'::jsonb,
    '[]'::jsonb,
    NOW(),
    NOW()
  ),
  (
    'route_2',
    'Route-2',
    '[
      {"stop_id": "stop_2_1", "name": "Jalukbari Bus Stop", "stop_name": "Jalukbari Bus Stop", "lat": 26.1465, "lng": 91.6625, "sequence": 1},
      {"stop_id": "stop_2_2", "name": "Maligaon Chariali", "stop_name": "Maligaon Chariali", "lat": 26.1542, "lng": 91.6972, "sequence": 2},
      {"stop_id": "stop_2_3", "name": "Bhutnath", "stop_name": "Bhutnath", "lat": 26.1654, "lng": 91.7188, "sequence": 3},
      {"stop_id": "stop_2_4", "name": "Santipur", "stop_name": "Santipur", "lat": 26.1702, "lng": 91.7248, "sequence": 4},
      {"stop_id": "stop_2_5", "name": "Bharalumukh", "stop_name": "Bharalumukh", "lat": 26.1738, "lng": 91.7322, "sequence": 5},
      {"stop_id": "stop_2_6", "name": "Fancy Bazar", "stop_name": "Fancy Bazar", "lat": 26.1828, "lng": 91.7405, "sequence": 6},
      {"stop_id": "stop_2_7", "name": "Panbazar Bus Stop", "stop_name": "Panbazar Bus Stop", "lat": 26.1850, "lng": 91.7478, "sequence": 7},
      {"stop_id": "stop_2_8", "name": "Chandmari Bus Stop", "stop_name": "Chandmari Bus Stop", "lat": 26.1882, "lng": 91.7738, "sequence": 8},
      {"stop_id": "stop_2_9", "name": "Bamunimaidan", "stop_name": "Bamunimaidan", "lat": 26.1865, "lng": 91.7892, "sequence": 9},
      {"stop_id": "stop_2_10", "name": "Narengi Tiniali", "stop_name": "Narengi Tiniali", "lat": 26.1795, "lng": 91.8325, "sequence": 10},
      {"stop_id": "stop_2_11", "name": "Assam down town University Campus", "stop_name": "Assam down town University Campus", "lat": 26.2019, "lng": 91.8615, "sequence": 11}
    ]'::jsonb,
    '[]'::jsonb,
    NOW(),
    NOW()
  ),
  (
    'route_3',
    'Route-3',
    '[
      {"stop_id": "stop_3_1", "name": "Guwahati Club", "stop_name": "Guwahati Club", "lat": 26.1858, "lng": 91.7578, "sequence": 1},
      {"stop_id": "stop_3_2", "name": "Silpukhuri", "stop_name": "Silpukhuri", "lat": 26.1872, "lng": 91.7642, "sequence": 2},
      {"stop_id": "stop_3_3", "name": "Anuradha Cinema / Chandmari", "stop_name": "Anuradha Cinema / Chandmari", "lat": 26.1874, "lng": 91.7798, "sequence": 3},
      {"stop_id": "stop_3_4", "name": "Bamunimaidan Industrial Area", "stop_name": "Bamunimaidan Industrial Area", "lat": 26.1860, "lng": 91.7945, "sequence": 4},
      {"stop_id": "stop_3_5", "name": "New Guwahati", "stop_name": "New Guwahati", "lat": 26.1848, "lng": 91.8012, "sequence": 5},
      {"stop_id": "stop_3_6", "name": "Noonmati Sector 2", "stop_name": "Noonmati Sector 2", "lat": 26.1835, "lng": 91.8122, "sequence": 6},
      {"stop_id": "stop_3_7", "name": "Narengi Tiniali", "stop_name": "Narengi Tiniali", "lat": 26.1795, "lng": 91.8325, "sequence": 7},
      {"stop_id": "stop_3_8", "name": "Panikhaiti Tiniali", "stop_name": "Panikhaiti Tiniali", "lat": 26.1972, "lng": 91.8575, "sequence": 8},
      {"stop_id": "stop_3_9", "name": "Assam down town University Campus", "stop_name": "Assam down town University Campus", "lat": 26.2019, "lng": 91.8615, "sequence": 9}
    ]'::jsonb,
    '[]'::jsonb,
    NOW(),
    NOW()
  ),
  (
    'route_4',
    'Route-4',
    '[
      {"stop_id": "stop_4_1", "name": "Paltan Bazar ASTC", "stop_name": "Paltan Bazar ASTC", "lat": 26.1818, "lng": 91.7516, "sequence": 1},
      {"stop_id": "stop_4_2", "name": "Ulubari Bus Stop", "stop_name": "Ulubari Bus Stop", "lat": 26.1732, "lng": 91.7568, "sequence": 2},
      {"stop_id": "stop_4_3", "name": "Bora Service", "stop_name": "Bora Service", "lat": 26.1704, "lng": 91.7618, "sequence": 3},
      {"stop_id": "stop_4_4", "name": "Bhangagarh / GMCH", "stop_name": "Bhangagarh / GMCH", "lat": 26.1652, "lng": 91.7684, "sequence": 4},
      {"stop_id": "stop_4_5", "name": "Christian Basti", "stop_name": "Christian Basti", "lat": 26.1592, "lng": 91.7758, "sequence": 5},
      {"stop_id": "stop_4_6", "name": "Ganeshguri", "stop_name": "Ganeshguri", "lat": 26.1518, "lng": 91.7836, "sequence": 6},
      {"stop_id": "stop_4_7", "name": "Down Town Hospital", "stop_name": "Down Town Hospital", "lat": 26.1394, "lng": 91.7992, "sequence": 7},
      {"stop_id": "stop_4_8", "name": "Six Mile Bus Stop", "stop_name": "Six Mile Bus Stop", "lat": 26.1348, "lng": 91.8062, "sequence": 8},
      {"stop_id": "stop_4_9", "name": "Barbari VIP Road", "stop_name": "Barbari VIP Road", "lat": 26.1518, "lng": 91.8152, "sequence": 9},
      {"stop_id": "stop_4_10", "name": "Magzine VIP Road", "stop_name": "Magzine VIP Road", "lat": 26.1615, "lng": 91.8214, "sequence": 10},
      {"stop_id": "stop_4_11", "name": "Patharkuwary", "stop_name": "Patharkuwary", "lat": 26.1695, "lng": 91.8268, "sequence": 11},
      {"stop_id": "stop_4_12", "name": "Narengi Tiniali", "stop_name": "Narengi Tiniali", "lat": 26.1795, "lng": 91.8325, "sequence": 12},
      {"stop_id": "stop_4_13", "name": "Panikhaiti Tiniali", "stop_name": "Panikhaiti Tiniali", "lat": 26.1972, "lng": 91.8575, "sequence": 13},
      {"stop_id": "stop_4_14", "name": "Assam down town University Campus", "stop_name": "Assam down town University Campus", "lat": 26.2019, "lng": 91.8615, "sequence": 14}
    ]'::jsonb,
    '[]'::jsonb,
    NOW(),
    NOW()
  ),
  (
    'route_7',
    'Route-7',
    '[
      {"stop_id": "stop_7_1", "name": "Down Town Hospital", "stop_name": "Down Town Hospital", "lat": 26.1394, "lng": 91.7992, "sequence": 1},
      {"stop_id": "stop_7_2", "name": "Sixmile Bus Stop", "stop_name": "Sixmile Bus Stop", "lat": 26.1348, "lng": 91.8062, "sequence": 2},
      {"stop_id": "stop_7_3", "name": "Barbari VIP Road", "stop_name": "Barbari VIP Road", "lat": 26.1518, "lng": 91.8152, "sequence": 3},
      {"stop_id": "stop_7_4", "name": "Magzine VIP Road", "stop_name": "Magzine VIP Road", "lat": 26.1615, "lng": 91.8214, "sequence": 4},
      {"stop_id": "stop_7_5", "name": "Patharkuwary", "stop_name": "Patharkuwary", "lat": 26.1695, "lng": 91.8268, "sequence": 5},
      {"stop_id": "stop_7_6", "name": "Narengi Tiniali", "stop_name": "Narengi Tiniali", "lat": 26.1795, "lng": 91.8325, "sequence": 6},
      {"stop_id": "stop_7_7", "name": "Assam down town University Campus", "stop_name": "Assam down town University Campus", "lat": 26.2019, "lng": 91.8615, "sequence": 7}
    ]'::jsonb,
    '[]'::jsonb,
    NOW(),
    NOW()
  ),
  (
    'route_8',
    'Route-8',
    '[
      {"stop_id": "stop_8_1", "name": "Lakhmi Mandir (Beltola)", "stop_name": "Lakhmi Mandir (Beltola)", "lat": 26.1282, "lng": 91.7958, "sequence": 1},
      {"stop_id": "stop_8_2", "name": "Beltola (Wireless)", "stop_name": "Beltola (Wireless)", "lat": 26.1368, "lng": 91.7924, "sequence": 2},
      {"stop_id": "stop_8_3", "name": "Last Gate / Dispur", "stop_name": "Last Gate / Dispur", "lat": 26.1438, "lng": 91.7896, "sequence": 3},
      {"stop_id": "stop_8_4", "name": "Six Mile Bus Stop", "stop_name": "Six Mile Bus Stop", "lat": 26.1348, "lng": 91.8062, "sequence": 4},
      {"stop_id": "stop_8_5", "name": "Narengi Tiniali", "stop_name": "Narengi Tiniali", "lat": 26.1795, "lng": 91.8325, "sequence": 5},
      {"stop_id": "stop_8_6", "name": "Assam down town University Campus", "stop_name": "Assam down town University Campus", "lat": 26.2019, "lng": 91.8615, "sequence": 6}
    ]'::jsonb,
    '[]'::jsonb,
    NOW(),
    NOW()
  )
ON CONFLICT (id) DO UPDATE SET
  route_name = EXCLUDED.route_name,
  stops = EXCLUDED.stops,
  updated_at = NOW();

-- ── 3.4 Application Domain ────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS applications (
    application_id              TEXT PRIMARY KEY,
    applicant_uid               TEXT NOT NULL,
    applicant_email             TEXT,
    email                       TEXT,
    state                       TEXT NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'awaiting_verification', 'verified', 'submitted', 'verified_upcoming', 'pending_seat_allocation', 'approved', 'rejected', 'expired')),
    application_type            TEXT NOT NULL DEFAULT 'fresh' CHECK (application_type IN ('fresh', 'future', 'renewal', 'renewal_after_soft_block', 'new')),
    form_data                   JSONB DEFAULT '{}',
    state_history               JSONB DEFAULT '[]',
    target_session              JSONB,
    pending_verifier            TEXT,
    verification_attempts       INTEGER DEFAULT 0,
    verified_at                 TIMESTAMPTZ,
    verified_by                 TEXT,
    verified_by_id              TEXT,
    submitted_at                TIMESTAMPTZ,
    submitted_by                TEXT,
    approved_at                 TIMESTAMPTZ,
    approved_by                 TEXT,
    approved_by_id              TEXT,
    application_version         TEXT,
    needs_capacity_review       BOOLEAN DEFAULT FALSE,
    reassignment_reason         TEXT,
    has_alternative_buses       BOOLEAN DEFAULT FALSE,
    payment_id                  TEXT,
    eligible_approval           TIMESTAMPTZ,
    linked_student_uid          TEXT,
    verified_upcoming_at        TIMESTAMPTZ,
    verified_upcoming_by        TEXT,
    verified_upcoming_by_id     TEXT,
    pending_seat_allocation_at  TIMESTAMPTZ,
    assigned_driver_id          TEXT,
    assigned_driver_name        TEXT,
    expired_at                  TIMESTAMPTZ,
    expiry_reason               TEXT,
    eligible_reminder_sent_at   TIMESTAMPTZ,
    bus_id                      TEXT,
    route_id                    TEXT,
    stop_name                   TEXT,
    shift                       TEXT,
    session_start_year          INTEGER,
    session_end_year            INTEGER,
    processing_lock             TEXT,
    processing_lease_expires_at TIMESTAMPTZ,
    processing_started_at       TIMESTAMPTZ,
    processing_result           JSONB,
    processing_completed_at     TIMESTAMPTZ,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by                  TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_applications_active_student_session 
ON applications (applicant_uid, COALESCE(session_start_year, 0)) 
WHERE state NOT IN ('rejected', 'cancelled', 'expired');

-- ── 3.5 Financial Domain (Payments Ledger) ─────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_uid TEXT NOT NULL,
  amount NUMERIC(10,2) NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  payment_method TEXT,
  method TEXT,
  status TEXT NOT NULL DEFAULT 'Pending',
  order_id TEXT,
  payment_id TEXT UNIQUE,
  razorpay_payment_id TEXT,
  razorpay_order_id TEXT,
  receipt_id TEXT,
  academic_year TEXT,
  session_start_year INTEGER,
  session_end_year INTEGER,
  duration_years INTEGER,
  transaction_date TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  notes TEXT,
  student_name TEXT,
  student_id TEXT,
  offline_transaction_id TEXT,
  document_signature TEXT,
  approved_by JSONB,
  approved_at TIMESTAMPTZ,
  fee_tier TEXT,
  bus_id TEXT,
  route_id TEXT,
  stop_name TEXT,
  shift TEXT,
  application_id TEXT,
  renewal_id TEXT,
  valid_from TIMESTAMPTZ,
  valid_until TIMESTAMPTZ,
  metadata JSONB
);

-- Ensure optional columns exist if table already exists in older schema
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS method TEXT;
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS razorpay_payment_id TEXT;
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS razorpay_order_id TEXT;
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS session_start_year INTEGER;
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS duration_years INTEGER;
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS transaction_date TIMESTAMPTZ;
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS approved_by JSONB;
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

-- ── 3.6 Realtime & Operations Domain ──────────────────────────────────────────


CREATE TABLE IF NOT EXISTS public.processed_payments (
    payment_id TEXT PRIMARY KEY,
    order_id TEXT,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    amount NUMERIC,
    enrollment_id TEXT,
    user_id TEXT,
    source TEXT DEFAULT 'system',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.active_trips (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id UUID NOT NULL UNIQUE,
  bus_id TEXT NOT NULL UNIQUE,
  driver_id TEXT NOT NULL UNIQUE,
  route_id TEXT NOT NULL,
  shift TEXT NOT NULL,
  device_id TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status = 'active'),
  start_time TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_heartbeat TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  fcm_start_sent BOOLEAN NOT NULL DEFAULT false,
  fcm_end_sent BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Note: Ephemeral real-time GPS tracking is handled exclusively by the Redis & WebSocket (WS1)
-- cluster. High-frequency telemetry fixes are never written to PostgreSQL.


CREATE TABLE IF NOT EXISTS waiting_flags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_uid TEXT NOT NULL,
  student_id TEXT,
  student_name TEXT NOT NULL,
  bus_id TEXT NOT NULL,
  route_id TEXT NOT NULL,
  stop_id TEXT,
  stop_name TEXT,
  stop_lat DOUBLE PRECISION,
  stop_lng DOUBLE PRECISION,
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  route_progress_meters DOUBLE PRECISION,
  ack_sent BOOLEAN NOT NULL DEFAULT FALSE,
  shift TEXT,
  status TEXT NOT NULL DEFAULT 'raised' CHECK (status IN ('raised', 'acknowledged', 'waiting', 'boarded', 'expired', 'cancelled', 'removed')),
  message TEXT,
  trip_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  expires_at TIMESTAMPTZ,
  ack_by_driver_uid TEXT
);

CREATE TABLE IF NOT EXISTS public.driver_trip_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id UUID NOT NULL UNIQUE,
  bus_id TEXT NOT NULL,
  driver_id TEXT NOT NULL,
  route_id TEXT NOT NULL,
  shift TEXT NOT NULL,
  status TEXT NOT NULL CONSTRAINT driver_trip_history_status_check CHECK (status = ANY (ARRAY['completed'::text, 'cancelled'::text, 'terminated_early'::text])),
  start_time TIMESTAMPTZ NOT NULL,
  end_time TIMESTAMPTZ NOT NULL,
  duration_seconds INTEGER,
  distance_km DOUBLE PRECISION,
  average_speed_kmh DOUBLE PRECISION,
  max_speed_kmh DOUBLE PRECISION,
  stop_events JSONB DEFAULT '[]',
  ended_reason TEXT DEFAULT 'completed' CONSTRAINT driver_trip_history_ended_reason_check CHECK (ended_reason = ANY (ARRAY['completed'::text, 'completed_stale'::text, 'cancelled'::text, 'force_ended'::text, 'short_trip'::text])),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS driver_location_updates (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trip_id     UUID,
    driver_id   TEXT NOT NULL,
    bus_id      TEXT NOT NULL,
    latitude    DOUBLE PRECISION NOT NULL,
    longitude   DOUBLE PRECISION NOT NULL,
    accuracy    DOUBLE PRECISION,
    speed       DOUBLE PRECISION,
    heading     DOUBLE PRECISION,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── 3.7 SRE, Security & Notification Domain ───────────────────────────────────

CREATE TABLE IF NOT EXISTS public.audit_events (
    id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
    action      TEXT NOT NULL,
    category    TEXT NOT NULL,
    severity    TEXT NOT NULL DEFAULT 'low',
    summary     TEXT,
    actor_id    TEXT NOT NULL,
    actor_name  TEXT,
    actor_role  TEXT NOT NULL DEFAULT 'system',
    target_type TEXT,
    target_id   TEXT,
    target_name TEXT,
    metadata    JSONB NOT NULL DEFAULT '{}',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_events_created_at ON public.audit_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_events_category ON public.audit_events (category, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_events_actor ON public.audit_events (actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_events_target ON public.audit_events (target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_audit_events_metadata_opid ON public.audit_events ((metadata->>'operationId')) WHERE (metadata->>'operationId') IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.device_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  feature TEXT NOT NULL,
  platform TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_active TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ,
  ip_address TEXT,
  user_agent TEXT,
  app_version TEXT,
  CONSTRAINT unique_user_feature UNIQUE(user_id, feature)
);

CREATE TABLE IF NOT EXISTS public.reassignment_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_id TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_label TEXT NOT NULL,
  logged_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'pending',
  records_count INTEGER NOT NULL DEFAULT 0,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  summary TEXT,
  changes JSONB NOT NULL DEFAULT '[]'::jsonb,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  rollback_of TEXT,
  bus_id TEXT,
  driver_id TEXT,
  route_id TEXT,
  can_rollback BOOLEAN NOT NULL DEFAULT true,
  rolled_back_at TIMESTAMPTZ,
  rolled_back_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.fcm_tokens (
    token       TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    role        TEXT,
    device_type TEXT,
    id          TEXT DEFAULT gen_random_uuid()::text,
    token_hash  TEXT,
    platform    TEXT,
    last_seen   TIMESTAMPTZ,
    valid       BOOLEAN DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications (
    id                          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
    title                       TEXT NOT NULL,
    content                     TEXT NOT NULL,
    message                     TEXT,
    type                        TEXT NOT NULL,
    priority                    TEXT NOT NULL DEFAULT 'normal',
    target_role                 TEXT,
    sender                      JSONB DEFAULT '{}'::jsonb,
    sender_user_id              TEXT,
    sender_name                 TEXT,
    sender_role                 TEXT,
    target                      JSONB DEFAULT '{}'::jsonb,
    recipient_ids               TEXT[] DEFAULT '{}',
    auto_injected_recipient_ids TEXT[] DEFAULT '{}',
    read_by_user_ids            TEXT[] DEFAULT '{}',
    read_by                     TEXT[] DEFAULT '{}',
    hidden_for_user_ids         TEXT[] DEFAULT '{}',
    is_edited                   BOOLEAN DEFAULT FALSE,
    is_deleted_globally         BOOLEAN DEFAULT FALSE,
    is_deleted                  BOOLEAN DEFAULT FALSE,
    deleted_by_user_id          TEXT,
    deleted_at                  TIMESTAMPTZ,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at                  TIMESTAMPTZ,
    edit_history                JSONB DEFAULT '[]'::jsonb,
    metadata                    JSONB DEFAULT '{}'::jsonb,
    data                        JSONB DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS public.system_settings (
    key         TEXT PRIMARY KEY,
    value       JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by  TEXT
);

CREATE TABLE IF NOT EXISTS public.stop_dwell_logs (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trip_id       TEXT NOT NULL,
    bus_id        TEXT NOT NULL,
    driver_id     TEXT NOT NULL,
    route_id      TEXT NOT NULL,
    stop_id       TEXT NOT NULL,
    stop_name     TEXT NOT NULL,
    arrived_at    TIMESTAMPTZ NOT NULL,
    departed_at   TIMESTAMPTZ,
    dwell_seconds INTEGER NOT NULL DEFAULT 0 CHECK (dwell_seconds >= 0),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stop_dwell_logs_trip_id ON public.stop_dwell_logs(trip_id);
CREATE INDEX IF NOT EXISTS idx_stop_dwell_logs_bus_time ON public.stop_dwell_logs(bus_id, arrived_at DESC);
CREATE INDEX IF NOT EXISTS idx_stop_dwell_logs_route_stop ON public.stop_dwell_logs(route_id, stop_name);

-- =============================================================================
-- 4. VIEWS
-- =============================================================================
CREATE OR REPLACE VIEW public.bus_stop_counts_view WITH (security_invoker = true) AS
SELECT 
    b.id as bus_id,
    b.bus_number,
    r.id as route_id,
    r.route_name,
    s.stop_name,
    s.shift,
    COUNT(s.uid) as student_count
FROM public.buses b
JOIN public.routes r ON r.buses @> jsonb_build_array(b.id) OR r.buses @> jsonb_build_array(b.bus_number)
LEFT JOIN public.student_profiles s ON s.bus_id = b.id AND s.status = 'active'
WHERE s.stop_name IS NOT NULL
GROUP BY b.id, b.bus_number, r.id, r.route_name, s.stop_name, s.shift;

-- =============================================================================
-- 5. TRIGGERS (Auto updated_at)
-- =============================================================================
DO $$
DECLARE
    tbl TEXT;
    tbls TEXT[] := ARRAY[
        'users', 'student_profiles', 'driver_profiles', 'moderator_profiles',
        'admin_profiles', 'unauth_users', 'buses', 'temporary_assignments',
        'routes', 'applications', 'fcm_tokens', 'notifications', 'active_trips'
    ];
BEGIN
    FOREACH tbl IN ARRAY tbls LOOP
        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = tbl AND table_schema = 'public') THEN
            EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON %I', tbl, tbl);
            EXECUTE format('CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION update_updated_at_column()', tbl, tbl);
        END IF;
    END LOOP;
END $$;

DROP TRIGGER IF EXISTS update_payments_updated_at_trigger ON public.payments;
CREATE TRIGGER update_payments_updated_at_trigger
  BEFORE UPDATE ON public.payments
  FOR EACH ROW
  EXECUTE FUNCTION update_payments_updated_at();

-- True Financial Immutability Protection: Prevent deletion or tampering of finalized payment records
CREATE OR REPLACE FUNCTION protect_completed_payments()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    -- 1. DELETE PROTECTION: Forbid deleting any finalized, duplicate, unresolved, refunded, refund-denied, or rejected payment record
    IF TG_OP = 'DELETE' THEN
        IF OLD.status IN ('Completed', 'Duplicate_Pending_Refund', 'Captured_Pending_Review', 'Refunded', 'Refund_Denied', 'Rejected') THEN
            RAISE EXCEPTION 'Cannot delete finalized or audit payment record %', OLD.payment_id;
        END IF;
        RETURN OLD;
    ELSIF TG_OP = 'UPDATE' THEN
        -- 2. IMMUTABILITY OF IDENTITY & FINANCIAL FIELDS FOR FINALIZED / AUDIT RECORDS
        -- Uses NULL-safe IS DISTINCT FROM comparison for all fields including nullable provider identifiers
        IF OLD.status IN ('Completed', 'Duplicate_Pending_Refund', 'Refunded', 'Refund_Denied', 'Rejected') AND (
            NEW.amount IS DISTINCT FROM OLD.amount OR
            NEW.currency IS DISTINCT FROM OLD.currency OR
            NEW.method IS DISTINCT FROM OLD.method OR
            NEW.student_uid IS DISTINCT FROM OLD.student_uid OR
            NEW.student_id IS DISTINCT FROM OLD.student_id OR
            NEW.payment_id IS DISTINCT FROM OLD.payment_id OR
            NEW.razorpay_payment_id IS DISTINCT FROM OLD.razorpay_payment_id OR
            NEW.razorpay_order_id IS DISTINCT FROM OLD.razorpay_order_id OR
            NEW.session_start_year IS DISTINCT FROM OLD.session_start_year OR
            NEW.session_end_year IS DISTINCT FROM OLD.session_end_year
        ) THEN
            RAISE EXCEPTION 'Cannot mutate financial or identity fields of finalized/audit payment record % (current status: %)', OLD.payment_id, OLD.status;
        ELSIF OLD.status = 'Captured_Pending_Review' THEN
            -- Financial, method, and transaction identifiers are strictly immutable on Captured_Pending_Review
            IF (
                NEW.amount IS DISTINCT FROM OLD.amount OR
                NEW.currency IS DISTINCT FROM OLD.currency OR
                NEW.method IS DISTINCT FROM OLD.method OR
                NEW.student_uid IS DISTINCT FROM OLD.student_uid OR
                NEW.payment_id IS DISTINCT FROM OLD.payment_id OR
                NEW.razorpay_payment_id IS DISTINCT FROM OLD.razorpay_payment_id OR
                NEW.razorpay_order_id IS DISTINCT FROM OLD.razorpay_order_id
            ) THEN
                RAISE EXCEPTION 'Cannot mutate financial or provider identity fields of Captured_Pending_Review payment record %', OLD.payment_id;
            END IF;

            -- If remaining in Captured_Pending_Review, session years cannot be mutated without a formal status transition
            IF NEW.status = 'Captured_Pending_Review' AND (
                NEW.session_start_year IS DISTINCT FROM OLD.session_start_year OR
                NEW.session_end_year IS DISTINCT FROM OLD.session_end_year
            ) THEN
                RAISE EXCEPTION 'Cannot alter session fields of Captured_Pending_Review record % without reconciling to Completed', OLD.payment_id;
            END IF;
        END IF;

        -- 3. LIFECYCLE TRANSITION CONSTRAINTS
        -- A. Completed transition constraints:
        -- Completed may ONLY transition to 'Refunded' when a verified full refund is recorded with complete audit evidence.
        -- Any other status change is strictly forbidden.
        IF OLD.status = 'Completed' AND NEW.status IS DISTINCT FROM OLD.status THEN
            IF NEW.status = 'Refunded' THEN
                -- Explicit safe refund transition requirements:
                -- 1. Authorized actor recorded
                IF NEW.approved_by IS NULL THEN
                    RAISE EXCEPTION 'Cannot transition Completed payment % to Refunded without authorized actor (approved_by)', OLD.payment_id;
                END IF;
                -- 2. Timestamp recorded
                IF NEW.approved_at IS NULL THEN
                    RAISE EXCEPTION 'Cannot transition Completed payment % to Refunded without refund timestamp (approved_at)', OLD.payment_id;
                END IF;
                -- 3. External refund reference in metadata
                IF NEW.metadata IS NULL OR (
                    (NEW.metadata->>'refund_id' IS NULL OR TRIM(NEW.metadata->>'refund_id') = '') AND
                    (NEW.metadata->>'external_refund_ref' IS NULL OR TRIM(NEW.metadata->>'external_refund_ref') = '') AND
                    (NEW.metadata->>'razorpay_refund_id' IS NULL OR TRIM(NEW.metadata->>'razorpay_refund_id') = '')
                ) THEN
                    RAISE EXCEPTION 'Cannot transition Completed payment % to Refunded without external refund reference in metadata', OLD.payment_id;
                END IF;
                -- 4. Cumulative refunded amount must equal or exceed original captured amount
                IF NEW.metadata IS NULL OR NEW.metadata->>'refunded_amount' IS NULL OR
                   (NEW.metadata->>'refunded_amount')::NUMERIC < (OLD.amount - 0.01) THEN
                    RAISE EXCEPTION 'Cannot transition Completed payment % to Refunded: cumulative refunded amount (%) must equal or exceed original captured amount (%)',
                        OLD.payment_id, COALESCE(NEW.metadata->>'refunded_amount', '0'), OLD.amount;
                END IF;
            ELSE
                RAISE EXCEPTION 'Cannot mutate status of Completed payment record %: permitted transition is only to Refunded upon verified full refund (attempted: %)', OLD.payment_id, NEW.status;
            END IF;
        END IF;

        -- B. Duplicate_Pending_Refund may only transition to 'Refunded' or 'Refund_Denied' (manual audit outcomes)
        IF OLD.status = 'Duplicate_Pending_Refund' AND NEW.status IS DISTINCT FROM OLD.status THEN
            IF NEW.status NOT IN ('Refunded', 'Refund_Denied') THEN
                RAISE EXCEPTION 'Invalid status transition for Duplicate_Pending_Refund record %: permitted transitions are only Refunded or Refund_Denied (attempted: %)', OLD.payment_id, NEW.status;
            END IF;
        END IF;

        -- C. Captured_Pending_Review reconciliation transition:
        -- Permitted transitions are only: Completed, Duplicate_Pending_Refund, Refunded, or Refund_Denied
        IF OLD.status = 'Captured_Pending_Review' AND NEW.status IS DISTINCT FROM OLD.status THEN
            IF NEW.status = 'Completed' THEN
                -- Explicit safe reconciliation operation requirements:
                -- 1. Valid session bounds: start < end
                IF NEW.session_start_year IS NULL OR NEW.session_end_year IS NULL OR NEW.session_start_year >= NEW.session_end_year THEN
                    RAISE EXCEPTION 'Cannot resolve Captured_Pending_Review % to Completed without valid session boundaries (start < end)', OLD.payment_id;
                END IF;
                -- 2. Authorized actor recorded
                IF NEW.approved_by IS NULL THEN
                    RAISE EXCEPTION 'Cannot reconcile Captured_Pending_Review % to Completed without authorized actor (approved_by)', OLD.payment_id;
                END IF;
                -- 3. Timestamp recorded
                IF NEW.approved_at IS NULL THEN
                    RAISE EXCEPTION 'Cannot reconcile Captured_Pending_Review % to Completed without reconciliation timestamp (approved_at)', OLD.payment_id;
                END IF;
                -- 4. Audit evidence documented in metadata
                IF NEW.metadata IS NULL OR NEW.metadata->>'reconciliation_evidence' IS NULL OR TRIM(NEW.metadata->>'reconciliation_evidence') = '' THEN
                    RAISE EXCEPTION 'Cannot reconcile Captured_Pending_Review % to Completed without documented reconciliation_evidence in metadata', OLD.payment_id;
                END IF;
            ELSIF NEW.status NOT IN ('Duplicate_Pending_Refund', 'Refunded', 'Refund_Denied') THEN
                RAISE EXCEPTION 'Invalid status transition for Captured_Pending_Review record %: permitted transitions are Completed (with valid session and audit evidence), Duplicate_Pending_Refund, Refunded, or Refund_Denied (attempted: %)', OLD.payment_id, NEW.status;
            END IF;
        END IF;

        -- D. External refund verification requirement: transition to Refunded requires external refund reference and authorized actor
        IF NEW.status = 'Refunded' AND OLD.status <> 'Refunded' THEN
            IF NEW.approved_by IS NULL THEN
                RAISE EXCEPTION 'Cannot mark payment % as Refunded without authorized actor (approved_by)', OLD.payment_id;
            END IF;
            IF NEW.metadata IS NULL OR (
                (NEW.metadata->>'refund_id' IS NULL OR TRIM(NEW.metadata->>'refund_id') = '') AND
                (NEW.metadata->>'external_refund_ref' IS NULL OR TRIM(NEW.metadata->>'external_refund_ref') = '') AND
                (NEW.metadata->>'razorpay_refund_id' IS NULL OR TRIM(NEW.metadata->>'razorpay_refund_id') = '')
            ) THEN
                RAISE EXCEPTION 'Cannot mark payment % as Refunded without external refund reference in metadata (refund_id, external_refund_ref, or razorpay_refund_id)', OLD.payment_id;
            END IF;
        END IF;

        -- E. Refund denial audit requirement: transition to Refund_Denied requires denial reason and authorized actor
        IF NEW.status = 'Refund_Denied' AND OLD.status <> 'Refund_Denied' THEN
            IF NEW.approved_by IS NULL THEN
                RAISE EXCEPTION 'Cannot mark payment % as Refund_Denied without authorized actor (approved_by)', OLD.payment_id;
            END IF;
            IF NEW.metadata IS NULL OR (NEW.metadata->>'denial_reason' IS NULL OR TRIM(NEW.metadata->>'denial_reason') = '') THEN
                RAISE EXCEPTION 'Cannot mark payment % as Refund_Denied without documented denial_reason in metadata', OLD.payment_id;
            END IF;
        END IF;

        -- F. Refunded, Refund_Denied and Rejected are terminal: once marked, status cannot change
        IF OLD.status IN ('Refunded', 'Refund_Denied', 'Rejected') AND NEW.status IS DISTINCT FROM OLD.status THEN
            RAISE EXCEPTION 'Cannot mutate status of terminal payment record % (status: %)', OLD.payment_id, OLD.status;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_completed_payments_trigger ON public.payments;
CREATE TRIGGER protect_completed_payments_trigger
    BEFORE UPDATE OR DELETE ON public.payments
    FOR EACH ROW
    EXECUTE FUNCTION protect_completed_payments();

-- High-Performance Scalable Payment KPI Aggregation Function
CREATE OR REPLACE FUNCTION public.get_payment_analytics_aggregates()
RETURNS TABLE (
  total_payments BIGINT,
  completed_payments BIGINT,
  pending_payments BIGINT,
  duplicate_refund_count BIGINT,
  unresolved_review_count BIGINT,
  refund_denied_count BIGINT,
  total_revenue NUMERIC,
  online_payments BIGINT,
  offline_payments BIGINT
) AS $$
BEGIN
  RETURN QUERY
  SELECT
    COUNT(*)::BIGINT AS total_payments,
    COUNT(*) FILTER (WHERE status = 'Completed' OR LOWER(status) = 'completed')::BIGINT AS completed_payments,
    COUNT(*) FILTER (WHERE status = 'Pending' OR LOWER(status) = 'pending')::BIGINT AS pending_payments,
    COUNT(*) FILTER (WHERE status = 'Duplicate_Pending_Refund' OR LOWER(status) = 'duplicate_pending_refund')::BIGINT AS duplicate_refund_count,
    COUNT(*) FILTER (WHERE status = 'Captured_Pending_Review' OR LOWER(status) = 'captured_pending_review')::BIGINT AS unresolved_review_count,
    COUNT(*) FILTER (WHERE status = 'Refund_Denied' OR LOWER(status) = 'refund_denied')::BIGINT AS refund_denied_count,
    COALESCE(SUM(amount) FILTER (WHERE status = 'Completed' OR LOWER(status) = 'completed'), 0)::NUMERIC AS total_revenue,
    COUNT(*) FILTER (WHERE (status = 'Completed' OR LOWER(status) = 'completed') AND (method = 'Online' OR LOWER(method) = 'online'))::BIGINT AS online_payments,
    COUNT(*) FILTER (WHERE (status = 'Completed' OR LOWER(status) = 'completed') AND (method = 'Offline' OR LOWER(method) = 'offline'))::BIGINT AS offline_payments
  FROM public.payments;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.get_payment_analytics_aggregates() FROM public;
REVOKE EXECUTE ON FUNCTION public.get_payment_analytics_aggregates() FROM anon;
REVOKE EXECUTE ON FUNCTION public.get_payment_analytics_aggregates() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.get_payment_analytics_aggregates() TO service_role;


DROP TRIGGER IF EXISTS trigger_update_reassignment_logs_updated_at ON public.reassignment_logs;
CREATE TRIGGER trigger_update_reassignment_logs_updated_at
  BEFORE UPDATE ON public.reassignment_logs
  FOR EACH ROW
  EXECUTE FUNCTION update_reassignment_logs_updated_at();

-- =============================================================================
-- 6. PRODUCTION INDEXES
-- =============================================================================
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);

CREATE INDEX IF NOT EXISTS idx_student_profiles_bus_id ON student_profiles(bus_id);
CREATE INDEX IF NOT EXISTS idx_student_profiles_route_id ON student_profiles(route_id);
CREATE INDEX IF NOT EXISTS idx_student_profiles_status ON student_profiles(status);
CREATE INDEX IF NOT EXISTS idx_student_profiles_shift ON student_profiles(shift);
CREATE INDEX IF NOT EXISTS idx_student_profiles_enrollment_id ON student_profiles(enrollment_id);
CREATE INDEX IF NOT EXISTS idx_student_profiles_status_uid ON student_profiles(status, uid);
CREATE INDEX IF NOT EXISTS idx_student_profiles_uid_status ON student_profiles(uid, status);
CREATE INDEX IF NOT EXISTS idx_student_profiles_seat_released ON student_profiles(bus_id, status) WHERE seat_released_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_driver_profiles_status ON driver_profiles(status);
CREATE INDEX IF NOT EXISTS idx_driver_profiles_is_reserved ON driver_profiles(is_reserved);

CREATE INDEX IF NOT EXISTS idx_applications_applicant_uid ON applications(applicant_uid);
CREATE INDEX IF NOT EXISTS idx_applications_applicant_state ON applications(applicant_uid, state);
CREATE INDEX IF NOT EXISTS idx_applications_state ON applications(state);
CREATE INDEX IF NOT EXISTS idx_applications_state_type ON applications(state, application_type);
CREATE INDEX IF NOT EXISTS idx_applications_bus_id ON applications(bus_id);
CREATE INDEX IF NOT EXISTS idx_applications_created_at ON applications(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_buses_route_id ON buses(route_id);
CREATE INDEX IF NOT EXISTS idx_reassignment_logs_rollback_of ON reassignment_logs(rollback_of);
CREATE INDEX IF NOT EXISTS idx_reassignment_logs_status ON reassignment_logs(status);
CREATE INDEX IF NOT EXISTS idx_notifications_sender_user_id ON notifications(sender_user_id);
CREATE INDEX IF NOT EXISTS idx_processed_payments_expires_at ON processed_payments(expires_at);
CREATE INDEX IF NOT EXISTS idx_processed_payments_order_id ON processed_payments(order_id);

CREATE INDEX IF NOT EXISTS idx_payments_student_uid ON payments(student_uid);
CREATE INDEX IF NOT EXISTS idx_payments_student_status ON payments(student_uid, status);
CREATE INDEX IF NOT EXISTS idx_payments_payment_id ON payments(payment_id);
CREATE INDEX IF NOT EXISTS idx_payments_order_id ON payments(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_razorpay_payment_id ON payments(razorpay_payment_id);
CREATE INDEX IF NOT EXISTS idx_payments_razorpay_order_id ON payments(razorpay_order_id);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status);
CREATE INDEX IF NOT EXISTS idx_payments_created_at ON payments(created_at DESC);

-- Ensure database-level concurrency protection: at most one Completed payment per student and academic session
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_one_completed_per_session
ON payments(student_uid, session_start_year, session_end_year)
WHERE status = 'Completed';

-- Ensure database-level idempotency: at most one payment record per Razorpay payment ID
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_unique_razorpay_payment_id
ON payments(razorpay_payment_id)
WHERE razorpay_payment_id IS NOT NULL;

-- Prevent reuse of the same offline bank transaction reference on active/completed payments
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_unique_offline_tx_id
ON public.payments (LOWER(TRIM(offline_transaction_id)))
WHERE offline_transaction_id IS NOT NULL
  AND TRIM(offline_transaction_id) <> ''
  AND status IN ('Completed', 'Pending');

-- Enforce that Completed payments must have non-null session start and end years
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_payments_completed_session'
  ) THEN
    ALTER TABLE public.payments ADD CONSTRAINT chk_payments_completed_session
      CHECK (status <> 'Completed' OR (session_start_year IS NOT NULL AND session_end_year IS NOT NULL));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_active_trips_bus_id ON active_trips(bus_id);
CREATE INDEX IF NOT EXISTS idx_active_trips_driver_id ON active_trips(driver_id);
CREATE INDEX IF NOT EXISTS idx_active_trips_status ON active_trips(status);


CREATE INDEX IF NOT EXISTS idx_waiting_flags_student_uid ON waiting_flags(student_uid);
CREATE INDEX IF NOT EXISTS idx_waiting_flags_bus_id ON waiting_flags(bus_id);
CREATE INDEX IF NOT EXISTS idx_waiting_flags_route_id ON waiting_flags(route_id);
CREATE INDEX IF NOT EXISTS idx_waiting_flags_status ON waiting_flags(status);
CREATE INDEX IF NOT EXISTS idx_waiting_flags_trip ON waiting_flags(trip_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_waiting_flags_one_active ON waiting_flags(student_uid, bus_id) WHERE status IN ('raised', 'acknowledged', 'waiting');
CREATE UNIQUE INDEX IF NOT EXISTS idx_waiting_flags_one_active_student ON waiting_flags(student_uid) WHERE status IN ('raised', 'acknowledged', 'waiting');

CREATE INDEX IF NOT EXISTS idx_driver_trip_history_bus_id ON driver_trip_history(bus_id);
CREATE INDEX IF NOT EXISTS idx_driver_trip_history_driver_id ON driver_trip_history(driver_id);
CREATE INDEX IF NOT EXISTS idx_driver_trip_history_created_at ON driver_trip_history(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_device_sessions_user_id ON device_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_device_sessions_user_feature ON device_sessions(user_id, feature);
CREATE INDEX IF NOT EXISTS idx_device_sessions_expires_at ON device_sessions(expires_at);

CREATE INDEX IF NOT EXISTS idx_reassignment_logs_operation_id ON reassignment_logs(operation_id);
CREATE INDEX IF NOT EXISTS idx_reassignment_logs_logged_at ON reassignment_logs(logged_at DESC);

CREATE INDEX IF NOT EXISTS idx_fcm_tokens_user_id ON fcm_tokens(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fcm_tokens_user_token_hash ON public.fcm_tokens (user_id, token_hash);
CREATE INDEX IF NOT EXISTS idx_notifications_recipient_ids ON notifications USING gin(recipient_ids);
CREATE INDEX IF NOT EXISTS idx_notifications_created_at ON notifications(created_at DESC);

-- =============================================================================
-- 7. STORED PROCEDURES & ATOMIC RPC FUNCTIONS
-- =============================================================================
-- 4. FUNCTIONS (RPCs, Cleanup, Helpers)
-- =============================================================================

-- ── 4.1 Identity RPCs ───────────────────────────────────────────────────────


CREATE OR REPLACE FUNCTION public.identity_activate_student(
    p_uid TEXT, p_email TEXT, p_full_name TEXT, p_student_data JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_already_existed BOOLEAN;
    v_bus_id TEXT;
    v_route_id TEXT;
    v_stop_name TEXT;
    v_shift TEXT;
    v_full_name TEXT;
    v_email TEXT;
    v_enrollment_id TEXT;
    v_session_duration TEXT;
    v_last_processed_app_id TEXT;
    v_valid_until TIMESTAMPTZ;
    v_soft_block TIMESTAMPTZ;
    v_hard_block TIMESTAMPTZ;
BEGIN
    IF p_uid IS NULL OR p_uid = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'p_uid is required');
    END IF;

    v_email := COALESCE(NULLIF(p_email, ''), NULLIF(p_student_data->>'email', ''), '');
    v_full_name := COALESCE(NULLIF(p_full_name, ''), NULLIF(p_student_data->>'fullName', ''), NULLIF(p_student_data->>'full_name', ''), '');
    v_enrollment_id := COALESCE(
        NULLIF(p_student_data->>'enrollmentId', ''),
        NULLIF(p_student_data->>'enrollment_id', ''),
        ''
    );

    v_bus_id := COALESCE(p_student_data->>'busId', p_student_data->>'bus_id');
    v_route_id := COALESCE(p_student_data->>'routeId', p_student_data->>'route_id');
    v_stop_name := COALESCE(p_student_data->>'stop_name', p_student_data->>'selectedStop');
    v_shift := COALESCE(p_student_data->>'shift', 'Morning');

    v_session_duration := COALESCE(
        NULLIF(p_student_data->>'sessionDuration', ''),
        NULLIF(p_student_data->>'durationYears', ''),
        (COALESCE((p_student_data->>'sessionEndYear')::INTEGER, 2027) - COALESCE((p_student_data->>'sessionStartYear')::INTEGER, 2026))::TEXT
    );
    v_last_processed_app_id := COALESCE(
        NULLIF(p_student_data->>'applicationId', ''),
        NULLIF(p_student_data->>'lastProcessedApplicationId', ''),
        NULLIF(p_student_data->>'application_id', '')
    );

    v_valid_until := CASE WHEN p_student_data->>'validUntil' IS NOT NULL AND p_student_data->>'validUntil' <> '' THEN (p_student_data->>'validUntil')::TIMESTAMPTZ ELSE NULL END;
    v_soft_block  := CASE WHEN p_student_data->>'softBlock' IS NOT NULL AND p_student_data->>'softBlock' <> '' THEN (p_student_data->>'softBlock')::TIMESTAMPTZ ELSE NULL END;
    v_hard_block  := CASE WHEN p_student_data->>'hardBlock' IS NOT NULL AND p_student_data->>'hardBlock' <> '' THEN (p_student_data->>'hardBlock')::TIMESTAMPTZ ELSE NULL END;

    SELECT EXISTS(SELECT 1 FROM users WHERE uid = p_uid) INTO v_already_existed;

    INSERT INTO users (uid, email, name, role, created_at, updated_at)
    VALUES (p_uid, v_email, v_full_name, 'student', NOW(), NOW())
    ON CONFLICT (uid) DO UPDATE SET
        email = EXCLUDED.email,
        name = EXCLUDED.name,
        role = CASE WHEN users.role IS NULL OR users.role = '' THEN 'student' ELSE users.role END,
        updated_at = NOW();

    INSERT INTO student_profiles (
        uid, email, full_name, phone, alt_phone, parent_name, parent_phone,
        faculty, department, gender, dob, enrollment_id, blood_group, address,
        profile_photo_url, bus_id, route_id,
        stop_name, shift, status, session_duration, session_start_year, session_end_year, semester,
        valid_until, soft_block, hard_block, last_processed_application_id, approved_by, approved_at, created_at, updated_at
    ) VALUES (
        p_uid, v_email, v_full_name,
        p_student_data->>'phone', p_student_data->>'altPhone',
        p_student_data->>'parentName', p_student_data->>'parentPhone',
        p_student_data->>'faculty', p_student_data->>'department',
        p_student_data->>'gender', p_student_data->>'dob',
        v_enrollment_id, p_student_data->>'bloodGroup',
        p_student_data->>'address', p_student_data->>'profilePhotoUrl',
        v_bus_id, v_route_id,
        v_stop_name, v_shift, 'active',
        v_session_duration,
        (p_student_data->>'sessionStartYear')::INTEGER,
        (p_student_data->>'sessionEndYear')::INTEGER,
        p_student_data->>'semester',
        v_valid_until, v_soft_block, v_hard_block,
        v_last_processed_app_id,
        p_student_data->>'approvedBy', NOW(), NOW(), NOW()
    )
    ON CONFLICT (uid) DO UPDATE SET
        email = COALESCE(NULLIF(EXCLUDED.email, ''), student_profiles.email),
        full_name = COALESCE(NULLIF(EXCLUDED.full_name, ''), student_profiles.full_name),
        phone = COALESCE(EXCLUDED.phone, student_profiles.phone),
        alt_phone = COALESCE(EXCLUDED.alt_phone, student_profiles.alt_phone),
        parent_name = COALESCE(EXCLUDED.parent_name, student_profiles.parent_name),
        parent_phone = COALESCE(EXCLUDED.parent_phone, student_profiles.parent_phone),
        faculty = COALESCE(EXCLUDED.faculty, student_profiles.faculty),
        department = COALESCE(EXCLUDED.department, student_profiles.department),
        gender = COALESCE(EXCLUDED.gender, student_profiles.gender),
        dob = COALESCE(EXCLUDED.dob, student_profiles.dob),
        enrollment_id = COALESCE(NULLIF(EXCLUDED.enrollment_id, ''), student_profiles.enrollment_id),
        blood_group = COALESCE(EXCLUDED.blood_group, student_profiles.blood_group),
        address = COALESCE(EXCLUDED.address, student_profiles.address),
        profile_photo_url = COALESCE(EXCLUDED.profile_photo_url, student_profiles.profile_photo_url),
        bus_id = COALESCE(EXCLUDED.bus_id, student_profiles.bus_id),
        route_id = COALESCE(EXCLUDED.route_id, student_profiles.route_id),
        stop_name = COALESCE(EXCLUDED.stop_name, student_profiles.stop_name),
        shift = COALESCE(EXCLUDED.shift, student_profiles.shift),
        status = 'active',
        session_duration = COALESCE(EXCLUDED.session_duration, student_profiles.session_duration),
        session_start_year = COALESCE(EXCLUDED.session_start_year, student_profiles.session_start_year),
        session_end_year = COALESCE(EXCLUDED.session_end_year, student_profiles.session_end_year),
        semester = COALESCE(EXCLUDED.semester, student_profiles.semester),
        valid_until = COALESCE(EXCLUDED.valid_until, student_profiles.valid_until),
        soft_block = COALESCE(EXCLUDED.soft_block, student_profiles.soft_block),
        hard_block = COALESCE(EXCLUDED.hard_block, student_profiles.hard_block),
        last_processed_application_id = COALESCE(EXCLUDED.last_processed_application_id, student_profiles.last_processed_application_id),
        approved_by = COALESCE(EXCLUDED.approved_by, student_profiles.approved_by),
        approved_at = COALESCE(EXCLUDED.approved_at, student_profiles.approved_at),
        updated_at = NOW();

    RETURN jsonb_build_object('success', true, 'already_activated', v_already_existed, 'uid', p_uid);
END;
$$;

-- ── identity_activate_student_with_capacity ──────────────────────────────────
-- Atomically:
--   1. Acquires a FOR UPDATE row lock on the bus.
--   2. Checks that the shift load has not reached capacity (fail-fast, same
--      guard as bus_increment_capacity).
--   3. Increments morning_load or evening_load (+ current_members).
--   4. Upserts the user row and student_profiles row via identity_activate_student.
--
-- All four operations happen inside one plpgsql function call, which Supabase
-- executes inside a single implicit transaction.  A process crash between steps
-- 3 and 4 cannot produce a phantom seat increment without a matching student
-- row, because Postgres rolls back the entire function on any unhandled
-- exception.
--
-- Previously the approval path called bus_increment_capacity → identity_activate_student
-- as two separate RPC calls from application-layer code.  A crash between the
-- two would permanently increment bus capacity with no enrolled student.
--
-- Parameters mirror identity_activate_student, with p_bus_id and p_shift added
-- to identify which bus counter to increment.  p_enforce_capacity controls
-- whether the capacity guard is applied (default: true; admin over-fill: false).
--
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
    -- This guarantees no 40P01 deadlocks against approve_renewal_with_seat, delete_student_cascade_v1,
    -- or reassign_students_atomically, all of which acquire locks in STUDENT -> BUS order.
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
        -- Student already holds this seat; do not double-increment bus load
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

        -- ── 3. Increment bus load ───────────────────────────────────────────────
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
    -- Re-use identity_activate_student to avoid duplicating the upsert logic.
    -- Any exception here will roll back the bus increment above (same transaction).
    SELECT public.identity_activate_student(p_uid, p_email, p_full_name, p_student_data)
    INTO v_activate_result;

    IF NOT (v_activate_result->>'success')::boolean THEN
        -- Surface the identity-activation failure; the transaction rolls back.
        RAISE EXCEPTION 'identity_activate_student failed: %', v_activate_result->>'error';
    END IF;

    -- Ensure seat_released_at is explicitly cleared upon capacity allocation and activation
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

-- Grant: service role only (matches identity_activate_student pattern)
REVOKE EXECUTE ON FUNCTION public.identity_activate_student_with_capacity(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.identity_activate_student_with_capacity(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, TEXT) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.identity_activate_student_with_capacity(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.identity_activate_student_with_capacity(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, TEXT) TO service_role;

-- ── 4.2 Application RPCs ────────────────────────────────────────────────────


CREATE OR REPLACE FUNCTION validate_application_for_approval(
    p_application_id TEXT, p_approver_uid TEXT, p_lease_minutes INTEGER DEFAULT 5
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_app JSONB;
BEGIN
    UPDATE applications
    SET processing_lock = p_approver_uid, processing_started_at = NOW(),
        processing_lease_expires_at = NOW() + (p_lease_minutes || ' minutes')::INTERVAL,
        processing_result = NULL, processing_completed_at = NULL
    WHERE application_id = p_application_id
      AND state IN ('submitted', 'pending_seat_allocation')
      AND (processing_lock IS NULL OR processing_lease_expires_at < NOW())
    RETURNING to_jsonb(applications.*) INTO v_app;
    RETURN v_app;
END;
$$;

CREATE OR REPLACE FUNCTION validate_application_for_rejection(
    p_application_id TEXT, p_rejector_uid TEXT
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_app JSONB;
    v_rejectable_states TEXT[] := ARRAY['submitted','verified_upcoming','pending_seat_allocation'];
BEGIN
    UPDATE applications
    SET processing_lock = p_rejector_uid, processing_started_at = NOW(),
        processing_lease_expires_at = NOW() + INTERVAL '5 minutes',
        processing_result = NULL, processing_completed_at = NULL
    WHERE application_id = p_application_id AND state = ANY(v_rejectable_states)
      AND (processing_lock IS NULL OR processing_lease_expires_at < NOW())
    RETURNING to_jsonb(applications.*) INTO v_app;
    RETURN v_app;
END;
$$;

CREATE OR REPLACE FUNCTION approve_application(
    p_application_id TEXT, p_approver_uid TEXT, p_lease_minutes INTEGER DEFAULT 5
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_app JSONB;
BEGIN
    v_app := validate_application_for_approval(p_application_id, p_approver_uid, p_lease_minutes);
    IF v_app IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Application not found or already being processed', 'status', 409);
    END IF;
    RETURN jsonb_build_object('success', true, 'application', v_app);
END;
$$;

CREATE OR REPLACE FUNCTION reject_application(p_application_id TEXT, p_rejector_uid TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_app JSONB;
BEGIN
    v_app := validate_application_for_rejection(p_application_id, p_rejector_uid);
    IF v_app IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Application not found or not in rejectable state', 'status', 409);
    END IF;
    RETURN jsonb_build_object('success', true, 'application', v_app);
END;
$$;

CREATE OR REPLACE FUNCTION finalize_application_approval(
    p_application_id TEXT, p_approver_uid TEXT, p_student_data JSONB DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_app RECORD;
    v_updated INTEGER;
    v_deleted INTEGER;
    v_student_updated INTEGER;
BEGIN
    SELECT application_id, application_type, applicant_uid,
           processing_lock, processing_lease_expires_at
    INTO v_app
    FROM applications
    WHERE application_id = p_application_id
      AND processing_lock = p_approver_uid
      AND processing_lease_expires_at > NOW();

    IF v_app IS NULL THEN
        IF EXISTS(SELECT 1 FROM applications WHERE application_id = p_application_id) THEN
            IF EXISTS(SELECT 1 FROM applications
                WHERE application_id = p_application_id AND state = 'approved'
                  AND application_type IN ('renewal', 'renewal_after_soft_block'))
            THEN
                RETURN jsonb_build_object('success', true, 'finalized', false, 'already_finalized', true, 'application_id', p_application_id);
            END IF;
            RETURN jsonb_build_object('success', false, 'status', 409, 'error', 'Invalid or expired processing lease');
        ELSE
            RETURN jsonb_build_object('success', true, 'finalized', false, 'already_finalized', true, 'application_id', p_application_id);
        END IF;
    END IF;

    IF v_app.application_type IN ('renewal', 'renewal_after_soft_block') THEN
        IF p_student_data IS NOT NULL AND v_app.applicant_uid IS NOT NULL THEN
            UPDATE student_profiles SET
                valid_until = COALESCE((p_student_data->>'valid_until')::TIMESTAMPTZ, valid_until),
                status = COALESCE(p_student_data->>'status', status),
                session_end_year = COALESCE((p_student_data->>'session_end_year')::INTEGER, session_end_year),
                session_duration = COALESCE(p_student_data->>'session_duration', session_duration),
                soft_block = COALESCE((p_student_data->>'soft_block')::TIMESTAMPTZ, soft_block),
                hard_block = COALESCE((p_student_data->>'hard_block')::TIMESTAMPTZ, hard_block),
                last_processed_application_id = p_application_id
            WHERE uid = v_app.applicant_uid;
            GET DIAGNOSTICS v_student_updated = ROW_COUNT;
            IF v_student_updated != 1 THEN
                RAISE EXCEPTION 'Expected to update exactly 1 student_profiles row for uid=%, got %', v_app.applicant_uid, v_student_updated;
            END IF;
        END IF;

        UPDATE applications SET state = 'approved', approved_at = NOW(), approved_by = p_approver_uid,
            processing_lock = NULL, processing_started_at = NULL, processing_lease_expires_at = NULL,
            processing_result = 'success', processing_completed_at = NOW()
        WHERE application_id = p_application_id AND processing_lock = p_approver_uid;
        GET DIAGNOSTICS v_updated = ROW_COUNT;
        IF v_updated != 1 THEN
            RAISE EXCEPTION 'Expected to update exactly 1 application row for id=%, got %', p_application_id, v_updated;
        END IF;

        RETURN jsonb_build_object('success', true, 'finalized', true, 'already_finalized', false,
            'application_id', p_application_id, 'student_updated', p_student_data IS NOT NULL, 'action', 'state_updated_to_approved');
    ELSE
        DELETE FROM applications WHERE application_id = p_application_id AND processing_lock = p_approver_uid;
        GET DIAGNOSTICS v_deleted = ROW_COUNT;
        IF v_deleted = 1 THEN
            RETURN jsonb_build_object('success', true, 'finalized', true, 'already_finalized', false, 'application_id', p_application_id, 'action', 'deleted');
        ELSE
            RETURN jsonb_build_object('success', false, 'status', 409, 'error', 'Failed to delete application');
        END IF;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION finalize_application_rejection(p_application_id TEXT, p_rejector_uid TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_deleted INTEGER; v_exists BOOLEAN;
BEGIN
    DELETE FROM applications WHERE application_id = p_application_id AND processing_lock = p_rejector_uid AND processing_lease_expires_at > NOW();
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    IF v_deleted = 1 THEN
        RETURN jsonb_build_object('success', true, 'finalized', true, 'already_finalized', false, 'application_id', p_application_id);
    END IF;
    SELECT EXISTS(SELECT 1 FROM applications WHERE application_id = p_application_id) INTO v_exists;
    IF NOT v_exists THEN
        RETURN jsonb_build_object('success', true, 'finalized', false, 'already_finalized', true, 'application_id', p_application_id);
    END IF;
    RETURN jsonb_build_object('success', false, 'status', 409, 'error', 'Invalid or expired processing lease');
END;
$$;

DROP FUNCTION IF EXISTS public.transition_application_state(TEXT, TEXT, TEXT, JSONB);
CREATE OR REPLACE FUNCTION public.transition_application_state(
    p_application_id TEXT,
    p_new_state      TEXT,
    p_actor_uid      TEXT,
    p_actor_role     TEXT DEFAULT NULL,
    p_reason         TEXT DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_app RECORD;
    v_valid_from TEXT[];
BEGIN
    SELECT state, applicant_uid, form_data INTO v_app FROM applications WHERE application_id = p_application_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Application not found', 'status', 404);
    END IF;

    -- Define valid transition matrix
    v_valid_from := CASE p_new_state
        WHEN 'awaiting_verification' THEN ARRAY['draft']
        WHEN 'verified'             THEN ARRAY['awaiting_verification']
        WHEN 'submitted'            THEN ARRAY['verified']
        WHEN 'approved'             THEN ARRAY['submitted', 'pending_seat_allocation']
        WHEN 'rejected'             THEN ARRAY['awaiting_verification', 'verified', 'submitted', 'pending_seat_allocation']
        WHEN 'verified_upcoming'    THEN ARRAY['verified']
        WHEN 'pending_seat_allocation' THEN ARRAY['submitted', 'verified_upcoming']
        WHEN 'expired'              THEN ARRAY['verified_upcoming', 'pending_seat_allocation', 'submitted']
        ELSE ARRAY[]::TEXT[]
    END;

    IF NOT (v_app.state = ANY(v_valid_from)) THEN
        RETURN jsonb_build_object('success', false, 'error', format('Invalid transition: %s to %s', v_app.state, p_new_state), 'status', 400);
    END IF;

    -- IDOR prevention: submitting a verified application requires the actor to be the applicant
    IF p_new_state = 'submitted' AND v_app.applicant_uid IS NOT NULL AND v_app.applicant_uid <> p_actor_uid THEN
        RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: applicant UID does not match actor', 'status', 403);
    END IF;

    UPDATE applications SET
        state = p_new_state, updated_at = NOW(),
        state_history = COALESCE(state_history, '[]'::jsonb) || jsonb_build_object('state', p_new_state, 'timestamp', NOW()::text, 'actor', p_actor_uid),
        submitted_at = CASE WHEN p_new_state = 'submitted' THEN NOW() ELSE submitted_at END,
        submitted_by = CASE WHEN p_new_state = 'submitted' THEN p_actor_uid ELSE submitted_by END,
        verified_at  = CASE WHEN p_new_state = 'verified' THEN NOW() ELSE verified_at END,
        verified_by  = CASE WHEN p_new_state = 'verified' THEN p_actor_uid ELSE verified_by END,
        verified_by_id = CASE WHEN p_new_state = 'verified' THEN p_actor_uid ELSE verified_by_id END,
        approved_at  = CASE WHEN p_new_state = 'approved' THEN NOW() ELSE approved_at END,
        approved_by  = CASE WHEN p_new_state = 'approved' THEN p_actor_uid ELSE approved_by END,
        approved_by_id = CASE WHEN p_new_state = 'approved' THEN p_actor_uid ELSE approved_by_id END,
        expired_at   = CASE WHEN p_new_state = 'expired' THEN NOW() ELSE expired_at END,
        expiry_reason = CASE WHEN p_new_state = 'expired' THEN COALESCE(p_reason, 'Automated expiration') ELSE expiry_reason END
    WHERE application_id = p_application_id;

    RETURN jsonb_build_object('success', true, 'application_id', p_application_id, 'new_state', p_new_state);
END;
$$;

CREATE OR REPLACE FUNCTION release_application_lock(p_application_id TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    UPDATE applications SET processing_lock = NULL, processing_started_at = NULL,
        processing_lease_expires_at = NULL, processing_result = NULL, processing_completed_at = NULL
    WHERE application_id = p_application_id;
    RETURN jsonb_build_object('success', true);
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

-- ── 4.3 Payment RPCs ────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.processed_payments_acquire(
    p_payment_id TEXT, p_order_id TEXT DEFAULT NULL, p_amount NUMERIC DEFAULT NULL,
    p_enrollment_id TEXT DEFAULT NULL, p_user_id TEXT DEFAULT NULL, p_source TEXT DEFAULT 'system'
)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    INSERT INTO public.processed_payments (payment_id, order_id, processed_at, expires_at, amount, enrollment_id, user_id, source)
    VALUES (p_payment_id, p_order_id, NOW(), NOW() + INTERVAL '7 days', p_amount, p_enrollment_id, p_user_id, p_source);
    RETURN TRUE;
EXCEPTION WHEN unique_violation THEN
    RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.processed_payments_release(p_payment_id TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    DELETE FROM public.processed_payments WHERE payment_id = p_payment_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.processed_payments_cleanup()
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE deleted_count INTEGER;
BEGIN
    DELETE FROM public.processed_payments WHERE expires_at < NOW();
    GET DIAGNOSTICS deleted_count = ROW_COUNT;
    RETURN deleted_count;
END;
$$;

-- ── 4.4 Fleet / Capacity RPCs ───────────────────────────────────────────────

CREATE OR REPLACE FUNCTION bus_check_capacity(p_bus_id TEXT, p_shift TEXT DEFAULT 'Morning')
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'busId', b.id, 'capacity', b.capacity, 'morningLoad', b.morning_load,
    'eveningLoad', b.evening_load, 'currentMembers', b.current_members,
    'shiftLoad', CASE
        WHEN LOWER(p_shift) = 'evening' THEN b.evening_load
        ELSE b.morning_load END,
    'available', CASE
        WHEN LOWER(p_shift) = 'evening' THEN b.evening_load < b.capacity
        ELSE b.morning_load < b.capacity END
  ) FROM buses b WHERE b.id = p_bus_id;
$$;

DROP FUNCTION IF EXISTS bus_increment_capacity(TEXT, TEXT);
CREATE OR REPLACE FUNCTION bus_increment_capacity(p_bus_id TEXT, p_shift TEXT DEFAULT 'Morning', p_enforce_capacity BOOLEAN DEFAULT true)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_normalized TEXT := LOWER(TRIM(COALESCE(p_shift, 'Morning')));
    v_bus RECORD; v_new_morning INTEGER; v_new_evening INTEGER;
    v_capacity INTEGER; v_morning_load INTEGER; v_evening_load INTEGER;
BEGIN
    IF v_normalized NOT IN ('morning', 'evening', 'both') THEN
        RETURN jsonb_build_object('error', 'Invalid student shift: ' || COALESCE(p_shift, 'NULL') || ' (must be Morning, Evening, or Both)');
    END IF;
    SELECT id, capacity, morning_load, evening_load INTO v_bus FROM buses WHERE id = p_bus_id OR bus_number = p_bus_id FOR UPDATE LIMIT 1;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Bus ' || p_bus_id || ' not found'); END IF;
    
    v_capacity := COALESCE(v_bus.capacity, 0);
    v_morning_load := COALESCE(v_bus.morning_load, 0);
    v_evening_load := COALESCE(v_bus.evening_load, 0);

    IF p_enforce_capacity THEN
        IF v_normalized IN ('morning', 'both') AND v_morning_load >= v_capacity THEN
            RETURN jsonb_build_object('error', 'Bus ' || p_bus_id || ' is at full capacity for morning shift (' || v_morning_load || '/' || v_capacity || ')');
        END IF;
        IF v_normalized IN ('evening', 'both') AND v_evening_load >= v_capacity THEN
            RETURN jsonb_build_object('error', 'Bus ' || p_bus_id || ' is at full capacity for evening shift (' || v_evening_load || '/' || v_capacity || ')');
        END IF;
    END IF;

    v_new_morning := v_morning_load + CASE WHEN v_normalized IN ('morning', 'both') THEN 1 ELSE 0 END;
    v_new_evening := v_evening_load + CASE WHEN v_normalized IN ('evening', 'both') THEN 1 ELSE 0 END;
    UPDATE buses SET morning_load = v_new_morning, evening_load = v_new_evening, current_members = v_new_morning + v_new_evening, updated_at = NOW()
    WHERE id = v_bus.id;

    RETURN jsonb_build_object('busId', v_bus.id, 'capacity', v_bus.capacity,
        'morningLoad', v_new_morning, 'eveningLoad', v_new_evening, 'currentMembers', v_new_morning + v_new_evening,
        'oldShiftLoad', CASE WHEN v_normalized = 'evening' THEN v_bus.evening_load ELSE v_bus.morning_load END,
        'newShiftLoad', CASE WHEN v_normalized = 'evening' THEN v_new_evening ELSE v_new_morning END,
        'shift', p_shift, 'success', true);
END;
$$;

CREATE OR REPLACE FUNCTION bus_decrement_capacity(p_bus_id TEXT, p_shift TEXT DEFAULT 'Morning')
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_normalized TEXT := LOWER(TRIM(COALESCE(p_shift, 'Morning')));
    v_bus RECORD; v_new_morning INTEGER; v_new_evening INTEGER;
BEGIN
    IF v_normalized NOT IN ('morning', 'evening', 'both') THEN
        RETURN jsonb_build_object('error', 'Invalid student shift: ' || COALESCE(p_shift, 'NULL') || ' (must be Morning, Evening, or Both)');
    END IF;
    SELECT id, capacity, morning_load, evening_load INTO v_bus FROM buses WHERE id = p_bus_id OR bus_number = p_bus_id FOR UPDATE LIMIT 1;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Bus ' || p_bus_id || ' not found'); END IF;
    v_new_morning := GREATEST(0, COALESCE(v_bus.morning_load, 0) - CASE WHEN v_normalized IN ('morning', 'both') THEN 1 ELSE 0 END);
    v_new_evening := GREATEST(0, COALESCE(v_bus.evening_load, 0) - CASE WHEN v_normalized IN ('evening', 'both') THEN 1 ELSE 0 END);
    UPDATE buses SET morning_load = v_new_morning, evening_load = v_new_evening, current_members = v_new_morning + v_new_evening, updated_at = NOW()
    WHERE id = v_bus.id;
    RETURN jsonb_build_object('busId', v_bus.id, 'capacity', v_bus.capacity,
        'morningLoad', v_new_morning, 'eveningLoad', v_new_evening, 'currentMembers', v_new_morning + v_new_evening,
        'oldShiftLoad', CASE WHEN v_normalized = 'evening' THEN v_bus.evening_load ELSE v_bus.morning_load END,
        'newShiftLoad', CASE WHEN v_normalized = 'evening' THEN v_new_evening ELSE v_new_morning END,
        'shift', p_shift, 'success', true);
END;
$$;
-- ── 4.5 Trip / Lock RPCs ────────────────────────────────────────────────────

DROP FUNCTION IF EXISTS public.check_bus_lock(TEXT);

CREATE OR REPLACE FUNCTION public.check_bus_lock(p_bus_id TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_trip RECORD;
BEGIN
    SELECT trip_id, driver_id, shift, status, start_time, last_heartbeat, expires_at,
           fcm_start_sent, fcm_end_sent INTO v_trip
    FROM active_trips WHERE bus_id = p_bus_id AND status = 'active' LIMIT 1;
    IF NOT FOUND THEN RETURN jsonb_build_object('active', false); END IF;
    RETURN jsonb_build_object('active', true, 'tripId', v_trip.trip_id, 'driverId', v_trip.driver_id,
        'shift', v_trip.shift, 'startTime', v_trip.start_time, 'lastHeartbeat', v_trip.last_heartbeat,
        'expiresAt', v_trip.expires_at, 'fcmStartSent', v_trip.fcm_start_sent, 'fcmEndSent', v_trip.fcm_end_sent);
END;
$$;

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

    -- FIX 15: Match bus_id variations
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


CREATE OR REPLACE FUNCTION public.acquire_fcm_lock(p_trip_id TEXT, p_bus_id TEXT, p_lock_type TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE 
    v_column TEXT; 
    v_updated INTEGER := 0;
    v_trip_uuid UUID;
BEGIN
    IF p_lock_type = 'start' THEN v_column := 'fcm_start_sent';
    ELSIF p_lock_type = 'end' THEN v_column := 'fcm_end_sent';
    ELSE RETURN jsonb_build_object('success', false, 'error', 'Invalid lock_type'); END IF;

    BEGIN
        v_trip_uuid := p_trip_id::uuid;
    EXCEPTION WHEN OTHERS THEN
        RETURN jsonb_build_object('success', true, 'acquired', true);
    END;

    IF v_column = 'fcm_start_sent' THEN
        UPDATE active_trips SET fcm_start_sent = true
        WHERE trip_id = v_trip_uuid AND bus_id = p_bus_id AND fcm_start_sent = false;
    ELSE
        UPDATE active_trips SET fcm_end_sent = true
        WHERE trip_id = v_trip_uuid AND bus_id = p_bus_id AND fcm_end_sent = false;
    END IF;

    GET DIAGNOSTICS v_updated = ROW_COUNT;
    IF v_updated >= 1 THEN 
        RETURN jsonb_build_object('success', true, 'acquired', true);
    ELSE 
        RETURN jsonb_build_object('success', true, 'acquired', false);
    END IF;
END;
$$;

-- ── 4.6 Assignment RPCs ─────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION assign_drivers_atomically(
    p_bus_updates JSONB, p_driver_updates JSONB
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_bus_rec JSONB; v_driver_rec JSONB; v_is_reserved BOOLEAN;
    v_updated_buses TEXT[] := '{}'; v_updated_drivers TEXT[] := '{}';
BEGIN
    -- F-TRP-02: Lock buses and driver_profiles FOR UPDATE in deterministic order BEFORE checking active_trips
    PERFORM id FROM buses
    WHERE id IN (SELECT DISTINCT elem->>'bus_id' FROM jsonb_array_elements(p_bus_updates) AS elem WHERE elem->>'bus_id' IS NOT NULL)
    ORDER BY id ASC
    FOR UPDATE;

    PERFORM uid FROM driver_profiles
    WHERE uid IN (SELECT DISTINCT elem->>'driver_uid' FROM jsonb_array_elements(p_driver_updates) AS elem WHERE elem->>'driver_uid' IS NOT NULL)
    ORDER BY uid ASC
    FOR UPDATE;

    -- Active Trip Guard: check if any target bus is actively running a trip
    FOR v_bus_rec IN SELECT * FROM jsonb_array_elements(p_bus_updates) LOOP
        IF EXISTS (
            SELECT 1 FROM active_trips
            WHERE (bus_id = v_bus_rec->>'bus_id'
               OR bus_id = REPLACE(v_bus_rec->>'bus_id', 'bus_', '')
               OR bus_id = 'bus_' || REPLACE(v_bus_rec->>'bus_id', 'bus_', ''))
              AND status IN ('active', 'SCHEDULED', 'IN_TRANSIT', 'started', 'in_progress')
              AND expires_at > NOW()
        ) THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', 'Cannot reassign bus or driver while an active trip is in progress. Please wait for the trip to end.',
                'status', 409
            );
        END IF;
    END LOOP;

    -- Active Trip Guard: check if any target driver is actively running a trip
    FOR v_driver_rec IN SELECT * FROM jsonb_array_elements(p_driver_updates) LOOP
        IF EXISTS (
            SELECT 1 FROM active_trips
            WHERE driver_id = v_driver_rec->>'driver_uid'
              AND status IN ('active', 'SCHEDULED', 'IN_TRANSIT', 'started', 'in_progress')
              AND expires_at > NOW()
        ) THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', 'Cannot reassign bus or driver while an active trip is in progress. Please wait for the trip to end.',
                'status', 409
            );
        END IF;
    END LOOP;

    FOR v_bus_rec IN SELECT * FROM jsonb_array_elements(p_bus_updates) LOOP
        PERFORM 1 FROM buses WHERE id = v_bus_rec->>'bus_id' FOR UPDATE;
        IF NOT FOUND THEN
            RETURN jsonb_build_object('success', false, 'error', 'Bus ' || COALESCE(v_bus_rec->>'bus_label', v_bus_rec->>'bus_id') || ' has been deleted', 'status', 409);
        END IF;
    END LOOP;

    -- Update buses with primary driver attribution
    FOR v_bus_rec IN SELECT * FROM jsonb_array_elements(p_bus_updates) LOOP
        UPDATE buses SET
            primary_driver_uid = v_bus_rec->>'new_driver_uid',
            driver_uid = v_bus_rec->>'new_driver_uid',
            driver_name = v_bus_rec->>'new_driver_name',
            updated_at = NOW()
        WHERE id = v_bus_rec->>'bus_id';
        v_updated_buses := array_append(v_updated_buses, v_bus_rec->>'bus_id');
    END LOOP;

    -- Update driver profiles with bus/route and reserved relief pool status
    FOR v_driver_rec IN SELECT * FROM jsonb_array_elements(p_driver_updates) LOOP
        v_is_reserved := COALESCE((v_driver_rec->>'is_reserved')::boolean, false);
        UPDATE driver_profiles SET
            bus_id = v_driver_rec->>'new_bus_id',
            route_id = v_driver_rec->>'new_route_id',
            is_reserved = v_is_reserved,
            status = CASE WHEN v_is_reserved THEN 'reserved' ELSE 'active' END,
            updated_at = NOW()
        WHERE uid = v_driver_rec->>'driver_uid';
        v_updated_drivers := array_append(v_updated_drivers, v_driver_rec->>'driver_uid');
    END LOOP;

    RETURN jsonb_build_object('success', true, 'updatedBuses', to_jsonb(v_updated_buses), 'updatedDrivers', to_jsonb(v_updated_drivers));
END;
$$;

CREATE OR REPLACE FUNCTION assign_routes_atomically(p_bus_updates JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_bus_rec JSONB; v_current TEXT; v_updated_buses TEXT[] := '{}';
BEGIN
    -- F-TRP-02: Lock buses and driver_profiles FOR UPDATE in deterministic order BEFORE checking active_trips
    PERFORM id FROM buses
    WHERE id IN (SELECT DISTINCT elem->>'bus_id' FROM jsonb_array_elements(p_bus_updates) AS elem WHERE elem->>'bus_id' IS NOT NULL)
    ORDER BY id ASC
    FOR UPDATE;

    PERFORM uid FROM driver_profiles
    WHERE uid IN (SELECT DISTINCT elem->>'driver_uid' FROM jsonb_array_elements(p_driver_updates) AS elem WHERE elem->>'driver_uid' IS NOT NULL)
    ORDER BY uid ASC
    FOR UPDATE;

    -- Active Trip Guard: check if any target bus is actively running a trip
    FOR v_bus_rec IN SELECT * FROM jsonb_array_elements(p_bus_updates) LOOP
        IF EXISTS (
            SELECT 1 FROM active_trips
            WHERE (bus_id = v_bus_rec->>'bus_id'
               OR bus_id = REPLACE(v_bus_rec->>'bus_id', 'bus_', '')
               OR bus_id = 'bus_' || REPLACE(v_bus_rec->>'bus_id', 'bus_', ''))
              AND status IN ('active', 'SCHEDULED', 'IN_TRANSIT', 'started', 'in_progress')
              AND expires_at > NOW()
        ) THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', 'Cannot reassign bus or driver while an active trip is in progress. Please wait for the trip to end.',
                'status', 409
            );
        END IF;
    END LOOP;

    FOR v_bus_rec IN SELECT * FROM jsonb_array_elements(p_bus_updates) LOOP
        SELECT route_id INTO v_current FROM buses WHERE id = v_bus_rec->>'bus_id' FOR UPDATE;
        IF NOT FOUND THEN
            RETURN jsonb_build_object('success', false, 'error', 'Bus ' || COALESCE(v_bus_rec->>'bus_label', v_bus_rec->>'bus_id') || ' has been deleted', 'status', 409);
        END IF;
        IF v_current IS DISTINCT FROM v_bus_rec->>'prev_route_id' THEN
            RETURN jsonb_build_object('success', false, 'error', 'Conflict: ' || COALESCE(v_bus_rec->>'bus_label', v_bus_rec->>'bus_id') || ' is now on route "' || COALESCE(v_current, 'none') || '" (expected: "' || COALESCE(v_bus_rec->>'prev_route_id', 'none') || '")', 'status', 409);
        END IF;
    END LOOP;

    FOR v_bus_rec IN SELECT * FROM jsonb_array_elements(p_bus_updates) LOOP
        UPDATE buses SET route_id = v_bus_rec->>'new_route_id', route_name = v_bus_rec->>'new_route_name', updated_at = NOW()
        WHERE id = v_bus_rec->>'bus_id';

        -- FIX 9: Synchronize student_profiles route_id with their bus's new route
        UPDATE student_profiles
        SET route_id = v_bus_rec->>'new_route_id',
            updated_at = NOW()
        WHERE bus_id = v_bus_rec->>'bus_id';

        v_updated_buses := array_append(v_updated_buses, v_bus_rec->>'bus_id');
    END LOOP;

    RETURN jsonb_build_object('success', true, 'updatedBuses', to_jsonb(v_updated_buses));
END;
$$;
-- Restored missing RPC functions to satisfy TypeScript contract
CREATE OR REPLACE FUNCTION cleanup_old_reassignment_logs()
RETURNS INTEGER AS $$
DECLARE
  deleted_count INTEGER := 0;
BEGIN
  WITH ranked AS (
    SELECT id, operation_id, type, created_at,
           ROW_NUMBER() OVER (PARTITION BY type ORDER BY created_at DESC) AS rn
    FROM public.reassignment_logs
  )
  DELETE FROM public.reassignment_logs 
  WHERE id IN (SELECT id FROM ranked WHERE rn > 3);
  
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION cleanup_stale_locks(p_heartbeat_timeout_seconds INTEGER DEFAULT 600)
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

-- =============================================================================

-- ── 7.5 Operational Trip & Session Lifecycle Functions ─────────────────────────

-- end_trip_atomically: deletes active_trips lock and records history in a single atomic transaction
-- with short-trip discard guard (p_min_duration_seconds).
-- FIX 1: Explicitly drop any legacy overloaded signatures first
DROP FUNCTION IF EXISTS public.end_trip_atomically(text, text, text);
DROP FUNCTION IF EXISTS public.end_trip_atomically(text, text, text, integer);
DROP FUNCTION IF EXISTS public.end_trip_atomically(text, text, text, integer, text);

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

CREATE OR REPLACE FUNCTION cleanup_old_trip_history(retention_days INTEGER DEFAULT 365)
RETURNS INTEGER AS $$
DECLARE
  deleted_count INTEGER;
BEGIN
  DELETE FROM public.driver_trip_history
  WHERE COALESCE(end_time, created_at) < NOW() - (retention_days || ' days')::INTERVAL;
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION cleanup_stale_device_sessions()
RETURNS INTEGER AS $$
DECLARE
  deleted_count INTEGER;
BEGIN
  DELETE FROM public.device_sessions
  WHERE (expires_at IS NOT NULL AND expires_at < NOW())
     OR (last_active_at < NOW() - INTERVAL '24 hours')
     OR (last_active < NOW() - INTERVAL '24 hours');
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION expire_waiting_flags()
RETURNS INTEGER AS $$
DECLARE
  v_expired INTEGER;
BEGIN
  UPDATE public.waiting_flags
  SET status = 'expired'
  WHERE status IN ('raised', 'waiting', 'acknowledged')
     AND (
       (expires_at IS NOT NULL AND expires_at < NOW())
       OR (created_at < NOW() - INTERVAL '2 hours')
     );
  GET DIAGNOSTICS v_expired = ROW_COUNT;
  RETURN v_expired;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION get_stale_locks(p_threshold_seconds INTEGER DEFAULT 300)
RETURNS TABLE (
  bus_id TEXT,
  driver_id TEXT,
  trip_id UUID,
  last_heartbeat TIMESTAMPTZ,
  age_seconds DOUBLE PRECISION
) AS $$
BEGIN
  RETURN QUERY
  SELECT 
    t.bus_id,
    t.driver_id,
    t.trip_id,
    t.last_heartbeat,
    ROUND(EXTRACT(EPOCH FROM (NOW() - t.last_heartbeat))::NUMERIC, 2)::DOUBLE PRECISION AS age_seconds
  FROM public.active_trips t
  WHERE t.status = 'active'
    AND t.last_heartbeat < NOW() - (p_threshold_seconds || ' seconds')::INTERVAL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION get_reassignment_logs(
  p_limit INTEGER DEFAULT 50,
  p_offset INTEGER DEFAULT 0,
  p_type TEXT DEFAULT NULL,
  p_bus_id TEXT DEFAULT NULL,
  p_driver_id TEXT DEFAULT NULL,
  p_status TEXT DEFAULT NULL
)
RETURNS TABLE (
  operation_id TEXT,
  type TEXT,
  actor_id TEXT,
  actor_label TEXT,
  logged_at TIMESTAMPTZ,
  status TEXT,
  records_count INTEGER,
  details JSONB,
  bus_id TEXT,
  driver_id TEXT,
  route_id TEXT,
  can_rollback BOOLEAN,
  total_count BIGINT
) AS $$
BEGIN
  RETURN QUERY
  WITH filtered AS (
    SELECT l.*
    FROM public.reassignment_logs l
    WHERE (p_type IS NULL OR l.type = p_type)
      AND (p_bus_id IS NULL OR l.bus_id = p_bus_id)
      AND (p_driver_id IS NULL OR l.driver_id = p_driver_id)
      AND (p_status IS NULL OR l.status = p_status)
  ),
  counted AS (
    SELECT COUNT(*) AS cnt FROM filtered
  )
  SELECT 
    f.operation_id,
    f.type,
    f.actor_id,
    f.actor_label,
    f.logged_at,
    f.status,
    f.records_count,
    f.details,
    f.bus_id,
    f.driver_id,
    f.route_id,
    f.can_rollback,
    c.cnt AS total_count
  FROM filtered f
  CROSS JOIN counted c
  ORDER BY f.logged_at DESC
  LIMIT p_limit
  OFFSET p_offset;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;


-- =============================================================================
-- 7.1 ADDITIONAL ADMINISTRATIVE & LIFECYCLE RPCs
-- =============================================================================

-- 8.5 MISSING RPCs
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 8.5.1 soft_block_student_with_seat_release ──────────────────────────────
-- Source: supabase/migrations/soft_block_rpc.sql (merged here for single-file deploy)
-- Caller: soft-block cron service (lib/services/soft-block.service.ts)
-- Atomically: locks student row → validates active → decrements bus capacity
--             if releasing seat → updates status to soft_blocked.
-- Fixes race condition: double capacity decrement when cron runs concurrently.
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

REVOKE EXECUTE ON FUNCTION public.soft_block_student_with_seat_release(TEXT,TEXT,TEXT,BOOLEAN,TIMESTAMPTZ,TIMESTAMPTZ) FROM public;
REVOKE EXECUTE ON FUNCTION public.soft_block_student_with_seat_release(TEXT,TEXT,TEXT,BOOLEAN,TIMESTAMPTZ,TIMESTAMPTZ) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.soft_block_student_with_seat_release(TEXT,TEXT,TEXT,BOOLEAN,TIMESTAMPTZ,TIMESTAMPTZ) FROM anon;
GRANT  EXECUTE ON FUNCTION public.soft_block_student_with_seat_release(TEXT,TEXT,TEXT,BOOLEAN,TIMESTAMPTZ,TIMESTAMPTZ) TO service_role;


-- ── 8.5.1b increment_expiry_reminder_count ─────────────────────────────────
-- Caller: src/lib/expiry-check.ts
-- Prevents duplicate expiry reminders when cron or manual executions race on the same day.
-- Locks the student row (FOR UPDATE) so concurrent calls are serialized.
CREATE OR REPLACE FUNCTION public.increment_expiry_reminder_count(p_uid TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_last_sent TIMESTAMPTZ;
    v_today     DATE := CURRENT_DATE;  -- UTC date
BEGIN
    -- Lock the target row for the duration of this transaction.
    SELECT last_expiry_reminder_sent_at
      INTO v_last_sent
      FROM student_profiles
     WHERE uid = p_uid
       FOR UPDATE;

    -- If no row found, nothing to do.
    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    -- Already reminded today -- idempotent, return FALSE so caller skips notification
    IF v_last_sent IS NOT NULL AND v_last_sent::DATE = v_today THEN
        RETURN FALSE;
    END IF;

    -- First reminder for today -- increment counter and stamp timestamp.
    UPDATE student_profiles
       SET expiry_reminder_count      = COALESCE(expiry_reminder_count, 0) + 1,
           last_expiry_reminder_sent_at = NOW(),
           updated_at                  = NOW()
     WHERE uid = p_uid;

    RETURN TRUE;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.increment_expiry_reminder_count(TEXT) FROM public;
REVOKE EXECUTE ON FUNCTION public.increment_expiry_reminder_count(TEXT) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.increment_expiry_reminder_count(TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.increment_expiry_reminder_count(TEXT) TO service_role;

-- ── 8.5.2 approve_renewal_with_seat ─────────────────────────────────────────
-- Caller: application.service.ts:279 (approve renewal_after_soft_block path)
-- Atomic: capacity check → increment → student update → application state → approved
-- Args: p_application_id, p_approver_uid, p_student_uid, p_bus_id, p_shift,
--       p_valid_until, p_session_end_year, p_session_duration, p_soft_block, p_hard_block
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
EXCEPTION WHEN OTHERS THEN
    RAISE;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.approve_renewal_with_seat(TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, INTEGER, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ) FROM public;
REVOKE EXECUTE ON FUNCTION public.approve_renewal_with_seat(TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, INTEGER, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ) FROM authenticated;
GRANT  EXECUTE ON FUNCTION public.approve_renewal_with_seat(TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, INTEGER, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;


-- ── 8.5.2B recalculate_academic_lifecycle_dates ─────────────────────────────────
-- Caller: /api/settings/deadline-config (syncSystemConfigDates)
-- Atomic cascade update for student_profiles and applications on academic calendar change.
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
    -- Validate month and day (p_start_month is 0-indexed: 0 = Jan, 6 = Jul, 11 = Dec)
    IF p_start_month < 0 OR p_start_month > 11 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Invalid start_month: must be 0-11');
    END IF;
    IF p_start_day < 1 OR p_start_day > 31 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Invalid start_day: must be 1-31');
    END IF;

    -- PostgreSQL months are 1-indexed (1..12)
    v_pg_month := p_start_month + 1;

    -- 1. Cascade update to student_profiles
    FOR v_student IN
        SELECT uid, session_end_year
        FROM public.student_profiles
        WHERE session_end_year IS NOT NULL
          AND session_end_year > 2000
          AND status IN ('active', 'soft_blocked')
        FOR UPDATE
    LOOP
        v_year := v_student.session_end_year;
        v_day := p_start_day;

        -- Leap year normalization for Feb 29
        IF v_pg_month = 2 AND p_start_day = 29 THEN
            v_is_leap := ((v_year % 4 = 0 AND v_year % 100 != 0) OR (v_year % 400 = 0));
            IF NOT v_is_leap THEN
                v_day := 28;
            END IF;
        END IF;

        -- Soft block is start of next session (e.g. 2026-12-01 00:00:00 UTC)
        v_soft_block := make_timestamptz(v_year, v_pg_month, v_day, 0, 0, 0, 'UTC');

        -- Expiry is 1 millisecond before soft block (e.g. 2026-11-30 23:59:59.999 UTC)
        v_expiry := v_soft_block - INTERVAL '1 millisecond';

        -- Hard delete / hard block is effectiveYear + 2
        v_hard_year := v_year + 2;
        v_hard_day := p_start_day;
        IF v_pg_month = 2 AND p_start_day = 29 THEN
            v_is_hard_leap := ((v_hard_year % 4 = 0 AND v_hard_year % 100 != 0) OR (v_hard_year % 400 = 0));
            IF NOT v_is_hard_leap THEN
                v_hard_day := 28;
            END IF;
        END IF;
        v_hard_block := make_timestamptz(v_hard_year, v_pg_month, v_hard_day, 0, 0, 0, 'UTC');

        -- Update student profile
        IF v_expiry > (NOW() + INTERVAL '90 days') THEN
            UPDATE public.student_profiles
            SET valid_until = v_expiry,
                soft_block = v_soft_block,
                hard_block = v_hard_block,
                expiry_reminder_count = 0,
                last_expiry_reminder_sent_at = NULL,
                updated_at = NOW()
            WHERE uid = v_student.uid;
        ELSE
            UPDATE public.student_profiles
            SET valid_until = v_expiry,
                soft_block = v_soft_block,
                hard_block = v_hard_block,
                updated_at = NOW()
            WHERE uid = v_student.uid;
        END IF;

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
            -- eligible_approval = soft_block + 1 day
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

REVOKE EXECUTE ON FUNCTION public.recalculate_academic_lifecycle_dates(INTEGER, INTEGER) FROM public;
REVOKE EXECUTE ON FUNCTION public.recalculate_academic_lifecycle_dates(INTEGER, INTEGER) FROM authenticated;
GRANT  EXECUTE ON FUNCTION public.recalculate_academic_lifecycle_dates(INTEGER, INTEGER) TO service_role;



-- ── 8.5.3 get_student_profile_counts ────────────────────────────────────────
-- Caller: analytics.repository.ts:111
-- Returns: [{ total_students, active_students, morning_students, evening_students, expired_students }]
-- Single aggregation replacing 5 separate COUNT() queries.
CREATE OR REPLACE FUNCTION public.get_student_profile_counts()
RETURNS TABLE(
    total_students   BIGINT,
    active_students  BIGINT,
    morning_students BIGINT,
    evening_students BIGINT,
    expired_students BIGINT
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT
        COUNT(*)                                                        AS total_students,
        COUNT(*) FILTER (WHERE status = 'active')                       AS active_students,
        COUNT(*) FILTER (WHERE LOWER(shift) = 'morning')                AS morning_students,
        COUNT(*) FILTER (WHERE LOWER(shift) = 'evening')                AS evening_students,
        COUNT(*) FILTER (WHERE status IN ('soft_blocked', 'expired'))   AS expired_students
    FROM public.student_profiles;
$$;

REVOKE EXECUTE ON FUNCTION public.get_student_profile_counts() FROM public;
REVOKE EXECUTE ON FUNCTION public.get_student_profile_counts() FROM authenticated;
GRANT  EXECUTE ON FUNCTION public.get_student_profile_counts() TO service_role;


-- ── 8.5.4 get_application_counts ────────────────────────────────────────────
-- Caller: analytics.repository.ts:114
-- Returns: [{ pending_apps, verification_apps, renewal_apps }]
CREATE OR REPLACE FUNCTION public.get_application_counts()
RETURNS TABLE(
    pending_apps      BIGINT,
    verification_apps BIGINT,
    renewal_apps      BIGINT
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT
        COUNT(*) FILTER (WHERE state IN ('draft', 'submitted'))                               AS pending_apps,
        COUNT(*) FILTER (WHERE state IN ('awaiting_verification', 'verified'))                AS verification_apps,
        COUNT(*) FILTER (WHERE application_type IN ('renewal', 'renewal_after_soft_block')
                           AND state NOT IN ('approved', 'rejected'))                         AS renewal_apps
    FROM public.applications;
$$;

REVOKE EXECUTE ON FUNCTION public.get_application_counts() FROM public;
REVOKE EXECUTE ON FUNCTION public.get_application_counts() FROM authenticated;
GRANT  EXECUTE ON FUNCTION public.get_application_counts() TO service_role;


-- ── 8.5.5 delete_student_cascade_v1 ─────────────────────────────────────────
-- Caller: cleanup-helpers.ts:81
-- Atomically deletes: users, student_profiles, applications, notifications,
--                     waiting_flags, fcm_tokens for a given student UID.
-- The single-transaction boundary prevents partial deletion states.
CREATE OR REPLACE FUNCTION public.delete_student_cascade_v1(p_student_uid TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_notifications_deleted  INTEGER := 0;
    v_waiting_flags_deleted  INTEGER := 0;
    v_fcm_deleted            INTEGER := 0;
    v_applications_deleted   INTEGER := 0;
    v_student_deleted        INTEGER := 0;
    v_user_deleted           INTEGER := 0;
    v_student_bus_id         TEXT;
    v_student_shift          TEXT;
    v_student_seat_released  TIMESTAMPTZ;
    v_student_status         TEXT;
    v_student_valid_until    TIMESTAMPTZ;
BEGIN
    IF p_student_uid IS NULL OR p_student_uid = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'p_student_uid is required');
    END IF;

    -- 1. Acquire row lock FOR UPDATE first to serialize against concurrent renewal transactions (CRON-02)
    SELECT bus_id, shift, seat_released_at, status, valid_until
    INTO v_student_bus_id, v_student_shift, v_student_seat_released, v_student_status, v_student_valid_until
    FROM public.student_profiles 
    WHERE uid = p_student_uid 
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', true, 'already_deleted', true);
    END IF;

    -- 2. Concurrency guard (CRON-02): Check the authoritative locked row state.
    -- If a renewal committed immediately before or during this RPC, abort to prevent account destruction.
    IF v_student_status = 'active' AND (v_student_valid_until IS NULL OR v_student_valid_until > NOW()) THEN
        RETURN jsonb_build_object('success', false, 'error', 'ACTIVE_STUDENT_ABORT_DELETE');
    END IF;

    -- 3. Also check if an active renewal application exists under row lock
    IF EXISTS (
        SELECT 1 FROM public.applications 
        WHERE applicant_uid = p_student_uid 
          AND application_type IN ('renewal', 'renewal_after_soft_block')
          AND state IN ('approved', 'submitted', 'verified')
    ) THEN
        RETURN jsonb_build_object('success', false, 'error', 'ACTIVE_RENEWAL_APP_ABORT_DELETE');
    END IF;

    -- 4. Decrement bus capacity atomically if student held an unreleased seat (CRON-05)
    IF v_student_bus_id IS NOT NULL AND v_student_seat_released IS NULL THEN
        UPDATE public.buses
        SET morning_load   = GREATEST(0, morning_load - CASE WHEN LOWER(TRIM(COALESCE(v_student_shift, 'Morning'))) = 'morning' THEN 1 ELSE 0 END),
            evening_load   = GREATEST(0, evening_load - CASE WHEN LOWER(TRIM(COALESCE(v_student_shift, 'Morning'))) = 'evening' THEN 1 ELSE 0 END),
            current_members = GREATEST(0, current_members - 1),
            updated_at     = NOW()
        WHERE id = v_student_bus_id OR bus_number = v_student_bus_id;
    END IF;

    -- 1. Notifications (recipient or sender)
    DELETE FROM public.notifications
    WHERE sender_user_id = p_student_uid
       OR recipient_ids @> ARRAY[p_student_uid];
    GET DIAGNOSTICS v_notifications_deleted = ROW_COUNT;

    -- 2. Waiting flags
    DELETE FROM public.waiting_flags WHERE student_uid = p_student_uid;
    GET DIAGNOSTICS v_waiting_flags_deleted = ROW_COUNT;

    -- 3. FCM tokens
    DELETE FROM public.fcm_tokens WHERE user_id = p_student_uid;
    GET DIAGNOSTICS v_fcm_deleted = ROW_COUNT;

    -- 4. Applications
    DELETE FROM public.applications WHERE applicant_uid = p_student_uid;
    GET DIAGNOSTICS v_applications_deleted = ROW_COUNT;

    -- 5. Student profile
    DELETE FROM public.student_profiles WHERE uid = p_student_uid;
    GET DIAGNOSTICS v_student_deleted = ROW_COUNT;

    -- 6. User record (last — FK target)
    DELETE FROM public.users WHERE uid = p_student_uid;
    GET DIAGNOSTICS v_user_deleted = ROW_COUNT;

    RETURN jsonb_build_object(
        'success',              true,
        'student_uid',          p_student_uid,
        'notifications_deleted', v_notifications_deleted,
        'waiting_flags_deleted', v_waiting_flags_deleted,
        'fcm_deleted',          v_fcm_deleted,
        'applications_deleted', v_applications_deleted,
        'student_deleted',      v_student_deleted,
        'user_deleted',         v_user_deleted
    );
EXCEPTION WHEN OTHERS THEN
    RAISE;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.delete_student_cascade_v1(TEXT) FROM public;
REVOKE EXECUTE ON FUNCTION public.delete_student_cascade_v1(TEXT) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.delete_student_cascade_v1(TEXT) FROM anon;
GRANT  EXECUTE ON FUNCTION public.delete_student_cascade_v1(TEXT) TO service_role;

-- ── 8.5.5b mark_notification_read ───────────────────────────────────────────
-- Atomic mark as read (INV-NOTIF-004) to eliminate read-modify-write race condition.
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


-- ── 8.5.6 delete_route_cascade_v1 ───────────────────────────────────────────
-- Caller: cleanup-helpers.ts:295
-- Returns: { success, busesCleaned, studentsCleaned }
-- Atomically: clears route from buses → clears route/bus from students → deletes route.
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

REVOKE EXECUTE ON FUNCTION public.delete_route_cascade_v1(TEXT) FROM public;
REVOKE EXECUTE ON FUNCTION public.delete_route_cascade_v1(TEXT) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.delete_route_cascade_v1(TEXT) FROM anon;
GRANT  EXECUTE ON FUNCTION public.delete_route_cascade_v1(TEXT) TO service_role;


-- ── 8.5.7 activate_session_batch ────────────────────────────────────────────
-- Caller: session-activation.service.ts:141
-- Args: p_session_year INTEGER (the academic year to activate)
-- Returns: { success, processed, pending, failed, errors[] }
-- Bulk-activates verified_upcoming applications for the given session year.
-- This is a best-effort batch: each application is processed independently
-- so one failure does not block others.
-- NOTE: The full session-activation business logic (capacity check, student
-- creation, bus-pass, notifications) is orchestrated by TypeScript. This RPC
-- handles the database-level state transitions atomically.
CREATE OR REPLACE FUNCTION public.activate_session_batch(p_session_year INTEGER)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_app            RECORD;
    v_processed      INTEGER := 0;
    v_pending        INTEGER := 0;
    v_failed         INTEGER := 0;
    v_errors         JSONB   := '[]'::jsonb;
    v_locked         INTEGER;
BEGIN
    -- Iterate all verified_upcoming applications for this session year.
    -- Each is locked for update to prevent concurrent processing.
    FOR v_app IN
        SELECT application_id, applicant_uid, state, target_session, form_data, application_type
        FROM public.applications
        WHERE state = 'verified_upcoming'
          AND (
              target_session IS NULL
              OR target_session->>'startYear' IS NULL
              OR (target_session->>'startYear')::INTEGER = p_session_year
          )
        FOR UPDATE SKIP LOCKED   -- skip any already being processed
    LOOP
        BEGIN
            -- Attempt to lock the application for processing
            UPDATE public.applications
            SET processing_lock             = 'session_activation',
                processing_started_at       = NOW(),
                processing_lease_expires_at = NOW() + INTERVAL '10 minutes'
            WHERE application_id = v_app.application_id
              AND state = 'verified_upcoming'
              AND (processing_lock IS NULL OR processing_lease_expires_at < NOW());
            GET DIAGNOSTICS v_locked = ROW_COUNT;

            IF v_locked = 1 THEN
                -- Application locked — TypeScript service will pick it up
                -- and call finalize_application_approval when done.
                -- We count it as "will be processed" here.
                v_processed := v_processed + 1;
            ELSE
                -- Already locked by another process (concurrent activation)
                v_pending := v_pending + 1;
            END IF;

        EXCEPTION WHEN OTHERS THEN
            v_failed  := v_failed + 1;
            v_errors  := v_errors || jsonb_build_object(
                'applicationId', v_app.application_id,
                'error',         SQLERRM
            );
        END;
    END LOOP;

    RETURN jsonb_build_object(
        'success',   true,
        'processed', v_processed,
        'pending',   v_pending,
        'failed',    v_failed,
        'errors',    v_errors
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.activate_session_batch(INTEGER) FROM public;
REVOKE EXECUTE ON FUNCTION public.activate_session_batch(INTEGER) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.activate_session_batch(INTEGER) FROM anon;
GRANT  EXECUTE ON FUNCTION public.activate_session_batch(INTEGER) TO service_role;

-- ── 8.5.7b claim_application_for_activation & release ───────────────────────
CREATE OR REPLACE FUNCTION public.claim_application_for_activation(
    p_application_id TEXT,
    p_lock_id TEXT,
    p_lease_minutes INTEGER DEFAULT 5
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_app JSONB;
BEGIN
    UPDATE public.applications
    SET processing_lock = p_lock_id,
        processing_started_at = NOW(),
        processing_lease_expires_at = NOW() + (p_lease_minutes || ' minutes')::INTERVAL
    WHERE application_id = p_application_id
      AND state IN ('verified_upcoming', 'pending_seat_allocation')
      AND (processing_lock IS NULL OR processing_lease_expires_at < NOW())
    RETURNING to_jsonb(public.applications.*) INTO v_app;

    RETURN v_app;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.claim_application_for_activation(TEXT, TEXT, INTEGER) FROM public;
REVOKE EXECUTE ON FUNCTION public.claim_application_for_activation(TEXT, TEXT, INTEGER) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.claim_application_for_activation(TEXT, TEXT, INTEGER) FROM anon;
GRANT EXECUTE ON FUNCTION public.claim_application_for_activation(TEXT, TEXT, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.release_application_activation_claim(
    p_application_id TEXT,
    p_lock_id TEXT
)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    UPDATE public.applications
    SET processing_lock = NULL,
        processing_started_at = NULL,
        processing_lease_expires_at = NULL
    WHERE application_id = p_application_id
      AND processing_lock = p_lock_id;

    RETURN FOUND;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.release_application_activation_claim(TEXT, TEXT) FROM public;
REVOKE EXECUTE ON FUNCTION public.release_application_activation_claim(TEXT, TEXT) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.release_application_activation_claim(TEXT, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.release_application_activation_claim(TEXT, TEXT) TO service_role;



-- ── 8.5.8 reassign_students_atomically ──────────────────────────────────────
-- Caller: fleet.repository.pg.ts:285
-- Args: p_plans JSONB — array of { studentId, fromBusId, toBusId, studentShift? }
-- Returns: { success, processed }
-- Atomically reassigns a batch of students from one bus to another,
-- decrementing source and incrementing destination capacity per student
-- and recalculating bus capacity counts for 100% precision.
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
    -- FIX 6: Standardize on global lock hierarchy student_profiles (ORDER BY uid ASC FOR UPDATE) -> buses (ORDER BY id ASC FOR UPDATE)
    PERFORM 1 FROM public.student_profiles
    WHERE uid IN (
        SELECT DISTINCT COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id')
        FROM jsonb_array_elements(p_plans) AS elem
        WHERE COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id') IS NOT NULL
    )
    ORDER BY uid ASC
    FOR UPDATE;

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
        v_student_id  := COALESCE(v_plan->>'studentId', v_plan->>'student_id');
        v_from_bus_id := COALESCE(v_plan->>'fromBusId', v_plan->>'from_bus_id');
        v_to_bus_id   := COALESCE(v_plan->>'toBusId', v_plan->>'to_bus_id');

        IF v_student_id IS NULL OR v_student_id = '' THEN CONTINUE; END IF;

        -- Lock target student row FOR UPDATE
        SELECT uid, shift, bus_id, stop_name, seat_released_at
        INTO v_student
        FROM student_profiles
        WHERE uid = v_student_id
        FOR UPDATE;

        IF NOT FOUND THEN CONTINUE; END IF;

        -- Resolve old shift for decrement (students are strictly Morning or Evening)
        v_old_shift := LOWER(TRIM(COALESCE(v_student.shift, 'Morning')));
        IF v_old_shift NOT IN ('morning', 'evening') THEN v_old_shift := 'morning'; END IF;

        -- Resolve new shift for increment
        v_new_shift := LOWER(TRIM(COALESCE(v_plan->>'studentShift', v_plan->>'shift', v_student.shift, 'Morning')));
        IF v_new_shift = 'both' THEN
            RAISE EXCEPTION 'INVALID_SHIFT: Student shift cannot be ''Both'' during reassignment. Students must be assigned strictly to ''Morning'' or ''Evening''.';
        END IF;
        IF v_new_shift NOT IN ('morning', 'evening') THEN
            RAISE EXCEPTION 'INVALID_SHIFT: Shift must be ''Morning'' or ''Evening'', received: %', v_new_shift;
        END IF;

        -- Fetch target bus route_id
        SELECT route_id INTO v_target_route_id
        FROM buses
        WHERE id = v_to_bus_id OR bus_number = v_to_bus_id
        LIMIT 1;

        -- Decrement from-bus capacity using student's OLD shift
        IF v_from_bus_id IS NOT NULL AND v_from_bus_id <> '' THEN
            SELECT bus_decrement_capacity(v_from_bus_id, v_old_shift) INTO v_cap_result;
        END IF;

        -- Increment to-bus capacity using student's NEW shift and enforce capacity guard
        IF v_to_bus_id IS NOT NULL AND v_to_bus_id <> '' THEN
            SELECT bus_increment_capacity(v_to_bus_id, v_new_shift) INTO v_cap_result;
            IF v_cap_result->>'error' IS NOT NULL THEN
                RAISE EXCEPTION 'Capacity exceeded during reassignment for bus %: %', v_to_bus_id, v_cap_result->>'error';
            END IF;
        END IF;

        -- Resolve stop_name override if provided
        v_stop_name := COALESCE(v_plan->>'stopName', v_plan->>'stop_name', v_student.stop_name);

        -- Update student record (bus_id, route_id, shift, stop_name)
        -- Invariant: Preserve existing seat_released_at (do not blindly NULL out soft-blocked status)
        UPDATE student_profiles SET
            bus_id          = v_to_bus_id,
            route_id        = COALESCE(v_target_route_id, route_id),
            shift           = INITCAP(v_new_shift),
            stop_name       = v_stop_name,
            updated_at      = NOW()
        WHERE uid = v_student_id;

        v_processed := v_processed + 1;
    END LOOP;

    -- Recalculate bus load counts for all affected buses in deterministic ascending order
    IF v_affected_buses IS NOT NULL AND array_length(v_affected_buses, 1) > 0 THEN
        FOR v_bus_id_item IN SELECT DISTINCT x FROM unnest(v_affected_buses) AS x ORDER BY x ASC LOOP
            SELECT
                COUNT(*) FILTER (WHERE LOWER(sp.shift) = 'morning'),
                COUNT(*) FILTER (WHERE LOWER(sp.shift) = 'evening')
            INTO v_morning_load, v_evening_load
            FROM student_profiles sp
            WHERE (sp.bus_id = v_bus_id_item)
              AND sp.seat_released_at IS NULL
              AND sp.status IN ('active', 'soft_blocked', 'pending_deletion');

            SELECT capacity INTO v_bus_capacity
            FROM buses
            WHERE id = v_bus_id_item;

            IF v_bus_capacity IS NOT NULL AND v_bus_capacity > 0 THEN
                IF v_morning_load > v_bus_capacity THEN
                    RAISE EXCEPTION 'CAPACITY_EXCEEDED on bus % during reassignment for morning shift (%/%)', v_bus_id_item, v_morning_load, v_bus_capacity;
                END IF;
                IF v_evening_load > v_bus_capacity THEN
                    RAISE EXCEPTION 'CAPACITY_EXCEEDED on bus % during reassignment for evening shift (%/%)', v_bus_id_item, v_evening_load, v_bus_capacity;
                END IF;
            END IF;

            UPDATE buses SET
                morning_load   = v_morning_load,
                evening_load   = v_evening_load,
                current_members = v_morning_load + v_evening_load,
                updated_at     = NOW()
            WHERE id = v_bus_id_item;
        END LOOP;
    END IF;

    RETURN jsonb_build_object(
        'success',   true,
        'processed', v_processed
    );
EXCEPTION WHEN OTHERS THEN
    RAISE;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.reassign_students_atomically(JSONB) FROM public;
REVOKE EXECUTE ON FUNCTION public.reassign_students_atomically(JSONB) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.reassign_students_atomically(JSONB) FROM anon;
GRANT  EXECUTE ON FUNCTION public.reassign_students_atomically(JSONB) TO service_role;


-- ── 8.5.9 processed_operations & execute_reassignment_rollback ──────────────
-- ┌─ processed_operations Table ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.processed_operations (
    operation_key TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    status TEXT NOT NULL,
    actor_uid TEXT NOT NULL,
    renewal_count INTEGER,
    results JSONB,
    summary JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_processed_operations_created_at ON public.processed_operations (created_at DESC);

ALTER TABLE public.processed_operations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "processed_operations_select_service" ON public.processed_operations;
CREATE POLICY "processed_operations_select_service" ON public.processed_operations
    FOR SELECT TO service_role USING (true);

DROP POLICY IF EXISTS "processed_operations_insert_service" ON public.processed_operations;
CREATE POLICY "processed_operations_insert_service" ON public.processed_operations
    FOR INSERT TO service_role WITH CHECK (true);

DROP POLICY IF EXISTS "processed_operations_update_service" ON public.processed_operations;
CREATE POLICY "processed_operations_update_service" ON public.processed_operations
    FOR UPDATE TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "processed_operations_delete_service" ON public.processed_operations;
CREATE POLICY "processed_operations_delete_service" ON public.processed_operations
    FOR DELETE TO service_role USING (true);


-- ┌─ execute_reassignment_rollback RPC ────────────────────────────────────────
DROP FUNCTION IF EXISTS public.execute_reassignment_rollback(TEXT, TEXT, TEXT, JSONB);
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

    -- 1. Check original log status and lock it FOR UPDATE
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

    -- 2. Collect all affected bus IDs across before and after snapshots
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

    -- 4. Verify preconditions for all target students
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

    -- 5. Perform rollback on student records
    FOR v_change IN SELECT jsonb_array_elements(v_changes_array) LOOP
        v_collection := v_change->>'collection';
        v_doc_id := v_change->>'docId';
        v_before := v_change->'before';
        v_after := v_change->'after';

        IF v_collection = 'students' THEN
            v_target_route_id := NULL;
            IF (v_before ? 'busId' OR v_before ? 'bus_id') AND COALESCE(v_before->>'busId', v_before->>'bus_id') <> '' THEN
                SELECT route_id INTO v_target_route_id FROM buses WHERE id = COALESCE(v_before->>'busId', v_before->>'bus_id') LIMIT 1;
            END IF;

            UPDATE public.student_profiles SET
                bus_id = CASE WHEN v_before ? 'busId' THEN v_before->>'busId' WHEN v_before ? 'bus_id' THEN v_before->>'bus_id' ELSE bus_id END,
                route_id = COALESCE(v_target_route_id, CASE WHEN v_before ? 'routeId' THEN v_before->>'routeId' WHEN v_before ? 'route_id' THEN v_before->>'route_id' ELSE route_id END),
                shift = CASE
                    WHEN v_before ? 'shift' AND LOWER(v_before->>'shift') IN ('morning', 'evening') THEN INITCAP(v_before->>'shift')
                    ELSE shift
                END,
                stop_name = CASE WHEN v_before ? 'stopName' THEN v_before->>'stopName' WHEN v_before ? 'stop_name' THEN v_before->>'stop_name' ELSE stop_name END,
                updated_at = NOW()
            WHERE uid = v_doc_id;

            GET DIAGNOSTICS v_row_updated = ROW_COUNT;
            IF v_row_updated <> 1 THEN
                RAISE EXCEPTION 'Failed to restore student profile %', v_doc_id;
            END IF;

            v_reverted_docs := array_append(v_reverted_docs, v_change->>'docPath');
            v_rolled_back_count := v_rolled_back_count + 1;
        END IF;
    END LOOP;

    -- 6. Recalculate bus load counts for all affected buses in deterministic ascending order
    IF v_affected_buses IS NOT NULL AND array_length(v_affected_buses, 1) > 0 THEN
        FOR v_bus_id_item IN SELECT DISTINCT x FROM unnest(v_affected_buses) AS x WHERE x IS NOT NULL AND x <> '' ORDER BY x ASC LOOP
            SELECT
                COUNT(*) FILTER (WHERE LOWER(sp.shift) = 'morning'),
                COUNT(*) FILTER (WHERE LOWER(sp.shift) = 'evening')
            INTO v_morning_load, v_evening_load
            FROM student_profiles sp
            WHERE (sp.bus_id = v_bus_id_item)
              AND sp.seat_released_at IS NULL
              AND sp.status IN ('active', 'soft_blocked', 'pending_deletion');

            SELECT capacity INTO v_bus_capacity
            FROM buses
            WHERE id = v_bus_id_item;

            IF v_bus_capacity IS NOT NULL AND v_bus_capacity > 0 THEN
                IF v_morning_load > v_bus_capacity THEN
                    RAISE EXCEPTION 'CAPACITY_EXCEEDED on bus % during rollback for morning shift (%/%)', v_bus_id_item, v_morning_load, v_bus_capacity;
                END IF;
                IF v_evening_load > v_bus_capacity THEN
                    RAISE EXCEPTION 'CAPACITY_EXCEEDED on bus % during rollback for evening shift (%/%)', v_bus_id_item, v_evening_load, v_bus_capacity;
                END IF;
            END IF;

            UPDATE buses SET
                morning_load   = v_morning_load,
                evening_load   = v_evening_load,
                current_members = v_morning_load + v_evening_load,
                updated_at     = NOW()
            WHERE id = v_bus_id_item;
        END LOOP;
    END IF;

    -- 7. Update reassignment_logs table
    UPDATE public.reassignment_logs SET
        status = 'rolled_back',
        rolled_back_at = NOW(),
        rolled_back_by = p_actor_id,
        meta = jsonb_set(COALESCE(meta, '{}'::jsonb), '{rolledBackAt}', to_jsonb(NOW()))
    WHERE operation_id = p_operation_id;

    RETURN jsonb_build_object(
        'success', true,
        'message', 'Rollback executed successfully',
        'operation_id', p_operation_id,
        'rolled_back_count', v_rolled_back_count,
        'reverted_docs', to_jsonb(v_reverted_docs)
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.execute_reassignment_rollback(TEXT, TEXT, TEXT, JSONB) FROM public;
REVOKE EXECUTE ON FUNCTION public.execute_reassignment_rollback(TEXT, TEXT, TEXT, JSONB) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.execute_reassignment_rollback(TEXT, TEXT, TEXT, JSONB) FROM anon;
GRANT EXECUTE ON FUNCTION public.execute_reassignment_rollback(TEXT, TEXT, TEXT, JSONB) TO service_role;

-- =============================================================================
-- 8. ROW LEVEL SECURITY (RLS) POLICIES
-- =============================================================================

-- Enable RLS across all active public tables
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.moderator_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.unauth_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.buses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.temporary_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.active_trips ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.waiting_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_trip_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_location_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.device_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reassignment_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fcm_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.processed_payments ENABLE ROW LEVEL SECURITY;

-- ── 8.1 Identity Domain Policies ──────────────────────────────────────────────

DROP POLICY IF EXISTS "users_select" ON public.users;
CREATE POLICY "users_select" ON public.users FOR SELECT TO authenticated
USING (uid = auth.uid()::text OR user_has_role(auth.uid()::text, 'moderator') OR user_has_role(auth.uid()::text, 'admin'));

DROP POLICY IF EXISTS "student_profiles_select" ON public.student_profiles;
CREATE POLICY "student_profiles_select" ON public.student_profiles FOR SELECT TO authenticated
USING (uid = auth.uid()::text OR user_has_role(auth.uid()::text, 'moderator') OR user_has_role(auth.uid()::text, 'admin'));

DROP POLICY IF EXISTS "driver_profiles_select" ON public.driver_profiles;
CREATE POLICY "driver_profiles_select" ON public.driver_profiles FOR SELECT TO authenticated
USING (uid = auth.uid()::text OR user_has_role(auth.uid()::text, 'moderator') OR user_has_role(auth.uid()::text, 'admin'));

DROP POLICY IF EXISTS "moderator_profiles_select" ON public.moderator_profiles;
CREATE POLICY "moderator_profiles_select" ON public.moderator_profiles FOR SELECT TO authenticated
USING (uid = auth.uid()::text OR user_has_role(auth.uid()::text, 'admin'));

DROP POLICY IF EXISTS "admin_profiles_select" ON public.admin_profiles;
CREATE POLICY "admin_profiles_select" ON public.admin_profiles FOR SELECT TO authenticated
USING (uid = auth.uid()::text OR user_has_role(auth.uid()::text, 'admin'));

DROP POLICY IF EXISTS "unauth_users_select" ON public.unauth_users;
CREATE POLICY "unauth_users_select" ON public.unauth_users FOR SELECT TO authenticated
USING (uid = auth.uid()::text OR user_has_role(auth.uid()::text, 'moderator') OR user_has_role(auth.uid()::text, 'admin'));

-- ── 8.2 Fleet & Route Policies ────────────────────────────────────────────────

DROP POLICY IF EXISTS "buses_select" ON public.buses;
CREATE POLICY "buses_select" ON public.buses FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "temporary_assignments_select" ON public.temporary_assignments;
CREATE POLICY "temporary_assignments_select" ON public.temporary_assignments FOR SELECT TO authenticated
USING (student_id = auth.uid()::text OR user_has_role(auth.uid()::text, 'moderator') OR user_has_role(auth.uid()::text, 'admin'));

DROP POLICY IF EXISTS "routes_select" ON public.routes;
CREATE POLICY "routes_select" ON public.routes FOR SELECT TO authenticated USING (true);

-- ── 8.3 Applications Policies ─────────────────────────────────────────────────

DROP POLICY IF EXISTS "applications_select" ON public.applications;
CREATE POLICY "applications_select" ON public.applications FOR SELECT TO authenticated
USING (applicant_uid = auth.uid()::text OR user_has_role(auth.uid()::text, 'moderator') OR user_has_role(auth.uid()::text, 'admin'));

-- ── 8.4 Financial Domain Policies (Immutable Ledger) ──────────────────────────

DROP POLICY IF EXISTS "payments_no_delete" ON public.payments;
CREATE POLICY "payments_no_delete" ON public.payments FOR DELETE TO PUBLIC USING (false);

DROP POLICY IF EXISTS "payments_select_own" ON public.payments;
CREATE POLICY "payments_select_own" ON public.payments FOR SELECT TO authenticated
USING (student_uid = auth.uid()::text OR auth.role() = 'service_role');

DROP POLICY IF EXISTS "payments_insert_service" ON public.payments;
CREATE POLICY "payments_insert_service" ON public.payments FOR INSERT TO service_role WITH CHECK (true);

DROP POLICY IF EXISTS "payments_update_service" ON public.payments;
CREATE POLICY "payments_update_service" ON public.payments FOR UPDATE TO service_role USING (true);

-- ── 8.5 Operations & Realtime Policies ────────────────────────────────────────

DROP POLICY IF EXISTS "active_trips_select_anon" ON public.active_trips;
CREATE POLICY "active_trips_select_anon" ON public.active_trips FOR SELECT TO anon, authenticated
USING (status = 'active');

DROP POLICY IF EXISTS "active_trips_service_role" ON public.active_trips;
CREATE POLICY "active_trips_service_role" ON public.active_trips FOR ALL TO service_role
USING (true) WITH CHECK (true);


DROP POLICY IF EXISTS "waiting_flags_select_anon" ON public.waiting_flags;
DROP POLICY IF EXISTS "waiting_flags_select_authenticated" ON public.waiting_flags;
CREATE POLICY "waiting_flags_select_authenticated" ON public.waiting_flags FOR SELECT TO authenticated
USING (student_uid = auth.uid()::text OR EXISTS (
  SELECT 1 FROM active_trips WHERE active_trips.driver_id = auth.uid()::text AND active_trips.bus_id = waiting_flags.bus_id AND active_trips.status = 'active'
) OR public.user_has_role(auth.uid()::text, 'admin') OR public.user_has_role(auth.uid()::text, 'moderator'));

DROP POLICY IF EXISTS "Students can create their own waiting flags" ON public.waiting_flags;
CREATE POLICY "Students can create their own waiting flags" ON public.waiting_flags FOR INSERT TO authenticated
WITH CHECK (student_uid = auth.uid()::text);

DROP POLICY IF EXISTS "waiting_flags_update_authenticated" ON public.waiting_flags;
CREATE POLICY "waiting_flags_update_authenticated" ON public.waiting_flags FOR UPDATE TO authenticated
USING (student_uid = auth.uid()::text OR EXISTS (
  SELECT 1 FROM active_trips WHERE active_trips.driver_id = auth.uid()::text AND active_trips.bus_id = waiting_flags.bus_id AND active_trips.status = 'active'
));

DROP POLICY IF EXISTS "waiting_flags_delete_authenticated" ON public.waiting_flags;
CREATE POLICY "waiting_flags_delete_authenticated" ON public.waiting_flags FOR DELETE TO authenticated
USING (student_uid = auth.uid()::text OR EXISTS (
  SELECT 1 FROM active_trips WHERE active_trips.driver_id = auth.uid()::text AND active_trips.bus_id = waiting_flags.bus_id AND active_trips.status = 'active'
));

DROP POLICY IF EXISTS "driver_trip_history_select_authenticated" ON public.driver_trip_history;
CREATE POLICY "driver_trip_history_select_authenticated" ON public.driver_trip_history FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "driver_trip_history_insert_service" ON public.driver_trip_history;
CREATE POLICY "driver_trip_history_insert_service" ON public.driver_trip_history FOR INSERT TO service_role WITH CHECK (true);

DROP POLICY IF EXISTS "driver_trip_history_delete_service" ON public.driver_trip_history;
CREATE POLICY "driver_trip_history_delete_service" ON public.driver_trip_history FOR DELETE TO service_role USING (true);

DROP POLICY IF EXISTS "driver_location_updates_service_role" ON public.driver_location_updates;
CREATE POLICY "driver_location_updates_service_role" ON public.driver_location_updates FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "driver_location_updates_insert_own" ON public.driver_location_updates;
CREATE POLICY "driver_location_updates_insert_own" ON public.driver_location_updates FOR INSERT TO authenticated
WITH CHECK (driver_id = auth.uid()::text);

DROP POLICY IF EXISTS "driver_location_updates_select" ON public.driver_location_updates;
CREATE POLICY "driver_location_updates_select" ON public.driver_location_updates FOR SELECT TO authenticated
USING (driver_id = auth.uid()::text OR user_has_role(auth.uid()::text, 'admin') OR user_has_role(auth.uid()::text, 'moderator'));

-- ── 8.6 SRE & Security Policies ───────────────────────────────────────────────

DROP POLICY IF EXISTS "device_sessions_select_own" ON public.device_sessions;
CREATE POLICY "device_sessions_select_own" ON public.device_sessions FOR SELECT TO authenticated
USING (user_id = auth.uid()::text OR auth.role() = 'service_role');

DROP POLICY IF EXISTS "device_sessions_insert_own" ON public.device_sessions;
CREATE POLICY "device_sessions_insert_own" ON public.device_sessions FOR INSERT TO authenticated
WITH CHECK (user_id = auth.uid()::text OR auth.role() = 'service_role');

DROP POLICY IF EXISTS "device_sessions_update_own" ON public.device_sessions;
CREATE POLICY "device_sessions_update_own" ON public.device_sessions FOR UPDATE TO authenticated
USING (user_id = auth.uid()::text OR auth.role() = 'service_role');

DROP POLICY IF EXISTS "device_sessions_delete_own" ON public.device_sessions;
CREATE POLICY "device_sessions_delete_own" ON public.device_sessions FOR DELETE TO authenticated
USING (user_id = auth.uid()::text OR auth.role() = 'service_role');

DROP POLICY IF EXISTS "reassignment_logs_select_service" ON public.reassignment_logs;
CREATE POLICY "reassignment_logs_select_service" ON public.reassignment_logs FOR SELECT TO service_role USING (true);

DROP POLICY IF EXISTS "reassignment_logs_insert_service" ON public.reassignment_logs;
CREATE POLICY "reassignment_logs_insert_service" ON public.reassignment_logs FOR INSERT TO service_role WITH CHECK (true);

DROP POLICY IF EXISTS "reassignment_logs_update_service" ON public.reassignment_logs;
CREATE POLICY "reassignment_logs_update_service" ON public.reassignment_logs FOR UPDATE TO service_role USING (true);

DROP POLICY IF EXISTS "reassignment_logs_delete_service" ON public.reassignment_logs;
CREATE POLICY "reassignment_logs_delete_service" ON public.reassignment_logs FOR DELETE TO service_role USING (true);

DROP POLICY IF EXISTS "processed_payments_service_role" ON public.processed_payments;
CREATE POLICY "processed_payments_service_role" ON public.processed_payments FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "fcm_tokens_select_own" ON public.fcm_tokens;
CREATE POLICY "fcm_tokens_select_own" ON public.fcm_tokens FOR SELECT TO authenticated
USING (user_id = auth.uid()::text);

-- ── 8.7 System Settings & Stop Dwell Policies ─────────────────────────────────
ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "system_settings_read_all" ON public.system_settings;
CREATE POLICY "system_settings_read_all" ON public.system_settings FOR SELECT TO authenticated, anon USING (true);
DROP POLICY IF EXISTS "system_settings_service_role" ON public.system_settings;
CREATE POLICY "system_settings_service_role" ON public.system_settings FOR ALL TO service_role USING (true) WITH CHECK (true);

ALTER TABLE public.stop_dwell_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "stop_dwell_logs_select" ON public.stop_dwell_logs;
CREATE POLICY "stop_dwell_logs_select" ON public.stop_dwell_logs FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "stop_dwell_logs_service_role" ON public.stop_dwell_logs;
CREATE POLICY "stop_dwell_logs_service_role" ON public.stop_dwell_logs FOR ALL TO service_role USING (true) WITH CHECK (true);


DROP POLICY IF EXISTS "fcm_tokens_service_role" ON public.fcm_tokens;
CREATE POLICY "fcm_tokens_service_role" ON public.fcm_tokens FOR ALL TO service_role USING (true) WITH CHECK (true);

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

-- Bypass policies for service_role across all domains
DO $$
DECLARE
    tbl TEXT;
    tbls TEXT[] := ARRAY[
        'users', 'student_profiles', 'driver_profiles', 'moderator_profiles',
        'admin_profiles', 'unauth_users', 'buses', 'temporary_assignments',
        'routes', 'applications', 'notifications', 'audit_events', 'processed_operations',
        'driver_location_updates', 'processed_payments'
    ];
BEGIN
    FOREACH tbl IN ARRAY tbls LOOP
        EXECUTE format('DROP POLICY IF EXISTS service_role_bypass_%I ON %I', tbl, tbl);
        EXECUTE format('CREATE POLICY service_role_bypass_%I ON %I FOR ALL TO service_role USING (true) WITH CHECK (true)', tbl, tbl);
    END LOOP;
END $$;

-- =============================================================================
-- 9. FUNCTION EXECUTION GRANTS & ACCESS CONTROL
-- =============================================================================
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN (
    SELECT p.oid::regprocedure AS proc_name
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'acquire_trip_lock',
        'extend_trip_lock',
        'release_trip_lock',
        'acquire_fcm_lock',
        'end_trip_atomically',
        'bus_increment_capacity',
        'bus_decrement_capacity',
        'assign_drivers_atomically',
        'assign_routes_atomically',
        'reassign_students_atomically',
        'execute_reassignment_rollback',
        'approve_application',
        'approve_renewal_with_seat',
        'increment_expiry_reminder_count',
        'claim_application_for_activation',
        'release_application_activation_claim',
        'reject_application',
        'finalize_application_approval',
        'finalize_application_rejection',
        'validate_application_for_approval',
        'validate_application_for_rejection',
        'delete_student_cascade_v1',
        'delete_route_cascade_v1',
        'activate_session_batch',
        'soft_block_student_with_seat_release',
        'identity_activate_student',
        'identity_activate_student_with_capacity',
        'transition_application_state',
        'cleanup_old_trip_history',
        'cleanup_stale_device_sessions',
        'cleanup_abandoned_application_locks',
        'release_application_lock',
        'expire_waiting_flags',
        'cleanup_stale_locks',
        'get_stale_locks',
        'get_reassignment_logs',
        'processed_payments_acquire',
        'processed_payments_release',
        'processed_payments_cleanup',
        'bus_check_capacity',
        'check_bus_lock',
        'get_student_profile_counts',
        'get_application_counts',
        'mark_fcm_notification_sent'
      )
  ) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', r.proc_name);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon, authenticated', r.proc_name);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.proc_name);
  END LOOP;
END $$;

-- Authorization helpers used inside RLS policies: grant to authenticated and service_role
REVOKE ALL ON FUNCTION public.user_has_role(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.user_has_role(TEXT, TEXT) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.is_faculty() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_faculty() TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.cleanup_old_reassignment_logs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_old_reassignment_logs() TO service_role;
REVOKE ALL ON FUNCTION public.recalculate_academic_lifecycle_dates(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalculate_academic_lifecycle_dates(INTEGER, INTEGER) TO service_role;

-- =============================================================================
-- 10. REALTIME PUBLICATION SETUP
-- =============================================================================
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        BEGIN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.active_trips;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
        BEGIN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.waiting_flags;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
        BEGIN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
    END IF;
END $$;

-- =============================================================================
-- 11. FINANCIAL LEDGER & SECURITY DOCUMENTATION
-- =============================================================================
COMMENT ON TABLE public.payments IS 'IMMUTABLE FINANCIAL LEDGER - Payment records are permanent and cannot be deleted. Single source of truth for all payments.';
COMMENT ON COLUMN public.payments.student_name IS 'Student name - stores AES-256-GCM encrypted data for new records. Legacy plain-text data is handled transparently by decryptData() in the application.';
COMMENT ON COLUMN public.payments.student_id IS 'Enrollment ID - stores AES-256-GCM encrypted data for new records. Legacy plain-text data is handled transparently.';
COMMENT ON COLUMN public.payments.offline_transaction_id IS 'Offline transaction ID - stores AES-256-GCM encrypted data for new records. Legacy plain-text data is handled transparently.';
COMMENT ON COLUMN public.payments.document_signature IS 'RSA-2048 digital signature for tamper-proof receipt verification. Generated during receipt creation and verified during QR scan.';
COMMENT ON TABLE public.waiting_flags IS 'Student waiting signals at bus stops';
COMMENT ON TABLE public.active_trips IS 'Multi-driver lock system - Live trip records with heartbeat for exclusive bus operation';

-- =============================================================================
-- 12. ATOMIC CUMULATIVE PAYMENT REFUND & SEAT RECOVERY
-- =============================================================================

-- 6. Atomic Cumulative Refund Function
CREATE OR REPLACE FUNCTION public.process_payment_refund_atomic(
    p_payment_id TEXT,
    p_refund_id TEXT,
    p_amount_paise BIGINT,
    p_authorized_by JSONB,
    p_reason TEXT DEFAULT 'Processed refund'
)
RETURNS JSONB AS $$
DECLARE
    v_payment RECORD;
    v_student_rec RECORD;
    v_original_paise BIGINT;
    v_existing_history JSONB;
    v_trimmed_ref TEXT;
    v_already_processed BOOLEAN := FALSE;
    v_other_refunded_paise BIGINT := 0;
    v_new_cumulative_paise BIGINT;
    v_is_fully_refunded BOOLEAN;
    v_elem JSONB;
    v_updated_history JSONB := '[]'::JSONB;
    v_now TIMESTAMPTZ := clock_timestamp();
    v_now_iso TEXT := to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    v_updated_metadata JSONB;
    v_actor JSONB;
    v_other_completed INTEGER := 0;
BEGIN
    -- Input sanitation
    v_trimmed_ref := TRIM(COALESCE(p_refund_id, ''));
    IF v_trimmed_ref = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'External refund reference is mandatory');
    END IF;

    IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Refund amount in paise must be greater than zero');
    END IF;

    IF p_authorized_by IS NULL OR p_authorized_by->>'userId' IS NULL OR TRIM(p_authorized_by->>'userId') = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Authorized officer identifier is required');
    END IF;

    -- Concurrency control: Exclusive row-level lock on payments table
    SELECT * INTO v_payment
    FROM public.payments
    WHERE payment_id = p_payment_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', format('Payment record %s not found', p_payment_id));
    END IF;

    -- Status validation: refunds permitted from Completed, Duplicate_Pending_Refund, or Captured_Pending_Review
    IF v_payment.status NOT IN ('Completed', 'Duplicate_Pending_Refund', 'Captured_Pending_Review') THEN
        -- If already Refunded, check for idempotent replay of this specific refund
        IF v_payment.status = 'Refunded' THEN
            v_existing_history := COALESCE(v_payment.metadata->'refund_history', '[]'::JSONB);
            FOR v_elem IN SELECT * FROM jsonb_array_elements(v_existing_history)
            LOOP
                IF v_elem->>'refund_id' = v_trimmed_ref AND v_elem->>'status' = 'processed' THEN
                    RETURN jsonb_build_object(
                        'success', true,
                        'is_partial', false,
                        'cumulative_refunded', COALESCE((v_payment.metadata->>'refunded_amount')::NUMERIC, v_payment.amount),
                        'already_processed', true,
                        'prior_status', v_payment.status,
                        'student_uid', v_payment.student_uid
                    );
                END IF;
            END LOOP;
        END IF;

        RETURN jsonb_build_object(
            'success', false,
            'error', format('Payment %s has status ''%s''. Refunds can only be processed from Completed, Duplicate_Pending_Refund, or Captured_Pending_Review.', p_payment_id, v_payment.status)
        );
    END IF;

    v_original_paise := ROUND(COALESCE(v_payment.amount, 0) * 100)::BIGINT;
    IF v_original_paise <= 0 THEN
        RETURN jsonb_build_object('success', false, 'error', format('Payment %s has invalid or zero captured amount (%s)', p_payment_id, v_payment.amount));
    END IF;

    -- Format actor
    v_actor := jsonb_build_object(
        'type', COALESCE(p_authorized_by->>'type', CASE WHEN (p_authorized_by->>'userId') LIKE 'system:%' THEN 'system' ELSE 'admin' END),
        'userId', p_authorized_by->>'userId',
        'name', COALESCE(p_authorized_by->>'name', 'System'),
        'role', COALESCE(p_authorized_by->>'role', 'system')
    );
    IF p_authorized_by ? 'empId' THEN
        v_actor := v_actor || jsonb_build_object('empId', p_authorized_by->>'empId');
    END IF;

    -- Extract existing refund history
    v_existing_history := COALESCE(v_payment.metadata->'refund_history', '[]'::JSONB);

    -- Check for idempotent replay, deduplicate prior non-processed entries for this refund_id (F-PAY-01),
    -- and accumulate other processed refunds
    FOR v_elem IN SELECT * FROM jsonb_array_elements(v_existing_history)
    LOOP
        IF v_elem->>'refund_id' = v_trimmed_ref AND v_elem->>'status' = 'processed' THEN
            v_already_processed := TRUE;
        ELSIF v_elem->>'refund_id' = v_trimmed_ref THEN
            -- Replace earlier 'created'/'failed' entry with the canonical 'processed' entry below
            CONTINUE;
        ELSE
            v_updated_history := v_updated_history || jsonb_build_array(v_elem);
            IF v_elem->>'status' = 'processed' THEN
                IF v_elem ? 'amount_paise' AND (v_elem->>'amount_paise') IS NOT NULL THEN
                    v_other_refunded_paise := v_other_refunded_paise + (v_elem->>'amount_paise')::BIGINT;
                ELSE
                    v_other_refunded_paise := v_other_refunded_paise + ROUND(COALESCE((v_elem->>'amount')::NUMERIC, 0) * 100)::BIGINT;
                END IF;
            END IF;
        END IF;
    END LOOP;

    IF v_already_processed THEN
        RETURN jsonb_build_object(
            'success', true,
            'is_partial', (COALESCE((v_payment.metadata->>'refunded_amount')::NUMERIC, 0) < v_payment.amount),
            'cumulative_refunded', COALESCE((v_payment.metadata->>'refunded_amount')::NUMERIC, v_payment.amount),
            'already_processed', true,
            'prior_status', v_payment.status,
            'student_uid', v_payment.student_uid
        );
    END IF;

    -- Calculate new cumulative refund in paise
    v_new_cumulative_paise := v_other_refunded_paise + p_amount_paise;

    -- Invariant: cumulative refunded amount cannot exceed original captured amount
    IF v_new_cumulative_paise > v_original_paise THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', format('Cumulative refunded amount (%s) cannot exceed original payment amount (%s).', (v_new_cumulative_paise::NUMERIC / 100), (v_original_paise::NUMERIC / 100))
        );
    END IF;

    v_is_fully_refunded := (v_new_cumulative_paise >= v_original_paise);

    -- Append current refund record
    v_updated_history := v_updated_history || jsonb_build_array(jsonb_build_object(
        'refund_id', v_trimmed_ref,
        'amount', (p_amount_paise::NUMERIC / 100),
        'amount_paise', p_amount_paise,
        'status', 'processed',
        'authorized_by', v_actor,
        'reason', COALESCE(p_reason, 'Approved refund'),
        'processed_at', v_now_iso
    ));

    -- Construct metadata
    v_updated_metadata := COALESCE(v_payment.metadata, '{}'::JSONB) || jsonb_build_object(
        'prior_status', v_payment.status,
        'razorpay_refund_id', v_trimmed_ref,
        'external_refund_ref', v_trimmed_ref,
        'refund_id', v_trimmed_ref,
        'refund_authorized_by', v_actor,
        'refund_processed_at', v_now_iso,
        'refunded_amount', (v_new_cumulative_paise::NUMERIC / 100),
        'refunded_amount_paise', v_new_cumulative_paise,
        'remaining_amount', ((v_original_paise - v_new_cumulative_paise)::NUMERIC / 100),
        'remaining_amount_paise', (v_original_paise - v_new_cumulative_paise),
        'refund_status', CASE WHEN v_is_fully_refunded THEN 'fully_refunded' ELSE 'partial' END,
        'is_partially_refunded', NOT v_is_fully_refunded,
        'refund_history', v_updated_history,
        'refund_reason', COALESCE(p_reason, 'Approved refund')
    );

    IF v_is_fully_refunded THEN
        v_updated_metadata := v_updated_metadata || jsonb_build_object(
            'requires_refund_review', false,
            'requires_manual_review', false
        );

        UPDATE public.payments
        SET status = 'Refunded',
            approved_by = v_actor,
            approved_at = v_now,
            metadata = v_updated_metadata
        WHERE payment_id = p_payment_id;

        -- SEAM FIX 4: If payment was Completed, check if student has any other valid Completed payment covering active transit
        IF v_payment.status = 'Completed' AND v_payment.student_uid IS NOT NULL THEN
            SELECT COUNT(*) INTO v_other_completed
            FROM public.payments
            WHERE student_uid = v_payment.student_uid
              AND payment_id <> p_payment_id
              AND status = 'Completed'
              AND (
                  valid_until > v_now
                  OR (session_start_year = v_payment.session_start_year AND session_end_year = v_payment.session_end_year)
              );

            IF v_other_completed = 0 THEN
                SELECT uid, bus_id, shift, status, seat_released_at
                INTO v_student_rec
                FROM public.student_profiles
                WHERE uid = v_payment.student_uid
                FOR UPDATE;

                IF FOUND THEN
                    UPDATE public.student_profiles
                    SET status = 'soft_blocked',
                        soft_block = COALESCE(soft_block, v_now),
                        seat_released_at = COALESCE(seat_released_at, v_now),
                        updated_at = v_now
                    WHERE uid = v_payment.student_uid;

                    IF v_student_rec.seat_released_at IS NULL AND v_student_rec.bus_id IS NOT NULL THEN
                        PERFORM public.bus_decrement_capacity(v_student_rec.bus_id, COALESCE(v_student_rec.shift, 'Morning'));
                    END IF;
                END IF;
            ELSE
                -- Student still holds another valid Completed pass (e.g. current session). Restore profile validity to that payment.
                SELECT valid_until, session_end_year INTO v_student_rec
                FROM public.payments
                WHERE student_uid = v_payment.student_uid
                  AND payment_id <> p_payment_id
                  AND status = 'Completed'
                  AND valid_until > v_now
                ORDER BY valid_until DESC
                LIMIT 1;

                IF FOUND THEN
                    UPDATE public.student_profiles
                    SET valid_until = COALESCE(v_student_rec.valid_until, valid_until),
                        session_end_year = COALESCE(v_student_rec.session_end_year, session_end_year),
                        status = 'active',
                        updated_at = v_now
                    WHERE uid = v_payment.student_uid;
                END IF;
            END IF;
        END IF;

    ELSE
        -- Partial refund: retain existing status
        UPDATE public.payments
        SET metadata = v_updated_metadata
        WHERE payment_id = p_payment_id;
    END IF;

    RETURN jsonb_build_object(
        'success',                   true,
        'is_partial',                NOT v_is_fully_refunded,
        'cumulative_refunded',       (v_new_cumulative_paise::NUMERIC / 100),
        'cumulative_refunded_paise', v_new_cumulative_paise,
        'prior_status',              v_payment.status,
        'student_uid',               v_payment.student_uid,
        'student_soft_blocked',      (v_is_fully_refunded AND v_payment.status = 'Completed' AND v_other_completed = 0),
        'session_start_year',        v_payment.session_start_year,
        'session_end_year',          v_payment.session_end_year
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.process_payment_refund_atomic(TEXT, TEXT, BIGINT, JSONB, TEXT) FROM public;
REVOKE EXECUTE ON FUNCTION public.process_payment_refund_atomic(TEXT, TEXT, BIGINT, JSONB, TEXT) FROM anon;
REVOKE EXECUTE ON FUNCTION public.process_payment_refund_atomic(TEXT, TEXT, BIGINT, JSONB, TEXT) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.process_payment_refund_atomic(TEXT, TEXT, BIGINT, JSONB, TEXT) TO service_role;

-- FIX 18: Reload schema cache on migration/sync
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
