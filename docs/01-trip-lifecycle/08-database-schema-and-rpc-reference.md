# Trip Lifecycle Database Schema, Active Trip Locks & PL/pgSQL RPC Reference (Forensic Truth)

**Module:** Active Trips, Breadcrumbs, Three-Way Locks (`bus_id`, `driver_id`, `route_id`), Indexes & Triggers  
**File Authority:** `supabase/COMPLETE_SCHEMA.sql`, `supabase/migrations/`  
**Database Scope:** `active_trips`, `driver_trip_history`, `stop_dwell_logs`, `waiting_flags`, `device_sessions`, `buses`, `routes`  

---

# PART 1: Database Schema, Tables, Constraints, Indexes & PL/pgSQL RPCs (The Persistence Spine)

### 1.1 Sub-Domain Architecture & Exact Execution Pipeline

The persistence spine of the ADTU ITMS Trip Lifecycle is implemented directly in PostgreSQL (Supabase). It enforces physical concurrency invariants, mutual exclusion of drivers and vehicles, authoritative dwell audit proof, and state lifecycle transitions.

#### Relational State Flow & Concurrency Pipeline
```
+---------------------------------------------------------------------------------------------------+
|                                      POSTGRESQL PERSISTENCE SPINE                                  |
+---------------------------------------------------------------------------------------------------+
                                                  |
           [ Driver Starts Trip ]                 |             [ Telemetry Tick / Dwell Check ]
                      |                           |                            |
                      v                           |                            v
         acquire_trip_lock(p_trip_id, ...)        |             stop_dwell_logs (Insert / Update)
                      |                           |                            |
       +--------------+--------------+            |             +--------------+--------------+
       | Check for active trip:      |            |             | arrived_at, departed_at,    |
       | bus_id & driver_id match?   |            |             | dwell_seconds, stop_id      |
       +--------------+--------------+            |             +-----------------------------+
              |               |                   |                            |
       YES (Resume)       NO (New)                |                            v
              |               |                   |             waiting_flags (Status Mutation)
              v               v                   |             - 'raised' -> 'acknowledged'
         Return JSON     Lock Bus FOR UPDATE      |             - 'acknowledged' -> 'boarded'
       alreadyActive:    Check: inactive?         |             - Partial Unique Indexes Enforce
            true              |                   |               At Most 1 Active Flag/Student
                              v                   |                            |
                         Delete Stale             |                            |
                         (Heartbeat > 600s)       |                            |
                              |                   |                            |
                              v                   |                            |
                        Atomic INSERT into        |                            |
                        public.active_trips       |                            |
                              |                   |                            |
                      [ Unique Violation? ]       |                            |
                     /                     \      |                            |
                    v                       v     |                            |
              Driver matches?         Locked by   |                            |
              Return resume           other driver|                            |
                                      LOCKED_BY_  |                            |
                                      OTHER       |                            |
                                                  |                            |
                                                  |                            |
             [ Driver Finishes Journey ]          |             [ Stale Lock Sweeper Cron ]
                      |                           |                            |
                      v                           |                            v
         end_trip_atomically(p_trip_id, ...)      |             cleanup_stale_locks(600)
                      |                           |                            |
             Row Lock: active_trips               |             FOR EACH active_trips WHERE
                 FOR UPDATE                       |             last_heartbeat < NOW() - 600s
                      |                           |                            |
             DELETE FROM active_trips             |             INSERT INTO driver_trip_history
                      |                           |             (status: completed,
             Calculate duration_seconds           |              ended_reason: completed_stale)
                      |                           |                            |
             INSERT INTO driver_trip_history      |             DELETE FROM active_trips
             (status: completed/terminated_early, |                            |
              ended_reason: completed/short_trip) |             RETURN (trip_id, bus_id, driver_id)
```

---

