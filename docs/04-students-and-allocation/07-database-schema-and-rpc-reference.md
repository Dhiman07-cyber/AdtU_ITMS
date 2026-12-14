# Academic Lifecycle & Allocation: Database Schema, Tables, Indexes & PL/pgSQL RPC Reference

**Module:** Relational Architecture, Foreign Keys, Immutability Constraints, Check Triggers & Stored Procedures  
**File Authority:** `supabase/COMPLETE_SCHEMA.sql`, `supabase/migrations/`  
**Database Scope:** `applications`, `student_profiles`, `reassignment_logs`, `system_settings`, `buses`, `routes`  

---

# PART 1: Database Schema, Tables, Constraints, Indexes & PL/pgSQL RPCs for Academic Lifecycle, Applications, Profiles, Capacity & Reassignment

### 1.1 Sub-Domain Architecture & Exact Execution Pipeline

The Academic and Allocation Lifecycle in ADTU ITMS is anchored directly in PostgreSQL via Supabase. State transitions, seat counter updates, identity promotions, and rollback operations are enforced through row-level locking (`FOR UPDATE`), database check constraints, partial unique indexes, and atomic PL/pgSQL stored procedures (RPCs).

#### Global Lock Acquisition Hierarchy (Deadlock Prevention Invariant)
To eliminate PostgreSQL 40P01 deadlocks during concurrent multi-row mutations, all transactions and RPCs adhere strictly to the following acquisition order:
1. **Application Row Lock (`applications` WHERE application_id = ... FOR UPDATE)**
2. **Student Profile Row Lock (`student_profiles` WHERE uid = ... FOR UPDATE)**
3. **Bus Row Lock(s) (`buses` WHERE id IN (...) ORDER BY id ASC FOR UPDATE)**
4. **Child domain records (`users`, `notifications`, `waiting_flags`, `fcm_tokens`)**

#### End-to-End Database Lifecycle Pipeline (ASCII Trace)

```
[ Prospective Commuter / Fresh Applicant ]
       │
       ▼
 1. unauth_users (Pending student row before profile creation)
       │
       ▼
 2. applications (State machine: draft -> awaiting_verification -> verified -> submitted)
       │
       ├─── Future Academic Session? ───► state: verified_upcoming (No seat counter allocated yet)
       │
       ├─── Bus Capacity Full? ────────► state: pending_seat_allocation (Admin override/reroute needed)
       │
       ▼
 3. Approval Pipeline (Admin/Moderator Approval):
       │
       ├── a. RPC approve_application: Stamped processing_lock = approver_uid, lease = 5 mins
       │
       ├── b. Fresh Application:
       │      RPC identity_activate_student_with_capacity(p_bus_id, p_shift, p_uid, p_email, ...)
       │      ├─ FOR UPDATE lock on student_profiles
       │      ├─ FOR UPDATE lock on buses
       │      ├─ Guard: morning_load/evening_load < capacity
       │      ├─ Bus loads incremented (+1 shift load, +1 current_members)
       │      ├─ users table upserted (role: 'student')
       │      └─ student_profiles table upserted (status: 'active', seat_released_at: NULL)
       │
       ├── c. Renewal Application (Post-Soft-Block with Seat Released):
       │      RPC approve_renewal_with_seat(p_application_id, p_student_uid, p_bus_id, p_shift, ...)
       │      ├─ FOR UPDATE lock on student_profiles
       │      ├─ FOR UPDATE lock on buses
       │      ├─ Guard: shift capacity available
       │      ├─ Bus loads incremented (+1 shift load, +1 current_members)
       │      ├─ student_profiles updated (status: 'active', seat_released_at: NULL, valid_until extended)
       │      └─ applications updated (state: 'approved')
       │
       └── d. Finalize RPC finalize_application_approval:
              ├─ Fresh: DELETE FROM applications WHERE application_id = ...
              └─ Renewal: UPDATE applications SET state = 'approved'
       │
       ▼
 4. Active Transit Life (Commuter Active):
       │
       ├── Expiry Warning Cron (/api/cron/expiry-check):
       │   └─ RPC increment_expiry_reminder_count (Atomic CAS per UTC date to prevent spam)
       │
       ├── End-of-Session Soft-Block Cron (/api/cron/cleanup-expired-students):
       │   └─ RPC soft_block_student_with_seat_release:
       │      ├─ FOR UPDATE lock on student_profiles
       │      ├─ RPC bus_decrement_capacity (Decrements morning_load/evening_load/current_members)
       │      └─ student_profiles update: status = 'soft_blocked', seat_released_at = NOW()
       │
       ├── Hard Deletion Cron (/api/cron/cleanup-expired-students):
       │   └─ RPC delete_student_cascade_v1:
       │      ├─ FOR UPDATE lock on student_profiles (Checks renewal concurrency guard)
       │      ├─ Decrements bus capacity if seat_released_at IS NULL
       │      ├─ Purges: notifications, waiting_flags, fcm_tokens, applications, student_profiles, users
       │      └─ PRESERVES: payments ledger and audit_events (Financial & Legal Invariant)
       │
       └── Dynamic Fleet Smart Allocation / Reassignment:
           └─ RPC reassign_students_atomically:
              ├─ Pre-locks all affected buses in strict lexical order (ORDER BY id ASC FOR UPDATE)
              ├─ FOR UPDATE lock on student_profiles
              ├─ Decrements source bus loads using student's OLD shift
              ├─ Increments target bus loads using student's NEW shift
              ├─ Updates student_profiles (bus_id, route_id, shift, stop_name)
              └─ Deterministic recalculation of bus loads for all affected buses
```

