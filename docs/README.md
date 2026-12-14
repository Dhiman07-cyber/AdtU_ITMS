# ITMS Technical Documentation & System Manual

Welcome to the technical documentation for the **Assam down town University Intelligent Transport Management System (AdtU ITMS)**.

This repository powers real-time fleet tracking, student bus pass issuance, digital boarding pass validation, automated seat allocations, and payment renewals across the university's bus network.

---

## Developer Onboarding: Where Should I Start?

```
  1. Foundational Motivation & Systems Architecture -> docs/00 - Master Index & Reading Roadmap/README.md
       |                                               (Origin story, 2,000-commuter sizing, VPS audit, LLD)
       v
  2. Identity & Authentication ----------------------> docs/03-identity-and-access/01-auth-architecture.md
       |                                               (Firebase Auth + PostgreSQL 16 dual model, Edge proxy)
       v
  3. Trip Core Data Flow ----------------------------> docs/01-trip-lifecycle/01-architecture-and-dataflow.md
       |                                               (End-to-end trip start, three-way lock, student delivery)
       v
  4. GPS Ingress & Redis Lua Guard ------------------> docs/01-trip-lifecycle/02-gps-ingress-and-redis-guard.md
       |                                               (Bounds checking, jump detection, throttling, LUA_GPS_GUARD)
       v
  5. WebSocket Runtime ------------------------------> docs/01-trip-lifecycle/03-websocket-cluster.md
       |                                               (Wire protocol, session restoration, presence handshakes)
       v
  6. Distributed Locks & Cleanup --------------------> docs/01-trip-lifecycle/05-state-machine-and-cleanup.md
       |                                               (PostgreSQL RPCs, atomicity, and active trip locks)
       v
  7. Payments & Pass Renewals -----------------------> docs/02-payments-and-subscriptions/01-razorpay-lifecycle.md
       |                                               (Razorpay webhook verification and immutable ledger)
       v
  8. Observability & Operations ---------------------> docs/05-operations-and-observability/01-telemetry-and-metrics.md
                                                       (Prometheus scrape jobs, custom itms_* metrics, runbooks)
```

---

## Complete Documentation Index

### [00. Foundational Motivation, Capacity & VPS Engineering](./00%20-%20Master%20Index%20&%20Reading%20Roadmap/README.md)
- **[README.md](./00%20-%20Master%20Index%20&%20Reading%20Roadmap/README.md)**: Executive overview and navigation guide.
- **[01-origin-and-problem-statement.md](./00%20-%20Master%20Index%20&%20Reading%20Roadmap/01-origin-and-problem-statement.md)**: Real-world AdtU commuter context, morning rush, and stop-level accountability.
- **[02-scope-user-base-and-capacity-analysis.md](./00%20-%20Master%20Index%20&%20Reading%20Roadmap/02-scope-user-base-and-capacity-analysis.md)**: 5 stakeholder personas, 2,000-commuter sizing, and WebSocket fan-out math.
- **[03-infrastructure-audit-and-vps-cost-engineering.md](./00%20-%20Master%20Index%20&%20Reading%20Roadmap/03-infrastructure-audit-and-vps-cost-engineering.md)**: Vercel + Render + Supabase Free Tier boundaries vs co-located Docker Compose VPS.
- **[04-complete-system-components-and-justification.md](./00%20-%20Master%20Index%20&%20Reading%20Roadmap/04-complete-system-components-and-justification.md)**: Low-Level Design (LLD) across all core subsystems and failure scenarios.
- **[05-faculty-defense-and-architectural-validation.md](./00%20-%20Master%20Index%20&%20Reading%20Roadmap/05-faculty-defense-and-architectural-validation.md)**: ACID vs BASE, lease-based trip locks, backpressure, and 12 faculty Q&As.
- **[06-integration-seams-and-unification-roadmap.md](./00%20-%20Master%20Index%20&%20Reading%20Roadmap/06-integration-seams-and-unification-roadmap.md)**: The 4 unifying architectural glues and SRE unification roadmap.

