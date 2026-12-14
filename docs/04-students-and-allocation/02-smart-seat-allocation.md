# Smart Seat Allocation, Stop Capacity Discovery & Fleet Rostering Engine (Forensic Truth)

**Module:** Route/Stop Capacity Discovery, Alternative Bus Recommendation & Multi-Bus Fleet Allocation  
**File Authority:** `src/app/api/routes/[id]/buses/route.ts`, `src/app/api/fleet/assign-drivers/route.ts`, `src/app/api/fleet/assign-routes/route.ts`  
**Database Transactions:** `assign_drivers_atomically`, `assign_routes_atomically`  

---

# PART 3: Route, Stop & Bus Capacity Discovery — The "Full Bus / Single-Bus Stop / Alternative Bus" Resolution Engine

---

### 3.1 Sub-Domain Architecture & Exact Execution Pipeline

The Bus Capacity Discovery & Alternative Bus Resolution Engine bridges the static geographic definition of transit corridors (`routes` and their sequential stop definitions) with the dynamic, shift-partitioned passenger loads of the physical fleet (`buses`). It evaluates seat availability during two distinct lifecycle phases:
1. **Prospective Applicant Discovery (Client Wizard / Pre-Submission):** As an applicant chooses a Route, Stop, and Shift in the onboarding wizard, the client initiates asynchronous evaluation via `checkCapacityForApplication` (`POST /api/buses/capacity`).
2. **Administrative Staging & Approval (Admin/Moderator Decision Gate):** When reviewing submitted applications in `/admin/applications` or `/moderator/applications`, the system re-verifies capacity in real-time. If the assigned bus has filled up between submission and review, the UI invokes `AlternativeBusPicker.tsx` to allow the admin to stage an alternative bus serving that stop before committing.

#### Chronological Execution Trace & Pipeline

```
[ Applicant / Wizard UI ]
       │
       │ 1. Select Route, Stop Name, Shift
       ▼
[ checkCapacityForApplication ] (src/lib/bus-capacity-checker.ts)
       │
       │ 2. HTTP POST /api/buses/capacity { routeId, stop_name, busId?, shift }
       ▼
[ POST /api/buses/capacity ] (src/app/api/buses/capacity/route.ts)
       │
       ├─► 3. verifyApiAuth(request) -> extract auth.uid
       ├─► 4. applyRateLimit(uid:buses-capacity-check, RateLimits.READ)
       ├─► 5. getCachedRoutes() [30s in-memory TTL]
       │       └─ Filter routes whose stops[] match stop_name (case-insensitive trim)
       │          => matchingRouteIds
       ├─► 6. getCachedBuses() [30s in-memory TTL]
       │       └─ Filter buses matching matchingRouteIds
       │       └─ Filter buses by shift compatibility (areShiftsCompatible)
       │          => candidateBuses
       ├─► 7. Compute available seats per bus:
       │       totalCapacity = bus.capacity
       │       shiftLoad = getShiftLoad(bus, normalizedShift)
       │       availableSeats = totalCapacity - shiftLoad
       │       isFull = availableSeats <= 0
       │       Sort buses: availableSeats DESC
       │
       ├─► 8. Determine primaryBus:
       │       selectedBusId ? matchingBuses.find(id) : (matchingBuses.find(routeId) || matchingBuses[0])
       │
       ├─► 9. Filter alternativeBuses:
       │       matchingBuses.filter(bus != primaryBus && availableSeats > 0)
       │
       ▼
[ Decision Branching ]
       │
       ├─────────────────────────────────┬─────────────────────────────────┬─────────────────────────────────┐
       ▼                                 ▼                                 ▼                                 ▼
[ Case 1: Primary Available ]    [ Case 2: Bus Full, Alt Exists ]   [ Case 3: Bus Full, Single Stop ] [ Case 4: No Buses Match Stop ]
• isFull: false                  • isFull: true                     • isFull: true                    • isFull: false
• hasAlternatives: boolean       • hasAlternatives: true            • hasAlternatives: false          • hasAlternatives: false
• canProceed: true               • canProceed: true                 • canProceed: true (CRITICAL!)    • canProceed: true
• needsCapacityReview: false     • needsCapacityReview: true        • needsCapacityReview: true       • needsCapacityReview: true
• reassignmentReason: 'no_issue' • reassignmentReason:              • reassignmentReason:             • message: "No buses found..."
                                    'bus_full_alternatives_exist'      'bus_full_only_option'
```

#### Sequence & Atomicity Trace: The "Full Bus" and "Single-Bus Stop" Scenarios

```
Scenario A: Selected Bus Full, Alternative Buses Exist
Applicant Stop: "Khanapara" | Shift: "Morning"
Primary Bus: Bus 04 (Capacity: 50, Morning Load: 50 -> Available: 0) -> FULL
Alternative Bus: Bus 08 (Capacity: 50, Morning Load: 38 -> Available: 12) -> Serves "Khanapara"

1. POST /api/buses/capacity returns:
   {
     selectedBus: { busId: "bus_04", isFull: true, availableSeats: 0 },
     alternativeBuses: [{ busId: "bus_08", isFull: false, availableSeats: 12 }],
     hasAlternatives: true,
     canProceed: true,
     needsCapacityReview: true,
     reassignmentReason: "bus_full_alternatives_exist"
   }
2. Applicant proceeds and submits application. Form stores:
   needs_capacity_review = true, has_alternative_buses = true, reassignment_reason = 'bus_full_alternatives_exist'
3. Admin views application in /admin/applications:
   UI flags that Bus 04 is full. Admin clicks "Approve" -> AlternativeBusPicker modal opens automatically.
4. Admin selects Bus 08:
   Admin approval calls /api/applications/approve with { overrideBusId: "bus_08" }.
5. Approval proceeds atomically on Bus 08.

-----------------------------------------------------------------------------------------------------------------------

Scenario B: Selected Bus Full, Single-Bus Stop (No Other Bus Serves Stop)
Applicant Stop: "Sonapur Outpost" | Shift: "Morning"
Primary Bus: Bus 12 (Capacity: 45, Morning Load: 45 -> Available: 0) -> FULL
Alternative Buses: NONE (Bus 12 is the only bus assigned to Route 09, and no other route stops at Sonapur Outpost).

1. POST /api/buses/capacity returns:
   {
     selectedBus: { busId: "bus_12", isFull: true, availableSeats: 0 },
     alternativeBuses: [],
     hasAlternatives: false,
     canProceed: true,            <--- APPLICANT IS NOT BLOCKED FROM SUBMITTING!
     needsCapacityReview: true,
     requiresAdminNotification: true,
     reassignmentReason: "bus_full_only_option",
     message: "The bus (Bus 12) for your stop is currently full and this is the only bus serving this stop. Your application will be reviewed by the managing team for seat availability after submission."
   }
2. Application is submitted and persists with:
   needs_capacity_review = true, has_alternative_buses = false, reassignment_reason = 'bus_full_only_option'
3. Admin Review & Lockout Reality:
   When Admin attempts to approve this applicant WITHOUT expanding bus capacity:
   a. POST /api/applications/approve calls db.rpc('approve_application') -> acquires lock.
   b. Calls db.rpc('identity_activate_student_with_capacity', { p_bus_id: 'bus_12', p_shift: 'Morning', ... }).
   c. Inside identity_activate_student_with_capacity, PostgreSQL checks:
        v_current_morning >= v_bus_capacity
      Since 45 >= 45, RPC aborts and raises exception: 'Bus bus_12 is at full capacity (45/45)'.
   d. application.service.ts catches error:
        catch (err: any) {
          await db.rpc('release_application_lock', { p_application_id: id });
          return { success: false, error: err.message };
        }
   e. The application remains in 'submitted' state with lock released.
   f. Resolution Options for Admin:
      - Admin manually increases capacity on Bus 12 in /admin/buses.
      - Admin reassigns another existing student off Bus 12 to create an empty seat via Smart Allocation.
      - Admin re-routes another bus to include "Sonapur Outpost".
```