---

### 1.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Components | Callers (Who calls it) | Callees (What it calls) | Database Tables / Caches Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `supabase/COMPLETE_SCHEMA.sql` | Full Canonical DDL, Core Tables, Indexes, Triggers, RLS, RPCs | Supabase migrations engine, CI/CD, local test db | PostgreSQL Core engine, `pgcrypto` | Creates/mutates all 19 active public tables |
| `supabase/migrations/20261016_fix_academic_lifecycle_inconsistencies.sql` | Index `idx_applications_active_student_session`, RPC `soft_block_student_with_seat_release` | DB migration runner | `bus_decrement_capacity`, `bus_increment_capacity` | `public.applications`, `public.student_profiles`, `public.buses` |
| `supabase/migrations/20261016_fix_transition_application_state_guard.sql` | RPC `transition_application_state` | DB migration runner | Internal PL/pgSQL | `public.applications` |
| `supabase/migrations/20261018_consolidated_production_hardening.sql` | System settings, dwell logs, `cleanup_stale_locks`, `bus_increment_capacity`, `bus_decrement_capacity`, `approve_renewal_with_seat`, `reassign_students_atomically` | DB migration runner | Internal PL/pgSQL | `public.system_settings`, `public.stop_dwell_logs`, `public.buses`, `public.student_profiles`, `public.routes` |
| `supabase/migrations/20261018_fix_shift_parity_and_reassignment_deadlocks.sql` | Shift Parity RPCs (`both` shift support), Lexical Bus Locking in `reassign_students_atomically` | DB migration runner | `bus_increment_capacity`, `bus_decrement_capacity` | `public.buses`, `public.student_profiles` |
| `supabase/migrations/20261019_payment_ledger_and_renewal_hardening.sql` | Reconciled `approve_renewal_with_seat`, `idx_payments_unique_offline_tx_id`, `process_payment_refund_atomic` | DB migration runner | `bus_decrement_capacity` | `public.student_profiles`, `public.buses`, `public.applications`, `public.payments` |

---

### 1.3 Method-by-Method Low-Level Walkthrough

