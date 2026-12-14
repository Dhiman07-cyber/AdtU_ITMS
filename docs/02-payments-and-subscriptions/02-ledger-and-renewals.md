# Payment Ledger Immutability, Seat Quota Renewals & Entitlement Enforcement (Forensic Truth)

**Module:** Double-Entry Ledger Invariants, Atomic Seat Renewal (`approve_renewal_with_seat`), Gate Checks & Refunds  
**File Authority:** `src/domains/student/services/student-renewal.service.ts`, `src/lib/services/entitlement-service.ts`, `supabase/COMPLETE_SCHEMA.sql`  
**Database Triggers & RPCs:** `protect_completed_payments`, `approve_renewal_with_seat`, `has_valid_transport_pass`  

---

# PART 6: Atomic Seat Quota Allocation, Renewal Approval & Pass Validity Extension (`INV-CAP-001`)

### 6.1 Sub-Domain Architecture & Exact Execution Pipeline

The Transit Capacity Allocation and Pass Validity engine operates under the absolute invariant **`INV-CAP-001` (Zero Overbooking Guarantee)**:
A bus's morning or evening load (`morning_load` / `evening_load`) must NEVER exceed its physical passenger capacity (`capacity`).

To preserve this invariant across asynchronous online payment completions, manual moderator offline approvals, and renewal reactivations, the system splits seat allocation and validity extension into strict architectural pathways:

```
                                  TRANSMISSION / APPROVAL EVENT
                                                │
                ┌───────────────────────────────┴───────────────────────────────┐
                │                                                               │
     [CURRENT-SESSION APPLICATION]                                  [FUTURE-SESSION APPLICATION]
     (targetSession.startYear <= current)                           (targetSession.startYear > current)
                │                                                               │
     Is Renewal or Fresh?                                          isUpcomingApplication() === true
      ├── Fresh Application:                                                    │
      │    RPC identity_activate_student_with_capacity             Intercepted in Application.approve():
      │    (SELECT * FROM buses FOR UPDATE;                         Does NOT allocate seat.
      │     load < capacity -> increment load + insert profile)     Does NOT extend validity.
      │                                                            Transitions state to 'verified_upcoming'.
      └── Renewal Application:                                                  │
           Did commuter have seat released at soft-block?                       ▼
           (student.seat_released_at != null)                      Staged until Academic Year Rollover
            │                                                      (Activated via Session Activation Cron)
            ├── NO (Commuter retained seat):
            │    Application.approve() computes new validity
            │    RPC finalize_application_approval updates profile
            │    Bus load unchanged (already counted in load)
            │
            └── YES (Seat was previously released):
                 CRITICAL SEAT RECLAIM PATH:
                 RPC approve_renewal_with_seat(p_bus_id, p_shift, ...)
                 │
                 ├── 1. Lock student_profiles row FOR UPDATE
                 ├── 2. Lock buses row FOR UPDATE
                 ├── 3. Evaluate: bus.[shift]_load >= bus.capacity?
                 │       ├── YES: ABORT TRANSACTION!
                 │       │        Returns error: 'CAPACITY_FULL'
                 │       │        Application stays in 'submitted'
                 │       │        Rollback all locks
                 │       │        Commuter is NOT reactivated
                 │       │        Admin must reassign bus or add capacity
                 │       │
                 │       └── NO:  UPDATE buses SET [shift]_load = load + 1
                 │                UPDATE student_profiles SET
                 │                  status = 'active',
                 │                  seat_released_at = NULL,
                 │                  valid_until = p_valid_until,
                 │                  soft_block = p_soft_block,
                 │                  hard_block = p_hard_block
                 │                UPDATE applications SET state = 'approved'
                 │                COMMIT TRANSACTION
                 │
                 ▼
         postCommitApprovalSideEffects()
         - createOfflinePaymentAtApproval()
         - Log audit_events ('application_approved')
         - Dispatch approval email & clean up Cloudinary assets
```

---

### 6.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Components | Callers (Who calls it) | Callees (What it calls) | Database Tables / Caches Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `src/domains/student/services/student.service.ts` | `applyPaymentValidity`, `SeatReclaimRequiredError`, `update`, `getProfile` | `payment.service.ts` (`applyPaymentValidityToStudent`), renewal approval | `studentRepository.update`, `computeBlockDatesFromValidUntil`, `invalidateStudentAssignment` | Mutates `public.student_profiles`; Invalidates student assignment memory/Redis cache |
| `src/lib/utils/application-eligibility.ts` | `isUpcomingApplication`, `computeFutureEligibleApproval`, `resolveApplicationType`, `isApprovalEligible`, `deriveCreationCategorisation` | `application.service.ts`, `renew-service-v2`, UI components | `computeBlockDatesFromValidUntil` | Pure date & lifecycle computation; No database mutation |
| `src/domains/application/services/application.service.ts` | `approve`, `verifyUpcoming`, `postCommitApprovalSideEffects` | API routes (`/api/applications/approve`, `/api/renewal-requests/approve-v2`) | RPCs (`approve_application`, `approve_renewal_with_seat`, `identity_activate_student_with_capacity`, `finalize_application_approval`, `release_application_lock`) | Mutates `public.applications`, `public.buses`, `public.student_profiles`, `public.payments`, `public.audit_events` |
| `supabase/COMPLETE_SCHEMA.sql` | `approve_renewal_with_seat`, `bus_increment_capacity`, `bus_decrement_capacity` | Application domain service, Seat domain | PostgreSQL internal triggers & tables | Row locks (`FOR UPDATE`) and mutates `public.buses`, `public.student_profiles`, `public.applications` |

