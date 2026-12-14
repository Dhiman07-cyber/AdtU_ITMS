# Automated Academic Lifecycle Crons, Soft-Block Expiry & Hard Cascade Deletion (Forensic Truth)

**Module:** Session Activation, Soft-Block Seat Reclaim, Automated Hard Cascade Deletion & Bus Load Reconciliation  
**File Authority:** `src/app/api/cron/session-activation/route.ts`, `src/app/api/cron/cleanup-expired-students/route.ts`, `src/lib/cleanup-helpers.ts`  
**Database Procedures:** `delete_student_cascade_v1`, `adminReconcileBusLoads`  

---

# PART 6: Automated Daily Lifecycle Crons — Session Activation (`verified_upcoming`), Expiry Reminders & Soft-Block Seat Release

---

### 6.1 Sub-Domain Architecture & Exact Execution Pipeline

The automated daily lifecycle crons govern the temporal state transitions of commuters without requiring human intervention. They ensure that incoming students waiting for an upcoming session are activated when the new session opens, existing commuters receive progressive warnings as their service nears expiration, and unrenewed students have their bus seats released back to the general capacity pool.

This sub-domain is driven by three scheduled cron route handlers:
1. `GET /api/cron/session-activation`: Activates `verified_upcoming` applications when the academic session start date is reached.
2. `GET /api/cron/expiry-check`: Issues progressive 90-day, 60-day, and 15-day expiry warnings with atomic duplicate prevention.
3. `GET /api/cron/cleanup-expired-students` (Soft-Block Phase): Atomically transitions expired active students to `soft_blocked` and releases their seat via `soft_block_student_with_seat_release`.

#### Chronological Sequence & Transition Diagram

```
                                  [ Scheduled Cron Trigger (e.g. Vercel Cron) ]
                                                        │
                         ┌──────────────────────────────┼──────────────────────────────┐
                         ▼                              ▼                              ▼
             [ /api/cron/session-activation ]  [ /api/cron/expiry-check ]   [ /api/cron/cleanup-expired-students ]
                         │                              │                              │
                (Session Roll-Over)             (Progressive Warning)                  │
                         │                              │                              │
                         ├─► verifyCronAuth()           ├─► verifyCronAuth()           ├─► verifyCronAuth()
                         │                              │                              │
                         ├─► Check today >= start       ├─► Check reminder1 (90d),     ├─► Keyset pagination loop
                         │   (academicSessionStart)         reminder2 (60d), or            (limit 100, 240s budget)
                         │                                  finalReminder (15d)        │
                         ├─► Check marker:              │                              ├─► For each active student:
                         │   soft_block_completed       ├─► Query student_profiles     │   check stored softBlock
                         │   (Postpones if missing)         where valid_until in range │   against today
                         │                              │                              │
                         ├─► Query applications in      ├─► For each student:          ├─► If today >= softBlock:
                         │   state = 'verified_upcoming'│   Atomic Postgres RPC:       │   - Re-read fresh state
                         │                              │   increment_expiry_reminder  │   - Invoke atomic RPC:
                         ├─► For each application:      │   _count(p_uid)              │     soft_block_student_
                         │   1. Claim lease             │   (Returns true only once    │     with_seat_release
                         │   2. Try assigned bus        │    per calendar day)         │     * status = 'soft_blocked'
                         │      (capacity check)        │                              │     * bus load decremented
                         │   3. If full: search stop    ├─► If claimed:                │     * seat_released_at = NOW()
                         │      alternative buses       │   Write notification to      │   - Invalidate Redis
                         │   4. If NO buses have seats: │   public.notifications       │     student:assign:<uid>
                         │      transition to           │                              │   - Emit audit_events
                         │      'pending_seat_          └─► Send summary notification  │     'student_soft_blocked_
                         │       allocation'                to all Admins              │      seat_released'
                         │   5. If seat available:                                     │
                         │      - identity_activate_                                   └─► Proceed to Hard Delete
                         │        student_with_capacity                                    phase (see Part 7)
                         │      - Delete application
                         │      - Invalidate Redis
                         │      - Notify student
                         │
                         └─► Write marker:
                             activation_{year}
```

---