### 1.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Tables / Types | Callers (Who calls it) | Callees (What it calls) | State / Cache Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `supabase/COMPLETE_SCHEMA.sql` | `public.active_trips`, `public.driver_trip_history`, `public.stop_dwell_logs`, `public.waiting_flags`, `public.device_sessions`, `public.buses`, `public.routes`, `public.system_settings`, `acquire_trip_lock`, `end_trip_atomically`, `release_trip_lock`, `cleanup_stale_locks`, `check_bus_lock`, `extend_trip_lock`, `acquire_fcm_lock`, `trg_active_trips_updated_at` | Supabase Client / Database Engine / Serverless RPC Callers (`TripLockService`, Cron) | PostgreSQL Native Engine | `active_trips`, `driver_trip_history`, `stop_dwell_logs`, `waiting_flags`, `device_sessions`, `buses`, `routes` |
| `supabase/migrations/20261017_unify_trip_locks_and_stop_dwell.sql` | `public.system_settings`, `public.stop_dwell_logs`, `cleanup_stale_locks(600)`, Guwahati Route Coordinates Seeding | Supabase Migration Runner | PostgreSQL Native Engine | `system_settings`, `stop_dwell_logs`, `routes` |
| `supabase/migrations/20261018_consolidated_production_hardening.sql` | `public.system_settings`, `public.stop_dwell_logs`, `cleanup_stale_locks(600)`, `bus_increment_capacity`, `bus_decrement_capacity` | Supabase Migration Runner | PostgreSQL Native Engine | `system_settings`, `stop_dwell_logs`, `buses` |
| `supabase/migrations/20261019_payment_ledger_and_renewal_hardening.sql` | `public.approve_renewal_with_seat` canonical RPC, `process_payment_refund_atomic`, `idx_payments_unique_offline_tx_id` | Supabase Migration Runner / Renewal Service | PostgreSQL Native Engine | `payments`, `bus_seats`, `students` |
| `supabase/migrations/20261012_remove_bus_locations_table.sql` | Removal of `public.bus_locations`, Updated `end_trip_atomically` RPC without references to `bus_locations` | Supabase Migration Runner | PostgreSQL Native Engine | Drops `public.bus_locations` |

---

### 1.3 Method-by-Method Low-Level Walkthrough

#### 1. `public.acquire_trip_lock(p_trip_id TEXT, p_bus_id TEXT, p_driver_id TEXT, p_route_id TEXT, p_shift TEXT, p_device_id TEXT DEFAULT NULL)`
- **Signature & Language**: PL/pgSQL, `SECURITY DEFINER`, `SET search_path = public`.
- **Parameters**:
  - `p_trip_id`: UUID formatted as string representing the generated trip ID.
  - `p_bus_id`: String identifying the bus (e.g. `'bus_01'`).
  - `p_driver_id`: String identifying the driver's Auth UID.
  - `p_route_id`: String identifying the route (e.g. `'route_1'`).
  - `p_shift`: Shift label (`'Morning'`, `'Evening'`, `'Special'`).
  - `p_device_id`: Optional client hardware device ID bound atomically to `public.buses.driver_device_session` and `active_trips.device_id`.
- **Return Type**: `JSONB` with keys:
  - Success path: `{"success": true, "tripId": "...", "alreadyActive": false|true}`
  - Handover path: `{"success": true, "tripId": "...", "alreadyActive": false, "handover": true, "previousDriverId": "..."}`. If another driver has an unended active trip on this bus, the function atomically archives the previous trip to `driver_trip_history` with status `'handed_over'`, reassigns the bus to the incoming driver, clears leftover waiting flags, and activates the new trip in 0ms with zero wait time.
  - Validation error path: `{"success": false, "error": "Bus not found"|"Bus is inactive"}`
- **Exact Step-by-Step Execution**:
  1. Computes `v_now := NOW()` and `v_expires_at := NOW() + (p_ttl_seconds || ' seconds')::INTERVAL`.
  2. Queries `active_trips` for an existing row matching both `bus_id = p_bus_id` AND `driver_id = p_driver_id` AND `status = 'active'`. If found, immediately returns `{"success": true, "tripId": v_existing.trip_id::text, "alreadyActive": true}` (idempotent resume).
  3. Executes `SELECT status INTO v_bus_status FROM buses WHERE id = p_bus_id FOR UPDATE;` to lock the bus record row-level against concurrent state changes (TOCTOU guard). If bus record is missing, returns `{"success": false, "error": "Bus not found"}`. If `v_bus_status = 'inactive'`, returns `{"success": false, "error": "Bus is inactive"}`.
  4. Deletes stale active trips older than 600 seconds:
     ```sql
     DELETE FROM active_trips
     WHERE status = 'active' AND (bus_id = p_bus_id OR driver_id = p_driver_id)
       AND last_heartbeat < v_now - INTERVAL '600 seconds';
     ```
  5. Attempts atomic insertion:
     ```sql
     INSERT INTO active_trips (trip_id, bus_id, driver_id, route_id, shift, status, start_time, last_heartbeat, expires_at)
     VALUES (p_trip_id::uuid, p_bus_id, p_driver_id, p_route_id, p_shift, 'active', v_now, v_now, v_expires_at);
     ```
     Returns `{"success": true, "tripId": p_trip_id, "alreadyActive": false}`.
  6. **Zero-Wait Driver Handover**: If another driver operates an active trip on this bus, the RPC atomically archives that trip to `driver_trip_history` with `status = 'handed_over'`, resets waiting flags, reassigns the bus, and activates the new trip in 0ms with zero wait time. Returns `{"success": true, "tripId": p_trip_id, "alreadyActive": false, "handover": true, "previousDriverId": v_existing.driver_id}`.

