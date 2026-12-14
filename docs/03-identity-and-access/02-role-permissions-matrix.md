# Role-Based Access Control (RBAC), Moderator Permission Matrix & Audit System (Forensic Truth)

**Module:** 6-Category Moderator Bitmasks (26 Flags), 60s LRU Cache, Realtime Session Eviction (`4401`) & University Audit Logs  
**File Authority:** `src/lib/security/moderator-permissions.ts`, `src/lib/types/moderator-permissions.ts`, `src/app/api/moderators/[id]/permissions/route.ts`, `server/authenticator.ts`  
**Database Tables:** `moderator_profiles`, `audit_events`  

### 4.2 Realtime WebSocket Session Eviction (`4401` / `role_invalidate`)
When an admin revokes or suspends a moderator's role/permissions, `server/redis-broadcast.ts` receives the `role_invalidate` / `itms:roles:invalidate` event, evicts the user's cached entry in `server/authenticator.ts` (90s token cache), and closes active WebSocket connections with close code **`4401`** so the client cannot continue receiving live telemetry.

# PART 4: Granular 6-Category Moderator RBAC Matrix, 60s LRU Cache & Instant Session Eviction (`4401`)

### 4.1 Sub-Domain Architecture & Exact Execution Pipeline

Moderators hold granular operational permissions divided into 6 distinct categories: `students`, `drivers`, `buses`, `routes`, `applications`, and `payments`.

```
Staff Request (with Bearer Token)
            │
            ▼
      withSecurity
            │
      Is role === 'moderator'?
            │
    ┌───────┴───────┐
   YES              NO ──> Proceed with standard role checks
    │
    ▼
isModeratorActive(uid)
    │
  Checks 60s LRU cache (backed by moderator_profiles.status)
    │
    ├─> status !== 'active' ──> REJECT with HTTP 403 ("Account suspended or inactive")
    │
    └─> status === 'active' ──> Check specific permission
                                  │
                                  ├─> requireModeratorPermission(auth, 'students', 'canReassign')
                                  │     ├─> ALLOW: Execute handler
                                  │     └─> DENY: Return HTTP 403 ("Moderator permission not granted")
```

### 4.2 Realtime WebSocket Session Eviction (`4401` / `role_invalidate`)
When an admin revokes or suspends a moderator's role/permissions, `server/redis-broadcast.ts` receives the `role_invalidate` / `itms:roles:invalidate` event, evicts the user's cached entry in `server/authenticator.ts` (90s token cache), and closes active WebSocket connections with close code **`4401`** so the client cannot continue receiving live telemetry.

### 4.2 Realtime WebSocket Session Eviction (`4401` / `role_invalidate`)
When an admin revokes or suspends a moderator's role/permissions, `server/redis-broadcast.ts` receives the `role_invalidate` / `itms:roles:invalidate` event, evicts the user's cached entry in `server/authenticator.ts` (90s token cache), and closes active WebSocket connections with close code **`4401`** so the client cannot continue receiving live telemetry.



### 4.2 Realtime WebSocket Session Eviction (`4401` / `role_invalidate`)
When an admin revokes or suspends a moderator's role/permissions, `server/redis-broadcast.ts` receives the `role_invalidate` / `itms:roles:invalidate` event, evicts the user's cached entry in `server/authenticator.ts` (90s token cache), and closes active WebSocket connections with close code **`4401`** so the client cannot continue receiving live telemetry.

# PART 8: Minimal High-Value Audit System & Human-Friendly University Terminology Overhaul

### 8.1 Sub-Domain Architecture & Exact Execution Pipeline

The audit subsystem (`src/domains/audit/`) writes to an immutable, append-only PostgreSQL table: `public.audit_events`.
- Exposes ONLY `pgInsertAuditEvent` and `pgQueryAuditEvents`.
- Intentionally omits `update`, `delete`, and `upsert` methods.
- Overrides harsh administrative terms with human-friendly university terminology:
  * Replaces `"Blocked"` or `"Suspended"` with: `"Service expired — dashboard & live tracking restricted until renewal"`.

### 4.2 Realtime WebSocket Session Eviction (`4401` / `role_invalidate`)
When an admin revokes or suspends a moderator's role/permissions, `server/redis-broadcast.ts` receives the `role_invalidate` / `itms:roles:invalidate` event, evicts the user's cached entry in `server/authenticator.ts` (90s token cache), and closes active WebSocket connections with close code **`4401`** so the client cannot continue receiving live telemetry.

### 4.2 Realtime WebSocket Session Eviction (`4401` / `role_invalidate`)
When an admin revokes or suspends a moderator's role/permissions, `server/redis-broadcast.ts` receives the `role_invalidate` / `itms:roles:invalidate` event, evicts the user's cached entry in `server/authenticator.ts` (90s token cache), and closes active WebSocket connections with close code **`4401`** so the client cannot continue receiving live telemetry.

