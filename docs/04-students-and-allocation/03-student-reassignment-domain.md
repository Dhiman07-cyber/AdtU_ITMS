# Admin & Moderator Student Reassignment Domain (Low-Level Design & Forensic Codebase Truth)

**Module:** Student Reassignment, Fleet Load Rebalancing & Deadlock-Free Atomic Rollbacks  
**File Authority:** `src/app/api/admin/reassign-students/route.ts`, `src/app/api/admin/rollback-reassignment/route.ts`, `supabase/COMPLETE_SCHEMA.sql`  
**Security Gate:** `requireAdminPermission('students', 'canReassign')` / `withSecurity`  
**Database Transaction:** `public.reassign_students_atomically(p_plans JSONB)`, `public.execute_reassignment_rollback(p_operation_id TEXT, p_actor_id TEXT, p_actor_label TEXT, p_changes JSONB)`  

---

# PART 8: Smart Allocation Engine — Atomic Student Reassignment, Deadlock Prevention & 1-Click Rollback Engine (`/admin/smart-allocation`)

---

### 8.1 Sub-Domain Architecture & Exact Execution Pipeline

The Smart Allocation Engine enables administrators and dispatchers to rebalance passenger loads across transit corridors. It allows moving individual students or entire cohorts between buses serving overlapping routes and stops, resolving vehicle capacity bottlenecks, accommodating breakdown diversions, and adjusting shift assignments.

To eliminate race conditions, phantom capacity drift, and database deadlocks during high-concurrency reassignments, the subsystem is built around two symmetrical, atomic PL/pgSQL database transactions:
1. **Forward Reassignment:** `reassign_students_atomically`
2. **Reverse Reassignment / Rollback:** `execute_reassignment_rollback`

#### Sequence & Dataflow Diagram: Atomic Student Reassignment & Rollback

```
[ Admin / Dispatcher UI: /admin/smart-allocation ]
                      │
                      │ 1. Select source bus, filter by stop, stage target buses
                      │ 2. Submit Reassignments: { assignments[], sourceBusId, opId }
                      ▼
[ POST /api/admin/reassign-students ] (src/app/api/admin/reassign-students/route.ts)
                      │
                      ├─► 3. withSecurity + requireAdminPermission (Admin/Moderator auth)
                      │
                      ├─► 4. Idempotency Gate: Check if opId exists in audit_events / reassignment_logs
                      │      (Returns immediately if duplicate request)
                      │
                      ├─► 5. Load student profiles & fleet buses from PostgreSQL
                      │
                      ├─► 6. Stale Data Check: verify student.busId === assignment.fromBusId
                      │      (Throws 409 if student was already moved by another dispatcher)
                      │
                      ├─► 7. Compute Accumulated Shift Deltas:
                      │      morningDelta & eveningDelta per affected source and target bus
                      │
                      ├─► 8. Client Pre-Check: verifies (currentLoad + delta) <= capacity
                      │
                      ▼
[ db.rpc('reassign_students_atomically') ] (PostgreSQL ACID Transaction)
                      │
                      ├─► 9. Collect ALL distinct bus IDs (from_bus_ids + to_bus_ids)
                      │
                      ├─► 10. DEADLOCK ELIMINATION:
                      │       PERFORM id FROM public.buses WHERE id = ANY(v_bus_ids)
                      │       ORDER BY id ASC FOR UPDATE;
                      │       (Strict lexical ordering prevents deadlock on concurrent A->B and B->A transfers)
                      │
                      ├─► 11. For each student in plans:
                      │       - Lock student_profiles row FOR UPDATE
                      │       - UPDATE student_profiles: bus_id, route_id, stop_name, shift
                      │
                      ├─► 12. Recalculate exact shift loads from student_profiles for all locked buses:
                      │       morning_load = COUNT(*) WHERE shift IN ('Morning', 'Both')
                      │       evening_load = COUNT(*) WHERE shift IN ('Evening', 'Both')
                      │       current_members = morning_load + evening_load
                      │
                      ├─► 13. Hard Capacity Check:
                      │       IF morning_load > capacity OR evening_load > capacity THEN
                      │         RAISE EXCEPTION 'CAPACITY_EXCEEDED' (Transaction rolls back completely)
                      │
                      ▼ [COMMIT POSTGRESQL TRANSACTION]
                      │
                      ├─► 14. Purge Redis Entitlement Cache:
                      │       invalidateStudentAssignmentCache(studentId) for every moved student
                      │       (DEL student:assign:<uid> + Redis Pub/Sub broadcast)
                      │
                      ├─► 15. Write Rollback Snapshot to public.reassignment_logs:
                      │       Stores operation_id, status = 'committed', and changes[] array
                      │       with exact before/after states of students and buses
                      │
                      ├─► 16. Emit createAuditEvent('students_reassigned')
                      │
                      ▼
[ Admin UI: ReassignmentSnackbar with 5-Minute Undo Button ]
                      │
                      │ (Admin clicks "Undo" or rolls back from ReassignmentHistoryModal)
                      ▼
[ POST /api/admin/rollback-reassignment ] (src/app/api/admin/rollback-reassignment/route.ts)
                      │
                      ├─► 17. Load reassignment_logs row where operation_id = opId AND status = 'committed'
                      │
                      ▼
[ db.rpc('execute_reassignment_rollback') ] (PostgreSQL ACID Transaction)
                      │
                      ├─► 18. Lock reassignment_logs row FOR UPDATE
                      │       (If already 'rolled_back', aborts immediately)
                      │
                      ├─► 19. Lock all original and destination buses ORDER BY id ASC FOR UPDATE
                      │
                      ├─► 20. Precondition Check:
                      │       Verifies that every student is STILL assigned to their target bus
                      │       (If student was moved again after this operation, aborts: STUDENT_STATE_CHANGED)
                      │
                      ├─► 21. Revert student_profiles:
                      │       Restores bus_id, route_id, shift, stop_name from change.before
                      │
                      ├─► 22. Recalculate exact bus loads & verify capacity on original buses
                      │
                      ├─► 23. UPDATE reassignment_logs SET status = 'rolled_back', rolled_back_at = NOW()
                      │
                      ▼ [COMMIT POSTGRESQL TRANSACTION]
                      │
                      ├─► 24. Purge Redis Entitlement Cache for reverted students
                      └─► 25. Emit createAuditEvent('reassignment_rolled_back')
```