---

### 6.3 Method-by-Method Low-Level Walkthrough

#### 1. Pass Validity Extension Gate: `applyPaymentValidity` (`src/domains/student/services/student.service.ts`)
- **Signature:** `applyPaymentValidity(studentUid: string, payment: { valid_until?: string | null; session_start_year?: number | null; session_end_year?: number | null }): Promise<boolean>`
- **Control Flow & Invariant Enforcement:**
  1. Resolves student profile by UID via `getByUid(studentUid)`. If missing, returns `false`.
  2. **Seat-Released Safety Guard (LC-01 Guard):**
     ```typescript
     if ((student as any).seatReleasedAt) {
       console.error(`[applyPaymentValidity] Refused to reactivate ${studentUid}: seat was released...`);
       throw new SeatReclaimRequiredError(studentUid, String((student as any).seatReleasedAt));
     }
     ```
     *Rationale:* If a soft-blocked student whose seat was relinquished were blindly reactivated here via status update, they would gain transit entitlement while the physical bus load remained decremented—destroying `INV-CAP-001`. They MUST re-acquire seat capacity via `approve_renewal_with_seat`.
  3. **Monotonic Validity Invariant (Older Payment Cannot Overwrite Newer Validity):**
     ```typescript
     const finalValidUntil = (existingValidUntil && newValidUntil && existingValidUntil > newValidUntil)
       ? existingValidUntil
       : newValidUntil;
     const finalSessionEndYear = ((student as any).sessionEndYear && payment.session_end_year && (student as any).sessionEndYear > payment.session_end_year)
       ? (student as any).sessionEndYear
       : payment.session_end_year;
     ```
  4. Computes `softBlock` and `hardBlock` dates using `computeBlockDatesFromValidUntil(finalValidUntil, deadlineConfig)`.
  5. Updates `public.student_profiles` with `status = 'active'`, `validUntil`, `softBlock`, `hardBlock`, and session boundaries.
  6. Evicts student assignment caches via `invalidateStudentAssignment(studentUid)`.

---

#### 2. Atomic Renewal Seat Reclaim: `approve_renewal_with_seat` (PostgreSQL PL/pgSQL RPC)
- **Signature:** `public.approve_renewal_with_seat(p_application_id, p_approver_uid, p_student_uid, p_bus_id, p_shift, p_valid_until, p_session_end_year, p_session_duration, p_soft_block, p_hard_block) RETURNS JSONB`
- **Execution Flow:**
  1. Validates shift: `v_normalized_shift := LOWER(TRIM(COALESCE(p_shift, 'Morning')))`. Must be `'morning'`, `'evening'`, or `'both'`.
  2. **Atomic Student Row Lock:** `SELECT ... FROM student_profiles WHERE uid = p_student_uid FOR UPDATE;`. Returns error if student not found.
  3. **Atomic Bus Row Lock:** `SELECT id, capacity, morning_load, evening_load FROM buses WHERE id = p_bus_id FOR UPDATE;`. Returns error if bus not found.
  4. **Strict Capacity Validation Gate:**
     - For morning shift: If `v_bus.morning_load >= v_bus.capacity`, halts execution and returns `jsonb_build_object('success', false, 'error', 'CAPACITY_FULL', 'busId', p_bus_id, 'shift', p_shift)`.
     - For evening shift: If `v_bus.evening_load >= v_bus.capacity`, returns `'CAPACITY_FULL'`.
     - For both shifts: If either load exceeds capacity, returns `'CAPACITY_FULL'`.
  5. **Load Increment:** Updates `buses` with `morning_load = v_new_morning`, `evening_load = v_new_evening`, `current_members = v_new_morning + v_new_evening`, `updated_at = NOW()`.
  6. **Student Reactivation:** Updates `student_profiles`:
     - Sets `status = 'active'`.
     - Sets `seat_released_at = NULL` (clears seat release marker).
     - Sets `valid_until = p_valid_until`, `soft_block = p_soft_block`, `hard_block = p_hard_block`.
     - Sets `last_processed_application_id = p_application_id`.
  7. **Application Finalization:** Updates `applications` to `state = 'approved'`, `approved_by = p_approver_uid`, `approved_at = NOW()`.
  8. Commits transaction and returns `jsonb_build_object('success', true, 'student_uid', p_student_uid, 'bus_id', p_bus_id)`.