#### 1. RPC `approve_application(p_application_id TEXT, p_approver_uid TEXT, p_lease_minutes INTEGER DEFAULT 5)`
- **File:** `supabase/COMPLETE_SCHEMA.sql` (Lines 1289–1301)
- **Signature:** `(p_application_id TEXT, p_approver_uid TEXT, p_lease_minutes INTEGER DEFAULT 5) RETURNS JSONB`
- **Internal Helper:** Calls `validate_application_for_approval` (Lines 1253–1268).
- **Control Flow & Branching:**
  1. Executes `UPDATE applications` setting `processing_lock = p_approver_uid`, `processing_started_at = NOW()`, `processing_lease_expires_at = NOW() + (p_lease_minutes || ' minutes')::INTERVAL` WHERE `application_id = p_application_id` AND `state = 'submitted'` AND (`processing_lock IS NULL` OR `processing_lease_expires_at < NOW()`).
  2. If no row returned (either application not in `state = 'submitted'` or currently leased by another active approver), returns `{ "success": false, "error": "Application not found or already being processed", "status": 409 }`.
  3. If row updated, returns `{ "success": true, "application": <application JSONB> }`.
- **Security:** `SECURITY DEFINER SET search_path = public`. Execution granted to `service_role`.

#### 2. RPC `finalize_application_approval(p_application_id TEXT, p_approver_uid TEXT, p_student_data JSONB DEFAULT NULL)`
- **File:** `supabase/COMPLETE_SCHEMA.sql` (Lines 1315–1385)
- **Signature:** `(p_application_id TEXT, p_approver_uid TEXT, p_student_data JSONB DEFAULT NULL) RETURNS JSONB`
- **Control Flow & Branching:**
  1. Queries `applications` checking `application_id = p_application_id`, `processing_lock = p_approver_uid`, and `processing_lease_expires_at > NOW()`.
  2. If not found: checks if application exists. If it exists in state `'approved'` for renewals, returns idempotent `{ "success": true, "finalized": false, "already_finalized": true }`. Otherwise returns 409 error `"Invalid or expired processing lease"`. If record was already deleted (fresh app approval finalized earlier), returns idempotent `{ "success": true, "finalized": false, "already_finalized": true }`.
  3. If `application_type IN ('renewal', 'renewal_after_soft_block')`:
     - If `p_student_data` provided, executes `UPDATE student_profiles` setting `valid_until`, `status`, `session_end_year`, `session_duration`, `soft_block`, `hard_block`, and `last_processed_application_id = p_application_id` WHERE `uid = v_app.applicant_uid`. Asserts row count == 1, raising an exception if not matched.
     - Updates `applications` setting `state = 'approved'`, `approved_at = NOW()`, `approved_by = p_approver_uid`, clearing lock fields.
     - Returns `{ "success": true, "finalized": true, "action": "state_updated_to_approved" }`.
  4. If `application_type` is fresh (`'fresh'`, `'new'`, `'future'`):
     - Executes `DELETE FROM applications WHERE application_id = p_application_id AND processing_lock = p_approver_uid`.
     - Asserts row count == 1. Returns `{ "success": true, "finalized": true, "action": "deleted" }`.

#### 3. RPC `reject_application(p_application_id TEXT, p_rejector_uid TEXT)`
- **File:** `supabase/COMPLETE_SCHEMA.sql` (Lines 1303–1313)
- **Signature:** `(p_application_id TEXT, p_rejector_uid TEXT) RETURNS JSONB`
- **Internal Helper:** Calls `validate_application_for_rejection` (Lines 1270–1286).
- **Control Flow:**
  - Locks application where `state IN ('submitted', 'verified_upcoming', 'pending_seat_allocation')` and lease is free/expired.
  - Returns `{ "success": true, "application": ... }` or 409 error.

