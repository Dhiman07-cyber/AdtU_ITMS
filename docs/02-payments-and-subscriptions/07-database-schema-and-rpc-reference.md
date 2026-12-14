# Payment & Financial Ledger Database Schema, Triggers & PL/pgSQL RPC Reference (Forensic Truth)

**Module:** Immutable Financial Ledger, `payments`, `payment_orders`, Check Constraints, Triggers & ACID RPCs  
**File Authority:** `supabase/COMPLETE_SCHEMA.sql`, `supabase/migrations/`  
**Security Gate:** OWASP ASVS V10 (Financial Integrity), Immutable Rows, Row-Level Security  

---

# PART 1: Database Schema, Financial Ledger Tables, Constraints, Immutability Triggers & Atomic PL/pgSQL RPCs

### 1.1 Sub-Domain Architecture & Exact Execution Pipeline

The financial ledger, seat allocation, and student lifecycle subsystem is built upon PostgreSQL 16 (hosted via Supabase) with strict database-level immutability triggers, partial unique indexes, row-level locks, and security-definer stored procedures (RPCs).

#### System Execution Pipeline & State Machine

```
                   [Client / External Gateway / Cron Worker]
                                      │
                                      ▼
               ┌──────────────────────────────────────────────┐
               │         Database Row-Level Security          │
               │  - payments_select_own (student/service)     │
               │  - payments_insert_service (service_role)    │
               │  - payments_no_delete (BLOCKED TO PUBLIC)    │
               └──────────────────────┬───────────────────────┘
                                      │
            ┌─────────────────────────┴────────────────────────┐
            │                                                  │
            ▼                                                  ▼
┌───────────────────────────────┐              ┌───────────────────────────────┐
│     public.applications       │              │        public.payments        │
│  - Partial Unique Index:      │              │  - Immutability Trigger:      │
│    idx_applications_active_   │              │    protect_completed_payments │
│    student_session            │              │  - Partial Unique Indexes:    │
│  - State Machine Transition:  │              │    idx_payments_unique_rzp    │
│    transition_application_    │              │    idx_payments_one_completed │
│    state()                    │              │  - Statuses: Pending,         │
│  - States: draft ->           │              │    Completed, Refunded,       │
│    awaiting_verification ->   │              │    Captured_Pending_Review,   │
│    verified -> submitted ->   │              │    Duplicate_Pending_Refund   │
│    approved / rejected /      │              └───────────────┬───────────────┘
│    pending_seat_allocation    │                              │
└───────────────┬───────────────┘                              │
                │                                              │
                └──────────────────────┬───────────────────────┘
                                       │
                                       ▼
                     ┌───────────────────────────────────┐
                     │     Atomic PL/pgSQL RPC Layer     │
                     ├───────────────────────────────────┤
                     │ - approve_renewal_with_seat()     │
                     │ - bus_increment_capacity()        │
                     │ - bus_decrement_capacity()        │
                     │ - soft_block_student_with_seat... │
                     │ - process_payment_refund_atomic() │
                     │ - increment_expiry_reminder_...   │
                     └─────────────────┬─────────────────┘
                                       │
                     ┌─────────────────┴─────────────────┐
                     │                                   │
                     ▼                                   ▼
      ┌─────────────────────────────┐     ┌─────────────────────────────┐
      │   public.student_profiles   │     │        public.buses         │
      │ - Row locked FOR UPDATE     │     │ - Row locked FOR UPDATE     │
      │ - Status: active,           │     │ - Check: morning_load < cap │
      │   soft_blocked, expired     │     │ - Check: evening_load < cap │
      │ - valid_until, soft_block,  │     │ - Increments / decrements   │
      │   seat_released_at          │     │   shift load atomically     │
      └─────────────────────────────┘     └─────────────────────────────┘
```

#### Chronological Execution Trace & Lock Boundaries

1. **Application Submission / Lock Phase:**
   - A row is inserted or acquired in `public.applications`.
   - `idx_applications_active_student_session` evaluates `(applicant_uid, COALESCE(session_start_year, 0))` for non-terminal states (`WHERE state NOT IN ('rejected', 'cancelled', 'expired')`). Any duplicate submission raises error code `23505` (unique_violation).
   - If an application lock is acquired, `processing_lock` (UUID/worker-id) and `processing_lease_expires_at` (NOW() + lease) are stamped. Abandoned locks are cleaned via `cleanup_abandoned_application_locks()`.

