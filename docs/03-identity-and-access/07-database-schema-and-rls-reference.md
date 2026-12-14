# Identity, RBAC & Ops Spine Database Schema, RLS Policies & Stored Procedures (Forensic Truth)

**Module:** User Identities, Roles, Moderator Bitmasks, Row-Level Security Policies & Admin Functions  
**File Authority:** `supabase/COMPLETE_SCHEMA.sql`, `supabase/migrations/`  
**Security Gate:** OWASP ASVS V4 (Access Control), PostgreSQL Row-Level Security (`ENABLE ROW LEVEL SECURITY`)  

---

# PART 1: Database Schema, Constraints, RLS Policies & Stored Procedures (Identity & Ops Spine)

### 1.1 Sub-Domain Architecture & Exact Execution Pipeline

The identity, staff management, fleet assignment, notifications, and security audit systems are rooted in PostgreSQL 16 schemas with Row-Level Security (RLS) and atomic PL/pgSQL stored procedures.

```
+-------------------------------------------------------------------------------------------------------------+
|                                    IDENTITY, RBAC & OPS PERSISTENCE SPINE                                   |
+-------------------------------------------------------------------------------------------------------------+
                                                       |
        [ Client Request / Staff Action ]              |          [ Driver Bus QR Scan / Check-In ]
                       |                               |                          |
                       v                               |                          v
         auth.users / public.users                     |          acquire_trip_lock(p_trip_id, ...)
                       |                               |                          |
       +---------------+---------------+               |        +-----------------+-----------------+
       | Role Checking via             |               |        | Check bus status:                 |
       | public.user_has_role(uid, r)  |               |        | inactive OR maintenance -> REJECT |
       +---------------+---------------+               |        +-----------------+-----------------+
                       |                               |                          |
       +---------------+---------------+               |        +-----------------+-----------------+
       | Split Profile Resolution:     |               |        | Stale Opposite-Shift Sweeper:     |
       | - student_profiles            |               |        | start_time < NOW() - 4 hours AND  |
       | - driver_profiles             |               |        | LOWER(shift) <> LOWER(p_shift)    |
       | - moderator_profiles          |               |        | -> Archives to driver_trip_history|
       | - admin_profiles              |               |        +-----------------+-----------------+
       +---------------+---------------+               |                          |
                       |                               |        +-----------------+-----------------+
                       v                               |        | Atomic Lock INSERT:               |
       Row-Level Security (RLS) Gates                  |        | active_trips                      |
       - Self-Read: uid = auth.uid()                   |        | Sets driver_profiles:             |
       - Admin/Mod Full Read Access                    |        | trip_active = true, active_trip_id|
       - Parameterized SQL Enforcement                 |        +-----------------+-----------------+
                       |                               |                          |
                       |                               |                          v
        [ Notification Ingress ]                       |         [ Driver Journey End / Heartbeat Expiry ]
                       |                               |                          |
                       v                               |                          v
             public.notifications                      |         end_trip_atomically(p_trip_id, ...)
                       |                               |                          |
       +---------------+---------------+               |        +-----------------+-----------------+
       | Target Types:                 |               |        | Row Lock active_trips FOR UPDATE  |
       | - all_users, all_role         |               |        | DELETE FROM active_trips          |
       | - route, specific_users       |               |        | Reset driver_profiles:            |
       | Recipient & Read Arrays:      |               |        | trip_active=false, active_trip=NUL|
       | recipient_ids TEXT[], read_by |               |        | Write driver_trip_history with    |
       +---------------+---------------+               |        | status & ended_reason             |
                       |                               |        +-----------------------------------+
                       v                               |
             public.audit_events                       |
         (Append-Only Security Log)                    |
```

---

### 1.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Entities / Functions | Callers | Callees | State / Invariants Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `supabase/COMPLETE_SCHEMA.sql` | `public.users`, `public.student_profiles`, `public.driver_profiles`, `public.moderator_profiles`, `public.admin_profiles`, `public.unauth_users`, `public.buses`, `public.driver_trip_history`, `public.notifications`, `public.audit_events`, `public.fcm_tokens`, `acquire_trip_lock`, `end_trip_atomically`, `assign_drivers_atomically`, `user_has_role` | Supabase Migration Runner, Backend APIs, Cron Jobs | PostgreSQL Native Execution Engine | `users`, `driver_profiles`, `buses`, `active_trips`, `driver_trip_history`, `notifications`, `audit_events` |
| `src/domains/audit/repositories/audit.repository.pg.ts` | `pgInsertAuditEvent`, `pgQueryAuditEvents` | `audit.service.pg.ts` | PostgreSQL (`public.audit_events`) | `public.audit_events` |
| `src/domains/audit/services/audit.service.pg.ts` | `createAuditEvent`, `queryAuditEvents`, `SYSTEM_ACTOR` | Admin/Mod APIs, Cron Workers, Security Gateways | `pgInsertAuditEvent` | Appends immutable record to `audit_events` |