---

### 3.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Components | Callers (Who calls it) | Callees (What it calls) | Database Tables / Caches Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `src/lib/bus-capacity-checker.ts` | `checkBusCapacity`, `checkCapacityForApplication`, `createOverloadNotification`, `createNearCapacityNotification` | Application Form Wizard, Admin/Moderator UI, Client hooks | `fetch('/api/buses/capacity')`, `fetch('/api/notifications/create')` | Client-side utility; reads Next.js API endpoints. |
| `src/app/api/buses/capacity/route.ts` | `GET`, `POST` | `src/lib/bus-capacity-checker.ts`, Application wizard components | `verifyApiAuth`, `applyRateLimit`, `fleet.service.checkBusCapacity`, `route.service.getAll`, `fleet.service.getAllBuses`, `shift-utils` | In-memory 30s cache (`cachedRoutes`, `cachedBuses`); reads `public.buses`, `public.routes`. |
| `src/components/smart-allocation/AlternativeBusPicker.tsx` | `AlternativeBusPicker` (React Dialog Component) | Admin Application Review Table, Moderator Application Review | `Dialog`, `Badge`, `Button`, `motion`, `sonner.toast`, `normalizeShift` | UI component; invokes `onSelect(busId)` prop to submit approval with `overrideBusId`. |
| `src/lib/utils/application-eligibility.ts` | `computeFutureEligibleApproval`, `resolveApplicationType`, `isApprovalEligible`, `getUpcomingStatus`, `isUpcomingApplication`, `resolveEligibleApprovalAtCreation`, `deriveCreationCategorisation` | `application.service.ts`, `application.repository.pg.ts`, Application submission & approval routes | `deadline-computation.ts` | Pure business logic; computes and verifies future session eligibility dates. |
| `src/domains/seat/services/seat-assignment.service.ts` | `getCapacity`, `assignSeat`, `releaseSeat`, `findAlternativeBuses`, `validateAssignment` | Application domain, Allocation domain, Admin APIs | `seat.repository.ts` | Thin domain orchestration layer. |
| `src/domains/seat/repositories/seat.repository.ts` | `getBusCapacity`, `incrementCapacity`, `decrementCapacity`, `findAlternatives`, `validateAssignment` | `seat-assignment.service.ts` | `fleet.service`, `route.service`, `shift-utils` | Delegates directly to `fleet.service` and `route.service` against PostgreSQL `buses` and `routes`. |
| `src/domains/fleet/services/fleet.service.ts` | `checkBusCapacity`, `incrementBusCapacity`, `decrementBusCapacity`, `getAllBuses`, `getBusById`, `invalidateBusCache` | Seat domain, Bus APIs, Cron jobs | `fleet.repository.pg.ts` | In-memory fleet cache (2-min TTL: `allBusesCache`, `busByIdCache`); queries `public.buses`. |

---

### 3.3 Method-by-Method Low-Level Walkthrough

#### 1. `checkCapacityForApplication` (`src/lib/bus-capacity-checker.ts`)
- **Signature:** `async function checkCapacityForApplication(routeId: string, stop_name: string, selectedBusId?: string, shift?: string): Promise<CapacityCheckResult>`
- **Control Flow:**
  1. Calls `getAuthHeaders()` to extract Bearer JWT from Firebase Client Auth (`auth?.currentUser?.getIdToken()`).
  2. Issues `fetch('/api/buses/capacity', { method: 'POST', body: JSON.stringify({ routeId, stop_name, busId: selectedBusId, shift }) })`.
  3. If response is not OK or throws network error, fails open with:
     ```json
     {
       "selectedBus": null,
       "isFull": false,
       "alternativeBuses": [],
       "hasAlternatives": false,
       "canProceed": true,
       "message": "Unable to check bus capacity. Please proceed with application.",
       "requiresAdminNotification": false,
       "needsCapacityReview": false,
       "isNearCapacity": false,
       "capacityPercentage": 0
     }
     ```
  4. If successful, parses JSON payload returned by `POST /api/buses/capacity`.