---

#### 3. Capacity Exhaustion Edge Case Trace: What happens if Capacity is 100%?
- **Scenario:** A student whose seat was released during soft-block submits a renewal (online or offline), but their bus's shift load is already equal to its capacity (`morning_load >= capacity`).
- **Code Path Trace:**
  1. For online payment capture (`processCapturedPayment`):
     - An online payment record is created with `status = 'Completed'`.
     - A renewal application (`applicationId: 'online_' + paymentId`) is created in `public.applications` with `state = 'submitted'`.
     - Direct entitlement is NOT granted (`metadata.entitlement_status = 'pending_application'`).
  2. When the moderator reviews the renewal and clicks Approve (`POST /api/renewal-requests/approve-v2` or `/api/applications/approve`):
     - `Application.approve()` detects `seatWasReleased === true` and `renewalBusId`.
     - Invokes RPC `approve_renewal_with_seat`.
     - In PostgreSQL, the RPC locks the bus row with `FOR UPDATE` and evaluates `v_bus.morning_load >= v_bus.capacity`.
     - The check evaluates to `true`. The RPC aborts the update and returns `{ success: false, error: 'CAPACITY_FULL' }`.
     - In TypeScript, `Application.approve()` throws an Error (`'CAPACITY_FULL'`), catches it, calls `release_application_lock`, and returns `{ success: false, error: 'CAPACITY_FULL', status: 500 }`.
     - The API endpoint returns HTTP 500 to the moderator with error `CAPACITY_FULL`.
  3. **Outcome:**
     - The bus capacity is NOT incremented.
     - The student is NOT reactivated; their profile retains `seat_released_at` and `status = 'soft_blocked'`.
     - The application remains in `state = 'submitted'` (unlocked).
     - The approving administrator can now select an alternate vehicle with available capacity using the `overrideBusId` parameter in the approval workbench, or expand the fleet quota.

---

#### 4. Future Academic Year Staging: `verified_upcoming` (`src/lib/utils/application-eligibility.ts`)
- **Detection:** An application is identified as upcoming if:
  ```typescript
  targetSession.startYear > currentSessionStartYear
  ```
- **Staging Intercept in `Application.approve`:**
  ```typescript
  if (isUpcomingApplication(app) && app.state === 'submitted') {
    try {
      await db.rpc('release_application_lock', { p_application_id: applicationId });
    } catch {}
    const verifyResult = await verifyUpcoming(applicationId, approverData, notes);
    return { success: true, studentUid: app.applicant_uid };
  }
  ```
- **Execution of `verifyUpcoming`:**
  1. Updates `public.applications`:
     - Sets `state = 'verified_upcoming'`.
     - Sets `verified_upcoming_at = NOW()`.
     - Sets `verified_upcoming_by = verifierData.name`.
  2. Emits audit event `application_verified_upcoming` to `public.audit_events`.
  3. **ZERO Capacity Impact:** Does NOT call `bus_increment_capacity` or `identity_activate_student_with_capacity`. Does NOT mutate `public.student_profiles`. Current-year seats remain fully available for current-year commuters.
  4. Activates automatically when the academic rollover date arrives via `/api/cron/session-activation` (Part 9).

---

### 6.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Scenario | PostgreSQL Queries / RPCs | Redis Commands | External Gateway Calls | Total I/O Operations |
| :--- | :--- | :--- | :--- | :--- |
| **(a) Normal Renewal Approval (Seat Retained, No Reclaim Needed)** | **4 Queries / RPCs:**<br>1. RPC `approve_application` (Lock application row)<br>2. Select `student_profiles` by UID<br>3. RPC `finalize_application_approval` (Atomic student update + app finalization)<br>4. Insert `public.audit_events` | **1 Redis Invalidation:**<br>1. `invalidateStudentAssignment` (Del key `student:assign:<uid>` + PubSub) | **2 External Calls:**<br>1. Cloudinary `deleteAsset`<br>2. Approval Email API | **7 I/O Ops** |
| **(b) Critical Seat Reclaim Approval (`seat_released_at != null`)** | **4 Queries / RPCs:**<br>1. RPC `approve_application` (Lock application row)<br>2. Select `student_profiles` by UID<br>3. RPC `approve_renewal_with_seat` (Atomic bus lock + student lock + load check + capacity increment + student update + app finalization)<br>4. Insert `public.audit_events` | **1 Redis Invalidation:**<br>1. `invalidateStudentAssignment` | **2 External Calls:**<br>1. Cloudinary `deleteAsset`<br>2. Approval Email API | **7 I/O Ops** |
| **(c) Seat Reclaim Blocked by Full Capacity (`CAPACITY_FULL`)** | **3 Queries / RPCs:**<br>1. RPC `approve_application` (Lock application row)<br>2. Select `student_profiles` by UID<br>3. RPC `approve_renewal_with_seat` (Aborts at step 4: returns `CAPACITY_FULL`)<br>4. RPC `release_application_lock` | **0** | **0 External Calls** (Fails before side effects) | **4 I/O Ops** |
| **(d) Upcoming Application Approval (`verified_upcoming` Staging)** | **3 Queries / RPCs:**<br>1. RPC `approve_application` (Lock)<br>2. RPC `release_application_lock`<br>3. Update `public.applications` (state: `verified_upcoming`)<br>4. Insert `public.audit_events` | **0** | **0 External Calls** | **4 I/O Ops** |