#### 4. RPC `finalize_application_rejection(p_application_id TEXT, p_rejector_uid TEXT)`
- **File:** `supabase/COMPLETE_SCHEMA.sql` (Lines 1387–1402)
- **Signature:** `(p_application_id TEXT, p_rejector_uid TEXT) RETURNS JSONB`
- **Control Flow:**
  - Executes `DELETE FROM applications WHERE application_id = p_application_id AND processing_lock = p_rejector_uid AND processing_lease_expires_at > NOW()`.
  - If 1 row deleted, returns `{ "success": true, "finalized": true }`.
  - Idempotency guard: if row does not exist, returns `{ "success": true, "already_finalized": true }`.

#### 5. RPC `transition_application_state(p_application_id TEXT, p_new_state TEXT, p_actor_uid TEXT, p_actor_role TEXT DEFAULT NULL, p_reason TEXT DEFAULT NULL)`
- **File:** `supabase/migrations/20261016_fix_transition_application_state_guard.sql` / `supabase/COMPLETE_SCHEMA.sql` (Lines 1405–1461)
- **Signature:** `(p_application_id TEXT, p_new_state TEXT, p_actor_uid TEXT, p_actor_role TEXT DEFAULT NULL, p_reason TEXT DEFAULT NULL) RETURNS JSONB`
- **Control Flow:**
  1. Locks row: `SELECT state, applicant_uid, form_data INTO v_app FROM applications WHERE application_id = p_application_id FOR UPDATE`. Returns 404 if not found.
  2. Enforces State Transition Matrix (`v_valid_from`):
     - `awaiting_verification` from `['draft']`
     - `verified` from `['awaiting_verification']`
     - `submitted` from `['verified']`
     - `approved` from `['submitted', 'pending_seat_allocation']`
     - `rejected` from `['awaiting_verification', 'verified', 'submitted', 'pending_seat_allocation']`
     - `verified_upcoming` from `['verified']`
     - `pending_seat_allocation` from `['submitted', 'verified_upcoming']`
     - `expired` from `['verified_upcoming', 'pending_seat_allocation', 'submitted']`
  3. If current state is NOT in `v_valid_from`, returns `{ "success": false, "error": "Invalid transition: <from> to <to>", "status": 400 }`.
  4. IDOR Guard: If `p_new_state = 'submitted'` and `applicant_uid <> p_actor_uid`, returns 403 Forbidden.
  5. Updates `applications` state, appends to `state_history`, and timestamps relevant action column (`submitted_at`, `verified_at`, `approved_at`, `expired_at`).

#### 6. RPC `identity_activate_student(p_uid TEXT, p_email TEXT, p_full_name TEXT, p_student_data JSONB DEFAULT '{}'::jsonb)`
- **File:** `supabase/COMPLETE_SCHEMA.sql` (Lines 992–1111)
- **Signature:** `(p_uid TEXT, p_email TEXT, p_full_name TEXT, p_student_data JSONB DEFAULT '{}'::jsonb) RETURNS JSONB`
- **Control Flow:**
  1. Validates `p_uid` is non-empty.
  2. Normalizes input fields from `p_student_data` (`phone`, `parentName`, `parentPhone`, `faculty`, `department`, `enrollmentId`, `busId`, `routeId`, `stop_name`, `shift`, `sessionStartYear`, `sessionEndYear`, `validUntil`, `softBlock`, `hardBlock`).
  3. Upserts into `public.users` (`uid`, `email`, `name`, `role = 'student'`).
  4. Upserts into `public.student_profiles` (`uid`, `email`, `full_name`, ..., `status = 'active'`).
  5. On conflict on `uid`: updates all profile fields and sets `status = 'active'`, `updated_at = NOW()`.
  6. Returns `{ "success": true, "already_activated": <bool>, "uid": p_uid }`.