#### 2. `POST /api/buses/capacity` (`src/app/api/buses/capacity/route.ts`)
- **Signature:** `export async function POST(request: NextRequest): Promise<NextResponse>`
- **Control Flow & Branching:**
  1. `verifyApiAuth(request)`: Returns `401 Unauthorized` if invalid session.
  2. `applyRateLimit(uid: 'buses-capacity-check', RateLimits.READ)`: Returns `429 Too Many Requests` if burst exceeded.
  3. Parse body: extracts `routeId`, `stop_name`, `busId` (`selectedBusId`), `shift`.
  4. Validation: If `!routeId || !resolved_stop_name`, returns `400 Bad Request`.
  5. Fetch routes via `getCachedRoutes()` (30-second memory cache).
  6. Filters routes where `route.stops` contains an item matching `resolved_stop_name` (case-insensitive string trim comparison on `stop.stop_name || stop.name`).
  7. If `matchingRouteIds.length === 0`:
     - Returns `200 OK` with `canProceed: true`, `needsCapacityReview: true`, `requiresAdminNotification: true`, `message: 'No buses found for this stop. Your application will be reviewed by the managing team.'`
  8. Fetch buses via `getCachedBuses()` (30-second memory cache).
  9. Filters buses whose `routeId` is in `matchingRouteIds`.
  10. Shift Compatibility Filter: Calls `areShiftsCompatible(shift, bus.shift || 'Both')`. Morning-only buses are rejected for Evening applicants; Evening-only buses are rejected for Morning applicants; 'Both' is compatible with all shifts.
  11. Maps candidates to capacity objects:
      - `totalCapacity = bus.capacity || 0`
      - `shiftLoad = getShiftLoad(bus, normalizedShift)` (evaluates `bus.morning_load` or `bus.evening_load`)
      - `availableSeats = totalCapacity - shiftLoad`
      - `isFull = availableSeats <= 0`
      - Sorts descending by `availableSeats`.
  12. Resolves `primaryBus`:
      - If `selectedBusId` specified, finds in matching buses.
      - Otherwise, finds matching bus with `routeId === body.routeId`, falling back to `matchingBuses[0]`.
  13. Computes `isNearCapacity = currentCapacityPercentage > 95`.
  14. Computes `alternativeBuses = matchingBuses.filter(bus => bus.busId !== primaryBus.busId && bus.availableSeats > 0)`.
  15. **Critical Branch - Primary Bus Full:**
      - If `primaryBus.isFull` AND `alternativeBuses.length > 0`:
        - Returns `reassignmentReason: 'bus_full_alternatives_exist'`, `hasAlternatives: true`, `needsCapacityReview: true`, `canProceed: true`.
      - If `primaryBus.isFull` AND `alternativeBuses.length === 0` (**Single-Bus Stop / Capacity Exhausted**):
        - Returns `reassignmentReason: 'bus_full_only_option'`, `hasAlternatives: false`, `needsCapacityReview: true`, `canProceed: true`, `requiresAdminNotification: true`.
  16. **Primary Bus Has Capacity:**
      - Returns `reassignmentReason: 'no_issue'`, `isFull: false`, `canProceed: true`, `needsCapacityReview: false`.

#### 3. `AlternativeBusPicker` (`src/components/smart-allocation/AlternativeBusPicker.tsx`)
- **Signature:** `export default function AlternativeBusPicker(props: AlternativeBusPickerProps): JSX.Element`
- **State & Props:**
  - Props: `applicantName`, `applicantStopName`, `applicantShift`, `currentBus`, `alternatives`, `onSelect: (busId: string) => Promise<void>`, `onClose: () => void`.
  - State: `selectedBusId` (string | null), `submitting` (boolean).
- **Control Flow:**
  1. Computes `shift = normalizeShift(applicantShift)`.
  2. Sorts `alternatives` by remaining free seats in descending order.
  3. Renders full-screen modal with warning: `"${currentBus.busNumber} is at full capacity (${currentBus.capacity}/${currentBus.capacity})"`.
  4. Renders alternative bus cards displaying:
     - Bus Number & Route Name.
     - Shift Badge & Available seats badge (Emerald if >5 seats, Amber if <=5).
     - Progress bar showing current shift load percentage (Green <70%, Amber 70-90%, Red >90%).
  5. On user click, invokes `handleSelect(bus.id)`:
     - Sets `selectedBusId = bus.id`, `submitting = true`.
     - Calls parent `onSelect(bus.id)`.
     - If approval rejects, catches error, displays toast notification via Sonner, and unlocks UI.

#### 4. `findAlternatives` (`src/domains/seat/repositories/seat.repository.ts`)
- **Signature:** `export async function findAlternatives(stop_name: string, routeId: string, shift: string, preFetchedBuses?: any[], preFetchedRoutes?: any[]): Promise<{ success: boolean; alternativeBuses?: any[]; message: string; adminAlert?: boolean }>`
- **Control Flow:**
  1. Reuses pre-fetched buses and routes or queries `fleetService.getAllBuses()` and `routeService.getAll()`.
  2. Finds routes passing through `stop_name`.
  3. Excludes current `routeId` (`if (bus.routeId === routeId) return false`).
  4. Checks shift compatibility and available seats (`shiftLoad < bus.capacity`).
  5. Returns structured alternatives array or flags `adminAlert: true` if all buses serving the area are exhausted.

---

### 3.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Execution Context | PostgreSQL Queries / RPCs Executed | Redis Commands | External Network Calls | Latency Profile |
| :--- | :--- | :--- | :--- | :--- |
| **(a) Cold Cache (First Request / Cache Expired)** | 2 queries: `SELECT * FROM routes`, `SELECT * FROM buses` | 0 | 1 Firebase Auth token verification (`verifyApiAuth`) | ~45ms - 85ms |
| **(b) Warm Cache (< 30s after previous check)** | 0 queries (Served entirely from `cachedRoutes` and `cachedBuses` module memory) | 0 | 1 Firebase Auth token verification (`verifyApiAuth`) | ~3ms - 8ms |
| **(c) Concurrency / Bus Full with Alternatives Exist** | 0 queries (Warm cache) | 0 | 1 Firebase Auth token verification | ~5ms |
| **(d) Concurrency / Single-Bus Stop Full (No Alternatives)** | 0 queries (Warm cache) | 0 | 1 Firebase Auth token verification + optional client-side `createOverloadNotification` call to `/api/notifications/create` (writes 1 row to `notifications`) | ~6ms (API) + ~40ms (notification) |
| **(e) Admin Approval Capacity Rejection (Locked Collision)** | 2 RPCs: `approve_application` (locks row), `identity_activate_student_with_capacity` (fails with capacity exception), 1 compensation RPC: `release_application_lock` | 0 | 0 | ~35ms |

---

---



---

# PART 9: Fleet, Route & Driver Rostering Allocation (`BusRouteAllocationTab`, `DriverReassignmentTab` & Temporary Assignments)

---

### 9.1 Sub-Domain Architecture & Exact Execution Pipeline

The Fleet, Route, and Driver Allocation sub-domain governs operational transit resource binding: assigning buses to routes, assigning and swapping drivers across buses, reserving relief operators, and modifying route stop topology. 

#### 1. Architectural Model & 2026-09 Decoupling Reality
Historically, the system maintained static foreign keys (`buses.driver_uid` and `driver_profiles.bus_id` / `driver_profiles.route_id`). In September 2026, the physical schema was re-architected:
- **Dynamic Operational Driver Binding:** Real-time driver-to-bus coupling is established dynamically via physical QR scans and PostgreSQL row locks in `public.active_trips` (`trip_id`, `bus_id`, `driver_id`, `route_id`, `shift`).
- **Static Administrative Roster / Reservation:** The administrative driver roster manages operator duty readiness via `driver_profiles.is_reserved` and `driver_profiles.status` (`'active'` vs. `'reserved'`). The driver-to-bus intent is maintained in client-side staging and permanently committed to the immutable audit table `public.reassignment_logs` (`type = 'driver_reassignment'`).
- **Bus-to-Route Topology Binding:** `public.buses` maintains a physical foreign key to `public.routes.id` (`buses.route_id` and denormalized `buses.route_name`). Changes to bus route assignments are committed via `assign_routes_atomically`.