---

---



---

# PART 8: Transport Entitlement Enforcement Gate & Cross-Process Cache Invalidation

### 8.1 Sub-Domain Architecture & Exact Execution Pipeline

The Transport Entitlement Enforcement Gate serves as the canonical, authoritative security perimeter controlling commuter access across the platform:
- Protected Student API Routes (`/api/student/trip-status`, `/api/student/waiting-flag`, `/api/bus-pass/*`)
- Real-Time WebSocket Telematics Cluster (`ws1` node cluster `presence` handshake)

To eliminate severe database read amplification (thousands of commuters querying their entitlement and bus assignment every few seconds during morning/evening commute windows), the platform implements an **L1 Memory + L2 Redis Hierarchical Cache** with **Immediate Distributed Pub/Sub Cache Invalidation**.

```
                          STUDENT REQUEST / WEBSOCKET HANDSHAKE
                                            │
                                            ▼
                           requireTransportEntitlement(uid)
                                            │
                                            ▼
                           getCachedStudentAssignment(uid)
                                            │
                  ┌─────────────────────────┴─────────────────────────┐
                  │                                                   │
         [1. L1 Memory Cache]                                [2. Singleflight Deduplication]
       assignmentL1Cache.get(uid)                           inFlightFetches.get(uid)
       (2,500 entries, 5-min TTL)                           (Deduplicates simultaneous storms)
                  │                                                   │
             Cache Miss?                                         Cache Miss?
                  │                                                   │
                  └─────────────────────────┬─────────────────────────┘
                                            │
                                            ▼
                                   [3. L2 Redis Cache]
                               GET student:assign:<uid> (300s TTL)
                                            │
                                       Cache Miss?
                                            │
                                            ▼
                                [4. Authoritative Database]
                         SELECT ... FROM student_profiles WHERE uid = ?
                                            │
                         Populate L1 Memory + SET student:assign:<uid>
                                            │
                                            ▼
                             getTransportEntitlement(student)
                                            │
       ┌────────────────────────────────────┴────────────────────────────────────┐
       │                                                                         │
 [NON-ENTITLED]                                                              [ENTITLED]
 - status !== 'active' ('soft_blocked', 'inactive')                      - status === 'active'
 - now >= softBlock ('past_soft_block')                                  - now < softBlock
 - now >= validUntil ('expired')                                         - Incomplete legacy with active status
 - status === 'verified_upcoming'                                                  │
 - status === 'pending_seat_allocation'                                            ▼
 - status === 'submitted'                                                 Return { ok: true, student }
       │
       ▼
 Return HTTP 403 Forbidden { error, entitled: false, reason }
 (Or close WebSocket frame with 4403 policy violation)
```

---

### 8.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Components | Callers (Who calls it) | Callees (What it calls) | Database Tables / Caches Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `src/lib/entitlement/transport-entitlement.ts` | `getTransportEntitlement`, `hasTransportEntitlement`, `toDate`, `ENTITLEMENT_MESSAGES` | `require-transport-entitlement.ts`, `verify-secure-qr`, `verify-student`, UI pass pages | Pure isomorphic date & state evaluation | None (Zero I/O, zero network) |
| `src/lib/entitlement/require-transport-entitlement.ts` | `requireTransportEntitlement` | Protected student API routes (`/api/student/trip-status`, `/api/student/waiting-flag`) | `getCachedStudentAssignment`, `getTransportEntitlement`, `getByUid` | Reads L1 memory cache, L2 Redis, or `public.student_profiles` |
| `src/domains/student/services/student-assignment-cache.ts` | `getCachedStudentAssignment`, `invalidateStudentAssignment`, `clearStudentAssignmentMemoryCache` | `requireTransportEntitlement`, `student.service.ts` (`update`, `remove`), `fleet.repository.pg.ts` | `executeGpsRedisCommand`, `getSupabaseServer`, `publishRoleInvalidation` | Mutates in-memory `assignmentL1Cache`; Mutates Redis key `student:assign:<uid>`; Publishes to Redis channel `student_assign_invalidate` |
| `server/redis-broadcast.ts` | `handleStudentAssignInvalidation`, `setupRedisSecurityListeners` | Node.js WebSocket cluster (`server/index.ts`) | `redisPubSub.subscribe`, `socket-router.clearStudentPresenceCache` | Evicts WebSocket in-memory connection presence caches across all cluster nodes |