2. **Payment Ingestion & Immutability Enforcement:**
   - Inserter issues `INSERT INTO public.payments`.
   - Before insertion or transition to `'Completed'`, `chk_payments_completed_session` ensures `session_start_year IS NOT NULL AND session_end_year IS NOT NULL AND session_start_year < session_end_year`.
   - `idx_payments_unique_razorpay_payment_id` prevents duplicate capture records for the same provider payment ID.
   - `idx_payments_one_completed_per_session` enforces that a student can have at most ONE `'Completed'` row per session.
   - `protect_completed_payments_trigger` executes `BEFORE UPDATE OR DELETE ON public.payments`:
     - Blocks any `DELETE` on finalized/audit records (`Completed`, `Duplicate_Pending_Refund`, `Captured_Pending_Review`, `Refunded`, `Refund_Denied`, `Rejected`).
     - Blocks mutation of financial identity fields (`amount`, `currency`, `method`, `student_uid`, `student_id`, `payment_id`, `razorpay_payment_id`, `razorpay_order_id`, `session_start_year`, `session_end_year`).
     - Restricts lifecycle transitions: `Completed` may **ONLY** transition to `Refunded` when accompanied by `approved_by`, `approved_at`, external refund reference, and cumulative `refunded_amount >= amount - 0.01`.

3. **Atomic Renewal Approval & Seat Acquisition (`approve_renewal_with_seat`):**
   - Step 1: Takes exclusive row lock on `public.student_profiles` via `SELECT ... FOR UPDATE` by `p_student_uid`.
   - Step 2: Takes exclusive row lock on `public.buses` via `SELECT ... FOR UPDATE` by `p_bus_id`.
   - Step 3: Evaluates normalized shift (`morning`, `evening`, or `both`). If `morning_load >= capacity` (for morning/both) or `evening_load >= capacity` (for evening/both), immediately returns `{'success': false, 'error': 'CAPACITY_FULL'}` without mutating any table.
   - Step 4: Updates `buses` with `morning_load = v_new_morning`, `evening_load = v_new_evening`, `current_members = v_new_morning + v_new_evening`.
   - Step 5: Updates `student_profiles` to `status = 'active'`, `valid_until = p_valid_until`, `session_end_year = p_session_end_year`, `seat_released_at = NULL`.
   - Step 6: Updates `applications` to `state = 'approved'`, `reviewed_by = p_approved_by`, `reviewed_at = NOW()`.
   - Both rows release locks upon transaction commit.

4. **Lifecycle Expiry & Soft-Block (`soft_block_student_with_seat_release`):**
   - Step 1: Takes exclusive lock on `student_profiles` row `FOR UPDATE`. Verifies status is `'active'`.
   - Step 2: If `p_release_seat` is TRUE and `p_bus_id` is present, calls `bus_decrement_capacity(p_bus_id, v_normalized_shift)`.
   - Step 3: Updates `student_profiles` to `status = 'soft_blocked'` and sets `seat_released_at = p_seat_released_at`.
   - Step 4: If student update fails, executes compensating call to `bus_increment_capacity` to prevent seat drift.

---

### 1.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Tables / Triggers | Callers (Who calls it) | Callees (What it calls) | Database Tables / Caches Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `supabase/COMPLETE_SCHEMA.sql` | `public.payments`, `public.processed_payments`, `public.applications`, `public.student_profiles`, `public.buses`, `public.system_settings`, `public.audit_events` | Supabase CLI, DB Migrations, Migration Runners | PostgreSQL Engine | All core ITMS tables, triggers, indexes, RLS policies |
| `supabase/migrations/20261009_payment_immutability_and_preflight.sql` | `protect_completed_payments()`, `get_payment_analytics_aggregates()`, `process_payment_refund_atomic()` | Postgres trigger on `payments`, `PaymentRepository.getAnalytics()`, `/api/payment/refund/route.ts` | `public.payments`, `public.audit_events` | Mutates `public.payments`, acquires row lock `FOR UPDATE` |
| `supabase/migrations/20261016_fix_academic_lifecycle_inconsistencies.sql` | `soft_block_student_with_seat_release()`, `idx_applications_active_student_session` | `/api/cron/cleanup-expired-students/route.ts` | `bus_decrement_capacity()`, `bus_increment_capacity()` | Mutates `student_profiles`, `buses` |
| `supabase/migrations/20261016_fix_transition_application_state_guard.sql` | `transition_application_state()` | Application API routes (`/api/applications/[id]/*`) | Internal state validation matrix | Mutates `public.applications` (state, state_history) |
| `supabase/migrations/20261018_consolidated_production_hardening.sql` | Hardened RPC definitions | Superseded by 20261018 shift parity migration | Core tables | `buses`, `student_profiles`, `applications` |
| `supabase/migrations/20261018_fix_shift_parity_and_reassignment_deadlocks.sql` | `bus_increment_capacity()`, `bus_decrement_capacity()`, `approve_renewal_with_seat()`, `reassign_students_atomically()` | `/api/student/renew-service-v2/route.ts`, `/api/admin/renewal-service/route.ts`, Seat Allocation Services | Row locks `FOR UPDATE` on `buses`, `student_profiles`, `applications` | Mutates `buses`, `student_profiles`, `applications` |