### [01. Trip Lifecycle & Telematics Pipeline](./01-trip-lifecycle/README.md)
- **[README.md](./01-trip-lifecycle/README.md)**: Executive overview, state taxonomy, and operational flow.
- **[01-architecture-and-dataflow.md](./01-trip-lifecycle/01-architecture-and-dataflow.md)**: Start-trip initiation, three-way lock acquisition, and student live tracking.
- **[02-gps-ingress-and-redis-guard.md](./01-trip-lifecycle/02-gps-ingress-and-redis-guard.md)**: Authoritative GPS ingress, inline `LUA_GPS_GUARD`, and throttled persistence.
- **[03-websocket-cluster.md](./01-trip-lifecycle/03-websocket-cluster.md)**: Dedicated Node.js WebSocket runtime (WS1), handshake upgrade, room isolation, and FCM push alerting.
- **[04-gps-pipeline.md](./01-trip-lifecycle/04-gps-pipeline.md)**: Driver geolocation loop, Assam bounding box, and stop dwell stub architecture.
- **[05-state-machine-and-cleanup.md](./01-trip-lifecycle/05-state-machine-and-cleanup.md)**: FSM state transitions, `end_trip_atomically`, stale-lock reaper, and `evictAllBusRuntimeState`.
- **[06-nginx-and-networking.md](./01-trip-lifecycle/06-nginx-and-networking.md)**: NGINX reverse proxy, SSL termination, WebSocket upgrades, and deployment topology.
- **[07-waiting-flags-and-corridor-locks.md](./01-trip-lifecycle/07-waiting-flags-and-corridor-locks.md)**: Student waiting flags (`90m` expiry), driver HUD alerts, and corridor geofencing.
- **[08-database-schema-and-rpc-reference.md](./01-trip-lifecycle/08-database-schema-and-rpc-reference.md)**: `active_trips`, `driver_trip_history`, `waiting_flags`, and PL/pgSQL RPCs.
- **[09-chaos-hardening-and-verification-gates.md](./01-trip-lifecycle/09-chaos-hardening-and-verification-gates.md)**: 18-point chaos hardening, 24h endurance suite, and cross-pillar seams.
- **[10-gps-audit-and-route-alignment-reports.md](./01-trip-lifecycle/10-gps-audit-and-route-alignment-reports.md)**: Bus marker route alignment (`route-alignment-engine.ts`) and historical GPS audit baseline.

### [02. Payments & Subscriptions](./02-payments-and-subscriptions/README.md)
- **[README.md](./02-payments-and-subscriptions/README.md)**: Executive roadmap, 6 payment invariants, and bounded failure handling.
- **[01-razorpay-lifecycle.md](./02-payments-and-subscriptions/01-razorpay-lifecycle.md)**: Online checkout, dynamic pricing, HMAC SHA-256 signatures, and dual-path webhooks.
- **[02-ledger-and-renewals.md](./02-payments-and-subscriptions/02-ledger-and-renewals.md)**: Double-entry ledger immutability, `approve_renewal_with_seat`, refunds, and reconciliation.
- **[03-payment-query-audit-and-accounting.md](./02-payments-and-subscriptions/03-payment-query-audit-and-accounting.md)**: Quantitative accounting of SQL reads, writes, RPCs, and external HTTP calls.
- **[04-offline-challan-and-moderator-workflow.md](./02-payments-and-subscriptions/04-offline-challan-and-moderator-workflow.md)**: Offline bank challans, counter receipts, moderator verification, and approval RPCs.
- **[05-digital-boarding-pass-and-qr-issuance.md](./02-payments-and-subscriptions/05-digital-boarding-pass-and-qr-issuance.md)**: Digital boarding pass, AES-256-GCM 24h QR tokens, PDF download, and 4-gate scanner verification.
- **[07-database-schema-and-rpc-reference.md](./02-payments-and-subscriptions/07-database-schema-and-rpc-reference.md)**: Payment schema, `protect_completed_payments` triggers, and stored procedures.
- **[08-chaos-hardening-and-verification-gates.md](./02-payments-and-subscriptions/08-chaos-hardening-and-verification-gates.md)**: 16-point chaos hardening, network dropout recovery, and verification gates.