---

### 8.3 Method-by-Method Low-Level Walkthrough

#### 1. Pure Canonical Entitlement Engine: `getTransportEntitlement` (`src/lib/entitlement/transport-entitlement.ts`)
- **Signature:** `getTransportEntitlement(student: EntitlementStudentLike | null | undefined, now: Date = new Date()): EntitlementResult`
- **Input Object Structure:**
  - `status`: string (`'active'`, `'soft_blocked'`, `'hard_blocked'`, `'pending_deletion'`, `'inactive'`, `'submitted'`, `'verified_upcoming'`, `'pending_seat_allocation'`)
  - `softBlock`: string | Date | Firestore Timestamp (Authoritative Phase 1 seat-release boundary)
  - `validUntil`: string | Date | Firestore Timestamp (Service validity end)
- **Control Flow & Rule Hierarchy:**
  1. **Account Check:** If `!student`, returns `{ entitled: false, reason: 'no_account' }`.
  2. **Interim State Gates:**
     - If `status === 'verified_upcoming'`: Returns `{ entitled: false, reason: 'verified_upcoming' }` (future session commuter awaiting session start date).
     - If `status === 'pending_seat_allocation'`: Returns `{ entitled: false, reason: 'pending_seat_allocation' }` (paid but awaiting bus capacity opening).
     - If `status === 'submitted'`: Returns `{ entitled: false, reason: 'application_submitted' }` (under admin review).
  3. **Lifecycle State Gate:**
     - Evaluates `effectiveStatus`. If `effectiveStatus !== 'active'`, returns `{ entitled: false, reason: 'inactive_status' }`.
  4. **Phase 1 Authoritative Boundary (`softBlock`):**
     - Coerces `student.softBlock` to `Date`.
     - If `softBlock > now`: Returns `{ entitled: true, reason: 'entitled' }`.
     - If `softBlock <= now`: Returns `{ entitled: false, reason: 'past_soft_block' }` (seat has been released, transport access denied).
  5. **Legacy Fallback (`validUntil` without `softBlock`):**
     - If `validUntil > now`: Returns `{ entitled: true, reason: 'entitled' }`.
     - If `validUntil <= now`: Returns `{ entitled: false, reason: 'expired' }`.
  6. **Legacy Safety Net:** Active student with zero date fields yields `{ entitled: true, reason: 'entitled_legacy_incomplete' }` (fail-open for legacy accounts until backfilled).

---

#### 2. Hierarchical Cache: `getCachedStudentAssignment` (`src/domains/student/services/student-assignment-cache.ts`)
- **Hierarchy:** L1 In-Memory LRU (2,500 items, 300s TTL) $
ightarrow$ L2 Redis (`student:assign:<uid>`, 300s TTL) $
ightarrow$ PostgreSQL (`student_profiles`).
- **Singleflight Deduplication:**
  - Uses `inFlightFetches = new Map<string, Promise<CachedStudentAssignment | null>>()`.
  - If 50 concurrent requests arrive for the same `uid` on a cache miss, only 1 database query is executed; all 50 callers await the identical promise.
- **Cache Payload:**
  ```typescript
  { uid, fullName, busId, routeId, shift, stopName, status, softBlock, validUntil, hardBlock, cachedAtMs }
  ```
- **Database Query:**
  ```sql
  SELECT uid, full_name, bus_id, route_id, shift, stop_name, status, soft_block, valid_until, hard_block
  FROM student_profiles
  WHERE uid = $1 OR enrollment_id = $1
  LIMIT 1;
  ```

---

#### 3. Cross-Process Distributed Cache Invalidation Trace
- **When a student's status changes:**
  - Transition from `soft_blocked` to `active` upon renewal approval.
  - Transition from `active` to `soft_blocked` upon daily cron execution.
  - Reassignment to a different vehicle or route.