---

### 1.3 Method-by-Method Low-Level Walkthrough

#### 1. `protect_completed_payments()` (Trigger Function on `public.payments`)
- **Signature:** `RETURNS TRIGGER AS $$`
- **Execution Event:** `BEFORE UPDATE OR DELETE ON public.payments FOR EACH ROW`
- **Control Flow & Branching:**
  1. `IF TG_OP = 'DELETE'`:
     - Checks if `OLD.status IN ('Completed', 'Duplicate_Pending_Refund', 'Captured_Pending_Review', 'Refunded', 'Refund_Denied', 'Rejected')`.
     - If true, raises exception: `'Cannot delete finalized or audit payment record %'`.
     - Otherwise permits deletion (only allowed for transient `Pending` or `Failed` payments not yet finalized).
  2. `IF TG_OP = 'UPDATE'`:
     - **Identity & Financial Field Immutability:** For statuses in `('Completed', 'Duplicate_Pending_Refund', 'Refunded', 'Refund_Denied', 'Rejected')`, evaluates if any of the following fields are distinct using `IS DISTINCT FROM`:
       `amount`, `currency`, `method`, `student_uid`, `student_id`, `payment_id`, `razorpay_payment_id`, `razorpay_order_id`, `session_start_year`, `session_end_year`.
       If any field is changed, raises exception: `'Cannot mutate financial or identity fields of finalized/audit payment record % (current status: %)'`.
     - **`Captured_Pending_Review` Protection:** Prevents changes to financial/provider fields. Session years cannot be mutated unless transitioning away from `Captured_Pending_Review`.
     - **Completed Transition Rules:** `Completed` status may **ONLY** transition to `'Refunded'`. Any other target status raises exception. When transitioning to `'Refunded'`:
       - `NEW.approved_by` MUST NOT BE NULL.
       - `NEW.approved_at` MUST NOT BE NULL.
       - `NEW.metadata` MUST contain at least one of `refund_id`, `external_refund_ref`, or `razorpay_refund_id`.
       - `(NEW.metadata->>'refunded_amount')::NUMERIC >= (OLD.amount - 0.01)` (full refund required).
     - **`Duplicate_Pending_Refund` Transition Rules:** May only transition to `'Refunded'` or `'Refund_Denied'`.
     - **Terminal Status Immutability:** `Refunded`, `Refund_Denied`, and `Rejected` are strictly terminal. Any status change raises exception `'Cannot mutate status of terminal payment record %'`.
  3. Returns `NEW`.

#### 2. `approve_renewal_with_seat(...)` (PL/pgSQL RPC)
- **Signature:**
  ```sql
  public.approve_renewal_with_seat(
      p_student_uid       TEXT,
      p_bus_id            TEXT,
      p_shift             TEXT,
      p_valid_until       TIMESTAMPTZ,
      p_session_end_year  INTEGER,
      p_session_duration  INTEGER,
      p_application_id    TEXT,
      p_approved_by       TEXT,
      p_soft_block        BOOLEAN DEFAULT FALSE,
      p_hard_block        BOOLEAN DEFAULT FALSE
  ) RETURNS JSONB
  ```