```
========================================================================================================================
FLEET, ROUTE & DRIVER ALLOCATION EXECUTION & DISPATCH PIPELINE
========================================================================================================================

                                  ADMIN / MODERATOR DISPATCH CONSOLE
                                                  |
                  +-------------------------------+-------------------------------+
                  |                                                               |
     [DriverReassignmentTab]                                           [BusRouteAllocationTab]
                  |                                                               |
    1. Select Driver + Target Bus                                     1. Multi-Select Fleet Buses
    2. Optional Shift Slot Prompt                                     2. Target Canonical Route Selection
    3. Client Staging (`stagedAssignments`)                            3. Client Staging (`stagedAssignments`)
    4. Net Reduction Algorithm:                                       4. Net Reduction Algorithm:
       `computeNetAssignments(staged, snapshot)`                          `computeNetRouteAssignments(staged, snapshot)`
                  |                                                               |
    HTTP POST /api/fleet/assign-drivers                               HTTP POST /api/fleet/assign-routes
    [Bearer Token / Moderator Perm: canReassign]                      [Bearer Token / Moderator Perm: canReassign]
                  |                                                               |
    Phase 1: Pre-validate driver UIDs (read-only)                     Phase 1: Pre-validate route IDs & active status
                  |                                                               |
    Phase 2: RPC `assign_drivers_atomically`                          Phase 2: RPC `assign_routes_atomically`
      - Acquire `FOR UPDATE` on each `buses` row                     - Acquire `FOR UPDATE` on each `buses` row
      - Abort 409 if any bus deleted                                   - Verify optimistic concurrency:
      - Update `driver_profiles` SET:                                    `v_current IS NOT DISTINCT FROM prev_route_id`
          `is_reserved = v_is_reserved`,                               - Abort 409 on bus deleted or route conflict
          `status = CASE WHEN v_is_reserved                             - Update `buses` SET:
                     THEN 'reserved' ELSE 'active' END`                    `route_id = new_route_id`,
                  |                                                       `route_name = new_route_name`
                  |                                                               |
    Phase 3: Audit Logging (Non-blocking)                             Phase 3: Audit Logging (Non-blocking)
      - Insert `reassignment_logs`                                    - Insert `reassignment_logs`
      - Write `createAuditEvent` ('drivers_reassigned')                 - Write `createAuditEvent` ('routes_reassigned')
                  |                                                               |
    UI Refresh: Re-fetch drivers & buses                              UI Refresh: Re-fetch buses & routes
========================================================================================================================
```

---

#### 2. Critical Operational Conflicts & Mismatch Analysis

##### A. Driver Reassignment During Active Trip
- **Scenario:** Driver A is operating Bus 01 with a live trip recorded in `public.active_trips`. An admin opens `DriverReassignmentTab` and moves Driver A to "Reserved" or assigns Driver A to Bus 02.
- **Codebase Reality:**
  - Neither `POST /api/fleet/assign-drivers` nor the PL/pgSQL RPC `assign_drivers_atomically` queries `public.active_trips`.
  - The RPC updates `driver_profiles.is_reserved` and `driver_profiles.status`.
  - **The active trip is NOT aborted, terminated, or orphaned.** The three-way lock in `public.active_trips` (`bus_id`, `driver_id`, `route_id`) remains intact. Real-time telematics ingestion continues to accept GPS frames from Driver A's mobile client.
  - The active trip completes normally when Driver A calls `/api/trips/end` or when `cleanup_stale_locks` reaps the trip if heartbeats cease for >600 seconds.

##### B. Bus-to-Route Reassignment with Enrolled Students
- **Scenario:** Bus 01 is currently assigned to Route 1 ("Beltola Corridor") with 42 enrolled students (`morning_load = 42`). An admin uses `BusRouteAllocationTab` to reassign Bus 01 to Route 4 ("Khanapara Corridor").
- **Codebase Reality:**
  - `POST /api/fleet/assign-routes` calls `assign_routes_atomically`.
  - The RPC updates `buses.route_id = 'route_4'` and `buses.route_name = 'Khanapara Corridor'`.
  - **`public.student_profiles` is NOT updated or inspected.**
  - The 42 students retain `student_profiles.bus_id = 'bus_01'`, `route_id = 'route_1'`, and their original Beltola corridor `stop_name`.
  - **Mismatched State:** A database inconsistency is introduced where `student_profiles.route_id != buses.route_id`. When student arrival pings or corridor projection engines run, the student's stop cannot be found on Bus 01's new route geometry.

##### C. Route Stop Deletion with Enrolled Students
- **Scenario:** An admin navigates to `/admin/routes/edit/[id]` and deletes a stop (e.g., "Six Mile") from Route 1, then saves the route via `PUT /api/routes/[id]/update`. Active students have `student_profiles.stop_name = 'Six Mile'`.
- **Codebase Reality:**
  - `PUT /api/routes/[id]/update` takes `updatedRouteData.stops`, computes `totalStops`, and executes `routeService.update(id, updated)`.
  - The update replaces `public.routes.stops` JSON array in PostgreSQL and invalidates the route cache (`clearRouteCache(id)`).
  - **No foreign key or constraint exists on `student_profiles.stop_name`.**
  - The students continue to hold `stop_name = 'Six Mile'`, but "Six Mile" no longer exists in `routes.stops`. When `route-alignment-engine.ts` or client ETA hooks evaluate the student, distance calculations fail to find a matching stop coordinate.

##### D. Lowering Bus Capacity Below Active Load
- **Scenario:** Bus 01 has `capacity = 50`, `morning_load = 45`, and `evening_load = 40`. An admin attempts to update Bus 01's capacity to 35 via `PUT /api/buses/update`.
- **Codebase Reality:**
  - `PUT /api/buses/update` lines 74–81 execute an explicit sanity gate:
    ```typescript
    if (newCapacity > 0) {
        if (inputMorning > newCapacity) {
            return NextResponse.json({ success: false, error: `Morning count (${inputMorning}) exceeds bus capacity (${newCapacity}).` }, { status: 400 });
        }
        if (inputEvening > newCapacity) {
            return NextResponse.json({ success: false, error: `Evening count (${inputEvening}) exceeds bus capacity (${newCapacity}).` }, { status: 400 });
        }
    }
    ```
  - The request is **blocked immediately with HTTP 400 Bad Request**. The capacity reduction cannot be committed until students are reassigned off the bus.
  - In addition, `PUT /api/buses/update` lines 96–98 check:
    ```typescript
    if (oldBusData.activeTripId) {
        return NextResponse.json({ success: false, error: 'Cannot update bus configuration during an active trip.' }, { status: 400 });
    }
    ```
    Bus metadata updates are completely forbidden while a vehicle is actively in transit.