- **The Execution Trace:**
  1. `student.service.ts:update(uid, data)` (or fleet reassignment) invokes `invalidateStudentAssignment(uid)`.
  2. Local Invalidation:
     - `assignmentL1Cache.delete(uid)` deletes the local memory entry.
     - `inFlightFetches.delete(uid)` cancels in-flight fetch promises.
  3. L2 Redis Key Eviction:
     - Executes `DEL student:assign:<uid>`.
  4. Distributed Pub/Sub Notification:
     - Executes `PUBLISH student_assign_invalidate <uid>`.
  5. WebSocket Cluster Node Ingestion (`server/redis-broadcast.ts`):
     - Background listener `handleStudentAssignInvalidation` catches the message.
     - Calls `socket-router.clearStudentPresenceCache(uid)`.
     - WebSocket router immediately evicts in-memory presence and entitlement state.
     - Next WebSocket ping/frame or HTTP API call triggers an immediate re-fetch from PostgreSQL, ensuring zero 5-minute stale entitlement windows!

---

### 8.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Scenario | PostgreSQL Queries / RPCs | Redis Commands | External Gateway Calls | Total I/O Operations |
| :--- | :--- | :--- | :--- | :--- |
| **(a) L1 Memory Cache Hit (`requireTransportEntitlement`)** | **0 DB Queries** | **0 Redis Commands** | **0** | **0 I/O Ops** (Zero latency in-memory hit) |
| **(b) L2 Redis Cache Hit (L1 Miss / Node Restart)** | **0 DB Queries** | **1 Redis Command:**<br>1. `GET student:assign:<uid>` | **0** | **1 I/O Op** (~1ms latency) |
| **(c) Cold Cache Miss (L1 Miss + L2 Miss)** | **1 DB Query:**<br>1. Select `student_profiles` by UID/enrollment ID | **2 Redis Commands:**<br>1. `GET student:assign:<uid>` (miss)<br>2. `SET student:assign:<uid> EX 300` (fire-and-forget populate) | **0** | **3 I/O Ops** |
| **(d) Student Reassignment / Renewal Approval Invalidation** | **0 DB Queries** (Invalidation itself) | **3 Redis Commands:**<br>1. `DEL student:assign:<uid>`<br>2. `PUBLISH student_assign_invalidate <uid>`<br>3. `PUBLISH role_invalidate <uid>` | **0** | **3 I/O Ops** |

---

---



---

# PART 10: Financial Ledger Immutability, Refunds, Admin Renewal/Payment Workbenches & Accounting Exports

### 10.1 Sub-Domain Architecture & Exact Execution Pipeline

The Financial Ledger, Refund, and Accounting Export architecture provides mathematical auditability and append-only immutability across university financial records.

The pipeline is anchored by:
1. **PostgreSQL Trigger Immutability Gate (`protect_completed_payments`)**: Enforces hard database-level rules forbidding row deletion, field tampering, and illegal status transitions.
2. **Two-Phase Refund Engine (`process_payment_refund_atomic` / `confirmManualRefundRecord`)**: Atomically verifies external refund identifiers, validates cumulative refund amounts against captured revenue, and transitions status to `Refunded` only when the cumulative refund reaches 100%.
3. **High-Performance Batched Accounting Exports (`/api/payment/export` & `/api/payment/transactions`)**: Utilizes keyset-ranged queries, single-query array profile enrichment (`.in('uid', ...)`), and parallel approver prefetching (`getUsersByIds` / `getUsersByEmails`) to prevent N+1 query bottlenecks.

```
                                  FINANCIAL LEDGER MUTATION ATTEMPT
                                                  │
                                                  ▼
                                     UPDATE / DELETE public.payments
                                                  │
                                                  ▼
                                TRIGGER protect_completed_payments()
                                                  │
             ┌────────────────────────────────────┼────────────────────────────────────┐
             │                                    │                                    │
    [OPERATION: DELETE]                  [OPERATION: UPDATE]                  [OPERATION: UPDATE]
   Is status Completed,                 Did amount, currency,                Status transition attempt
   Duplicate_Pending_Refund,            method, student_uid,                 from 'Completed':
   Captured_Pending_Review,             student_id, or session               │
   Refunded, or Rejected?               years change?                        ├── Attempting 'Refunded'?
    ├── YES ──► EXCEPTION:               ├── YES ──► EXCEPTION:              │    ├── approved_by present?
    │           Cannot delete                       Cannot mutate financial  │    ├── approved_at present?
    │           finalized record                    or identity fields       │    ├── refund_id in metadata?
    └── NO  ──► ALLOW DELETE             └── NO  ──► ALLOW FIELD             │    └── refunded_amount >= amount?
                                                     MODIFICATION            │         ├── ALL YES ──► ALLOW STATUS 'Refunded'
                                                                             │         └── ANY NO  ──► EXCEPTION: Incomplete evidence
                                                                             │
                                                                             └── Attempting ANY OTHER status?
                                                                                  └── EXCEPTION: Permitted transition is ONLY Refunded
```

---