- **Control Flow & Branching:**
  1. Validates shift: normalizes to lowercase `morning`, `evening`, or `both`. If invalid, returns `{'success': false, 'error': 'Invalid shift: ...'}`.
  2. Takes row lock: `SELECT ... FROM student_profiles WHERE uid = p_student_uid FOR UPDATE`. If missing, returns 404 error object.
  3. Takes row lock: `SELECT ... FROM buses WHERE id = p_bus_id FOR UPDATE`. If missing, returns 404 error object.
  4. Capacity check against `v_bus.capacity`:
     - If shift is `morning` and `morning_load >= capacity` -> returns `{'success': false, 'error': 'CAPACITY_FULL', 'busId': p_bus_id, 'shift': p_shift}`.
     - If shift is `evening` and `evening_load >= capacity` -> returns `{'success': false, 'error': 'CAPACITY_FULL', ...}`.
     - If shift is `both` and either load `>= capacity` -> returns `{'success': false, 'error': 'CAPACITY_FULL', ...}`.
  5. Computes `v_new_morning` and `v_new_evening`. Updates `buses` row with new loads and `current_members = v_new_morning + v_new_evening`.
  6. Updates `student_profiles`: sets `status = 'active'`, `valid_until = p_valid_until`, `session_end_year = p_session_end_year`, `session_duration = p_session_duration`, `soft_block = p_soft_block`, `hard_block = p_hard_block`, `seat_released_at = NULL`, `last_processed_application_id = p_application_id`.
  7. Asserts row count: `GET DIAGNOSTICS v_student_updated = ROW_COUNT`. If not 1, raises exception.
  8. Updates `applications`: sets `state = 'approved'`, `reviewed_by = p_approved_by`, `reviewed_at = NOW()`.
  9. Asserts row count: `GET DIAGNOSTICS v_app_updated = ROW_COUNT`. If not 1, raises exception.
  10. Returns JSON object with `success: true`, loads, and `valid_until`.

#### 3. `bus_increment_capacity(...)` and `bus_decrement_capacity(...)`
- **Signatures:**
  ```sql
  public.bus_increment_capacity(p_bus_id TEXT, p_shift TEXT DEFAULT 'Morning', p_enforce_capacity BOOLEAN DEFAULT true) RETURNS JSONB
  public.bus_decrement_capacity(p_bus_id TEXT, p_shift TEXT DEFAULT 'Morning') RETURNS JSONB
  ```
- **Control Flow:**
  - Shift validation accepts `'morning'`, `'evening'`, `'both'`.
  - Finds bus row by `id = p_bus_id OR bus_number = p_bus_id` with `FOR UPDATE LIMIT 1`.
  - For increment: checks capacity limits when `p_enforce_capacity = true`. Increments `morning_load` (if morning/both) and `evening_load` (if evening/both).
  - For decrement: uses `GREATEST(0, load - 1)` to prevent negative loads.
  - Updates `current_members = morning_load + evening_load`.
  - Returns JSON object with updated loads and success flag.

#### 4. `soft_block_student_with_seat_release(...)`
- **Signature:**
  ```sql
  public.soft_block_student_with_seat_release(
      p_student_uid      TEXT,
      p_bus_id           TEXT,
      p_shift            TEXT,
      p_release_seat     BOOLEAN,
      p_soft_blocked_at  TIMESTAMPTZ,
      p_seat_released_at TIMESTAMPTZ
  ) RETURNS JSONB
  ```
- **Control Flow:**
  - Locks student record: `SELECT ... FROM student_profiles WHERE uid = p_student_uid FOR UPDATE`.
  - If status != `'active'`, aborts with status 409 (`'Student not active, already blocked or deleted'`).
  - If `p_release_seat = TRUE` and `p_bus_id IS NOT NULL`, executes `bus_decrement_capacity(p_bus_id, v_normalized_shift)`.
    - If bus is missing/decommissioned (`error LIKE '%not found%'`), logs non-fatal warning and continues.
  - Updates `student_profiles`: `status = 'soft_blocked'`, `seat_released_at = p_seat_released_at`.
  - Diagnostics check: if updated rows != 1, executes compensating rollback by calling `bus_increment_capacity` and raises exception.

#### 5. `process_payment_refund_atomic(...)`
- **Signature:**
  ```sql
  public.process_payment_refund_atomic(
      p_payment_id TEXT,
      p_refund_id TEXT,
      p_amount_paise BIGINT,
      p_authorized_by JSONB,
      p_reason TEXT DEFAULT 'Processed refund'
  ) RETURNS JSONB
  ```
- **Control Flow:**
  - Validates `p_refund_id` (mandatory external reference), `p_amount_paise > 0`, and `p_authorized_by->>'userId'`.
  - Takes exclusive row lock: `SELECT * FROM public.payments WHERE payment_id = p_payment_id FOR UPDATE`.
  - Checks status: permitted from `Completed`, `Duplicate_Pending_Refund`, `Captured_Pending_Review`. If already `Refunded`, checks `metadata->'refund_history'` for idempotent replay of `p_refund_id`.
  - Computes `v_original_paise = ROUND(amount * 100)`.
  - Scans `refund_history` in metadata. If `p_refund_id` is already recorded as processed, returns idempotently without re-refunding.
  - Computes new cumulative refunded paise: `v_new_cumulative_paise = v_other_refunded_paise + p_amount_paise`.
  - Invariant check: `v_new_cumulative_paise > v_original_paise` returns error `'Cumulative refunded amount cannot exceed original payment amount'`.
  - Appends current refund entry to `refund_history` JSONB array.
  - If `v_new_cumulative_paise >= v_original_paise` (fully refunded):
    - Updates `payments`: `status = 'Refunded'`, `approved_by = v_actor`, `approved_at = v_now`, and writes complete metadata.
  - If partially refunded:
    - Retains existing status and updates `metadata` with partial refund accounting.

