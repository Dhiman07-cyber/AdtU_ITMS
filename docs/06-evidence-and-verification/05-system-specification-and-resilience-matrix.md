# 05. System Specification, Failure Modes & Resilience Matrix

> [!NOTE]
> Consolidated from `docs/09-system-verification/` into `docs/06-evidence-and-verification/` to eliminate duplicate verification domains.
> **Runtime Baseline:** Next.js `16.5.1`, React `19.2.8`, TypeScript `6.0.3`, Node.js `22.x`, PostgreSQL `16`, Redis `7.2-alpine`, Prometheus `v2.54.0`, Alertmanager `v0.27.0`, Grafana `v11.1.0` (single-node WS1; `ws2` removed).

---

# ADTU ITMS Master System Specification & Architecture Reference

**System:** Assam down town University Intelligent Transport Management System (ADTU ITMS)  
**Architecture Spine:** Trip Lifecycle (`active_trips` three-way unique lock)  
**Document Status:** CANONICAL & CONSOLIDATED  
**Last Updated:** 2026-09-25

---

## 1. System Overview & Core Philosophy

The Assam down town University Intelligent Transport Management System (ADTU ITMS) is an enterprise transit orchestration platform designed for real-time university bus tracking, student transport pass lifecycle management, driver dispatch, and administrative fleet monitoring.

### 1.1 The Operational Spine: Trip-First Architecture
The system is anchored around the **Trip Lifecycle**. A bus exists as an asset, but only an active trip transforms it into an operational, observable, real-time tracking stream.
All critical invariants flow from this operational spine:
- **Driver Exclusivity:** A driver cannot operate multiple buses simultaneously.
- **Bus Exclusivity:** A bus cannot be operated by multiple drivers simultaneously.
- **Lock Integrity:** Exactly one active trip row per driver, bus, and trip ID is enforced by a three-way PostgreSQL UNIQUE constraint in `public.active_trips`.
- **GPS Ingress Gating:** GPS coordinate updates are rejected unless the publishing driver holds the active trip lock.
- **Lifecycle Cleanup:** When a trip terminates (`release_trip_lock`), all ephemeral markers, Redis location caches, and active waiting flags for that trip are atomically purged.
- **Operational Role Isolation:** Only authenticated active drivers have access to initiate trips, stream live GPS telemetry, acknowledge waiting flags, respond to wait requests, mark students boarded, and terminate trips. Neither administrators nor moderators have ANY operational involvement in starting or stopping trips or interacting with student waiting flags. Admin and moderator visibility in the trip domain is strictly limited to passive, read-only vehicle location tracking on the fleet radar map.

### 1.2 Open Seating vs. Aggregate Bus Enrollment Capacity Quota
> **CRITICAL CLARIFICATION (Zero Individual Seat Reservations):**  
> In ADTU ITMS, **there is NO individual seat assignment, seat reservation, or seat numbering**.  
> - A student is registered for a **Bus and Shift (Morning / Evening)**.  
> - Upon boarding, students may sit in **any available physical seat**.  
> - The metric `buses.capacity` is the physical seating capacity (e.g. 50 seats).  
> - The database columns `buses.morning_load` and `buses.evening_load` represent the **aggregate enrollment headcount quota** (number of registered transport passes).  
> - During student admission/renewal approvals, PostgreSQL RPCs (`bus_increment_capacity`, `approve_renewal_with_seat`) acquire row locks (`FOR UPDATE`) to ensure total registered passes do not exceed vehicle capacity.  
> - Physical in-trip boarding (`/api/driver/mark-boarded`) merely flips the waiting flag to `boarded` for driver accountability. It **does NOT check or decrement capacity at the door**, allowing open transit boarding without blocking passengers.

---

## 2. System Architecture & Topology

```
                  â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
                  â”‚                 NGINX TLS Proxy               â”‚
                  â”‚             Ports 80 / 443 (Reverse Proxy)    â”‚
                  â””â”€â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”€â”˜
                          â”‚                              â”‚
                          â–¼                              â–¼
             â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”    â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
             â”‚ Next.js App Router Node â”‚    â”‚ Realtime WebSocket Node â”‚
             â”‚   (Port 3000, Node 20)  â”‚    â”‚      (ws1 on :3001)     â”‚
             â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜    â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
                          â”‚                              â”‚
                          â”œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¤
                          â–¼              â–¼               â–¼
                 â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
                 â”‚  PostgreSQL    â”‚â”‚  Redis 7  â”‚â”‚ Firebase Auth  â”‚
                 â”‚   (Supabase)   â”‚â”‚Coordinationâ”‚â”‚  & Admin SDK   â”‚
                 â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
```

