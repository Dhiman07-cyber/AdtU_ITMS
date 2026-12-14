# Integrity Sweep, Self-Healing Seat Reconciliation & Audit Logging

## 1. Nightly Integrity Sweep (`/api/cron/integrity-sweep`)

The scheduled integrity sweep (`src/app/api/cron/integrity-sweep/route.ts`) runs nightly to detect and repair cross-table drift across `buses`, `student_profiles`, and `active_trips`.

---

## 2. Self-Healing Bus Load Reconciler (`adminReconcileBusLoads`)

Seat-load reconciliation is implemented in TypeScript by **`adminReconcileBusLoads()`** (`src/lib/services/admin-reconcile-bus-loads.ts`), invoked by `/api/cron/integrity-sweep`, `/api/cron/cleanup-expired-students` (when `isSeatReleaseAtSoftBlockEnabled()` is active), and manual `/api/admin/reconcile-bus-loads`:

- Counts active students on `public.student_profiles` without a stamped `seat_released_at`.
- Recomputes `morning_load`, `evening_load`, and `current_members` on `public.buses` (students with `shift = 'Both'` increment both `morning_load` and `evening_load`, preserving `current_members = morning_load + evening_load`).
- Persists corrected counters only for buses with detected drift.

---

## 3. Append-Only Audit Logging (`public.audit_events`)

All privileged administrative, moderator, and SRE actions are recorded in **`public.audit_events`** (`supabase/COMPLETE_SCHEMA.sql`):
- **Columns**: `action`, `category`, `severity`, `summary`, `actor_id`, `actor_name`, `actor_role`, `target_type`, `target_id`, `target_name`, `metadata`, `created_at`.
- **Repository Enforcement (`src/domains/audit/`)**: Exposes only `pgInsertAuditEvent` and `pgQueryAuditEvents` (no `update`, `delete`, or `upsert` methods).