#### 7. RPC `identity_activate_student_with_capacity(...)`
- **File:** `supabase/COMPLETE_SCHEMA.sql` (Lines 1135–1243)
- **Signature:** `(p_bus_id TEXT, p_shift TEXT, p_uid TEXT, p_email TEXT, p_full_name TEXT, p_student_data JSONB DEFAULT '{}'::jsonb, p_enforce_capacity BOOLEAN DEFAULT true) RETURNS JSONB`
- **Control Flow:**
  1. Validates shift is `'morning'` or `'evening'`.
  2. **STUDENT -> BUS Lock Hierarchy:** Locks `student_profiles` WHERE `uid = p_uid FOR UPDATE`.
  3. Locks target bus: `SELECT id, capacity, morning_load, evening_load INTO v_bus FROM buses WHERE id = p_bus_id OR bus_number = p_bus_id FOR UPDATE LIMIT 1`. Returns 404 if bus not found.
  4. **Idempotent Retry Guard:** If student profile is already `status = 'active'`, `seat_released_at IS NULL`, assigned to this bus and shift, skips bus counter increment (prevents double-counting on retry).
  5. Otherwise: checks if `p_enforce_capacity` is true and shift load >= capacity. If full, returns error. Increments `morning_load` or `evening_load` and `current_members`, updating `buses`.
  6. Calls `identity_activate_student`. If activation fails, raises exception which rolls back the bus increment atomically.
  7. Explicitly updates `student_profiles SET seat_released_at = NULL, updated_at = NOW() WHERE uid = p_uid`.
  8. Returns `{ "success": true, "uid": p_uid, "busId": v_bus.id, "morningLoad": ..., "eveningLoad": ... }`.

#### 8. RPC `approve_renewal_with_seat(...)`
- **File:** `supabase/migrations/20261019_payment_ledger_and_renewal_hardening.sql` (Lines 23–183) & `20261018_fix_shift_parity_and_reassignment_deadlocks.sql`
- **Canonical Signature (Post-20261019 Migration):**
  `(p_application_id TEXT, p_student_uid TEXT, p_bus_id TEXT, p_shift TEXT, p_valid_until TIMESTAMPTZ, p_session_end_year INTEGER, p_session_duration TEXT, p_approver_uid TEXT DEFAULT NULL, p_approved_by TEXT DEFAULT NULL, p_soft_block TIMESTAMPTZ DEFAULT NULL, p_hard_block TIMESTAMPTZ DEFAULT NULL) RETURNS JSONB`
- **Control Flow:**
  1. Validates shift in `('morning', 'evening', 'both')`.
  2. Locks student row: `SELECT ... FROM student_profiles WHERE uid = p_student_uid FOR UPDATE`. Returns 404 if not found.
  3. Locks bus row: `SELECT ... FROM buses WHERE id = p_bus_id OR bus_number = p_bus_id FOR UPDATE LIMIT 1`. Returns 404 if not found.
  4. Capacity Check: Evaluates `morning_load >= capacity` (for morning/both) and `evening_load >= capacity` (for evening/both). If full, returns `{ "success": false, "error": "CAPACITY_FULL", "busId": p_bus_id, "shift": p_shift }`.
  5. Increments bus counters: `morning_load` (+1 if morning/both), `evening_load` (+1 if evening/both), `current_members = morning_load + evening_load`.
  6. Updates `student_profiles`: `status = 'active'`, `seat_released_at = NULL`, `valid_until = p_valid_until`, `soft_block = p_soft_block`, `hard_block = p_hard_block`, `last_processed_application_id = p_application_id`. If row count <> 1, rolls back bus counters and returns error.
  7. Updates `applications`: `state = 'approved'`, `approved_by = v_effective_actor`, clearing lock fields. If update fails, compensates student profile back to original locked snapshot and compensates bus counters back.
  8. Returns `{ "success": true, "studentUid": p_student_uid, "busId": v_bus.id, "newMorningLoad": ..., "newEveningLoad": ... }`.