### [03. Identity & Access](./03-identity-and-access/README.md)
- **[README.md](./03-identity-and-access/README.md)**: Multi-role identity (`student`, `driver`, `moderator`, `admin`), edge security, and device locking.
- **[01-auth-architecture.md](./03-identity-and-access/01-auth-architecture.md)**: Edge perimeter proxy (`src/proxy.ts`), IP anti-spoofing, CSRF, Firebase Auth + PostgreSQL spine, and `server/authenticator.ts`.
- **[02-role-permissions-matrix.md](./03-identity-and-access/02-role-permissions-matrix.md)**: 6-category moderator RBAC (26 flags), 60s LRU cache, WebSocket `4401` eviction, and `audit_events`.
- **[03-scanner-auth-and-device-sessions.md](./03-identity-and-access/03-scanner-auth-and-device-sessions.md)**: 4-gate QR scanner verification, `device_sessions` single-device lock, and `scanner-auth.ts`.
- **[05-operational-relief-pool-and-conductor.md](./03-identity-and-access/05-operational-relief-pool-and-conductor.md)**: Reserve driver relief pool and dynamic conductor check-in.
- **[07-database-schema-and-rls-reference.md](./03-identity-and-access/07-database-schema-and-rls-reference.md)**: Identity tables, RLS policies, and administrative stored procedures.

### [04. Students & Allocation](./04-students-and-allocation/README.md)
- **[README.md](./04-students-and-allocation/README.md)**: Student onboarding, capacity allocation, and calendar cascades.
- **[01-application-and-boarding.md](./04-students-and-allocation/01-application-and-boarding.md)**: Prospective onboarding, multi-step wizard, and review/approval state machine.
- **[02-smart-seat-allocation.md](./04-students-and-allocation/02-smart-seat-allocation.md)**: Capacity discovery, alternative bus resolution, and driver/route rostering RPCs.
- **[03-student-reassignment-domain.md](./04-students-and-allocation/03-student-reassignment-domain.md)**: Deadlock-free batch reassignment (`reassign_students_atomically`) and rollback (`execute_reassignment_rollback`).
- **[04-academic-calendar-cascade-and-eligibility.md](./04-students-and-allocation/04-academic-calendar-cascade-and-eligibility.md)**: Dynamic academic calendar engine, simulation mode, and milestone derivation.
- **[05-lifecycle-crons-and-retention.md](./04-students-and-allocation/05-lifecycle-crons-and-retention.md)**: Daily lifecycle crons (`session-activation`, `expiry-check`, `cleanup-expired-students`), cascade deletion, and `adminReconcileBusLoads`.
- **[06-student-profiles-and-change-requests.md](./04-students-and-allocation/06-student-profiles-and-change-requests.md)**: Student profile lifecycle, stop/shift change requests, and `SeatReclaimRequiredError`.
- **[07-database-schema-and-rpc-reference.md](./04-students-and-allocation/07-database-schema-and-rpc-reference.md)**: Relational schema, constraints, indexes, and PL/pgSQL procedures.
- **[08-hardening-verification-and-cross-pillar-gates.md](./04-students-and-allocation/08-hardening-verification-and-cross-pillar-gates.md)**: 14-point hardening audit, state machine proofs, and cross-pillar gates.

### [05. Operations & Observability](./05-operations-and-observability/README.md)
- **[README.md](./05-operations-and-observability/README.md)**: Fleet dispatch, driver rostering, and Prometheus observability.
- **[01-telemetry-and-metrics.md](./05-operations-and-observability/01-telemetry-and-metrics.md)**: Prometheus `10s` scrape, `MetricsService`, `HealthService`, and SRE SLO catalog.
- **[02-incident-runbooks.md](./05-operations-and-observability/02-incident-runbooks.md)**: P0–P3 escalation matrix, runbooks `SRE-01`–`SRE-06`, and `/api/sre/maintenance`.
- **[03-fleet-and-route-operations.md](./05-operations-and-observability/03-fleet-and-route-operations.md)**: `buses` & `routes` schema, API-enforced guards (`INV-FLEET-001`/`002`), `force-end-trip`, and `deleteBusAndData`.
- **[04-driver-rosters-and-dispatch.md](./05-operations-and-observability/04-driver-rosters-and-dispatch.md)**: Driver duty FSM, `device_sessions`, and stale-lock reaper (`cleanup_stale_locks`).
- **[05-integrity-sweep-and-reconciliation.md](./05-operations-and-observability/05-integrity-sweep-and-reconciliation.md)**: Nightly `/api/cron/integrity-sweep`, `adminReconcileBusLoads()`, and append-only `audit_events`.