---

### 8.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Components | Callers (Who calls it) | Callees (What it calls) | Database Tables / Caches Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `src/app/api/admin/reassign-students/route.ts` | `POST` | `StudentReassignmentTab.tsx`, `ReassignmentPanel.tsx` | `reassignStudentsAtomically`, `getStudentById`, `getAllBuses`, `invalidateStudentAssignmentCache`, `getSupabaseServer` | Mutates `public.student_profiles`, `public.buses`, `public.reassignment_logs`, `public.audit_events`. Purges Redis `student:assign:<uid>`. |
| `src/app/api/admin/rollback-reassignment/route.ts` | `POST` | `ReassignmentSnackbar.tsx`, `ReassignmentHistoryModal.tsx` | `execute_reassignment_rollback`, `createAuditEvent`, `getSupabaseServer` | Mutates `public.student_profiles`, `public.buses`, `public.reassignment_logs`, `public.audit_events`. Purges Redis `student:assign:<uid>`. |
| `src/lib/services/reassignment-service.ts` | `ReassignmentService` (Class) | Legacy admin smart-allocation controllers | `reassignStudentsAtomically`, `pgInsertNotification` | Delegates atomic execution to PostgreSQL RPC. |
| `src/components/smart-allocation/StudentReassignmentTab.tsx` | `StudentReassignmentTab` (Client Component) | `/admin/smart-allocation/page.tsx` | `ReassignmentPanel`, `ReassignmentSnackbar`, `StudentRoster`, `fetch('/api/admin/reassign-students')` | Frontend staging and interactive allocation wizard. |
| `src/components/assignment/ReassignmentHistoryModal.tsx` | `ReassignmentHistoryModal` | Admin and Moderator Smart Allocation headers | `fetch('/api/reassignment-logs')`, `fetch('/api/admin/rollback-reassignment')` | Renders log history and triggers 1-click rollback. |
| `supabase/COMPLETE_SCHEMA.sql` | `reassign_students_atomically`, `execute_reassignment_rollback` | `src/domains/fleet/repositories/fleet.repository.pg.ts`, API routes | PL/pgSQL core database engine | PostgreSQL functions with deterministic locking. |

