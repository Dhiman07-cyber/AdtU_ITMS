# docs/06-evidence-and-verification: System Evidence & Forensic Verification

**Module Status:** FULLY CONSOLIDATED & PRODUCTION-VERIFIED  
**Target Environment:** Production / Multi-Node Staging  
**Platform Version:** Next.js 16.3.0 (Turbopack) | React 19.2.8 | PostgreSQL 16 | Node.js 26  

---

## 1. Executive Summary

This directory contains the authoritative empirical evidence, formal verification proofs, security decision records, and performance benchmark ledgers for the **Assam down town University Intelligent Transport Management System (ADTU ITMS)**.

Previously fragmented across 17 individual files, the documentation has been streamlined into **4 comprehensive, high-impact master documents**. This structure provides senior faculty examiners, system architects, and production engineers with immediate, incontrovertible proof of system correctness, spatial safety, and financial integrity without unnecessary cognitive overhead.

```text
                                  FOLDER 06 ROADMAP
 ┌────────────────────────────────────────────────────────────────────────────────────────┐
 │ 01-system-invariants-ledger.md                                                         │
 │ Master inventory of all 45 permanent architectural, security, and domain invariants    │
 │ across 11 core subsystems (INV-AUTH, INV-WS, INV-TRIP, INV-GPS, INV-PAY, INV-CAP).     │
 ├────────────────────────────────────────────────────────────────────────────────────────┤
 │ 02-verification-battery-and-concurrency.md                                             │
 │ Multi-tier verification architecture (Layers A-H), Golden Test Battery (G01–G29),      │
 │ ACID row-lock concurrency proofs, verification runbook, and production release gate.   │
 ├────────────────────────────────────────────────────────────────────────────────────────┤
 │ 03-frontend-performance-and-responsive-matrix.md                                       │
 │ Next.js 16.5.1 App Router optimizations, 3.5s bounded UX shell,                        │
 │ continuous fluid scaling engine, and master breakpoint matrix across 12 viewports.     │
 ├────────────────────────────────────────────────────────────────────────────────────────┤
 │ 04-security-decisions-and-findings-ledger.md                                           │
 │ Formal security governance charter (SEC-DEC-01 to 12), canonical findings ledger       │
 │ (FND-001 to 17 remediated), SECURITY DEFINER hardening, and schema reproducibility.   │
 ├────────────────────────────────────────────────────────────────────────────────────────┤
 │ 05-system-specification-and-resilience-matrix.md                                       │
 │ Consolidated system specification, state machines, Docker topology, and failure/       │
 │ resilience matrix (merged from former docs/09-system-verification).                    │
 └────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Directory Structure & Document Navigation

| File | Primary Focus | Key Evidence & Concrete Proofs |
|---|---|---|
| [01-system-invariants-ledger.md](./01-system-invariants-ledger.md) | **Canonical System Invariants** | Strict mathematical statements, authoritative boundaries, and enforcement mechanics for all 57 `INV-*` invariants. |
| [02-verification-battery-and-concurrency.md](./02-verification-battery-and-concurrency.md) | **Verification Battery & Concurrency** | 106 total test/spec files (85 Vitest in `src/`+`server/`, 8 live-integration, 13 E2E), `bus_increment_capacity` and `reassign_students_atomically` row-lock proofs, and executable runbook. |
| [03-frontend-performance-and-responsive-matrix.md](./03-frontend-performance-and-responsive-matrix.md) | **Frontend Performance & Responsive UI** | 0.02 CLS, 3.5s bounded UX shell, space-aware container queries, and 292 app routes (`107` pages + `185` API routes). |
| [04-security-decisions-and-findings-ledger.md](./04-security-decisions-and-findings-ledger.md) | **Security Decisions & Findings Ledger** | All 17 historical audit findings proven fixed, OWASP ASVS alignment, timing-safe crypto, and clean-slate schema reconstruction (`24` tables, `67` indexes, `55` functions). |
| [05-system-specification-and-resilience-matrix.md](./05-system-specification-and-resilience-matrix.md) | **System Specification & Resilience Matrix** | Operational spine, open seating rules, state machines, Docker topology, and failure/recovery matrix. |

---

## 3. High-Impact Highlights for Oral Defense

1. **Deadlock-Free Concurrent Allocation:** Demonstrates mathematical proof that ordering row locks by `id ASC` during bidirectional student reassignments prevents database deadlocks under heavy load.
2. **Bounded UX Loading & Container Queries:** Demonstrates how `usePageShellLoader` (3.5s bound) and container-query layouts keep UI responsive across viewports.
3. **Fail-Closed Realtime Boundaries:** Demonstrates that production GPS ingestion strictly fails closed if Redis is unreachable, preventing split-brain coordinates and spatial teleportation across server nodes.
4. **Zero Unaddressed Vulnerabilities:** Incontrovertible evidence that every finding from earlier audit phases has been resolved with permanent regression tests in `src/`.