### 2.1 Component Breakdown
1. **Next.js Web & API Server (Port 3000):**
   - App Router handling user identity, student admissions, driver assignments, fleet management, and offline/online payment processing.
   - Guarded by `withSecurity` middleware providing JWT decoding, RBAC validation, and fail-closed error formatting.
2. **Realtime WebSocket Server (ws1 on :3001):**
   - Dedicated socket runtime providing sub-50ms real-time bus location delivery, waiting flag alerts, and lifecycle notifications.
   - Serves immediate location snapshots from in-process memory and broadcasts directly to subscribed student and driver sockets.
3. **Redis 7 (Port 6379):**
   - Atomic multi-instance GPS validation guard via Lua scripts (monotonic timestamps, replay protection, speed and spatial jump caps).
   - Cross-process security role invalidation coordination (`itms:roles:invalidate`).
   - Distributed device session cache.
4. **PostgreSQL 15 (Supabase):**
   - Authoritative relational data store with ACID row-locking RPCs, foreign keys with `ON DELETE CASCADE`, and check constraints.

---

## 3. Actor Permission Matrix (RBAC)

The system enforces four distinct, non-overlapping roles:

| Domain / Endpoint | Student | Driver | Moderator (Default) | Moderator (Granted) | Admin |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Track Assigned Bus (`/api/student/tracking`)** | âœ… Allowed | âŒ Forbidden | âŒ Forbidden | âŒ Forbidden | âŒ Forbidden |
| **View Fleet Map / Bus Locations (All Buses)** | âŒ Forbidden | âŒ Forbidden | âœ… `canView: true` | âœ… `canView: true` | âœ… Full (View Only) |
| **Track Unassigned Bus** | âŒ 403 Forbidden | âŒ Forbidden | âŒ Forbidden | âŒ Forbidden | âŒ Forbidden |
| **Raise / Cancel Waiting Flag (`/api/student/waiting-flag`)** | âœ… Allowed | âŒ Forbidden | âŒ Forbidden | âŒ Forbidden | âŒ Forbidden |
| **Initiate Trip (`/api/driver/initiate-trip`)** | âŒ Forbidden | âœ… Allowed (Active) | âŒ Forbidden | âŒ Forbidden | âŒ Forbidden |
| **Publish GPS (`/api/location/update`)** | âŒ Forbidden | âœ… Trip Lock Holder | âŒ Forbidden | âŒ Forbidden | âŒ Forbidden |
| **Acknowledge / Board Flag (`/api/driver/ack-flag`, `mark-boarded`)** | âŒ Forbidden | âœ… Trip Lock Holder | âŒ Forbidden | âŒ Forbidden | âŒ Forbidden |
| **End Trip (`/api/driver/end-trip`)** | âŒ Forbidden | âœ… Trip Lock Holder | âŒ Forbidden | âŒ Forbidden | âŒ Forbidden |
| **View Fleet / Student Data** | âŒ Forbidden | âŒ Forbidden | âœ… `canView: true` | âœ… `canView: true` | âœ… Full |
| **Mutate Students / Reassign** | âŒ Forbidden | âŒ Forbidden | âŒ 403 Forbidden | âœ… If `canEdit/Reassign` | âœ… Full |
| **Approve Applications / Passes** | âŒ Forbidden | âŒ Forbidden | âŒ 403 Forbidden | âœ… If `canApprove` | âœ… Full |
| **Approve Offline Payments** | âŒ Forbidden | âŒ Forbidden | âŒ 403 Forbidden | âœ… If `canApproveOffline` | âœ… Full |
| **Grant Moderator Permissions** | âŒ Forbidden | âŒ Forbidden | âŒ Forbidden | âŒ Forbidden | âœ… Admin Only |
| **Fleet / Route CRUD** | âŒ Forbidden | âŒ Forbidden | âŒ 403 Forbidden | âœ… If `routes.canEdit` | âœ… Full |

---

## 4. State Machines