### 6.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Components | Callers (Who calls it) | Callees (What it calls) | Database Tables / Caches Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `src/app/api/cron/session-activation/route.ts` | `GET` | Vercel Cron (`0 1 * * *`), Admin manual trigger | `verifyCronAuth`, `activateUpcomingSessionApplications`, `createAuditEvent` | Emits `audit_events` record. Thin authenticated entrypoint. |
| `src/lib/services/session-activation.service.ts` | `activateUpcomingSessionApplications`, `activateSingleApplication`, `getCurrentSessionStartYear` | `/api/cron/session-activation`, `/api/admin/run-session-activation` | `getDeadlineConfig`, `findMarker`, `upsertMarker`, `getAllByState`, `claimForActivation`, `activateStudentWithCapacity`, `findDeterministicAlternativeBuses`, `invalidateStudentAssignment` | Mutates `public.applications`, `public.student_profiles`, `public.users`, `public.buses`, `public.notifications`, `public.audit_events`. Clears Redis `student:assign:<uid>`. |
| `src/app/api/cron/expiry-check/route.ts` | `GET`, `POST` | Vercel Cron, Admin manual trigger | `verifyCronAuth`, `checkAndNotifyExpiringStudents`, `sendMidJuneReminder` | Entrypoint for expiry notifications. |
| `src/lib/expiry-check.ts` | `checkAndNotifyExpiringStudents`, `sendMidJuneReminder`, `manualExpiryCheck` | `/api/cron/expiry-check/route.ts` | `getDeadlineConfig`, `deriveAcademicLifecycle`, `increment_expiry_reminder_count`, `pgInsertNotification`, `getUsersByRole` | Queries `public.student_profiles`. Calls RPC `increment_expiry_reminder_count`. Inserts rows into `public.notifications`. |
| `src/app/api/cron/cleanup-expired-students/route.ts` | `GET` (Soft-Block Phase) | Vercel Cron (`0 2 * * *`) | `verifyCronAuth`, `getStudentsByStatusesPaged`, `computeBlockDatesFromValidUntil`, `shouldBlockAccessFromStoredDates`, `soft_block_student_with_seat_release`, `invalidateStudentAssignment` | Queries `public.student_profiles`. Invokes RPC `soft_block_student_with_seat_release`. Decrements `public.buses`. Clears Redis `student:assign:<uid>`. |

---

### 6.3 Method-by-Method Low-Level Walkthrough

#### 1. `activateUpcomingSessionApplications` (`src/lib/services/session-activation.service.ts`)
- **Signature:** `export async function activateUpcomingSessionApplications(opts: { trigger: 'cron' | 'admin' }): Promise<SessionActivationSummary>`
- **Control Flow & Invariant Enforcement:**
  1. Computes `currentSessionStartYear` via `getCurrentSessionStartYear(config, now)`.
  2. Compares `today < normalizedActivationDate`: If current date is before `academicSessionStart` (e.g. before July 1), exits with `activationReached: false`.
  3. Checks soft-block prerequisite marker:
     ```typescript
     const softBlockMarkerData = await findMarker(`soft_block_completed_${currentSessionStartYear}`);
     if (!softBlockMarkerData) {
       // Postpone activation until outgoing students have been soft-blocked and seats released!
       return summary;
     }
     ```
  4. Checks activation idempotency marker: `findMarker(`activation_${currentSessionStartYear}`)`. If already present, skips execution.
  5. Fetches all applications in `verified_upcoming` via `getAllByState('verified_upcoming')`.
  6. Pre-fetches all fleet buses and routes in memory to eliminate N+1 queries.
  7. For each application, executes `activateOne(app, config, trigger, preFetchedBuses, preFetchedRoutes)`:
     - Acquires exclusive application lease via `applicationRepo.claimForActivation(appId, lockId)`. If already claimed by concurrent thread, returns `'skipped'`.
     - **Attempt A (Assigned Bus):** Calls `activateStudentWithCapacity` for primary assigned bus.
       - If seat available: atomically increments bus load, creates `users` row, creates `student_profiles` row (`status = 'active'`), deletes application row from `applications`, clears Redis cache `student:assign:<uid>`, sends in-app activation notification to student.
     - **Attempt B (Alternative Bus Search):** If primary bus throws `CapacityFullError`:
       - Invokes `findDeterministicAlternativeBuses(stop_name, routeId, shift)`.
       - Loops through alternative buses serving that stop sorted by: same route first, exact shift match first, lowest current occupancy first, ascending busId.
       - If an alternative has a seat, activates on that bus.
     - **Attempt C (All Buses Serving Stop Full):**
       - Updates application state to `'pending_seat_allocation'`.
       - Releases activation lease lock.
       - Dispatches `notifyPendingSeatAllocation`: notifies student that payment is verified but waiting in seat queue; notifies all Admins and Moderators.
  8. If no eligible `verified_upcoming` applications remain for the session, writes idempotency marker `upsertMarker(`activation_${currentSessionStartYear}`)`.

