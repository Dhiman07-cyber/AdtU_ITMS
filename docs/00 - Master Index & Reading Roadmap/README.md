# 00. Foundational Motivation, System Architecture & Operational Blueprint

Welcome to the foundational master documentation for the **Assam down town University Intelligent Transport Management System (ADTU ITMS)**.

This section provides the academic and engineering rationale behind the platform: the lived commuter reality in Guwahati, mathematical capacity sizing for 2,000+ commuters, cloud hosting constraints (Vercel, Render, Supabase Free Tier) vs VPS Docker Compose, Low-Level Design (LLD) justifications, systems-engineering defense, and platform unification.

---

## Navigation Guide (`docs/00 - Master Index & Reading Roadmap/`)

- **[01-origin-and-problem-statement.md](./01-origin-and-problem-statement.md)**: Real-world AdtU commuter ordeal (Panikhaiti), morning rush anxiety, driver distraction hazards, informal WhatsApp blind spots, ₹50k–₹65k annual fees, and counter queues.
- **[02-scope-user-base-and-capacity-analysis.md](./02-scope-user-base-and-capacity-analysis.md)**: 5 stakeholder personas, 2,000-commuter capacity sizing, morning rush (07:15–09:15 AM) traffic models, WebSocket fan-out math, and storage sizing.
- **[03-infrastructure-audit-and-vps-cost-engineering.md](./03-infrastructure-audit-and-vps-cost-engineering.md)**: Vercel + Render + Supabase Free Tier fatal limits (200 conns, 2M msgs/mo, 7-day pause) vs co-located Docker Compose VPS cost engineering.
- **[04-complete-system-components-and-justification.md](./04-complete-system-components-and-justification.md)**: Low-Level Design (LLD) justifying every architectural tier, RPC, and service against failure scenarios.
- **[05-faculty-defense-and-architectural-validation.md](./05-faculty-defense-and-architectural-validation.md)**: ACID vs BASE boundaries, lease-based trip locks (`acquire_trip_lock`), backpressure, and 12 faculty examination Q&As.
- **[06-integration-seams-and-unification-roadmap.md](./06-integration-seams-and-unification-roadmap.md)**: The 4 unifying architectural glues (Identity Spine, Redis Event Bus, PostgreSQL RPCs, Automated Test Battery) and SRE unification roadmap.

---

## Downstream Technical Documentation Mapping

1. **[01. Trip Lifecycle & Telematics Pipeline](../01-trip-lifecycle/README.md)** (`01`–`10` + `README.md`)
2. **[02. Payments & Subscriptions](../02-payments-and-subscriptions/README.md)** (`01`–`05`, `07`–`08` + `README.md`)
3. **[03. Identity & Access](../03-identity-and-access/README.md)** (`01`–`03`, `05`, `07` + `README.md`)
4. **[04. Students & Allocation](../04-students-and-allocation/README.md)** (`01`–`08` + `README.md`)
5. **[05. Operations & Observability](../05-operations-and-observability/README.md)** (`01`–`05` + `README.md`)
6. **[06. Evidence, System Specification & Verification](../06-evidence-and-verification/README.md)** (`01`–`05` + `README.md`)
7. **[07. Admin System Configuration](../07-admin-system-configuration/README.md)** (`01`–`03` + `README.md`)
8. **[08. Performance & Security Architecture](../08-performance-and-security/README.md)** (`01`–`03`, `05` + `README.md`)