### 10.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Components | Callers (Who calls it) | Callees (What it calls) | Database Tables / Caches Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `supabase/COMPLETE_SCHEMA.sql` | `protect_completed_payments`, `process_payment_refund_atomic` | PostgreSQL database engine upon `UPDATE` / `DELETE` on `public.payments` | Internal PL/pgSQL error dispatcher | Guards and mutates `public.payments` |
| `src/lib/services/payments-supabase.ts` | `confirmManualRefundRecord`, `denyRefundRecord`, `getPaymentsForExport`, `getPaginatedPayments`, `enrichPaymentsWithStudentProfiles` | Payment API routes, webhook refund events, admin workbenches | Supabase Client (`from('payments')`), RPC `process_payment_refund_atomic`, `decryptData` | Mutates `public.payments` (status: Refunded, metadata: refund_history) |
| `src/app/api/payment/export/route.ts` | `GET` | Admin Finance / Audit Workbench | `withSecurity`, `getDeadlineConfig`, `paymentsSupabaseService.getPaymentsForExport`, `decryptData` | Reads `public.payments`, `public.student_profiles` |
| `src/app/api/payment/transactions/route.ts` | `GET` | Student Dashboard, Admin / Moderator Payment Workbench | `withSecurity`, `getAllPayments`, `getPaymentsByStudent`, `prefetchApprovers`, `getUsersByIds`, `getUsersByEmails` | Reads `public.payments`, `public.identity`, `public.applications` |
| `src/app/admin/renewal-service/page.tsx` | Default React Page (`AdminRenewalServicePage`) | University Transport Administrator | `/api/applications/all`, `/api/renewal-requests/approve-v2`, `/api/renewal-requests/reject` | Workbench UI for managing applications |

---

### 10.3 Method-by-Method Low-Level Walkthrough

#### 1. Database-Enforced Immutability: `protect_completed_payments` (PL/pgSQL Trigger)
- **Delete Protection:**
  - Evaluates `TG_OP = 'DELETE'`.
  - If `OLD.status IN ('Completed', 'Duplicate_Pending_Refund', 'Captured_Pending_Review', 'Refunded', 'Refund_Denied', 'Rejected')`, halts execution immediately:
    ```sql
    RAISE EXCEPTION 'Cannot delete finalized or audit payment record %', OLD.payment_id;
    ```
- **Field Mutation Protection:**
  - Evaluates `TG_OP = 'UPDATE'`.
  - For `Completed`, `Duplicate_Pending_Refund`, `Refunded`, `Refund_Denied`, `Rejected`:
    - Checks `NEW.amount IS DISTINCT FROM OLD.amount`
    - Checks `NEW.currency IS DISTINCT FROM OLD.currency`
    - Checks `NEW.method IS DISTINCT FROM OLD.method`
    - Checks `NEW.student_uid IS DISTINCT FROM OLD.student_uid`
    - Checks `NEW.student_id IS DISTINCT FROM OLD.student_id`
    - Checks `NEW.payment_id IS DISTINCT FROM OLD.payment_id`
    - Checks `NEW.razorpay_payment_id IS DISTINCT FROM OLD.razorpay_payment_id`
    - Checks `NEW.razorpay_order_id IS DISTINCT FROM OLD.razorpay_order_id`
    - Checks `NEW.session_start_year IS DISTINCT FROM OLD.session_start_year`
    - Checks `NEW.session_end_year IS DISTINCT FROM OLD.session_end_year`
    - If ANY of these fields are modified, halts execution:
      ```sql
      RAISE EXCEPTION 'Cannot mutate financial or identity fields of finalized/audit payment record % (current status: %)', OLD.payment_id, OLD.status;
      ```
- **Status Transition Constraints:**
  - **From `Completed`:**
    - May ONLY transition to `Refunded`. Any other transition (e.g. to `Pending`, `Rejected`, `Cancelled`) raises an exception.
    - Transition to `Refunded` is permitted ONLY when:
      1. `NEW.approved_by IS NOT NULL` (audit actor recorded)
      2. `NEW.approved_at IS NOT NULL` (timestamp recorded)
      3. `NEW.metadata` contains valid `refund_id`, `external_refund_ref`, or `razorpay_refund_id`
      4. `NEW.metadata->>'refunded_amount' >= (OLD.amount - 0.01)` (cumulative refunds match captured total)
  - **From `Duplicate_Pending_Refund`:**
    - May ONLY transition to `Refunded` (refund issued) or `Refund_Denied` (financial retention).
  - **From `Captured_Pending_Review`:**
    - May ONLY transition to `Completed` (reconciled with valid session bounds and audit evidence), `Duplicate_Pending_Refund`, `Refunded`, or `Refund_Denied`.

---