#### 2. `checkAndNotifyExpiringStudents` (`src/lib/expiry-check.ts`)
- **Signature:** `export async function checkAndNotifyExpiringStudents(force: boolean = false): Promise<ExpiryCheckResult>`
- **Control Flow:**
  1. Computes lifecycle dates for the current year via `deriveAcademicLifecycle(startMonth, startDay, currentYear)`.
  2. Evaluates date triggers:
     - `isR1 = currentMonth === lifecycle.reminder1.month && currentDay === lifecycle.reminder1.day` (90 days before expiry)
     - `isR2 = currentMonth === lifecycle.reminder2.month && currentDay === lifecycle.reminder2.day` (60 days before expiry)
     - `isFinal = currentMonth === lifecycle.finalReminder.month && currentDay === lifecycle.finalReminder.day` (15 days before expiry)
  3. If `!force && !isR1 && !isR2 && !isFinal`, logs skip and exits immediately.
  4. Queries PostgreSQL `student_profiles` for active commuters whose `valid_until` falls on the expiry day (`gte deadlineFirst` and `lt deadlineNext`).
  5. For each student:
     - Checks `expiryReminderCount` (< 1 for R1, < 2 for R2, < 3 for Final).
     - **Atomic Concurrency Gate:** Calls `supabase.rpc('increment_expiry_reminder_count', { p_uid: studentUid })`.
       - The RPC executes `SELECT ... FOR UPDATE` and checks `last_expiry_reminder_sent_at::date = CURRENT_DATE`.
       - If already sent today, returns `FALSE`.
       - If not sent today, updates `last_expiry_reminder_sent_at = NOW()`, increments `expiry_reminder_count = expiry_reminder_count + 1`, and returns `TRUE`.
     - If RPC returns `TRUE`, inserts notification row via `pgInsertNotification`.
  6. Dispatches summary notification to all administrators via `sendAdminSummary`.

#### 3. `cleanup-expired-students` Soft-Block Execution (`src/app/api/cron/cleanup-expired-students/route.ts`)
- **Signature:** `export async function GET(request: NextRequest): Promise<NextResponse>` (Lines 273–360)
- **Control Flow:**
  1. Evaluates `if (needsSoftBlock && studentData.status === 'active')`.
  2. Re-reads fresh student record from PostgreSQL (`getStudentById(uid)`) to prevent stale race conditions.
  3. Verifies that `currentStatus === 'active'` and `freshNeedsSoftBlock === true`.
  4. Resolves `releaseSeat = isSeatReleaseAtSoftBlockEnabled()` (returns `true`).
  5. Invokes atomic PL/pgSQL RPC:
     ```typescript
     const { data: rpcResult, error: rpcError } = await supabase.rpc('soft_block_student_with_seat_release', {
       p_student_uid: uid,
       p_bus_id: releaseSeat ? sbBusId : null,
       p_shift: sbShift,
       p_release_seat: releaseSeat,
       p_soft_blocked_at: nowIso,
       p_seat_released_at: nowIso
     });
     ```
  6. Inside PostgreSQL:
     - Updates `student_profiles` setting `status = 'soft_blocked'`, `soft_blocked_at = nowIso`, `seat_released_at = nowIso`.
     - Calls `bus_decrement_capacity(sbBusId, sbShift)`, reducing `buses.morning_load` or `evening_load` and `current_members`.
  7. Invokes `invalidateStudentAssignment(uid)` to purge Redis key `student:assign:<uid>` and broadcast invalidation over Redis Pub/Sub.
  8. Emits `audit_events` record: `action: 'student_soft_blocked_seat_released'`.

---