---

#### 2. `public.end_trip_atomically(p_trip_id TEXT, p_bus_id TEXT, p_driver_id TEXT, p_min_duration_seconds INTEGER DEFAULT 0)`
- **Signature & Language**: PL/pgSQL, `SECURITY DEFINER`, `SET search_path = public`.
- **Parameters**:
  - `p_trip_id`: UUID of the trip.
  - `p_bus_id`: ID of the vehicle.
  - `p_driver_id`: Auth UID of the operator.
  - `p_min_duration_seconds`: Integer threshold (e.g. 600) below which trips are flagged as short trips.
- **Return Type**: `JSONB` with keys:
  - If trip already gone: `{"success": true, "alreadyEnded": true}`
  - Normal finish: `{"success": true, "tripId": "...", "alreadyEnded": false, "status": "completed", "ended_reason": "completed"}`
  - Early termination: `{"success": true, "tripId": "...", "alreadyEnded": false, "status": "terminated_early", "ended_reason": "short_trip"}`
- **Exact Step-by-Step Execution**:
  1. Queries and locks `active_trips` row:
     ```sql
     SELECT trip_id, bus_id, driver_id, route_id, shift, start_time
     INTO v_trip
     FROM active_trips
     WHERE trip_id = p_trip_id::uuid
       AND bus_id = p_bus_id
       AND driver_id = p_driver_id
       AND status = 'active'
     FOR UPDATE;
     ```
  2. If row `NOT FOUND`, returns `{"success": true, "alreadyEnded": true}`.
  3. Computes duration: `v_dur_sec := EXTRACT(EPOCH FROM (v_now - v_trip.start_time))::INTEGER;`.
  4. Deletes active lock: `DELETE FROM active_trips WHERE trip_id = v_trip.trip_id;`.
  5. Short-trip evaluation: If `p_min_duration_seconds > 0 AND v_dur_sec < p_min_duration_seconds`, sets `v_status := 'terminated_early'` and `v_reason := 'short_trip'`.
  6. Inserts into historical ledger:
     ```sql
     INSERT INTO driver_trip_history (
       trip_id, bus_id, driver_id, route_id, shift,
       status, ended_reason, start_time, end_time, duration_seconds
     ) VALUES (
       v_trip.trip_id, v_trip.bus_id, v_trip.driver_id, v_trip.route_id, v_trip.shift,
       v_status, v_reason, v_trip.start_time, v_now, v_dur_sec
     )
     ON CONFLICT (trip_id) DO NOTHING;
     ```
  7. Returns JSON status payload.

---

#### 3. `public.release_trip_lock(p_trip_id TEXT, p_bus_id TEXT, p_driver_id TEXT)`
- **Signature & Language**: PL/pgSQL, `SECURITY DEFINER`, `SET search_path = public`.
- **Parameters**: `p_trip_id`, `p_bus_id`, `p_driver_id`.
- **Return Type**: `JSONB` (`{"success": true, "released": boolean}`).
- **Execution**: Directly deletes from `active_trips` where `trip_id = p_trip_id::uuid AND bus_id = p_bus_id AND driver_id = p_driver_id AND status = 'active'`.
- **Forensic Status in Live Codebase**: This function is defined in `COMPLETE_SCHEMA.sql` line 1655. However, forensic inspection of all TypeScript source files confirms that **zero application code calls `release_trip_lock`**. All operational trip termination in the system routes exclusively through `end_trip_atomically` so that trip history is atomically guaranteed.

---

#### 4. `public.cleanup_stale_locks(p_heartbeat_timeout_seconds INTEGER DEFAULT 600)`
- **Signature & Language**: PL/pgSQL, `SECURITY DEFINER`, `SET search_path = public`.
- **Parameters**: `p_heartbeat_timeout_seconds INTEGER DEFAULT 600`.
- **Return Type**: `TABLE(cleaned_trip_id UUID, cleaned_bus_id TEXT, cleaned_driver_id TEXT)`.
- **Execution**:
  1. Loops through all `active_trips` where `status = 'active'` and `last_heartbeat < NOW() - (p_heartbeat_timeout_seconds || ' seconds')::INTERVAL`.
  2. For each stale trip, inserts into `public.driver_trip_history` with `status = 'completed'`, `ended_reason = 'completed_stale'`, `end_time = NOW()`, and `duration_seconds = GREATEST(0, EXTRACT(EPOCH FROM (NOW() - v_trip.start_time))::INTEGER)` with `ON CONFLICT (trip_id) DO NOTHING`.
  3. Deletes the row from `public.active_trips`.
  4. Returns each cleaned trip record (`cleaned_trip_id`, `cleaned_bus_id`, `cleaned_driver_id`) via `RETURN QUERY`.