#### 9. RPC `soft_block_student_with_seat_release(...)`
- **File:** `supabase/migrations/20261016_fix_academic_lifecycle_inconsistencies.sql` (Lines 16–100)
- **Signature:** `(p_student_uid TEXT, p_bus_id TEXT, p_shift TEXT, p_release_seat BOOLEAN, p_soft_blocked_at TIMESTAMPTZ, p_seat_released_at TIMESTAMPTZ) RETURNS JSONB`
- **Control Flow:**
  1. Locks student: `SELECT uid, status, bus_id, shift FROM student_profiles WHERE uid = p_student_uid FOR UPDATE`.
  2. If student not found, returns 404. If `status <> 'active'`, returns 409 (`"Student not active, already blocked or deleted"`).
  3. Normalizes shift. If `p_release_seat` and `p_bus_id` non-null, calls `bus_decrement_capacity(p_bus_id, v_normalized_shift)`. If bus not found (decommissioned/renamed), converts to non-fatal warning so student soft-block is not obstructed.
  4. Updates `student_profiles`: `status = 'soft_blocked'`, `seat_released_at = CASE WHEN p_release_seat THEN p_seat_released_at ELSE seat_released_at END`, `updated_at = NOW()`.
  5. Exception / Failure Compensation: If update fails or exception thrown, calls `bus_increment_capacity` to restore capacity before re-raising.
  6. Returns `{ "success": true, "student_uid": p_student_uid, "status": "soft_blocked", "seat_released": p_release_seat }`.

#### 10. RPC `delete_student_cascade_v1(p_student_uid TEXT)`
- **File:** `supabase/COMPLETE_SCHEMA.sql` (Lines 2395–2490)
- **Signature:** `(p_student_uid TEXT) RETURNS JSONB`
- **Control Flow:**
  1. Validates `p_student_uid`.
  2. Locks student profile: `SELECT bus_id, shift, seat_released_at, status, valid_until FROM student_profiles WHERE uid = p_student_uid FOR UPDATE`.
  3. If not found, returns `{ "success": true, "already_deleted": true }`.
  4. **Active Renewal / Concurrency Race Guard:**
     - If `status = 'active'` and `valid_until > NOW()`, aborts deletion returning `{ "success": false, "error": "ACTIVE_STUDENT_ABORT_DELETE" }`.
     - If active renewal application exists in `applications` (`state IN ('approved', 'submitted', 'verified')`), aborts deletion returning `{ "success": false, "error": "ACTIVE_RENEWAL_APP_ABORT_DELETE" }`.
  5. **Capacity Decrement Guard:** If `v_student_bus_id IS NOT NULL AND v_student_seat_released IS NULL`, decrements bus counters (`morning_load`, `evening_load`, `current_members`).
  6. **Cascade Deletions in Dependency Order:**
     - `DELETE FROM notifications WHERE sender_user_id = p_student_uid OR recipient_ids @> ARRAY[p_student_uid]`
     - `DELETE FROM waiting_flags WHERE student_uid = p_student_uid`
     - `DELETE FROM fcm_tokens WHERE user_id = p_student_uid`
     - `DELETE FROM applications WHERE applicant_uid = p_student_uid`
     - `DELETE FROM student_profiles WHERE uid = p_student_uid`
     - `DELETE FROM users WHERE uid = p_student_uid`
  7. **Financial & Audit Invariant:** `payments` and `audit_events` tables are NEVER touched by cascade deletion.
  8. Returns deletion metrics object.

#### 11. RPC `bus_increment_capacity(p_bus_id TEXT, p_shift TEXT DEFAULT 'Morning', p_enforce_capacity BOOLEAN DEFAULT true)`
- **File:** `supabase/migrations/20261018_fix_shift_parity_and_reassignment_deadlocks.sql` (Lines 13–54)
- **Signature:** `(p_bus_id TEXT, p_shift TEXT DEFAULT 'Morning', p_enforce_capacity BOOLEAN DEFAULT true) RETURNS JSONB`
- **Control Flow:**
  - Validates shift in `('morning', 'evening', 'both')`.
  - Locks bus: `SELECT id, capacity, morning_load, evening_load FROM buses WHERE id = p_bus_id OR bus_number = p_bus_id FOR UPDATE LIMIT 1`.
  - If `p_enforce_capacity` is true, verifies load < capacity for target shift(s).
  - Updates: `morning_load += (1 if morning/both)`, `evening_load += (1 if evening/both)`, `current_members = morning_load + evening_load`.
  - Returns JSONB result with old and new loads.

