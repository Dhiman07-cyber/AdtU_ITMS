# Fleet Operations, Route Topology & Mutation Safety Guards

## 1. Fleet & Route Schema (`supabase/COMPLETE_SCHEMA.sql`)

In PostgreSQL, vehicle inventory and route geometry are stored in **`public.buses`** and **`public.routes`** (stops are stored as a `JSONB` array on `routes`, rather than separate `stops` or `route_stops` tables):

- **`public.buses`**: `id`, `bus_number`, `registration_number`, `capacity`, `morning_load`, `evening_load`, `current_members`, `route_id`, `primary_driver_uid`, `driver_uid`, `driver_name`, `driver_device_session`, `status`.
- **`public.routes`**: `id`, `route_name`, `stops` (`JSONB` stop objects with `stopId`, `name`, `lat`, `lng`, sequence), `polyline` / canonical route geometry.

---

## 2. API-Enforced Mutation Safety Guards (`INV-FLEET-001` & `INV-FLEET-002`)

Rather than database triggers, fleet safety invariants are enforced in the Next.js API layer and atomic rostering RPCs:

1. **`INV-FLEET-001` (Active Trip Mutation Lock)**:
   - `PUT /api/buses/update` (`src/app/api/buses/update/route.ts`), `DELETE /api/buses/[id]` (`src/app/api/buses/[id]/route.ts`), and `assign_drivers_atomically` / `assign_routes_atomically` (`supabase/COMPLETE_SCHEMA.sql`) check `public.active_trips` before mutating or deleting a bus/driver/route assignment, returning **HTTP `409 Conflict`** if a trip is currently active.
   - `POST /api/fleet/force-end-trip` allows authorized admins/moderators to force-terminate a stranded active trip via `end_trip_atomically` + `evictAllBusRuntimeState`.
2. **`INV-FLEET-002` (Seat Capacity Downscaling Floor)**:
   - `PUT /api/buses/update` validates the new `capacity` against `morning_load` and `evening_load` (`GREATEST(morning_load, evening_load)`), returning **HTTP `409 Conflict`** if downscaling would overbook already-allocated commuters.
3. **Cascading Bus Cleanup (`deleteBusAndData`)**:
   - Implemented in `src/lib/cleanup-helpers.ts`, clearing dependent references and runtime caches safely when an inactive bus is decommissioned.

---

## 3. Geofenced Corridor & Route Alignment
- Official route stops and corridor polylines are used by `src/domains/route/services/route-alignment-engine.ts` and `src/domains/gps/services/stop-dwell.service.ts` (`processWaitingFlagsOnGpsTick`) for waiting-flag geofencing and client-side map marker alignment.