### 6.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Execution Context | PostgreSQL Queries / RPCs Executed | Redis Commands | External Network Calls | Latency Profile |
| :--- | :--- | :--- | :--- | :--- |
| **(a) /api/cron/session-activation (Normal Day / Not Session Start)** | 1 SELECT on `system_settings` (config), 0-2 queries on `processed_operations` (`findMarker`) | 0 | 0 | ~15ms - 25ms |
| **(b) /api/cron/session-activation (Active Roll-Over, N Applications)** | 1 SELECT: config, 2 SELECTs: markers, 1 SELECT: all `verified_upcoming` apps, 2 SELECTs: all buses & routes. Per app: 1 UPDATE (lease claim), 1 RPC (`identity_activate_student_with_capacity`), 1 DELETE (`applications`), 1 INSERT (`notifications`), 1 INSERT (`audit_events`). Tail: 1 UPSERT on markers, 1 INSERT on `audit_events`. | Per activated app: 2 Redis commands (`DEL student:assign:<uid>`, `PUBLISH user:assignment:invalidate`) | Per activated app: 0-1 optional FCM push notification | ~45ms per application |
| **(c) /api/cron/expiry-check (Target Reminder Day, M Expiring Students)** | 1 SELECT: config, 1 SELECT on `student_profiles` (range query). Per student: 1 RPC (`increment_expiry_reminder_count`), 1 INSERT on `notifications`. Tail: 1 SELECT (`users` admin role), 1 INSERT on `notifications` (admin summary). | 0 | 0 | ~20ms per expiring student |
| **(d) /api/cron/cleanup-expired-students (Soft-Block Phase, K Expired Active Students)** | 1 SELECT: config. Per page: 1 SELECT on `student_profiles` (limit 100). Per soft-blocked student: 1 SELECT (fresh student check), 1 RPC (`soft_block_student_with_seat_release`), 1 INSERT (`audit_events`). | Per soft-blocked student: 2 Redis commands (`DEL student:assign:<uid>`, `PUBLISH user:assignment:invalidate`) | 0 | ~35ms per soft-blocked student |

---

---



---

# PART 7: Automated Hard Deletion (`delete_student_cascade_v1` / `deleteUserAndData`), Safety Rails & Bus Load Reconciliation (`adminReconcileBusLoads`)

---

### 7.1 Sub-Domain Architecture & Exact Execution Pipeline

The Hard Deletion and Tail Reconciliation sub-domain represents the permanent terminal phase of the student lifecycle. After an expired commuter has passed through their soft-block grace period without renewing their transit pass, the system executes an automated, irreversible cascade purge. Simultaneously, to protect fleet integrity from any race conditions, dropped packets, or partial failures during seat releases, the pipeline triggers a self-healing bus load reconciliation sweep at the conclusion of each batch run.

#### Chronological Execution Trace & Pipeline

```
[ /api/cron/cleanup-expired-students ] (Daily Cleanup Worker)
                      │
                      │ 1. Keyset pagination loop (status in 'active', 'soft_blocked', 'pending_deletion')
                      ▼
        [ Hard Delete Eligibility Evaluation ]
        - Check: needsHardDelete === true (today >= hard_block)
        - Check 1: sessionEndYear present (skip new/incomplete profiles)
        - Check 2: CRON-02 fresh re-read from PostgreSQL (abort if renewed or reactivated)
        - Check 3: valid_until in the past (fail closed if null or future)
        - Check 4: Activity check (abort if active within last 30 days)
        - Check 5: Renewal grace period (abort if lastRenewalDate within last 30 days)
                      │
                      ▼
        [ deleteUserAndData(uid, 'student') ] (src/lib/cleanup-helpers.ts)
                      │
                      ├─► 2. Execute db.rpc('delete_student_cascade_v1', { p_student_uid: uid })
                      │      [BEGIN POSTGRESQL ATOMIC TRANSACTION]
                      │      - IF v_status = 'active' THEN ABORT ('ACTIVE_STUDENT_ABORT_DELETE')
                      │      - IF active renewal application THEN ABORT ('ACTIVE_RENEWAL_APP_ABORT_DELETE')
                      │      - IF seat_released_at IS NULL AND bus_id IS NOT NULL THEN:
                      │          PERFORM bus_decrement_capacity(bus_id, shift)
                      │      - DELETE FROM public.device_sessions
                      │      - DELETE FROM public.waiting_flags
                      │      - DELETE FROM public.fcm_tokens
                      │      - DELETE FROM public.notifications (where recipient_ids contains uid)
                      │      - DELETE FROM public.applications
                      │      - DELETE FROM public.student_profiles
                      │      - DELETE FROM public.users
                      │      - PRESERVE: public.payments (IMMUTABLE FINANCIAL LEDGER)
                      │      - PRESERVE: public.audit_events (IMMUTABLE AUDIT TRAIL)
                      │      [COMMIT POSTGRESQL TRANSACTION]
                      │
                      ├─► 3. invalidateCachedRole(uid)
                      │
                      ├─► 4. adminAuth.revokeRefreshTokens(uid) + adminAuth.deleteUser(uid)
                      │
                      ├─► 5. Delete FCM tokens from Firestore & profile_update_requests
                      │
                      ├─► 6. Cloudinary image deletion (deleteAsset(publicId))
                      │
                      └─► 7. Invalidate Redis student:assign:<uid>
                      │
                      ▼
   [ Tail Bus Load Reconciliation Sweep ] (adminReconcileBusLoads)
                      │
                      ├─► 8. getAllBuses() from PostgreSQL
                      ├─► 9. getSeatOccupyingStudents():
                      │      Counts students where (status = 'active' AND seat_released_at IS NULL)
                      │      Calculates: morningCount, eveningCount, currentMembers
                      ├─► 10. For each bus with delta > 0:
                      │       updateBus(busId, { morningLoad, eveningLoad, currentMembers })
                      ├─► 11. If delta >= 5 (large systemic drift):
                      │       Emit emergency notification to all Administrators
                      │
                      ▼
[ Soft Block Completion Marker Written ]
(soft_block_completed_{year} upserted to allow session activation to proceed)
```