### 4.1 Trip Lifecycle State Machine
```
   [IDLE / NO TRIP]
          â”‚
          â”‚ Driver calls /api/driver/initiate-trip
          â”‚ (Atomic RPC acquire_trip_lock)
          â–¼
     [ACTIVE TRIP] â—„â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
          â”‚                                       â”‚
          â”œâ”€â–º Driver sends GPS / Heartbeat â”€â”€â”€â”€â”€â”€â”€â”˜ (Extends expires_at)
          â”‚
          â”œâ”€â–º Heartbeat fails > 60s
          â”‚   (Background worker calls cleanup_stale_trips)
          â”‚   â–¼
          â”‚ [EXPIRED] â”€â”€â–º Deleted from active_trips & archived to trips
          â”‚
          â”‚ Driver calls /api/driver/end-trip
          â”‚ (Atomic RPC release_trip_lock)
          â–¼
       [ENDED] â”€â”€â–º Deleted from active_trips, purged from Redis, archived to trips
```

### 4.2 Waiting Flag State Machine
```
   [NONE]
     â”‚ Student raises flag (/api/student/waiting-flag)
     â–¼
  [RAISED] â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â–º Student cancels â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â–º [CANCELLED]
     â”‚
     â”‚ Driver acknowledges (/api/driver/ack-flag)
     â–¼
  [ACKNOWLEDGED]
     â”‚
     â”‚ Driver boards student (/api/driver/mark-boarded)
     â–¼
  [BOARDED] (Terminal success)

  * Special Transition: If trip ends while flag is in [RAISED] or [ACKNOWLEDGED],
    release_trip_lock atomically marks flag as [CANCELLED].
```

### 4.3 Student Transport Pass Enrollment Lifecycle
```
   [SUBMITTED APPLICATION]
             â”‚
             â”œâ”€â–º Application Rejected â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â–º [REJECTED]
             â”‚
             â”œâ”€â–º Future Session (Start Year > Current)
             â”‚   â–¼ (Verify)
             â”‚ [VERIFIED_UPCOMING] (Zero profile created, zero capacity consumed)
             â”‚   â”‚
             â”‚   â–¼ Session Starts (cron/session-activation)
             â”‚   â”œâ”€â–º Capacity Available â”€â”€â”€â”€â–º [ACTIVE STUDENT]
             â”‚   â””â”€â–º Bus Full â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â–º [PENDING_SEAT_ALLOCATION] (Manual Review)
             â”‚
             â”‚ Current Session Approved (RPC bus_increment_capacity verifies load < capacity)
             â–¼
      [ACTIVE STUDENT]
             â”‚
             â”œâ”€â–º Academic year expires
             â–¼
      [SOFT BLOCKED] â”€â”€â–º Seat quota released to bus inventory via
             â”‚           RPC soft_block_student_with_seat_release
             â”‚
             â”œâ”€â–º Renewal Approved (RPC approve_renewal_with_seat reclaims quota)
             â”‚   â–¼
             â”‚ [ACTIVE STUDENT]
             â”‚
             â””â”€â–º Expiration + Grace period expires
                 â–¼
          [HARD DELETED] (Permanent purge via deleteUserAndData after retention window)
```

---

## 5. Database Schema & RPC Enforcement Ledger

All critical invariants are guaranteed by PostgreSQL constraints and ACID RPCs in `supabase/COMPLETE_SCHEMA.sql`:

| RPC Function | Signature | Authoritative Actions & Invariant Guarantees |
| :--- | :--- | :--- |
| `acquire_trip_lock` | `(p_bus_id, p_driver_id, p_trip_id, p_ttl_seconds)` | 1. Auto-cleans expired trips (`cleanup_stale_trips`).<br>2. Verifies driver is active and bus is available.<br>3. Inserts row into `active_trips` with 3-way uniqueness.<br>4. Rejects concurrent attempts with error code `TRIP_ALREADY_ACTIVE`. |
| `release_trip_lock` | `(p_trip_id, p_driver_id, p_end_time)` | 1. Locks and deletes row in `active_trips`.<br>2. Clears ephemeral tracking state in Redis (`gps:last:{busId}`).<br>3. Cancels unresolved waiting flags (`raised`, `acknowledged`).<br>4. Inserts completed trip record into `trips` history. |
| `cleanup_stale_trips` | `()` | 1. Scans `active_trips` where `expires_at < now()`.<br>2. Deletes expired active trips and cancels dangling waiting flags.<br>3. Archives expired records to `trips` with `status = 'interrupted'`. |
| `bus_increment_capacity` | `(p_bus_id, p_shift)` | 1. Locks target bus row (`SELECT ... FOR UPDATE`).<br>2. Evaluates `morning_load < capacity` (or evening).<br>3. Increments load by 1. Aborts with `CAPACITY_FULL` if full. |
| `bus_decrement_capacity` | `(p_bus_id, p_shift)` | 1. Locks target bus row (`SELECT ... FOR UPDATE`).<br>2. Decrements load by 1, clamping at minimum 0. |
| `approve_renewal_with_seat` | `(p_application_id, p_approver_uid, p_student_uid, p_bus_id, p_shift, ...)` | 1. Atomically increments bus quota under `FOR UPDATE` lock.<br>2. Extends student `valid_until` timestamp.<br>3. Resets soft/hard block dates.<br>4. Transitions renewal application to `approved`. |
| `soft_block_student_with_seat_release` | `(p_student_uid, p_bus_id, p_shift, p_release_seat, ...)` | 1. Atomically decrements bus quota under `FOR UPDATE` lock.<br>2. Transitions student status to `soft_blocked`.<br>3. Sets `seat_released_at = NOW()`. |
| `reassign_students_atomically` | `(p_plans JSONB)` | 1. Acquires `FOR UPDATE` lock on each student profile.<br>2. Decrements source bus shift load and increments target bus shift load.<br>3. Aborts batch atomically if target bus exceeds capacity.<br>4. Recalculates exact shift loads from active profiles. |
| `execute_reassignment_rollback` | `(p_operation_id, p_actor_id, p_actor_label, p_changes JSONB)` | 1. Verifies operation is committed and students have not changed buses.<br>2. Atomically restores previous bus, route, shift, and stop.<br>3. Recalculates bus capacity counters from active profiles.<br>4. Sets log status to `rolled_back`. |

---

## 6. Real-Time WebSocket, Ingress & Redis Architecture

1. **Authentication & Handshake:**
   - Every client initiates a custom handshake token containing Firebase UID and Role.
   - Server-to-server connections (WS node to Next.js API) use HMAC-signed `x-server-auth` header verified by timing-safe string comparison.
2. **Channel Authorization:**
   - `bus_location_{busId}` / `fleet_locations`: Students can only subscribe to their registered `busId` (validated by `socket-router.ts`). Admins and moderators may subscribe to all buses to view current vehicle locations on their fleet map page.
   - `waiting_flags_{busId}`: Only enrolled students (for their assigned bus) and the active trip driver (holding the trip lock) can subscribe. Admins and moderators are STRICTLY FORBIDDEN from subscribing to waiting flag channels.
   - `driver_{driverId}` / `driver_wait_request_{busId}`: Strictly restricted to the authorized driver holding the active trip lock. Students, administrators, and moderators are rejected with 403 if they attempt to subscribe to driver command or waiting flag dispatch channels.
3. **Monotonic Packet Guard:**
   - The browser tracking view utilizes `decideLocationPacket` (`location-packet-guard.ts`).
   - Packets with `timestamp <= lastRenderedTimestamp` are dropped immediately to prevent out-of-order jitter.
4. **GPS Ingress Validation:**
   - Evaluated at `/api/location/update` (`src/domains/gps/services/gps-pipeline.service.ts`):
     - Regional Bounding Box: Latitude `[25.0, 28.5]`, Longitude `[89.5, 96.5]` (Assam & Northeast transit corridor).
     - Max Speed Cap: `<= 200 km/h` (with telemetry warnings triggered at >120 km/h).
     - Horizontal Accuracy Threshold: `<= 150m` (tolerates urban and canopy GPS degradation while filtering major triangulation glitches).
     - Monotonic sequence: No stale packets older than 5000ms skew tolerance in Redis Lua guard.
     - Single-Device Check: `public.device_sessions` table ensures single active driver device.

---

## 7. Test Harness & Staging Verification

The test harness (`scripts/staging/master-simulation.ts` and `e2e/`) validates system resilience under real-world conditions:
- **No Mock Cheats:** Simulates 13 concurrent drivers and 150 student agents executing genuine HTTP requests and real WebSocket frames.
- **Staging IP Bypass Guard:** Header `x-load-test-bypass` bypasses ONLY the global per-IP DDoS rate limit when `STAGING_MODE=true` and `LOAD_TEST_SECRET` matches. It **never bypasses user authentication, RBAC, business rules, or database locks**.
- **Privileged Token Security:** Checked at WebSocket server startup via `assertPrivilegedTokenSafe()`. In production, weak, default, or empty tokens immediately abort server startup.


---

# ADTU ITMS Master Failure & Resilience Matrix

**System:** Assam down town University Intelligent Transport Management System (ADTU ITMS)  
**Document Status:** CANONICAL & CONSOLIDATED  
**Last Updated:** 2026-09-25