#### 6. `increment_expiry_reminder_count(...)`
- **Signature:** `public.increment_expiry_reminder_count(p_uid TEXT) RETURNS BOOLEAN`
- **Control Flow:**
  - Locks student profile: `SELECT last_expiry_reminder_sent_at FROM student_profiles WHERE uid = p_uid FOR UPDATE`.
  - If `last_expiry_reminder_sent_at::DATE = CURRENT_DATE` (UTC), returns `FALSE` immediately (same-day duplicate suppression).
  - Otherwise, increments `expiry_reminder_count = expiry_reminder_count + 1`, sets `last_expiry_reminder_sent_at = NOW()`, and returns `TRUE`.

#### 7. `cleanup_abandoned_application_locks()`
- **Signature:** `cleanup_abandoned_application_locks() RETURNS JSONB`
- **Control Flow:**
  - Scans `applications` where `processing_lock IS NOT NULL AND processing_lease_expires_at < NOW() AND processing_completed_at IS NULL`.
  - Resets `processing_lock = NULL`, `processing_started_at = NULL`, `processing_lease_expires_at = NULL`, `processing_result = 'expired'`, `processing_completed_at = NOW()`.
  - Returns `{'cleaned': count}`.

#### 8. `processed_payments_acquire(...)`, `release`, and `cleanup`
- **Signatures:**
  ```sql
  public.processed_payments_acquire(p_payment_id TEXT, p_order_id TEXT, p_amount NUMERIC, p_enrollment_id TEXT, p_user_id TEXT, p_source TEXT) RETURNS BOOLEAN
  public.processed_payments_release(p_payment_id TEXT) RETURNS VOID
  public.processed_payments_cleanup() RETURNS INTEGER
  ```
- **Control Flow:**
  - `acquire`: Attempts `INSERT INTO public.processed_payments (payment_id, order_id, processed_at, expires_at, amount, enrollment_id, user_id, source) VALUES (..., NOW() + INTERVAL '7 days')`. On `unique_violation`, catches exception and returns `FALSE`. Returns `TRUE` if acquired.
  - `release`: `DELETE FROM public.processed_payments WHERE payment_id = p_payment_id`.
  - `cleanup`: Deletes rows where `expires_at < NOW()` and returns count.

---

### 1.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Scenario / Flow | PostgreSQL Queries / RPCs Executed | Redis Commands | External Network Calls |
| :--- | :--- | :--- | :--- |
| **(a) Cold Execution (Initial Renewal Approval via `approve_renewal_with_seat`)** | 1 RPC call executing: <br>1x `SELECT student_profiles FOR UPDATE`<br>1x `SELECT buses FOR UPDATE`<br>1x `UPDATE buses`<br>1x `UPDATE student_profiles`<br>1x `UPDATE applications` | 0 | 0 |
| **(b) Warm Execution (Subsequent Lookup & Idempotent Refund via `process_payment_refund_atomic`)** | 1 RPC call executing: <br>1x `SELECT payments FOR UPDATE`<br>0 Updates (idempotent branch taken) | 0 | 0 |
| **(c) Concurrent Duplicate / Race Collision (Two simultaneous `approve_renewal_with_seat` for last remaining seat)** | 2 RPCs competing for lock: <br>- 1st transaction acquires `buses FOR UPDATE`, succeeds, decrements remaining capacity to 0.<br>- 2nd transaction blocks on `buses FOR UPDATE`; once unblocked, reads updated load, evaluates `load >= capacity`, returns `CAPACITY_FULL` without mutating tables. | 0 | 0 |
| **(d) DB Failure / Rollback during `soft_block_student_with_seat_release`** | 1x `SELECT student_profiles FOR UPDATE`<br>1x `bus_decrement_capacity`<br>1x `UPDATE student_profiles` (fails)<br>1x compensating `bus_increment_capacity`<br>Transaction rollback. | 0 | 0 |

---

---