#### 12. RPC `bus_decrement_capacity(p_bus_id TEXT, p_shift TEXT DEFAULT 'Morning')`
- **File:** `supabase/migrations/20261018_fix_shift_parity_and_reassignment_deadlocks.sql` (Lines 57–81)
- **Signature:** `(p_bus_id TEXT, p_shift TEXT DEFAULT 'Morning') RETURNS JSONB`
- **Control Flow:**
  - Validates shift in `('morning', 'evening', 'both')`.
  - Locks bus: `SELECT ... FOR UPDATE LIMIT 1`.
  - Updates: `morning_load = GREATEST(0, morning_load - (1 if morning/both))`, `evening_load = GREATEST(0, evening_load - (1 if evening/both))`, `current_members = morning_load + evening_load`.
  - Returns JSONB result.

#### 13. RPC `reassign_students_atomically(p_plans JSONB)`
- **File:** `supabase/migrations/20261018_fix_shift_parity_and_reassignment_deadlocks.sql` (Lines 205–325)
- **Signature:** `(p_plans JSONB) RETURNS JSONB`
- **Control Flow:**
  1. **Lexical Global Lock Pre-Acquisition:** Collects all unique bus IDs from all plans and pre-locks them via:
     `SELECT ARRAY_AGG(id ORDER BY id ASC) FROM buses WHERE id IN (...) FOR UPDATE`.
     This single query guarantees a global deterministic lock hierarchy, mathematically eliminating 40P01 deadlocks.
  2. Iterates over plans:
     - Locks `student_profiles` FOR UPDATE.
     - Resolves old shift and new shift.
     - Decrements from-bus capacity using student's OLD shift.
     - Increments to-bus capacity using student's NEW shift (enforces capacity).
     - Updates `student_profiles`: `bus_id = to_bus_id`, `route_id = target_route_id`, `shift = INITCAP(new_shift)`, `stop_name = stop_name` (explicitly preserving `seat_released_at` without resetting it to `NULL`).
  3. Re-aggregates bus load counts across all affected buses from active student profiles (`seat_released_at IS NULL AND status IN ('active', 'soft_blocked', 'pending_deletion')`).
  4. Returns `{ "success": true, "processed": v_processed }`.

#### 14. RPC `execute_reassignment_rollback(p_operation_id TEXT, p_actor_id TEXT, p_actor_label TEXT, p_changes JSONB)`
- **File:** `supabase/COMPLETE_SCHEMA.sql` (Lines 2856–2993)
- **Signature:** `(p_operation_id TEXT, p_actor_id TEXT, p_actor_label TEXT, p_changes JSONB) RETURNS JSONB`
- **Control Flow:**
  1. Checks and locks `reassignment_logs` WHERE `operation_id = p_operation_id FOR UPDATE`. Returns error if status <> `'committed'` or already `'rolled_back'`.
  2. Precondition validation: iterates through changes; for each student, verifies row still exists and `bus_id` matches the post-operation state (`v_after->>'busId'`). If student moved again since the operation, aborts with `"Precondition failed: Student ... busId has changed since the reassignment"`.
  3. Reverts student records: restores `bus_id`, `route_id`, `shift`, `stop_name` to `v_before` values.
  4. Recalculates bus loads for all affected buses in deterministic order.
  5. Updates `reassignment_logs SET status = 'rolled_back'`, stamping `rolledBackAt`.