---

### 7.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Components | Callers (Who calls it) | Callees (What it calls) | Database Tables / Caches Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `src/lib/cleanup-helpers.ts` | `deleteUserAndData`, `deleteCloudinaryImage`, `deleteBusAndData`, `deleteRouteAndData` | `cleanup-expired-students/route.ts`, Admin Student Delete API, Moderator Delete API | `delete_student_cascade_v1`, `adminAuth.deleteUser`, `deleteAsset`, `invalidateCachedRole`, `fleetService.invalidateBusCache`, `invalidateStudentAssignmentCache` | Deletes rows from `student_profiles`, `users`, `applications`, `fcm_tokens`, `device_sessions`, `waiting_flags`, `notifications`. Preserves `payments` and `audit_events`. |
| `src/lib/services/admin-reconcile-bus-loads.ts` | `adminReconcileBusLoads` | `cleanup-expired-students/route.ts`, Admin fleet dashboard, manual reconciliation API | `getAllBuses`, `getSeatOccupyingStudents`, `updateBus`, `pgInsertNotification`, `getUsersByRole` | Recounts active seat owners. Overwrites `morning_load`, `evening_load`, `current_members` on `public.buses`. |
| `src/app/api/cron/cleanup-expired-students/route.ts` | `GET` (Hard Delete & Tail Reconciliation Phases) | Vercel Cron (`0 2 * * *`) | `deleteUserAndData`, `adminReconcileBusLoads`, `upsertMarker`, `createAuditEvent` | Orchestrates student deletions and triggers reconciliation. |
| `supabase/COMPLETE_SCHEMA.sql` | `delete_student_cascade_v1` (PL/pgSQL Function) | `src/lib/cleanup-helpers.ts` | `bus_decrement_capacity` | Atomic database cascade. Locks bus and decrements capacity if seat was unreleased. |

---

### 7.3 Method-by-Method Low-Level Walkthrough

#### 1. Hard Delete Safety Rails (`src/app/api/cron/cleanup-expired-students/route.ts`)
Before any permanent account deletion is attempted, the cron executes six consecutive safety gates:
1. **Status Gate (`status === 'soft_blocked'`):** Active commuters are never hard-deleted directly. They must transition through the soft-block state first.
2. **Date Reached Gate (`today >= hardBlock`):** Compares today's UTC date against the stored `studentData.hardBlock` (which is set to `effectiveYear + 2`).
3. **Session Year Presence Gate:** `if (!studentData.sessionEndYear) continue;` — Skips newly onboarded or incomplete profiles.
4. **CRON-02 Race-Condition Re-Read:** Queries `getStudentById(uid)` immediately before calling deletion. If the student renewed in the last minute or their status changed to `active`, the operation aborts.
5. **Subscription Validity Gate:** Parses `validUntilStr`. If missing or `validUntilDate > today`, deletion aborts to prevent destroying active subscriptions.
6. **Recent Activity Gate:** Checks `lastActiveAt || lastLoginAt` (falling back to `getUserById(uid)` for `users.last_login_at`). If the user was active within the last 30 days (`daysSinceActive < 30`), deletion is cancelled. Does NOT use `student_profiles.updatedAt` as a proxy for login activity.
7. **Grace Period Gate (`shouldHardDeleteStudent` in `deadline-computation.ts`):** If `lastRenewalDate` was within 30 days (`daysSinceRenewal < 30`), hard deletion is bypassed.