---

### 1.3 Method-by-Method Low-Level Walkthrough

1. **`public.users` Table Definition:**
   Primary identity table. Contains `uid` (matching Firebase UID), `email`, `name`, `role` (`'admin' | 'moderator' | 'driver' | 'student'`), `created_at`, `updated_at`, and `last_login_at`. Governed by trigger `update_updated_at_column()`.
2. **`public.driver_profiles` (Operational Relief Pool Schema):**
   Contains driver attributes: `uid`, `full_name`, `phone`, `license_number`, `employee_id`, `bus_id` (NULLABLE), `route_id` (NULLABLE), `status` (`'active' | 'inactive' | 'suspended' | 'reserved'`), `is_reserved`, `trip_active` (BOOLEAN), and `active_trip_id` (TEXT NULL). Drivers are **never locked to shifts**; any active driver can operate any bus via QR check-in.
3. **`public.buses` (Primary Driver Attribution Schema):**
   Stores vehicle capacity and configuration: `capacity`, `morning_load`, `evening_load`, `current_members`, `route_id`, `status` (`'active' | 'inactive' | 'maintenance'`), `primary_driver_uid`, `driver_uid`, and `driver_name`. `primary_driver_uid` stores the vehicle's default driver for off-duty display and 1-tap start trip default.
4. **`acquire_trip_lock` RPC:**
   - Validates vehicle status: `IF v_bus_status IN ('inactive', 'maintenance') THEN RETURN ... error`.
   - Cleans up stale opposite-shift locks: if another driver ran `Morning` shift >4 hours ago and didn't close it, automatically archives that trip into `driver_trip_history` (`ended_reason = 'completed_stale'`), clears the previous driver's `trip_active` flag, and grants the lock to the new driver.
   - Updates `driver_profiles` with `trip_active = true, active_trip_id = p_trip_id`.
5. **`end_trip_atomically` RPC (Driver-Only Exclusivity & Heartbeat Auto-Reap):**
   - External force-ending by staff has been deprecated and disabled (`/api/fleet/force-end-trip` returns HTTP 403 Forbidden). Only the assigned driver may conclude their own active trip; unresponsive or abandoned trips are automatically reaped by the server heartbeat expiry and stale opposite-shift sweeper.
   - Accepts `p_trip_id`, `p_bus_id`, optional `p_driver_id`, `p_min_duration_seconds`, and `p_ended_reason` (`'completed' | 'cancelled' | 'short_trip' | 'completed_stale'`).
   - Removes row from `active_trips` atomically within an ACID transaction.
   - Clears `driver_profiles.trip_active = false, active_trip_id = NULL`.
   - Records trip entry in `driver_trip_history` with exact duration, status, and reason.
6. **`assign_drivers_atomically` RPC:**
   - Enforces Active Trip Mutation Guard: rejects reassignment with HTTP 409 if any target bus or driver is currently in `active_trips`.
   - Atomically updates `buses.primary_driver_uid`, `buses.driver_uid`, `buses.driver_name`, and `driver_profiles.bus_id`.

---

### 1.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Operation | PostgreSQL Queries | Redis Commands | External APIs | Network Latency Overhead |
| :--- | :--- | :--- | :--- | :--- |
| Driver QR Check-In (`acquire_trip_lock`) | 4 queries (1 SELECT FOR UPDATE, 1 Opposite-shift archive, 1 stale delete, 1 INSERT) in 1 ACID transaction | 1 lock command (Redlock optional) | 0 | ~8-12ms |
| Driver Self-Concluded End Trip (`end_trip_atomically`) | 3 queries (1 SELECT FOR UPDATE, 1 DELETE active_trips, 1 INSERT driver_trip_history, 1 UPDATE driver_profiles) | 0 | 0 | ~6-10ms |
| External Force-End Attempt (`/api/fleet/force-end-trip`) | 0 DB queries (HTTP 403 Forbidden - Driver Exclusivity Guard) | 0 | 0 | <1ms |
| Driver Roster Reassignment (`assign_drivers_atomically`) | 2 active_trips checks + N SELECT FOR UPDATE + N UPDATE buses + M UPDATE driver_profiles (1 ACID tx) | 0 | 0 | ~15-25ms |
| Audit Event Append (`createAuditEvent`) | 1 INSERT (`public.audit_events`) | 0 | 0 | ~4-6ms |

---

---