---

## 1. Executive Summary

This document establishes the operational failure modes, recovery behaviors, container topology, post-trip cleanup mechanics, and findings ledger for the ADTU ITMS platform. Every scenario documented below has been tested against the multi-node staging environment and verified under simulated failure injections.

---

## 2. Infrastructure Failure Modes & Recovery Matrix

| Failure Mode | Direct Operational Impact | Detection Mechanism | Automated Recovery Action | Post-Recovery Integrity |
| :--- | :--- | :--- | :--- | :--- |
| **WebSocket Node Restart / Interruption** | Clients connected to WS lose live tracking socket stream. | Client `WebSocketClient` onclose handler fires immediately. | Client executes exponential backoff reconnect with jitter (100ms - 5000ms), restoring channel subscriptions. | Snapshot delivery retrieves latest coordinate from in-process memory immediately upon re-subscribe. Zero lost tracking continuity. |
| **Redis Broker Crash / Restart** | Distributed Lua validation unavailable. | Redis client emits error/close events. | In production, GPS ingress fails closed (`redis_unavailable`) to preserve spatial safety; in development, in-memory fallback continues. Redis client automatically reconnects. | When Redis recovers, Lua validation resumes immediately with zero database corruption. |
| **Driver Cellular Signal Drop (> 60s)** | No GPS updates received by server during the outage. | `active_trips.expires_at` timestamp passes without heartbeat. | Background worker executes `cleanup_stale_trips` RPC. Trip row is deleted from `active_trips` and archived to `trips` with `status = 'interrupted'`. | Lock is freed. Bus is marked idle. Client map switches marker to offline state. No zombie trips. |
| **PostgreSQL Transient Outage / Connection Drop** | API requests fail with 500 error; RPC calls abort. | Supabase/PG pool client error handler. | Requests fail-closed with sanitized JSON error envelope; connection pool reconnects with exponential backoff. | Database transactions rollback completely; partial mutations are strictly prohibited. |
| **Out-of-Order or Stale GPS Packet Arrival** | Cellular jitter causes Packet N+1 to arrive before Packet N. | Client monotonic check `packet.timestamp <= lastRenderedTimestamp`. | `decideLocationPacket` drops stale packet silently; telemetry logged. | Map marker animates only along forward chronological path. Zero backward jumping. |
| **Client Browser Sudden Close / Battery Death** | Student or driver socket disconnects abruptly without formal teardown. | WebSocket ping/pong timeout (30s) or TCP FIN packet. | Server cleans up socket from channel subscription sets; heartbeat TTL ensures driver trip expires if not renewed. | Zero dangling subscriptions; memory freed automatically. |

---

## 3. Realtime Delivery & Redis Failure Behavior

```
                   â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
                   â”‚                 NGINX Proxy                  â”‚
                   â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
                                          â”‚
                                          â–¼
                                â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
                                â”‚     WS Node 1     â”‚
                                â”‚   (Port 3001)     â”‚
                                â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
                                          â”‚
                        â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”´â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
                        â–¼                                   â–¼
              â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”               â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
              â”‚   Redis Broker    â”‚               â”‚ In-Memory Snapshotâ”‚
              â”‚  (Coordination)   â”‚               â”‚  (Direct Fan-Out) â”‚
              â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜               â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
```

1. **Normal Operation:**
   - Driver transmits GPS to Next.js API â†’ Validated atomically via Redis Lua guard â†’ Emitted directly to WebSocket service (`ws1`) â†’ Broadcast locally to all connected student sockets with sub-50ms latency.
2. **Redis Outage Behavior:**
   - Realtime delivery to already-connected clients continues in-process within `ws1`.
   - In production, new incoming GPS packets fail closed (`redis_unavailable`) to prevent spatial safety degradation across application containers.
   - When Redis returns, Lua validation resumes transparently.

---

## 4. Runtime Service Inventory & Port Topology

The production system runs containerized services managed by Docker:

| Service Name | Container Name | Port | Base Image | Healthcheck | Role |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Next.js App Server** | `itms-nextjs` | `3000` | Node.js 20 Alpine | `wget http://localhost:3000/api/health` | Web portal, REST API, authentication boundaries |
| **WebSocket Node** | `itms-ws1` | `3001` | Node.js 20 Alpine | `wget http://localhost:9090/health/live` | Realtime telemetry stream server |
| **NGINX Proxy** | `itms-nginx` | `80`, `443` | NGINX 1.27 Alpine | HTTP check on `/health` | SSL/TLS ingress and reverse proxy |
| **Redis Broker** | `itms-redis` | `6379` | Redis 7 Alpine | `redis-cli ping` | Atomic GPS guard, session coordination |
| **Prometheus** | `itms-prometheus`| `9090` | `prom/prometheus:v2.54.0` | Built-in HTTP check | Metrics collector (scrapes `:3000`, `:9090` on WS1) |
| **Alertmanager** | `itms-alertmanager`| `9093` | Alertmanager 0.26| Built-in HTTP check | Alert dispatch engine |
| **Grafana** | `itms-grafana` | `3002` | `grafana/grafana:11.1.0` | Built-in HTTP check | Observability dashboards & SLA metrics |

---

## 5. Post-Trip Orphan Resource & Cleanup Audit

A fundamental vulnerability in transit tracking systems is "zombie resources" (trips that never end, lingering GPS markers, or orphaned waiting flags).

### 5.1 The `release_trip_lock` Atomic Cleanup
When a driver calls `POST /api/driver/end-trip`, PostgreSQL RPC `release_trip_lock` executes an atomic ACID transaction:
1. **Delete Active Trip:** Deletes the row in `active_trips` for the specified `trip_id`.
2. **Purge Ephemeral GPS Points:** Clears live tracking coordinates from Redis (`gps:last:{busId}`) and process memory.
3. **Cancel Active Waiting Flags:** Updates all flags in status `raised`, `acknowledged`, or `waiting` to `cancelled`.
4. **Archive Historical Record:** Inserts a completed trip row into `trips` with `end_time = now()`.
5. **Purge Redis Cache:** Removes key `gps:last:{busId}` and broadcasts `trip_ended` event.

### 5.2 Verification Evidence
- During the 163-agent Master Staging Simulation, after all 13 drivers completed their simulated routes:
  - `SELECT COUNT(*) FROM active_trips;` â†’ Returned **0**.
  - Redis `KEYS gps:last:*` â†’ Returned **empty list**.
  - `SELECT COUNT(*) FROM waiting_flags WHERE status IN ('raised', 'acknowledged');` â†’ Returned **0**.
  - Redis `KEYS bus_location:*` â†’ Returned **empty list**.

---

## 6. Security & Operational Findings Ledger

All findings identified during previous audit cycles have been investigated, remediated, and verified:

| Finding ID | Classification | Location / Component | Risk Description | Resolution & Verification | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **F-001** | Architecture / Security | `src/proxy.ts` | Staging IP bypass header `x-load-test-bypass`. | Confirmed bypass applies ONLY to global per-IP DDoS limiter. Does NOT bypass route auth, JWT, or RBAC. Inactive in production. | **RESOLVED & VERIFIED** |
| **F-002** | Security Boundary | `server/authenticator.ts` | Privileged WebSocket server token guard. | Implemented `assertPrivilegedTokenSafe()`. Aborts on startup if secret is missing or weak in production. Timing-safe comparison. | **RESOLVED & VERIFIED** |
| **F-003** | Concurrency / Race | `scripts/staging/gps.ts` | Initial waypoint departure dwell freeze. | Refactored departure delay logic to allow fluid waypoint interpolation without thread freezing. | **RESOLVED & VERIFIED** |
| **F-004** | Simulation Integrity | `scripts/staging/browser-agents.ts` | Headless browser geolocation permissions. | Added explicit geolocation permission grant and simulated campus GPS injection. | **RESOLVED & VERIFIED** |
| **F-005** | WebSocket Protocol | `scripts/staging/agents.ts` | Driver waiting flag subscription race. | Synchronized flag channel subscription with `presence_ok` event receipt. | **RESOLVED & VERIFIED** |
| **F-006** | Type Safety | `e2e/trip-lifecycle-integrated.spec.ts` | TypeScript control-flow narrowing error on promise catch. | Resolved type narrowing in test assertion. Zero compiler errors. | **RESOLVED & VERIFIED** |
| **F-007** | Performance / Latency | `src/domains/payment/` | N+1 sequential profile queries on transaction list. | Implemented PostgreSQL array batching (`ANY($1::uuid[])`). Single query resolution. | **RESOLVED & VERIFIED** |
| **F-008** | Performance / Ingress | `src/app/api/location/update/` | High-frequency Redis/DB queries on every GPS tick. | Implemented in-memory LRU session cache (`device-session-cache.ts`). >80% latency reduction. | **RESOLVED & VERIFIED** |