#### 2. Cascade Deletion (`deleteUserAndData` & `delete_student_cascade_v1`)
- **Signature:** `export async function deleteUserAndData(userId: string, userType: 'student' | 'driver' | 'moderator'): Promise<{ success: boolean; error?: string }>`
- **Control Flow:**
  1. Pre-commit lookup: Loads student profile via `getStudentById(userId)`.
  2. Invokes `db.rpc('delete_student_cascade_v1', { p_student_uid: userId })`.
     - Checks `IF v_status = 'active' THEN RETURN 'ACTIVE_STUDENT_ABORT_DELETE'`.
     - Checks `IF EXISTS (applications in submitted/verified_upcoming) THEN RETURN 'ACTIVE_RENEWAL_APP_ABORT_DELETE'`.
     - **Unreleased Seat Handling:** If the student's seat was not previously released (`v_seat_released_at IS NULL AND v_bus_id IS NOT NULL`), the RPC automatically calls `bus_decrement_capacity(v_bus_id, v_shift)` before deleting the profile row!
     - Executes sequential `DELETE` queries across `device_sessions`, `waiting_flags`, `fcm_tokens`, `notifications`, `applications`, `student_profiles`, and `users`.
     - **Financial & Audit Invariant:** Rows in `public.payments` and `public.audit_events` are **never deleted**. Foreign keys do not cascade onto payments.
  3. Role cache purge: `invalidateCachedRole(userId)`.
  4. Firebase Auth deletion: Calls `adminAuth.revokeRefreshTokens(uid)` and `adminAuth.deleteUser(uid)`.
  5. FCM cleanup: Deletes device tokens via `deleteUserTokens(userId)`.
  6. Cloudinary image cleanup: Extracts `public_id` from `profilePhotoUrl` and deletes asset via `deleteAsset(publicId)`.
  7. Fleet cache notification: If seat was released here, calls `fleetService.invalidateBusCache`, `invalidateStudentAssignmentCache`.

#### 3. Tail Bus Load Reconciliation (`adminReconcileBusLoads`)
- **Signature:** `export async function adminReconcileBusLoads(options: ReconcileOptions = {}): Promise<ReconcileSummary>`
- **Control Flow & Aggregation Logic:**
  1. Retrieves all buses from PostgreSQL via `getAllBuses()`.
  2. Queries all seat-occupying students via `getSeatOccupyingStudents()`.
  3. Evaluates seat occupancy predicate `occupiesSeat(student)`:
     ```typescript
     function occupiesSeat(s: Record<string, any>): boolean {
       if (s.seatReleasedAt || s.seat_released_at) return false;
       if (s.status === 'active') return true;
       if ((s.status === 'soft_blocked' || s.status === 'pending_deletion') && !(s.seatReleasedAt || s.seat_released_at)) {
         return true; // transitional before seat release RPC executed
       }
       return false;
     }
     ```
  4. Aggregates counts per bus:
     - Morning Shift: `c.morningCount += 1`
     - Evening Shift: `c.eveningCount += 1`
     - Both Shifts: Increments both counters.
     - Total: `c.currentMembers = c.morningCount + c.eveningCount`.
  5. Compares recalculated counts against current `bus.morning_load`, `bus.evening_load`, `bus.current_members`.
  6. Discrepancy repair: For any bus where counts differ, calls `updateBus(busId, { morningLoad, eveningLoad, currentMembers })`.
  7. Large Drift Alarm: If `|before - after| >= 5` (`largeDeltaThreshold`), sends high-priority emergency notifications to all administrators.

---

### 7.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Execution Context | PostgreSQL Queries / RPCs Executed | Redis Commands | External Network Calls | Latency Profile |
| :--- | :--- | :--- | :--- | :--- |
| **(a) Hard Delete Execution Per Expired Student** | 1 SELECT (pre-lookup), 1 RPC (`delete_student_cascade_v1` deleting across 7 tables), 1 INSERT (`audit_events`) | 2 Redis commands: `DEL student:assign:<uid>`, `PUBLISH user:assignment:invalidate` | 1 Firebase Auth token revocation, 1 Firebase Auth user delete, 1 Cloudinary asset delete (`deleteAsset`) | ~95ms - 210ms |
| **(b) Tail Reconciliation Sweep (All Buses)** | 1 SELECT on `buses`, 1 SELECT on `student_profiles` (all seat owners), N UPDATE queries on `buses` (only for buses with discrepancies) | N bus cache invalidations (`busByIdCache.delete(id)`) | 0 (or M notifications to admins if large delta alarm fires) | ~60ms - 150ms |
| **(c) Safety Rail Abort (e.g. Student renewed or active)** | 1 SELECT (fresh student check) | 0 | 0 | ~8ms |

---

---