---

### 9.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Components | Callers (Who calls it) | Callees (What it calls) | Database Tables / Caches Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `src/components/smart-allocation/DriverReassignmentTab.tsx` | `DriverReassignmentTab` (forwardRef) | `src/app/admin/smart-allocation/page.tsx`, `src/app/moderator/smart-allocation/page.tsx` | `computeNetAssignments`, `validateStagingPreCheck`, `POST /api/fleet/assign-drivers` | In-memory staging state; exports CSV |
| `src/components/smart-allocation/BusRouteAllocationTab.tsx` | `BusRouteAllocationTab` (forwardRef) | `src/app/admin/smart-allocation/page.tsx`, `src/app/moderator/smart-allocation/page.tsx` | `computeNetRouteAssignments`, `validateRouteStagingPreCheck`, `POST /api/fleet/assign-routes` | In-memory staging state; exports CSV |
| `src/app/api/fleet/assign-drivers/route.ts` | `POST` | `DriverReassignmentTab.tsx`, `src/app/moderator/driver-assignment/page.tsx` | `verifyApiAuth`, `requireModeratorPermission`, `rpc('assign_drivers_atomically')`, `createAuditEvent` | `public.driver_profiles`, `public.buses` (row lock), `public.reassignment_logs`, `public.audit_events` |
| `src/app/api/fleet/assign-routes/route.ts` | `POST` | `BusRouteAllocationTab.tsx`, `src/app/moderator/route-allocation/page.tsx` | `verifyApiAuth`, `requireModeratorPermission`, `rpc('assign_routes_atomically')`, `createAuditEvent` | `public.buses`, `public.reassignment_logs`, `public.audit_events` |
| `supabase/COMPLETE_SCHEMA.sql` (Lines 1715–1752) | `assign_drivers_atomically` | `POST /api/fleet/assign-drivers` | PostgreSQL PL/pgSQL engine | `public.buses` (FOR UPDATE), `public.driver_profiles` |
| `supabase/COMPLETE_SCHEMA.sql` (Lines 1754–1776) | `assign_routes_atomically` | `POST /api/fleet/assign-routes` | PostgreSQL PL/pgSQL engine | `public.buses` (FOR UPDATE & UPDATE) |
| `src/lib/services/net-assignment-types.ts` | `computeNetAssignments`, `validateStagingPreCheck`, `createBusLabel` | `DriverReassignmentTab.tsx`, `assign-drivers` | Pure TypeScript algorithms | In-memory calculation only |
| `src/lib/services/net-route-assignment-types.ts` | `computeNetRouteAssignments`, `validateRouteStagingPreCheck`, `formatBusLabel` | `BusRouteAllocationTab.tsx`, `assign-routes` | Pure TypeScript algorithms | In-memory calculation only |
| `src/app/api/buses/update/route.ts` | `PUT` | `src/app/admin/buses/edit/[id]/page.tsx` | `getBusById`, `updateBus`, `getUserById`, `requireModeratorPermission` | `public.buses` |
| `src/app/api/routes/[id]/update/route.ts` | `PUT` | `src/app/admin/routes/edit/[id]/page.tsx` | `routeService.update`, `clearRouteCache`, `requireModeratorPermission` | `public.routes`, local memory cache |
| `src/domains/route/services/route.service.ts` | `getAll`, `getById`, `update`, `remove`, `create`, `invalidateRouteCache` | Route API endpoints, Bus services | `routeRepository` | In-memory 5-min cache (`allRoutesCache`, `routeByIdCache`), `public.routes` |
| `src/domains/route/services/route-alignment-engine.ts` | `haversineMeters`, `projectPointToSegment`, `RouteCorridorProjection` | GPS Pipeline, Telematics Ingestion, Bus Proximity Engine | Pure mathematical projection | None |

---

### 9.3 Method-by-Method Low-Level Walkthrough

#### 1. `POST /api/fleet/assign-drivers`
- **Endpoint:** `POST /api/fleet/assign-drivers`
- **Access Control:** Bearer token required. Roles allowed: `'admin'`, `'moderator'`. If moderator, calls `requireModeratorPermission(auth, 'drivers', 'canReassign')`.
- **Payload Contract:**
  ```typescript
  interface AssignDriversBody {
      netChanges: Array<{
          busId: string;
          busLabel: string;
          prevAssignedDriverId: string | null;
          newAssignedDriverId: string | null;
      }>;
      driverFinalState: Array<{
          driverId: string;
          driverName: string;
          finalBusId: string | null;
          finalRouteId: string | null;
          isReserved: boolean;
      }>;
      stagingSnapshot?: unknown[];
      actorInfo?: { name: string; role: string; label?: string };
  }
  ```
- **Execution Steps:**
  1. If `netChanges` is empty, immediately returns `{ success: true, updatedBuses: [], updatedDrivers: [] }`.
  2. **Phase 1 (Pre-validation):** Extracts all `driverId`s from `driverFinalState`. Queries `driver_profiles` where `uid IN (driverIds)`. If any driver ID is missing from PostgreSQL, aborts with HTTP 409 Conflict: `"Driver {name} has been deleted"`.
  3. **Phase 2 (Atomic RPC Commit):** Formats payload for `assign_drivers_atomically`:
     ```typescript
     const busUpdates = netChanges.map(c => ({
         bus_id: c.busId,
         bus_label: c.busLabel,
         prev_driver_uid: c.prevAssignedDriverId,
         new_driver_uid: c.newAssignedDriverId,
     }));
     const driverUpdates = driverFinalState.map(d => ({
         driver_uid: d.driverId,
         new_bus_id: d.finalBusId,
         new_route_id: d.finalRouteId,
         is_reserved: d.isReserved,
     }));
     const { data: rpcResult, error: rpcError } = await supabase.rpc('assign_drivers_atomically', {
         p_bus_updates: busUpdates,
         p_driver_updates: driverUpdates,
     });
     ```
  4. If `rpcError` occurs, returns HTTP 500. If `!rpcResult.success`, returns HTTP 409 with error details.
  5. **Phase 3 (Audit Trail & Telemetry):**
     - Generates `operationId = driver_reassignment_{timestamp}_{uuid}`.
     - Inserts structured document into `public.reassignment_logs` containing before/after changes for every affected bus and driver.
     - Calls non-blocking `createAuditEvent({ action: 'drivers_reassigned', category: 'reassignments', severity: 'medium' })`.
  6. Returns HTTP 200 with `{ success: true, updatedBuses, updatedDrivers }`.