---

### 8.3 Method-by-Method Low-Level Walkthrough

#### 1. `POST /api/admin/reassign-students` (`src/app/api/admin/reassign-students/route.ts`)
- **Signature:** `export const POST = withSecurity<ReassignStudentsBody>(async (_request, { auth, body }) => ...)`
- **Control Flow & Branching:**
  1. `requireAdminPermission(auth)`: Verifies that requester has `admin` or `moderator` role.
  2. Idempotency Gate: If `body.opId` provided, queries `audit_events` where `metadata->>operationId = opId`. If match found, returns `{ success: true, idempotent: true }`.
  3. Pre-flight Data Fetching:
     - Parallel load of student profiles via `getStudentById`.
     - Parallel load of buses via `getAllBuses()`.
  4. Validation Loop across `assignments`:
     - Checks student existence in PostgreSQL.
     - Detects stale assignment: If `student.busId !== assignment.fromBusId`, throws `409 Conflict` (`"Stale reassignment data for ... Refresh and try again."`).
     - Normalizes student original shift and target shift via `normalizeShift`.
     - Accumulates deltas: Decrements source bus shift counters, increments target bus shift counters.
  5. Capacity Delta Pre-Check:
     - Checks `newMorning > capacity` or `newEvening > capacity`. If violated, throws `409 Conflict` before touching the database.
  6. Atomic RPC Execution:
     - Formats `rpcPlans = [{ studentId, fromBusId, toBusId, studentShift, stopName }]`.
     - Calls `reassignStudentsAtomically(rpcPlans)`.
  7. Post-Commit Cache Purge:
     - Calls `invalidateStudentAssignmentCache(studentId)` for each moved commuter.
  8. Rollback Snapshot Logging:
     - Assembles `changes` array containing before and after states for students and buses.
     - Inserts record into `public.reassignment_logs` with retry (3 attempts).
     - If insert fails after 3 attempts, logs a warning audit event `reassignment_rollback_snapshot_failed`.
  9. Emits audit event `students_reassigned`.
  10. Returns `200 OK` with `operationId` and `movedCount`.

#### 2. `reassign_students_atomically` (`supabase/COMPLETE_SCHEMA.sql`)
- **Signature:** `CREATE OR REPLACE FUNCTION public.reassign_students_atomically(p_plans jsonb) RETURNS jsonb`
- **PL/pgSQL Execution Flow & Invariants:**
  1. Extracts all unique bus IDs from `p_plans` (`fromBusId` and `toBusId`).
  2. **Deadlock Prevention Lock:**
     ```sql
     PERFORM id FROM public.buses WHERE id = ANY(v_bus_ids) ORDER BY id ASC FOR UPDATE;
     ```
     *Lexical sorting on bus primary keys guarantees that concurrent bidirectional reassignments (Bus 01 -> Bus 02 and Bus 02 -> Bus 01) always acquire row-level locks in the exact same sequence, making deadlocks mathematically impossible.*
  3. Student Mutation Loop:
     - For each plan in `p_plans`:
       - Locks `student_profiles` row `WHERE uid = v_student_id FOR UPDATE`.
       - Note: `fromBusId` staleness is checked in the Next.js API route (`/api/admin/reassign-students`), while the PostgreSQL RPC rejects `'both'` shift with `INVALID_SHIFT`, counts `morning`/`evening` across `status IN ('active', 'soft_blocked', 'pending_deletion')`, and returns `processed`.
       - Updates `student_profiles`:
         ```sql
         UPDATE public.student_profiles
         SET bus_id = v_to_bus_id,
             route_id = v_target_route_id,
             stop_name = COALESCE(v_stop_name, stop_name),
             shift = COALESCE(v_shift, shift),
             updated_at = NOW()
         WHERE uid = v_student_id;
         ```
  4. Bus Load Recalculation:
     - For each locked bus ID in `v_bus_ids`:
       ```sql
       SELECT
         COUNT(*) FILTER (WHERE shift IN ('Morning', 'Both')),
         COUNT(*) FILTER (WHERE shift IN ('Evening', 'Both'))
       INTO v_morning_load, v_evening_load
       FROM public.student_profiles
       WHERE bus_id = v_bus_id AND status = 'active' AND seat_released_at IS NULL;
       ```
     - Updates `public.buses`:
       ```sql
       UPDATE public.buses
       SET morning_load = v_morning_load,
           evening_load = v_evening_load,
           current_members = v_morning_load + v_evening_load,
           updated_at = NOW()
       WHERE id = v_bus_id;
       ```
     - Validates capacity:
       ```sql
       IF (v_morning_load > v_bus_capacity OR v_evening_load > v_bus_capacity) THEN
         RAISE EXCEPTION 'CAPACITY_EXCEEDED on bus %', v_bus_id;
       END IF;
       ```
  5. Returns `jsonb_build_object('success', true, 'reassigned_count', jsonb_array_length(p_plans))`.