---

#### 5. `public.check_bus_lock(p_bus_id TEXT)`
- **Signature & Language**: PL/pgSQL, `STABLE`, `SECURITY DEFINER`, `SET search_path = public`.
- **Parameters**: `p_bus_id TEXT`.
- **Return Type**: `JSONB`.
- **Execution**: Selects `trip_id, driver_id, shift, status, start_time, last_heartbeat, expires_at, fcm_start_sent, fcm_end_sent` from `active_trips` where `bus_id = p_bus_id AND status = 'active' LIMIT 1`. Returns `{"active": false}` if not found, or full trip metadata object if active.

---

#### 6. `public.extend_trip_lock(p_trip_id TEXT, p_driver_id TEXT, p_bus_id TEXT, p_ttl_seconds INTEGER DEFAULT 600)`
- **Signature & Language**: PL/pgSQL, `SECURITY DEFINER`, `SET search_path = public`.
- **Parameters**: `p_trip_id TEXT, p_driver_id TEXT, p_bus_id TEXT, p_ttl_seconds INTEGER DEFAULT 600`.
- **Return Type**: `JSONB`.
- **Execution**: Updates `last_heartbeat = NOW()` and `expires_at = NOW() + INTERVAL '...'` on `active_trips` matching all three identifiers. Returns `{"success": true}` if 1 row updated, else `{"success": false, "error": "Active trip not found"}`.

---

#### 7. `public.acquire_fcm_lock(p_trip_id TEXT, p_bus_id TEXT, p_lock_type TEXT)`
- **Signature & Language**: PL/pgSQL, `SECURITY DEFINER`, `SET search_path = public`.
- **Parameters**: `p_trip_id TEXT, p_bus_id TEXT, p_lock_type TEXT` (`'start'` or `'end'`).
- **Return Type**: `JSONB` (`{"success": true, "acquired": boolean}`).
- **Execution**: Atomically updates `fcm_start_sent = true` (or `fcm_end_sent = true`) on `active_trips` where the target column is currently `false`. Uses `GET DIAGNOSTICS v_updated = ROW_COUNT` to grant exactly one caller acquisition rights (`acquired: true`).

---

### 1.4 Exact I/O, Database Query & Redis Command Count Matrix

The operations in Part 1 represent the PostgreSQL database substrate. The mathematical I/O cost per invocation of these database routines is:

| Flow / Routine | Cold Cache Scenario | Warm Cache Scenario | PostgreSQL Connection / Pool Failure |
| :--- | :--- | :--- | :--- |
| **`acquire_trip_lock` (New Trip)** | • 1 PK/Unique Index Lookup (`active_trips`)<br>• 1 Row-Lock SELECT (`buses FOR UPDATE`)<br>• 1 Stale Deletion Query (`active_trips`)<br>• 1 Atomic INSERT (`active_trips`)<br>**Total: 4 DB Operations** | • Same (enforced in single ACID transaction):<br>**Total: 4 DB Operations** | • Transaction rollback<br>• Client receives HTTP 500 / PG connection error |
| **`acquire_trip_lock` (Idempotent Resume)** | • 1 PK/Unique Index Lookup (`active_trips`)<br>**Total: 1 DB Operation** | • 1 PK/Unique Index Lookup (`active_trips`)<br>**Total: 1 DB Operation** | • Transaction rollback |
| **`end_trip_atomically`** | • 1 Row-Lock SELECT (`active_trips FOR UPDATE`)<br>• 1 DELETE (`active_trips`)<br>• 1 INSERT (`driver_trip_history`)<br>**Total: 3 DB Operations** | • Same: 3 DB Operations within 1 transaction | • Transaction rollback; trip remains active in PostgreSQL |
| **`cleanup_stale_locks` (Per stale trip)** | • 1 Cursor Scan (`active_trips` index on status)<br>• 1 INSERT (`driver_trip_history`) per row<br>• 1 DELETE (`active_trips`) per row<br>**Total: 1 + 2*N DB Operations** | • Same: 1 + 2*N DB Operations | • Error logged by caller, locks remain intact |

*Redis Commands Executed in Part 1:* **0** (Part 1 covers the pure PostgreSQL engine and schema definitions).  
*WebSocket Frames Emitted in Part 1:* **0** (Emissions occur at application layer).

---

---