---

#### 2. PL/pgSQL RPC: `assign_drivers_atomically(p_bus_updates JSONB, p_driver_updates JSONB)`
- **Security:** `SECURITY DEFINER SET search_path = public`.
- **Execution Steps:**
  1. Iterates over `p_bus_updates`. For each bus record:
     ```sql
     PERFORM 1 FROM buses WHERE id = v_bus_rec->>'bus_id' FOR UPDATE;
     IF NOT FOUND THEN
         RETURN jsonb_build_object('success', false, 'error', 'Bus ' || COALESCE(v_bus_rec->>'bus_label', v_bus_rec->>'bus_id') || ' has been deleted', 'status', 409);
     END IF;
     ```
     Acquires exclusive row locks on all target buses to prevent concurrent deletions or mutations.
  2. Iterates over `p_driver_updates`:
     ```sql
     v_is_reserved := COALESCE((v_driver_rec->>'is_reserved')::boolean, false);
     UPDATE driver_profiles SET
         is_reserved = v_is_reserved,
         status = CASE WHEN v_is_reserved THEN 'reserved' ELSE 'active' END,
         updated_at = NOW()
     WHERE uid = v_driver_rec->>'driver_uid';
     ```
  3. Returns `{ success: true, updatedBuses: [...], updatedDrivers: [...] }`.

---

#### 3. `POST /api/fleet/assign-routes`
- **Endpoint:** `POST /api/fleet/assign-routes`
- **Access Control:** Bearer token required. Roles: `'admin'`, `'moderator'`. If moderator, checks `canReassign` on `'buses'`.
- **Payload Contract:**
  ```typescript
  interface AssignRoutesBody {
      netChanges: Array<{
          busId: string;
          busLabel: string;
          prevRouteId: string | null;
          newRouteId: string;
          newRouteName: string;
      }>;
      stagingSnapshot?: unknown[];
      actorInfo?: { name: string; role: string; label?: string };
  }
  ```
- **Execution Steps:**
  1. If `netChanges` is empty, returns `{ success: true, updatedBuses: [] }`.
  2. **Phase 1 (Pre-validation):** Extracts distinct `newRouteId`s. Queries `public.routes` for `id, status`.
     - If any route does not exist: aborts with HTTP 404 `"Route {name} ({id}) not found"`.
     - If any route has `status === 'inactive'`: aborts with HTTP 400 `"Route {name} is not active"`.
  3. **Phase 2 (Atomic RPC Commit):** Formats payload and invokes `assign_routes_atomically`:
     ```typescript
     const busUpdates = netChanges.map(c => ({
         bus_id: c.busId,
         bus_label: c.busLabel,
         prev_route_id: c.prevRouteId,
         new_route_id: c.newRouteId,
         new_route_name: c.newRouteName,
     }));
     const { data: rpcResult, error: rpcError } = await supabase.rpc('assign_routes_atomically', {
         p_bus_updates: busUpdates,
     });
     ```
  4. **Phase 3 (Audit Trail):**
     - Inserts into `public.reassignment_logs` (`type: 'route_reassignment'`) with before/after `route_id` and `route_name`.
     - Calls `createAuditEvent({ action: 'routes_reassigned', category: 'reassignments' })`.
  5. Returns HTTP 200 with `{ success: true, updatedBuses }`.

---

#### 4. PL/pgSQL RPC: `assign_routes_atomically(p_bus_updates JSONB)`
- **Security:** `SECURITY DEFINER SET search_path = public`.
- **Optimistic Concurrency & Lock Acquisition:**
  ```sql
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
      v_updated_buses := array_append(v_updated_buses, v_bus_rec->>'bus_id');
  END LOOP;
  ```
  - Note: Prevents dirty overwrites by validating `v_current IS NOT DISTINCT FROM prev_route_id`. If another admin re-routed the bus in the interim, the commit is rejected with HTTP 409 Conflict.

---

### 9.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Scenario | PostgreSQL Queries / RPCs | Redis Commands | External Network Calls |
| :--- | :--- | :--- | :--- |
| **Driver Reassignment Commit (`N` buses, `M` drivers)** | **3 Calls:**<br>1. `SELECT uid FROM driver_profiles WHERE uid IN (...)`<br>2. `rpc('assign_drivers_atomically')` (acquires `N` row locks `FOR UPDATE` on `buses`, updates `M` rows in `driver_profiles`)<br>3. `INSERT INTO reassignment_logs` | 0 | 0 (Audit event runs via internal `createAuditEvent`) |
| **Route Reassignment Commit (`N` buses)** | **3 Calls:**<br>1. `SELECT id, status FROM routes WHERE id IN (...)`<br>2. `rpc('assign_routes_atomically')` (acquires `N` row locks `FOR UPDATE` on `buses`, updates `N` rows in `buses`)<br>3. `INSERT INTO reassignment_logs` | 0 | 0 |
| **Bus Configuration Update (`PUT /api/buses/update`)** | **3 Calls:**<br>1. `SELECT * FROM buses WHERE id = ...`<br>2. `SELECT id FROM buses WHERE bus_number = ... AND id != ...`<br>3. `UPDATE buses SET ... WHERE id = ...` | 0 | 1 Firebase Admin call (`verifyIdToken`) |
| **Route Definition Update (`PUT /api/routes/[id]/update`)** | **1 Call:**<br>1. `UPDATE routes SET ... WHERE id = ...` | 0 | 0 (Invalidates in-memory local cache) |
| **Concurrency / Conflict Rejection (Stale `prev_route_id`)** | **2 Calls:**<br>1. `SELECT id, status FROM routes WHERE id IN (...)`<br>2. `rpc('assign_routes_atomically')` -> aborts on conflict check, zero rows updated | 0 | 0 |

---

---