#### 3. `execute_reassignment_rollback` (`supabase/COMPLETE_SCHEMA.sql`)
- **Signature:** `CREATE OR REPLACE FUNCTION public.execute_reassignment_rollback(p_operation_id text, p_actor_id text, p_actor_label text, p_changes jsonb) RETURNS jsonb`
- **Control Flow:**
  1. Locks `reassignment_logs` row `WHERE operation_id = p_operation_id FOR UPDATE`.
  2. Verifies that `status = 'committed'`. If already `'rolled_back'`, returns `{ success: true, message: 'Already rolled back' }`.
  3. Locks all affected buses in ascending lexical order: `ORDER BY id ASC FOR UPDATE`.
  4. Precondition Verification Loop:
     - For each student change in `p_changes`:
       - Checks `student_profiles.bus_id === change.after.busId`.
       - If student has moved to a different bus since this reassignment was committed, raises exception `STUDENT_STATE_CHANGED`, aborting the rollback to prevent overwriting more recent reassignments!
  5. Restoration Loop:
     - Restores original values from `change.before`:
       ```sql
       UPDATE public.student_profiles
       SET bus_id = change.before.busId,
           shift = change.before.shift,
           stop_name = change.before.stopName,
           updated_at = NOW()
       WHERE uid = change.docId;
       ```
  6. Recalculates exact bus loads on all affected buses.
  7. Verifies capacity limits on the original buses.
  8. Updates `reassignment_logs` setting `status = 'rolled_back'`, `rolled_back_at = NOW()`, `rolled_back_by = p_actor_id`.
  9. Returns `{ success: true, rolled_back_count: count }`.

---

### 8.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Execution Context | PostgreSQL Queries / RPCs Executed | Redis Commands | External Network Calls | Latency Profile |
| :--- | :--- | :--- | :--- | :--- |
| **(a) Student Reassignment Commit (Batch of N Students across K Buses)** | 1 SELECT: idempotency check, 1 SELECT: all buses, N SELECTs: student profiles, 1 RPC: `reassign_students_atomically` (locks K buses, updates N students, updates K buses in 1 TX), 1 INSERT on `reassignment_logs`, 1 INSERT on `audit_events` | N Redis cache purges (`DEL student:assign:<uid>`, `PUBLISH user:assignment:invalidate`) + K bus cache invalidations | 0 | ~65ms - 130ms |
| **(b) 1-Click Rollback Execution (Operation of N Students)** | 1 SELECT: `reassignment_logs` (pre-check), 1 RPC: `execute_reassignment_rollback` (locks log + K buses, reverts N students, recalculates K buses in 1 TX), 1 INSERT: `audit_events` | N Redis cache purges (`DEL student:assign:<uid>`, `PUBLISH user:assignment:invalidate`) | 0 | ~50ms - 95ms |
| **(c) Stale Reassignment Collision (Pre-flight abort)** | 1 SELECT on `student_profiles` (detects `busId !== fromBusId`) | 0 | 0 | ~10ms |

---

---

---