#### 15. RPC `increment_expiry_reminder_count(p_uid TEXT)`
- **File:** `supabase/COMPLETE_SCHEMA.sql` (Lines 2125–2161)
- **Signature:** `(p_uid TEXT) RETURNS BOOLEAN`
- **Control Flow:**
  1. Locks row: `SELECT last_expiry_reminder_sent_at FROM student_profiles WHERE uid = p_uid FOR UPDATE`.
  2. Returns `FALSE` if not found.
  3. Idempotent check: if `last_expiry_reminder_sent_at::DATE = CURRENT_DATE` (UTC), returns `FALSE` so caller skips sending notification.
  4. Updates `student_profiles SET expiry_reminder_count = COALESCE(expiry_reminder_count, 0) + 1, last_expiry_reminder_sent_at = NOW(), updated_at = NOW() WHERE uid = p_uid`.
  5. Returns `TRUE`.

---

### 1.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Execution Path | PostgreSQL Queries & RPC Calls | Redis Ops | External Calls | Total Ops |
| :--- | :--- | :--- | :--- | :--- |
| **(a) Cold Execution: Fresh Student Approval via RPCs** | **4 DB Operations:**<br>1. RPC `approve_application` (Locks app)<br>2. RPC `identity_activate_student_with_capacity` (Locks student + bus, verifies capacity, increments bus loads, upserts users + student_profiles)<br>3. RPC `finalize_application_approval` (Deletes application row)<br>4. Insert `audit_events` | **1 Invalidation:**<br>`student:assign:<uid>` (Del key + pub/sub) | **2 Calls:**<br>1. Cloudinary `deleteAsset` (Proof)<br>2. Resend / SMTP Email API | **7 Operations** |
| **(b) Warm Execution: Renewal Approval with Seat Reclamation** | **4 DB Operations:**<br>1. RPC `approve_application` (Locks app)<br>2. RPC `approve_renewal_with_seat` (Locks student + bus, checks capacity, increments bus loads, updates profile, finalizes app)<br>3. Insert `audit_events`<br>4. Insert `payments` (if offline payment created) | **1 Invalidation:**<br>`student:assign:<uid>` | **2 Calls:**<br>1. Cloudinary `deleteAsset`<br>2. Email Notification | **7 Operations** |
| **(c) Concurrency / Capacity Full Collision** | **2 DB Operations:**<br>1. RPC `approve_application` (Acquires lock)<br>2. RPC `approve_renewal_with_seat` or `identity_activate_student_with_capacity` (Detects `load >= capacity`, aborts, returns `CAPACITY_FULL`)<br>3. RPC `release_application_lock` | **0** | **0 External Calls** (Aborts before side effects) | **3 Operations** |
| **(d) Partial Failure / Rollback (e.g. Identity Fails after Bus Increment)** | **1 DB Operation (Atomic):**<br>PL/pgSQL implicitly aborts transaction on exception in `identity_activate_student_with_capacity`. Bus increment is rolled back by PostgreSQL WAL engine. | **0** | **0 External Calls** | **1 Operation** |
| **(e) Daily Expiry Check Cron (Per Expiring Student)** | **2 DB Operations:**<br>1. RPC `increment_expiry_reminder_count` (Row lock + CAS update)<br>2. Insert `public.notifications` | **0** | **1 Call:**<br>Firebase Cloud Messaging (FCM) | **3 Operations** |
| **(f) Daily Soft-Block Cron (Per Expired Student)** | **2 DB Operations:**<br>1. RPC `soft_block_student_with_seat_release` (Locks student, decrements bus loads, marks status `'soft_blocked'`)<br>2. Insert `public.audit_events` | **1 Invalidation:**<br>`student:assign:<uid>` | **0 External Calls** | **3 Operations** |
| **(g) Daily Hard-Delete Cron (Per Expired Student)** | **2 DB Operations:**<br>1. RPC `delete_student_cascade_v1` (Locks student, checks renewal guard, decrements bus if unreleased, cascades 6 tables)<br>2. Insert `public.audit_events` | **1 Invalidation:**<br>`role_cache:<uid>` | **2 Calls:**<br>1. Cloudinary `deleteAsset`<br>2. Firebase Auth `deleteUser` | **5 Operations** |

---