#### 2. `src/app/api/fleet/assign-routes/route.ts` (Full Production Code)
```typescript
import { createAuditEvent,type AuditActorRole } from '@/domains/audit';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { getSupabaseServer } from '@/lib/supabase-server';
import crypto from 'crypto';
import { NextRequest,NextResponse } from 'next/server';

/**
 * POST /api/fleet/assign-routes
 *
 * Commits net route-assignment changes to PostgreSQL via an atomic RPC.
 * Replaces the Firestore transaction in net-route-assignment-service.ts commitNetRouteChanges().
 *
 * The RPC acquires FOR UPDATE locks on all affected rows, verifies optimistic
 * concurrency, and applies all updates atomically. No TOCTOU race window.
 */

interface RouteChange {
    busId: string;
    busLabel: string;
    prevRouteId: string | null;
    newRouteId: string;
    newRouteName: string;
}

interface AssignRoutesBody {
    netChanges: RouteChange[];
    stagingSnapshot?: unknown[];
    actorInfo?: { name: string; role: string; label?: string };
}

export async function POST(req: NextRequest) {
    try {
        const auth = await verifyApiAuth(req, ['admin', 'moderator']);
        if (!auth.authenticated) return auth.response;

        const permissionDenied = await requireModeratorPermission(auth, 'buses', 'canReassign');
        if (permissionDenied) return permissionDenied;

        const body: AssignRoutesBody = await req.json();
        const { netChanges, stagingSnapshot, actorInfo } = body;

        if (!netChanges || netChanges.length === 0) {
            return NextResponse.json({ success: true, updatedBuses: [] });
        }

        const supabase = getSupabaseServer();

        // ── Phase 1: Pre-validate routes exist and are active (read-only) ──
        const routeIds = [...new Set(netChanges.map(c => c.newRouteId))];
        const { data: routeRows, error: routeErr } = await supabase
            .from('routes')
            .select('id, status')
            .in('id', routeIds);

        if (routeErr) {
            return NextResponse.json({ success: false, message: `Failed to read routes: ${routeErr.message}` }, { status: 500 });
        }

        const routeMap = new Map((routeRows || []).map((r: any) => [r.id, r]));
        for (const change of netChanges) {
            const routeRow = routeMap.get(change.newRouteId);
            if (!routeRow) {
                return NextResponse.json({
                    success: false,
                    message: `Route ${change.newRouteName} (${change.newRouteId}) not found`,
                }, { status: 404 });
            }
            if (routeRow.status === 'inactive') {
                return NextResponse.json({
                    success: false,
                    message: `Route ${change.newRouteName} is not active`,
                }, { status: 400 });
            }
        }

        // ── Phase 2: Atomic commit via RPC ──
        const busUpdates = netChanges.map(c => ({
            bus_id: c.busId,
            bus_label: c.busLabel,
            prev_route_id: c.prevRouteId,
            new_route_id: c.newRouteId,
            new_route_name: c.newRouteName,
        }));

        const { data: rpcResult, error: rpcError } = await supabase
            .rpc('assign_routes_atomically', {
                p_bus_updates: busUpdates,
            });

        if (rpcError) {
            return NextResponse.json({ success: false, message: `RPC failed: ${rpcError.message}` }, { status: 500 });
        }

        if (!rpcResult?.success) {
            const status = rpcResult?.status || 409;
            return NextResponse.json({
                success: false,
                message: rpcResult?.error || 'Assignment failed',
                conflictDetails: rpcResult?.error,
            }, { status });
        }

        const updatedBuses: string[] = rpcResult.updatedBuses || [];

        // ── Phase 3: Audit log (non-blocking) ──
        try {
            const operationId = `route_reassignment_${Date.now()}_${crypto.randomUUID().substring(0, 8)}`;
            const actorLabel = actorInfo?.label || `${auth.name || 'Admin'} (${auth.role})`;

            let summary = `Committed ${updatedBuses.length} route assignment(s)`;
            if (netChanges.length === 1) {
                const bc = netChanges[0];
                const prev = bc.prevRouteId ? bc.busLabel : 'No Route';
                summary = `Reassigned ${bc.busLabel}: ${prev} → ${bc.newRouteName}`;
            }

            const changes = netChanges.map(bc => ({
                docPath: `buses/${bc.busId}`,
                collection: 'buses',
                docId: bc.busId,
                before: { route_id: bc.prevRouteId },
                after: { route_id: bc.newRouteId, route_name: bc.newRouteName },
            }));

            await supabase.from('reassignment_logs').insert([{
                operation_id: operationId,
                type: 'route_reassignment',
                actor_id: auth.uid,
                actor_label: actorLabel,
                status: 'committed',
                summary,
                changes,
                meta: {
                    busesAffected: updatedBuses,
                    stagingSnapshot: stagingSnapshot || [],
                },
            }]);
        } catch (auditError) {
            console.error('Audit log write failed (non-critical):', auditError);
        }

        void createAuditEvent({
            action: 'routes_reassigned',
            actor_id: auth.uid,
            actor_name: actorInfo?.label || auth.name || 'Unknown',
            actor_role: (auth.role as AuditActorRole) || 'admin',
            target_id: updatedBuses[0] || '',
            target_type: 'bus',
            target_name: '',
            category: 'reassignments',
            summary: `Reassigned ${updatedBuses.length} bus(es) to new routes`,
            severity: 'medium',
            metadata: { updatedBuses },
        });

        return NextResponse.json({ success: true, updatedBuses });

    } catch (error: any) {
        console.error('assign-routes error:', error);
        return NextResponse.json({ success: false, message: error.message || 'Internal error' }, { status: 500 });
    }
}
```

---

#### 3. `supabase/COMPLETE_SCHEMA.sql` (Lines 1715–1776)
```sql
CREATE OR REPLACE FUNCTION assign_drivers_atomically(
    p_bus_updates JSONB, p_driver_updates JSONB
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_bus_rec JSONB; v_driver_rec JSONB; v_is_reserved BOOLEAN;
    v_updated_buses TEXT[] := '{}'; v_updated_drivers TEXT[] := '{}';
BEGIN
    -- NOTE (2026-09): static bus↔driver binding columns (buses.driver_uid,
    -- driver_profiles.bus_id/route_id) were dropped by design — driver↔bus
    -- binding is dynamic via active_trips (QR scan + trip lock). This RPC now
    -- commits the reservation side (is_reserved/status) atomically and
    -- validates that referenced buses still exist. Bus-side driver_uid intent
    -- is preserved in reassignment_logs audit only.
    FOR v_bus_rec IN SELECT * FROM jsonb_array_elements(p_bus_updates) LOOP
        PERFORM 1 FROM buses WHERE id = v_bus_rec->>'bus_id' FOR UPDATE;
        IF NOT FOUND THEN
            RETURN jsonb_build_object('success', false, 'error', 'Bus ' || COALESCE(v_bus_rec->>'bus_label', v_bus_rec->>'bus_id') || ' has been deleted', 'status', 409);
        END IF;
    END LOOP;

    FOR v_bus_rec IN SELECT * FROM jsonb_array_elements(p_bus_updates) LOOP
        v_updated_buses := array_append(v_updated_buses, v_bus_rec->>'bus_id');
    END LOOP;

    FOR v_driver_rec IN SELECT * FROM jsonb_array_elements(p_driver_updates) LOOP
        v_is_reserved := COALESCE((v_driver_rec->>'is_reserved')::boolean, false);
        UPDATE driver_profiles SET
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
        v_updated_buses := array_append(v_updated_buses, v_bus_rec->>'bus_id');
    END LOOP;

    RETURN jsonb_build_object('success', true, 'updatedBuses', to_jsonb(v_updated_buses));
END;
$$;
```