### [06. Evidence, System Specification & Verification](./06-evidence-and-verification/README.md)
- **[README.md](./06-evidence-and-verification/README.md)**: Formal verification methodology, release gates, and invariant register.
- **[01-system-invariants-ledger.md](./06-evidence-and-verification/01-system-invariants-ledger.md)**: Canonical register of 57 `INV-*` invariants across 11 core subsystems.
- **[02-verification-battery-and-concurrency.md](./06-evidence-and-verification/02-verification-battery-and-concurrency.md)**: 106 total test/spec files (85 Vitest in `src/`+`server/`, 8 live-integration, 13 E2E), Golden Battery, and SQL row-lock proofs.
- **[03-frontend-performance-and-responsive-matrix.md](./06-evidence-and-verification/03-frontend-performance-and-responsive-matrix.md)**: Next.js 16.5.1 performance, 3.5s bounded UX, fluid layout engine, and breakpoint matrix.
- **[04-security-decisions-and-findings-ledger.md](./06-evidence-and-verification/04-security-decisions-and-findings-ledger.md)**: Security decisions (`SEC-DEC-01`–`12`), findings ledger (`FND-001`–`17`), and schema reconstruction (`24` tables, `67` indexes, `55` functions).
- **[05-system-specification-and-resilience-matrix.md](./06-evidence-and-verification/05-system-specification-and-resilience-matrix.md)**: System specification, state machines, Docker topology, and failure/resilience matrix.

### [07. Admin System Configuration](./07-admin-system-configuration/README.md)
- **[README.md](./07-admin-system-configuration/README.md)**: Pure PostgreSQL `public.system_settings` control plane and L1 caches.
- **[01-academic-calendar-and-deadlines.md](./07-admin-system-configuration/01-academic-calendar-and-deadlines.md)**: Dynamic year derivation (`deriveAcademicLifecycle`), milestones, and calendar crons.
- **[02-bus-fees-and-pricing.md](./07-admin-system-configuration/02-bus-fees-and-pricing.md)**: Fail-closed `getCurrentBusFee()`, `POST /api/settings/bus-fees`, and offline verification.
- **[03-system-settings-and-maintenance.md](./07-admin-system-configuration/03-system-settings-and-maintenance.md)**: `system_settings` keys, prototype-pollution guard, and SRE maintenance references.

### [08. Performance & Security Architecture](./08-performance-and-security/README.md)
- **[README.md](./08-performance-and-security/README.md)**: Performance benchmarks, caching, and OWASP ASVS compliance roadmap.
- **[01-rendering-architecture-and-route-inventory.md](./08-performance-and-security/01-rendering-architecture-and-route-inventory.md)**: Audit of 292 app routes (`107` pages + `185` API routes) on Next.js 16.5.1 + React 19.2.8.
- **[02-component-overhead-and-dead-weight-elimination.md](./08-performance-and-security/02-component-overhead-and-dead-weight-elimination.md)**: `next/dynamic` splitting, WebGL & camera (`jsqr`) teardown, and CWE-1236 CSV sanitization.
- **[03-caching-mechanisms-and-data-lifecycle.md](./08-performance-and-security/03-caching-mechanisms-and-data-lifecycle.md)**: 6-tier caching architecture, `student-cache.ts` (3m) & `dashboard-cache.ts` (5m), and Redis invalidation.
- **[05-full-stack-security-and-fail-closed-boundaries.md](./08-performance-and-security/05-full-stack-security-and-fail-closed-boundaries.md)**: OWASP ASVS 5.0.0 compliance matrix and 4 production release gates.

---

## Essential Development & Operational Commands

```bash
npm run dev                  # Next.js + WebSocket server
npm run validate:config      # Configuration drift validation
npm run validate:env         # Environment validation
npm run health:check         # Platform health probes
npx tsc --noEmit             # TypeScript 6.x check
npm run lint                 # ESLint check
npm run test:run             # Vitest suite (85 files across src/ + server/)
npm run build                # Next.js 16.5.1 Turbopack build (292 routes)
```

### Authoritative Database References
- **Authoritative Database Schema & Sync**: [`supabase/COMPLETE_SCHEMA.sql`](../supabase/COMPLETE_SCHEMA.sql) (`24` tables, `67` indexes, `55` functions) and [`supabase/PRODUCTION_SYNC.sql`](../supabase/PRODUCTION_SYNC.sql) (`1,370` lines)