#### 2. Atomic Refund Procedure: `confirmManualRefundRecord` & `process_payment_refund_atomic`
- **Control Flow:**
  1. Validates external refund reference (`refundReference`), authorized administrator (`authorizedBy`), and refund amount (`refundedAmount > 0`).
  2. Invokes PostgreSQL RPC `process_payment_refund_atomic`:
     - Locks payment row with `SELECT * FROM payments WHERE payment_id = p_payment_id FOR UPDATE`.
     - Validates that current status is `Completed`, `Duplicate_Pending_Refund`, or `Captured_Pending_Review`.
     - Computes `v_new_cumulative_paise = v_current_refunded_paise + p_amount_paise`.
     - Fails closed if `v_new_cumulative_paise > v_original_amount_paise` (`REFUND_EXCEEDS_PAYMENT`).
     - Appends refund record to `refund_history` JSONB array.
     - Status Update:
       - Full refund (`v_new_cumulative_paise = v_original_amount_paise`): Sets `status = 'Refunded'`, `approved_by = p_authorized_by`, `approved_at = NOW()`.
       - Partial refund: Retains existing status, updates `metadata.refund_history` and `metadata.refunded_amount`.
  3. **Entitlement & Seat Revocation Invariant:**
     - The refund engine acts strictly upon the financial ledger (`public.payments`).
     - For duplicate payments (`Duplicate_Pending_Refund`), the student never held bus capacity or pass validity; refunding leaves fleet counters unchanged.
     - For `Completed` payments where a student holds an active pass, refunding does NOT automatically delete student records or decrement capacity. The administrator must separately update or soft-block the student via the Admin Student Workbench to release the bus seat.

---

#### 3. High-Performance Accounting Exports: `GET /api/payment/export` & Anti-N+1 Lookups
- **Academic Session Window Computation:**
  - Reads `startYear` and `endYear` parameters.
  - Resolves dynamic academic anchor dates from `system_settings` (`getDeadlineConfig`).
  - Sets `startDate = Date.UTC(endYear - 1, anchorMonth, anchorDay + 1, 0, 0, 0)`.
  - Sets `endDate = Date.UTC(endYear, anchorMonth, anchorDay, 23, 59, 59, 999)`.
- **Single-Query Array Profile Enrichment (`enrichPaymentsWithStudentProfiles`):**
  - Fetches payments matching the date window ordered by `transaction_date ASC`.
  - Collects all `student_uid` values missing plain-text names or enrollment IDs into a `Set<string>`.
  - If `uidsNeedingEnrichment.size > 0`, performs a single batched SQL query:
    ```typescript
    const { data: profiles } = await this.supabase
        .from('student_profiles')
        .select('uid, full_name, enrollment_id, valid_until')
        .in('uid', Array.from(uidsNeedingEnrichment));
    ```
  - Merges profile data into payment records without N separate database round-trips.
- **Parallel Approver Prefetching (`prefetchApprovers` in `transactions/route.ts`):**
  - Gathers all unique approver user IDs and email addresses across paginated payments.
  - Dispatches parallel batch queries:
    ```typescript
    const [usersById, usersByEmail] = await Promise.all([
        userIdsToFetch.size > 0 ? getUsersByIds(Array.from(userIdsToFetch)) : Promise.resolve([]),
        emailsToFetch.size > 0 ? getUsersByEmails(Array.from(emailsToFetch)) : Promise.resolve([]),
    ]);
    ```
  - Caches approver names in a request-scoped `Map<string, string>`, resolving all approvers in 1 round-trip.

---

### 10.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Scenario | PostgreSQL Queries / RPCs | Redis Commands | External Gateway Calls | Total I/O Operations |
| :--- | :--- | :--- | :--- | :--- |
| **(a) Admin Payment Export (`/api/payment/export`)** | **2 DB Queries:**<br>1. Select `system_settings` (deadline config)<br>2. Select `payments` in date range + 1 batched `.in('uid', ...)` profile query | **0** | **0** | **2 I/O Ops** (Zero N+1 queries) |
| **(b) Full Refund Execution (`confirmManualRefundRecord`)** | **2 DB Queries / RPCs:**<br>1. RPC `process_payment_refund_atomic` (Lock row `FOR UPDATE` + update status to `Refunded`)<br>2. Insert `public.audit_events` (`action: 'payment_refunded'`) | **0** | **0** (Manual or Webhook refund ledger commit) | **2 I/O Ops** |
| **(c) Partial Refund Execution (`confirmManualRefundRecord`)** | **2 DB Queries / RPCs:**<br>1. RPC `process_payment_refund_atomic` (Lock row + update `refund_history` while preserving `Completed`)<br>2. Insert `public.audit_events` (`action: 'payment_partially_refunded'`) | **0** | **0** | **2 I/O Ops** |
| **(d) Illegal Mutation Attempt on Completed Payment** | **1 DB Query:**<br>1. `UPDATE payments SET amount = ...` halts inside trigger `protect_completed_payments` with SQL Exception | **0** | **0** | **1 I/O Op** (Aborted transaction) |

---

---