---

#### 4. `src/app/api/buses/update/route.ts` (Full Production Code)
```typescript
import { getBusById,updateBus } from '@/domains/fleet';
import { getUserById } from '@/domains/identity';
import * as routeService from '@/domains/route';
import { adminAuth } from '@/lib/firebase-admin';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { getSupabaseServer } from '@/lib/supabase-server';
import { headers } from 'next/headers';
import { NextResponse } from 'next/server';

export async function PUT(request: Request) {
    try {
        const authHeader = (await headers()).get('authorization');
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
        }

        const token = authHeader.substring(7);
        const decodedToken = await adminAuth.verifyIdToken(token);

        // Check if user is admin or moderator via PostgreSQL (canonical source of truth)
        const user = await getUserById(decodedToken.uid);
        if (!user || !['admin', 'moderator'].includes(user.role)) {
            return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
        }

        const permissionDenied = await requireModeratorPermission(
            { uid: user.id || decodedToken.uid, role: user.role } as any,
            'buses',
            'canEdit'
        );
        if (permissionDenied) return permissionDenied;

        const body = await request.json();
        const { busId, busNumber, color, capacity, driverUID, routeId, shift, load, status } = body;

        if (!busId) {
            return NextResponse.json({ success: false, error: 'Bus ID is required' }, { status: 400 });
        }

        // Fetch old bus data from PostgreSQL
        const oldBusData = await getBusById(busId);
        if (!oldBusData) {
            return NextResponse.json({ success: false, error: 'Bus not found' }, { status: 404 });
        }

        // ---------------------------------------------------------
        // 1. Calculate Loads & Capacity Logic
        // ---------------------------------------------------------
        const inputMorning = load?.morningCount !== undefined ? parseInt(load.morningCount) : oldBusData.load?.morningCount || 0;
        const inputEvening = load?.eveningCount !== undefined ? parseInt(load.eveningCount) : oldBusData.load?.eveningCount || 0;

        const newCurrentMembers = inputMorning + inputEvening;
        const newCapacity = capacity ? parseInt(capacity) : (oldBusData.capacity || 0);

        // A. Bus Number Uniqueness Check (Must be unique in PostgreSQL)
        if (busNumber && busNumber !== oldBusData.busNumber) {
            const supabase = getSupabaseServer();
            const { data: duplicateBus } = await supabase
                .from('buses')
                .select('id')
                .eq('bus_number', busNumber)
                .neq('id', busId)
                .maybeSingle();

            if (duplicateBus) {
                return NextResponse.json({
                    success: false,
                    error: `Bus Number "${busNumber}" is already in use by another bus.`
                }, { status: 400 });
            }
        }

        // C. Capacity Check (per-shift model)
        if (newCapacity > 0) {
            if (inputMorning > newCapacity) {
                return NextResponse.json({ success: false, error: `Morning count (${inputMorning}) exceeds bus capacity (${newCapacity}).` }, { status: 400 });
            }
            if (inputEvening > newCapacity) {
                return NextResponse.json({ success: false, error: `Evening count (${inputEvening}) exceeds bus capacity (${newCapacity}).` }, { status: 400 });
            }
        }

        // D. Shift Validation
        const newShift = shift || oldBusData.shift;
        if (newShift === 'Morning' && inputEvening > 0) {
            return NextResponse.json({ success: false, error: `Cannot set shift to "Morning" while ${inputEvening} students are assigned to the Evening slot.` }, { status: 400 });
        }
        if (newShift === 'Evening' && inputMorning > 0) {
            return NextResponse.json({ success: false, error: `Cannot set shift to "Evening" while ${inputMorning} students are assigned to the Morning slot.` }, { status: 400 });
        }

        // ---------------------------------------------------------
        // 2. Active Trip Guard
        // ---------------------------------------------------------
        if (oldBusData.activeTripId) {
            return NextResponse.json({ success: false, error: 'Cannot update bus configuration during an active trip.' }, { status: 400 });
        }

        // ---------------------------------------------------------
        // 3. Route Logic
        // ---------------------------------------------------------
        const newRouteId = routeId || oldBusData.routeId;
        const routeChanged = routeId && routeId !== oldBusData.routeId;
        let routeData = null;

        if (routeChanged) {
            routeData = await routeService.getById(newRouteId);
            if (!routeData) {
                return NextResponse.json({ success: false, error: `Route "${newRouteId}" not found in canonical routes.` }, { status: 404 });
            }
        }

        // 3. Update Bus in PostgreSQL
        const busUpdates: any = {};
        if (busNumber) busUpdates.busNumber = busNumber;
        if (color) busUpdates.color = color;
        if (capacity) busUpdates.capacity = newCapacity;
        if (status) busUpdates.status = status;
        if (shift) busUpdates.shift = newShift;
        busUpdates.load = { morningCount: inputMorning, eveningCount: inputEvening };
        busUpdates.currentMembers = newCurrentMembers;
        if (routeId) {
            busUpdates.routeId = routeId;
        }

        await updateBus(busId, busUpdates);

        return NextResponse.json({ success: true, message: 'Bus updated successfully' });

    } catch (error: any) {
        console.error('Update bus error:', error);
        return NextResponse.json({ success: false, error: 'An unexpected error occurred' }, { status: 500 });
    }
}
```

---

#### 5. `src/app/api/routes/[id]/update/route.ts` (Full Production Code)
```typescript
import * as routeService from '@/domains/route';
import { clearRouteCache } from '@/lib/profile-service';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { NextResponse } from 'next/server';

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await verifyApiAuth(request, ['admin', 'moderator']);
    if (!auth.authenticated) return auth.response;

    const permissionDenied = await requireModeratorPermission(auth, 'routes', 'canEdit');
    if (permissionDenied) return permissionDenied;

    const { id } = await params;

    if (!id) {
      return NextResponse.json({ error: 'Route ID is required' }, { status: 400 });
    }

    const updatedRouteData = await request.json();

    const updated = {
      ...updatedRouteData,
      totalStops: Array.isArray(updatedRouteData.stops) ? updatedRouteData.stops.length : 0,
      updatedAt: new Date().toISOString()
    };

    const success = await routeService.update(id, updated);

    if (!success) {
      return NextResponse.json({ error: 'Route not found or update failed' }, { status: 404 });
    }

    clearRouteCache(id);

    return NextResponse.json(updated);
  } catch (error) {
    console.error('Error updating route:', error);
    return NextResponse.json({ error: 'Failed to update route' }, { status: 500 });
  }
}
```

---

