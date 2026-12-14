# Academic Calendar Cascade, Milestone Derivation & Deadline Configuration Engine (Forensic Truth)

**Module:** Dynamic Academic Calendar, Simulation Engine, Student Milestones & Administrative Settings  
**File Authority:** `src/domains/calendar/repositories/calendar.repository.ts`, `src/app/api/settings/deadline-config/route.ts`, `src/app/api/admin/simulate-deadlines/route.ts`  
**Database Tables:** `system_settings`, `student_profiles`  

---

# PART 5: Dynamic Academic Calendar Engine, Simulation Mode, Deadline Configuration & Per-Student Milestone Derivation

---

### 5.1 Sub-Domain Architecture & Exact Execution Pipeline

The Dynamic Academic Calendar Engine provides the temporal baseline for all lifecycle operations across ADTU ITMS. Rather than hardcoding fixed calendar dates (such as June 30 or July 1) across database queries or application forms, the system stores an abstract anchor configuration (`academicSessionStart: { month, day }`) in PostgreSQL `system_settings` (with a secondary fallback in Firestore `settings/deadline`).

From this single annual anchor point, the mathematical engine in `src/lib/utils/deadline-computation.ts` programmatically projects the exact lifecycle milestones for each individual commuter based on their enrolled `sessionEndYear` or `valid_until` timestamp:
1. **Academic Session Start:** `Date.UTC(effectiveYear - 1, startMonth, startDay, 0, 0, 0, 0)`
2. **Bus Service Expiry Date:** `Date.UTC(effectiveYear, startMonth, startDay - 1, 23, 59, 59, 999)`
3. **Reminder 1 (90-Day Early Warning):** 1st of the month, 3 months prior to expiry.
4. **Reminder 2 (60-Day Mid Warning):** 1st of the month, 2 months prior to expiry.
5. **Final Reminder (15-Day Urgent Notice):** Exactly 15 days prior to expiry.
6. **Renewal Deadline:** Identical to Expiry date.
7. **Soft Block & Seat Release Date:** Exactly `Date.UTC(effectiveYear, startMonth, startDay, 0, 0, 0, 0)` (start of the new academic cycle).
8. **Hard Deletion Date:** Programmed as `Date.UTC(effectiveYear + 2, startMonth, startDay, 0, 0, 0, 0)`.

#### Dataflow & Lifecycle Projection Pipeline

```
[ PostgreSQL: public.system_settings (key = 'deadline') ]
                       │
                       │ 5-minute memory cache (activeConfigCache)
                       ▼
            [ findActiveConfig() ] (calendar.repository.ts)
                       │
                       ├─► academicSessionStart: { month, day } (e.g. Month 6 [July], Day 1)
                       │
                       ▼
       [ deriveAcademicLifecycle(startMonth, startDay, effectiveYear) ]
                       │
       ┌───────────────┼───────────────┬───────────────┬───────────────┐
       ▼               ▼               ▼               ▼               ▼
[ Reminder 1 ]  [ Final Reminder ] [ Expiry Date ] [ Soft Block ] [ Hard Delete ]
  (3 mo prior)     (15d prior)      (Session End)   (Session Start) (Two Cycles Later)
       │               │               │               │               │
       ▼               ▼               ▼               ▼               ▼
[ Expiry Cron ] [ Expiry Cron ] [ Application ] [ Cleanup Cron ] [ Cleanup Cron ]
 (/cron/expiry)  (/cron/expiry)   Approve / Form  (Soft-Block)     (Hard-Delete)
```

#### Critical Architectural Anomaly & Reality: Discrepancy Matrix

A forensic audit of the codebase reveals contradictory statements between file comments, metadata descriptions, and actual executable code:

| Layer / File Location | Stated Rule / Value | Codebase Reality & Execution Impact |
| :--- | :--- | :--- |
| **`deadline-computation.ts` Header Comment (Line 10)** | `"3. Hard delete ALWAYS occurs in sessionEndYear + 1 (next academic cycle)"` | **CONTRADICTED BY LINE 188.** The comment claims hard delete occurs in `sessionEndYear + 1`, but the executable code computes `effectiveYear + 2`. |
| **`deriveAcademicLifecycle` Executable Code (Line 188)** | `const hardDelete = new Date(Date.UTC(effectiveYear + 2, startMonth, startDay, 0, 0, 0, 0));` | **THIS IS THE RUNNING TRUTH.** For a student whose session ends on June 30, 2026 (`effectiveYear = 2026`), `hardDelete` is computed and stored as **July 1, 2028 00:00:00 UTC** (two full academic sessions after expiry). |
| **`calendar.repository.ts` Metadata (Lines 144–145)** | `daysAfterDeadline: 60, daysAfterSoftBlock: 45` | **DOCUMENTATION STRINGS ONLY.** These fields are purely human-readable metadata strings in `DeadlineConfig` and are never used in any date comparison logic or database query. |
| **`cleanup-expired-students/route.ts` Cron Job (Lines 166–185)** | `shouldHardDeleteFromStoredDates(studentCheckData, null, config)` | **THE CRON OPERATES DIRECTLY AGAINST STORED `hard_block`.** The automated deletion cron evaluates `currentDate >= new Date(studentData.hardBlock)`. Because `hard_block` was stamped via `deriveAcademicLifecycle` as `effectiveYear + 2`, students receive a **two-year retention buffer** in soft-blocked status before permanent database and Firebase account purging. |
| **`/api/settings/deadline-config` Lock Check** | `checkDependencies()` checks `student_profiles` and `applications` in `verified_upcoming` or `pending_seat_allocation` | **UI ADVISORY LOCK ONLY.** `checkDependencies()` is called exclusively during `GET` to return `hasDependencies: boolean` to the client UI. The `POST` mutation handler **does not call `checkDependencies()`** and allows administrative overwrites even when active student dependencies exist! |

---

### 5.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Components | Callers (Who calls it) | Callees (What it calls) | Database Tables / Caches Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `src/domains/calendar/repositories/calendar.repository.ts` | `findActiveConfig`, `saveConfig`, `invalidateActiveConfigCache`, `setActiveConfigForTesting` | `calendar.service.ts`, `deadline-config-service.ts` | `getSupabaseServer`, `deriveAcademicLifecycle` | Queries and mutates `public.system_settings` (key `'deadline'`). In-memory 5-minute cache (`activeConfigCache`). |
| `src/domains/calendar/services/calendar.service.ts` | `getActiveConfig`, `updateConfig`, `computeSession` | API routes, Cron workers, Application Approval services | `calendar.repository.ts`, `deriveAcademicLifecycle` | Thin domain orchestration layer. |
| `src/lib/utils/deadline-computation.ts` | `deriveAcademicLifecycle`, `computeDatesForStudent`, `computeBlockDatesFromValidUntil`, `shouldSoftBlockStudent`, `shouldHardDeleteStudent`, `generateDatePreview`, `normalizeLeapYearDate`, `validateDateConfig` | Application domain, Renewal routes, Cron jobs, Identity domain | Pure mathematical date engine. | Zero database side effects. |
| `src/app/api/settings/deadline-config/route.ts` | `GET`, `POST` | Admin System Settings UI (`/admin/system-settings`), Admin Renewal Dashboard | `getDeadlineConfig`, `updateDeadlineConfig`, `checkDependencies`, `validateDateConfig`, `getUserById` | Reads `student_profiles`, `applications`, `system_settings`. Updates `system_settings` and Firestore. |
| `src/lib/utils/renewal-utils.ts` | `shouldBlockAccessFromStoredDates`, `shouldHardDeleteFromStoredDates`, `calculateRenewalDate`, `formatRenewalDate` | `cleanup-expired-students/route.ts`, Student portal | `deriveAcademicLifecycle` | Evaluates pre-stored student dates against simulation or system clock. |

---

### 5.3 Method-by-Method Low-Level Walkthrough

#### 1. `findActiveConfig` (`src/domains/calendar/repositories/calendar.repository.ts`)
- **Signature:** `export async function findActiveConfig(): Promise<DeadlineConfig>`
- **Control Flow:**
  1. Checks `activeConfigCache`. If `Date.now() < activeConfigCache.expiresAt` (5-minute TTL), returns cached object immediately.
  2. Queries PostgreSQL `system_settings`:
     ```typescript
     const { data, error } = await supabase
       .from('system_settings')
       .select('value')
       .eq('key', 'deadline')
       .maybeSingle();
     ```
  3. If missing from PostgreSQL, derives dates from default academic calendar configuration.
  4. Resolves `startMonth` (defaults to 6 [July]) and `startDay` (defaults to 1).
  5. Derives full lifecycle milestones via `deriveAcademicLifecycle(startMonth, startDay, currentYear)`.
  6. Assembles `DeadlineConfig` object containing:
     - `academicSessionStart: { month, day }`
     - `academicYear: { anchorMonth, anchorDay, ... }`
     - `renewalNotification: { daysBeforeDeadline: 90, ... }`
     - `renewalDeadline: { hour: 23, minute: 59, ... }`
     - `softBlock: { daysAfterDeadline: 15, warningText, ... }`
     - `hardDelete: { daysAfterDeadline: 60, daysAfterSoftBlock: 45, criticalWarningText, ... }`
     - `urgentWarningThreshold: { days: 15 }`
     - `timeline: { events: [...] }`
  7. Populates `activeConfigCache` with 5-minute TTL and returns.

#### 2. `deriveAcademicLifecycle` (`src/lib/utils/deadline-computation.ts`)
- **Signature:** `export function deriveAcademicLifecycle(startMonth: number, startDay: number, effectiveYear: number): DerivedLifecycle`
- **Mathematical Rules & Step-by-Step Execution:**
  1. `sessionStart = Date.UTC(effectiveYear - 1, startMonth, startDay, 0, 0, 0, 0)`
  2. `expiry = Date.UTC(effectiveYear, startMonth, startDay, 0, 0, 0, 0)`:
     - Subtracts 1 day: `expiry.setUTCDate(expiry.getUTCDate() - 1)`.
     - Sets end of day: `expiry.setUTCHours(23, 59, 59, 999)`.
     - *Example:* For startMonth=6 (July), startDay=1, effectiveYear=2026: Expiry is **June 30, 2026 23:59:59.999 UTC**.
  3. `reminder1`: Subtracts 3 months from `expiry`, resets to day 1, hour 00:00:00 (e.g. **April 1, 2026**).
  4. `reminder2`: Subtracts 2 months from `expiry`, resets to day 1, hour 00:00:00 (e.g. **May 1, 2026**).
  5. `finalReminder`: Subtracts 15 days from `expiry` (e.g. **June 15, 2026**).
  6. `deadline`: Identical to `expiry` (**June 30, 2026**).
  7. `softBlock = Date.UTC(effectiveYear, startMonth, startDay, 0, 0, 0, 0)` (e.g. **July 1, 2026 00:00:00 UTC**).
  8. `activation = Date.UTC(effectiveYear, startMonth, startDay, 0, 0, 0, 0)` (e.g. **July 1, 2026**).
  9. `hardDelete = Date.UTC(effectiveYear + 2, startMonth, startDay, 0, 0, 0, 0)` (e.g. **July 1, 2028 00:00:00 UTC**).
  10. Iterates over all 9 dates and executes `normalizeLeap`: If non-leap year and date lands on Feb 29, shifts to Feb 28.

#### 3. `computeBlockDatesFromValidUntil` (`src/lib/utils/deadline-computation.ts`)
- **Signature:** `export function computeBlockDatesFromValidUntil(validUntil: string | Date, config: DeadlineConfig): { softBlock: string; hardBlock: string }`
- **Control Flow:**
  1. Parses `validUntil` date and extracts `validUntilYear = validUntilDate.getUTCFullYear()`.
  2. Extracts `startMonth` and `startDay` from `config.academicSessionStart`.
  3. Invokes `deriveAcademicLifecycle(startMonth, startDay, validUntilYear)`.
  4. Returns `{ softBlock: lifecycle.softBlock.toISOString(), hardBlock: lifecycle.hardDelete.toISOString() }`.

#### 4. `checkDependencies` (`src/app/api/settings/deadline-config/route.ts`)
- **Signature:** `async function checkDependencies(): Promise<boolean>`
- **Control Flow:**
  1. Issues 3 parallel PostgreSQL count queries with `{ count: 'exact', head: true }`:
     - Query 1: `student_profiles` (limit 1)
     - Query 2: `applications` where `state = 'verified_upcoming'` (limit 1)
     - Query 3: `applications` where `state = 'pending_seat_allocation'` (limit 1)
  2. If any query returns a count > 0, returns `true`.
  3. On unexpected database error, fails closed and returns `true`.

#### 5. `POST /api/settings/deadline-config` (`src/app/api/settings/deadline-config/route.ts`)
- **Signature:** `export async function POST(req: NextRequest): Promise<NextResponse>`
- **Control Flow:**
  1. Validates Bearer token via `adminAuth.verifyIdToken(token)`.
  2. Resolves user from PostgreSQL: `getUserById(uid)`. If `user.role !== 'admin'`, returns `403 Forbidden`.
  3. Sanitizes body via `stripUnsafeObjectKeys(rawConfig)`.
  4. Validates date values via `validateDateConfig(config)`:
     - Month must be an integer between 0 and 11.
     - Day must be an integer between 1 and the maximum days of that month (using non-leap February baseline max 29).
  5. Calls `updateDeadlineConfig(config, uid)`:
     - Writes payload to PostgreSQL `system_settings` (`key = 'deadline'`).
     - Dual-writes to Firestore `settings/deadline`.
     - Invalidates `activeConfigCache`.
  6. **Notice:** Does NOT call `checkDependencies()`! Admins are permitted to update the configuration at any time.

---

### 5.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Execution Context | PostgreSQL Queries / RPCs Executed | Redis Commands | External Network Calls | Latency Profile |
| :--- | :--- | :--- | :--- | :--- |
| **(a) GET /api/settings/deadline-config (Cold Cache)** | 4 queries: 1 SELECT on `system_settings` (`findActiveConfig`), 3 HEAD queries on `student_profiles` and `applications` (`checkDependencies`) | 0 | 0 (or 1 Firestore read if PostgreSQL setting is empty) | ~35ms - 70ms |
| **(b) GET /api/settings/deadline-config (Warm Cache)** | 3 queries: 0 for config (served from `activeConfigCache`), 3 HEAD queries for `checkDependencies()` | 0 | 0 | ~15ms - 30ms |
| **(c) POST /api/settings/deadline-config (Config Update)** | 2 queries: 1 SELECT on `users` (admin role check), 1 UPSERT on `system_settings` | 0 | 1 Firebase Auth token verify + 1 Firestore doc set (`merge: true`) | ~90ms - 160ms |
| **(d) Per-Student Date Derivation in Application / Approval Flow** | 0 queries (Uses cached `DeadlineConfig` and in-memory `deriveAcademicLifecycle` computation) | 0 | 0 | < 1ms |

---

---



---

# PART 11: Admin Academic Calendar Management, System Configuration & Deadline Simulation Engine

---

### 11.1 Sub-Domain Architecture, Control Flows & Exact Execution Pipeline

The **Admin Academic Calendar Management and System Configuration Engine** establishes the operational and temporal baseline for the entire Assam down town University Intelligent Transport Management System. In distributed transit environments, hardcoding calendar milestones (such as "June 30" or "July 1") or financial amounts directly into source code creates dangerous architectural rigidity, breaks annual academic transitions, and requires code deployments for routine university calendar changes.

Instead, ADTU ITMS centralizes all operational dates, financial rates, legal policies, and execution markers inside **PostgreSQL `public.system_settings`** (as the single authoritative source of truth), with an automated dual-write fallback to Firestore `settings/*` for legacy system compatibility.

#### Deep Coupling: System Configuration & Academic Lifecycle
System configuration and the academic lifecycle are inextricably bound:
1. **Academic Session Anchor (`academicSessionStart: { month, day }`)**:
   Stored within `system_settings` (`key = 'deadline'`), this single anchor (defaulting to Month `6` [July], Day `1`) drives the entire lifecycle:
   - **Bus Service Expiry Date**: 1 day prior to next session start (`effectiveYear`, `startMonth`, `startDay - 1`, `23:59:59.999 UTC`).
   - **Renewal Notification 1 (90-Day Early Warning)**: 1st of the month, 3 months prior to expiry.
   - **Renewal Notification 2 (60-Day Mid Warning)**: 1st of the month, 2 months prior to expiry.
   - **Final Urgent Reminder (15-Day Warning)**: Exactly 15 days prior to expiry.
   - **Renewal Deadline**: Equal to the expiry timestamp.
   - **Soft Block & Seat Release Date**: Exactly `Date.UTC(effectiveYear, startMonth, startDay, 00:00:00 UTC)`.
   - **Upcoming Session Activation Date**: Exactly `Date.UTC(effectiveYear, startMonth, startDay, 00:00:00 UTC)`.
   - **Hard Account Deletion Date**: Exactly `Date.UTC(effectiveYear + 2, startMonth, startDay, 00:00:00 UTC)` (2 full academic cycles).
2. **Global Bus Fee Schedule (`busFee: { amount, version, history }`)**:
   Stored within `system_settings` (`key = 'config'`), changes to the base annual transport fee dynamically update prospective onboarding applications, set the price for semester renewals, and trigger automated multi-channel broadcasts (`notifyBusFeeChange`) across all active university commuters.
3. **Operational Sentinel Markers (`marker:*`)**:
   Stored within `system_settings` (`key = 'marker:activation_{year}'`, `key = 'marker:soft_block_completed_{year}'`), these markers ensure that distributed daily cron jobs (such as `/api/cron/session-activation`) execute exactly once per academic cycle, eliminating duplicate activations.

#### End-to-End Execution Sequence: Admin Calendar Mutation

```mermaid
sequenceDiagram
    autonumber
    actor Admin as University Administrator
    participant UI as Admin Dashboard (/admin/sys-renewal-config-x9k2p)
    participant Edge as Edge Proxy / Security Gateway
    participant API as Next.js API (/api/settings/deadline-config)
    participant Auth as Firebase Admin Auth / Role Cache
    participant Val as Validation Engine (validateDateConfig)
    participant PG as PostgreSQL (system_settings)
    participant FS as Firestore (settings/deadline fallback)
    participant Cache as In-Memory Cache (activeConfigCache)
    participant Calc as Calendar Domain (deriveAcademicLifecycle)
    participant Crons as Automated Crons & Student Profiles

    Admin->>UI: Select New Academic Session Start (e.g., Month 7 [August], Day 1)
    UI->>Edge: POST /api/settings/deadline-config (Bearer JWT, payload)
    Edge->>API: Route to handler
    API->>Auth: verifyApiAuth(req, ['admin'])
    Auth-->>API: { authenticated: true, uid }
    API->>API: checkRateLimit(rateLimitId, 10, 60s)
    API->>Val: validateDateConfig(config)
    Val-->>API: Valid (month 0-11, day 1-31)
    API->>PG: UPSERT INTO system_settings (key = 'deadline', value, updated_by)
    PG-->>API: OK
    API->>FS: Firestore dual-write settings/deadline (merge: true)
    FS-->>API: OK (or logged warning)
    API->>Cache: invalidateActiveConfigCache()
    API-->>UI: HTTP 200 { message: "Updated and synced successfully", config }
    
    Note over Calc,Crons: Immediate Lifecycle Propagation
    Crons->>Cache: findActiveConfig()
    Cache->>PG: SELECT value FROM system_settings WHERE key = 'deadline'
    PG-->>Cache: New Config (August 1)
    Cache->>Calc: deriveAcademicLifecycle(7, 1, student.sessionEndYear)
    Calc-->>Crons: Re-derived Expiry (July 31), Soft Block (Aug 1), Hard Delete (Aug 1 + 2yr)
```

#### Global System Settings Architecture & Dataflow

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│               ADTU ITMS SYSTEM SETTINGS & ACADEMIC CALENDAR ARCHITECTURE               │
├────────────────────────────────────────────────────────────────────────────────────────┤
│                                                                                        │
│                               ADMINISTRATIVE UI PANELS                                 │
│  ┌────────────────────────┐  ┌───────────────────────┐  ┌───────────────────────────┐  │
│  │ /admin/sys-renewal-... │  │ /admin/settings       │  │ /admin/deadline-testing   │  │
│  │ Unified Config (Tabs)  │  │ Bus Fees Management   │  │ Interactive Simulation    │  │
│  └───────────┬────────────┘  └───────────┬───────────┘  └─────────────┬─────────────┘  │
│              │                           │                            │                │
│              ▼                           ▼                            ▼                │
│  ┌────────────────────────┐  ┌───────────────────────┐  ┌───────────────────────────┐  │
│  │ POST /api/settings/    │  │ POST /api/settings/   │  │ POST /api/admin/          │  │
│  │ deadline-config        │  │ bus-fees              │  │ simulate-deadlines        │  │
│  └───────────┬────────────┘  └───────────┬───────────┘  └─────────────┬─────────────┘  │
│              │                           │                            │                │
│              ▼                           ▼                            ▼                │
│  ┌──────────────────────────────────────────────────────────────────────────────────┐  │
│  │ SECURITY & VALIDATION GATEWAY: verifyApiAuth, Rate Limiter (10/min), CSRF        │  │
│  └───────────────────────────────────────┬──────────────────────────────────────────┘  │
│                                          │                                             │
│                                          ▼                                             │
│  ┌──────────────────────────────────────────────────────────────────────────────────┐  │
│  │ AUTHORITATIVE PERSISTENCE: PostgreSQL public.system_settings                     │  │
│  │  - key: 'deadline'   -> DeadlineConfig (Session Start, Milestones, Contact Info) │  │
│  │  - key: 'config'     -> SystemConfig (Bus Fees, Version, 3-entry History)        │  │
│  │  - key: 'landing'    -> LandingConfig (Hero Title, Video Path, Features)         │  │
│  │  - key: 'ui'         -> UiConfig                                                 │  │
│  │  - key: 'privacy'    -> LegalConfig (Sections array)                             │  │
│  │  - key: 'terms'      -> LegalConfig (Sections array)                             │  │
│  │  - key: 'marker:*'   -> Operational Sentinel Markers                             │  │
│  └───────────────────────────────────────┬──────────────────────────────────────────┘  │
│                                          │                                             │
│                        ┌─────────────────┴─────────────────┐                           │
│                        ▼                                   ▼                           │
│             [ In-Memory L1 Cache ]              [ Dual-Write Fallback ]                │
│             activeConfigCache (5m)              Firestore settings/*                   │
│             configMemoryCache (5m)              (Backward Compatibility)               │
│                        │                                                               │
│                        ▼                                                               │
│  ┌──────────────────────────────────────────────────────────────────────────────────┐  │
│  │ CONSUMER PROPAGATION:                                                            │  │
│  │  - deriveAcademicLifecycle()  -> Student profile valid_until / soft_block stamps │  │
│  │  - /api/applications/submit   -> Dynamic session eligibility & fee calculations  │  │
│  │  - /api/cron/expiry-check     -> 90-day / 60-day / 15-day reminder schedules     │  │
│  │  - /api/cron/cleanup-expired  -> Soft-block seat release & hard-deletion sweep   │  │
│  │  - /api/cron/session-activate -> verified_upcoming batch activation on July 1    │  │
│  └──────────────────────────────────────────────────────────────────────────────────┘  │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

---

### 11.2 File, Component, API Route & Service Inventory

| Path | Architectural Role | Security & Access | Core Responsibilities |
| :--- | :--- | :--- | :--- |
| `src/domains/calendar/index.ts` | Calendar Domain Surface | Public within backend | Exports `getActiveConfig`, `updateConfig`, `computeSession`, and `invalidateActiveConfigCache`. |
| `src/domains/calendar/services/calendar.service.ts` | Calendar Domain Business Layer | Internal service | Resolves active configuration, handles configuration persistence, and delegates date derivation. |
| `src/domains/calendar/repositories/calendar.repository.ts` | Calendar Persistence Repository | PostgreSQL + Firestore | Queries `system_settings` (`key = 'deadline'`), maintains 5-minute memory cache, performs dual-writes. |
| `src/domains/admin/index.ts` | Admin Domain Surface | Public within backend | Exports system configuration readers/writers and types (`SystemConfig`, `LandingConfig`, `LegalConfig`). |
| `src/domains/admin/services/config.service.ts` | Config Service | PostgreSQL + Firestore | Manages `system_settings` for keys `'config'`, `'landing'`, `'ui'`, `'privacy'`, `'terms'`, and `'marker:*'`. |
| `src/lib/deadline-config-service.ts` | Backward Compatibility Façade | Zero-logic façade | Preserves legacy caller import paths while delegating all execution to the Calendar domain. |
| `src/lib/utils/deadline-computation.ts` | Milestone Derivation Engine | Pure utility | Derives UTC milestones (`deriveAcademicLifecycle`), formats preview dates, and normalizes leap years. |
| `src/app/api/settings/deadline-config/route.ts` | Deadline Config API | Admin-only (POST) / Public (GET) | Rate-limited (10/min), input sanitization, date validation (0-11, 1-maxDay), cache invalidation. |
| `src/app/api/admin/deadline-config/route.ts` | Client Deadline Config API | Authenticated users | Read-only endpoint for student/driver/admin UI timetable visualization. |
| `src/app/api/settings/system-config/route.ts` | System Config API | Admin-only (POST) / Public (GET) | Public 60s cached GET; POST updates system config, bus fee history, and triggers user notifications. |
| `src/app/api/settings/bus-fees/route.ts` | Dedicated Bus Fee API | Admin-only (POST) / Public (GET) | Validates `BusFeeUpdateSchema`, limits history to 3 entries, invokes `notifyBusFeeChange`. |
| `src/app/api/settings/deadline-preview/route.ts` | Date Preview API | Admin & Moderator | Simulates deadline computations for up to 10 students with live or unsaved configuration overrides. |
| `src/app/api/settings/simulation-config/route.ts` | Simulation Config API | Admin-only | Reads and persists test simulation settings to `simulation-config.json`. |
| `src/app/api/admin/simulate-deadlines/route.ts` | Deadline Simulation & Execution | Admin-only (`withSecurity`) | Auto/manual simulation, dry run vs execution, soft block via RPC, hard delete cascade. |
| `src/app/api/admin/run-session-activation/route.ts` | Manual Session Activation | Admin-only | Bypasses daily cron wait to immediately activate `verified_upcoming` applications or single application. |
| `src/app/api/admin/migrations/run-calendar/route.ts` | Calendar Migration Façade | Admin-only | Confirms canonical storage of calendar settings in PostgreSQL/Firestore. |
| `src/app/admin/sys-renewal-config-x9k2p/page.tsx` | Unified System Settings UI | Admin-only page | Full interactive management panel with tabs: System, Deadline, Terms, Privacy. |
| `src/app/admin/settings/page.tsx` | Bus Fees UI | Admin-only page | Interface for modifying base bus fees with real-time fee calculation display. |
| `src/app/admin/deadline-testing/page.tsx` | Deadline Simulation Sandbox | Admin-only page | Interactive testing interface for simulating dates, previewing soft-block/hard-delete, and dry-run execution. |

---

### 11.3 Method-by-Method Low-Level Technical Walkthrough

#### 1. `findActiveConfig()` (`src/domains/calendar/repositories/calendar.repository.ts`)
1. **L1 Memory Cache Inspection**: Checks `activeConfigCache` with a 5-minute TTL (`300,000ms`). If valid and `Date.now() < expiresAt`, returns cached `DeadlineConfig` immediately (0 database queries).
2. **PostgreSQL Query**: Queries `supabase.from('system_settings').select('value').eq('key', 'deadline').maybeSingle()`.
3. **In-Memory Default Fallback**: If PostgreSQL returns no record, falls back to default calendar milestones.
4. **Anchor Month/Day Resolution**: Extracts `academicSessionStart.month` (defaults to `6` [July] if missing) and `academicSessionStart.day` (defaults to `1`).
5. **Lifecycle Derivation**: Calls `deriveAcademicLifecycle(startMonth, startDay, currentYear)` to project baseline milestones.
6. **Object Assembly**: Populates `academicYear`, `renewalNotification`, `renewalDeadline`, `softBlock`, `hardDelete`, `urgentWarningThreshold`, and `contactInfo`.
7. **Cache Population**: Stores result in `activeConfigCache` with `expiresAt = Date.now() + 300_000`.

#### 2. `saveConfig(config: DeadlineConfig, updatedByUid?: string)`
1. **Payload Extraction**: Builds sanitized persistence payload containing `academicSessionStart`, `urgentWarningThreshold`, `softBlock.warningText`, `hardDelete.criticalWarningText`, and `contactInfo`.
2. **PostgreSQL Upsert**: Executes `supabase.from('system_settings').upsert({ key: 'deadline', value: payload, updated_at: NOW(), updated_by: uid })`.
3. **Cache Invalidation**: Calls `invalidateActiveConfigCache()` to immediately clear L1 in-memory cache.

#### 3. `POST /api/settings/deadline-config` (`src/app/api/settings/deadline-config/route.ts`)
1. **Admin Authentication**: Calls `verifyApiAuth(req, ['admin'])`. Returns 401 if unauthenticated, 403 if not admin.
2. **Two-Tier Rate Limiting**: Constructs `createRateLimitId(uid, 'deadline-config')` and enforces max 10 requests per 60,000ms. Returns HTTP 429 with `Retry-After` header if exceeded.
3. **Prototype Poisoning & Key Stripping**: Executes `stripUnsafeObjectKeys(rawConfig)` to eliminate `__proto__`, `constructor`, and `prototype` injection vectors.
4. **Date Validation (`validateDateConfig`)**:
   - Ensures `academicSessionStart` object is present.
   - Enforces `month` is integer between `0` and `11`.
   - Computes maximum valid days for the month using `new Date(2024, month + 1, 0).getDate()` and validates `day >= 1 && day <= maxDay`.
5. **Atomic Persistence & Invalidation**: Invokes `updateDeadlineConfig(config, uid)` and `invalidateActiveConfigCache()`.

#### 4. `POST /api/settings/bus-fees` & `POST /api/settings/system-config`
1. **Authentication & Schema**: Uses `withSecurity` with `BusFeeUpdateSchema` and `RateLimits.UPDATE`.
2. **Change Detection**: Compares `body.amount` against current `busFee.amount`.
3. **Version & History Tracking**: If changed:
   - Increments `busFee.version = (oldVersion || 0) + 1`.
   - Appends `{ amount: oldAmount, updatedAt: ISO }` to `busFee.history` array.
   - Truncates history to maximum 3 entries (`.slice(-3)`).
4. **PostgreSQL Persistence**: Writes to `system_settings` (`key = 'config'`), dual-writes to Firestore, and clears `configMemoryCache.delete('config')`.
5. **Notification Dispatch**: Invokes `notifyBusFeeChange(uid, oldAmount, newAmount)` which creates in-app notifications and queues push alerts to all active students.

#### 5. `POST /api/settings/deadline-preview` (`src/app/api/settings/deadline-preview/route.ts`)
1. **Batch Student Lookup**: Accepts up to 10 student IDs (`studentIds: string[]`).
2. **Parallel Fetching**: Queries `getStudentsByIds(studentIds)` and `getDeadlineConfig()` in parallel.
3. **Simulation Projection**: For each student:
   - Evaluates `student.sessionEndYear`.
   - Calls `generateDatePreview()` with either active database config or admin's unsaved preview config override.
   - Formats human-readable ordinal dates (`formatDateWithOrdinal`).
   - Projects whether today's date would trigger `wouldSoftBlock` or `wouldHardDelete`.
4. **Summary Compilation**: Returns per-student preview objects alongside aggregate counters (`totalStudents`, `wouldSoftBlock`, `wouldHardDelete`).

#### 6. `POST /api/admin/simulate-deadlines` (`src/app/api/admin/simulate-deadlines/route.ts`)
1. **Simulation Configuration**: Takes `simulatedDate`, `dryRun`, `execute`, `manualMode`, `selectedForSoftBlock`, `selectedForHardDelete`, and optional `customDeadlines`.
2. **Student Evaluation**: Queries all students from PostgreSQL (`getAllStudents()`). For each student:
   - Derives `softBlockDate` and `hardDeleteDate` using simulated year and date rules.
   - Categorizes commuters into `eligibleForSoftBlock`, `eligibleForHardDelete`, `alreadyBlocked`, or `safeStudents`.
3. **Execution Gate (`execute && !dryRun`)**:
   - **Soft Block**: In batches of 10, calls atomic RPC `soft_block_student_with_seat_release`, releasing bus seat and updating student status. Logs audit event `seat_released`.
   - **Hard Delete**: In batches of 10, purges Cloudinary profile image, deletes FCM tokens, deletes waiting flags, decrements bus capacity (if not previously released), deletes Firebase Auth account, and cascades deletion in PostgreSQL via `deleteStudent(uid)`.

#### 7. `POST /api/admin/run-session-activation` (`src/app/api/admin/run-session-activation/route.ts`)
1. **Admin Authorization**: Resolves user role via `resolveUserRole(decoded.uid)` and verifies role `'admin'`.
2. **Selective / Bulk Execution**:
   - If `applicationId` provided: calls `activateSingleApplication(applicationId, 'admin')`.
   - If omitted: calls `activateUpcomingSessionApplications({ trigger: 'admin' })`.
3. **Audit Ledger Logging**: Records immutable entry in `public.audit_events` (`action: 'admin_session_activation_triggered'`).

---

### 11.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Endpoint / Operation | Method | Auth & Role | Rate Limit | DB Queries / RPCs | Redis Pub/Sub | External Services | Cache Invalidation |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `/api/settings/deadline-config` | `GET` | Public | None | 1 DB read (`system_settings` key `'deadline'`), 3 count queries (`student_profiles`, `applications`) | None | Firestore fallback if PG empty | None (Populates L1 5m cache) |
| `/api/settings/deadline-config` | `POST` | Admin Only | 10 req/min | 1 DB upsert (`system_settings` key `'deadline'`) | None | Firestore dual-write | `invalidateActiveConfigCache()` |
| `/api/admin/deadline-config` | `GET` | Authenticated | `RateLimits.READ` | 1 DB read (`system_settings`) | None | Firestore fallback | Hits L1 memory cache |
| `/api/settings/system-config` | `GET` | Public | None | 1 DB read (`system_settings` key `'config'`) | None | Firestore fallback | Hits L1 memory cache (60s HTTP cache) |
| `/api/settings/system-config` | `POST` | Admin Only | None | 1 DB upsert (`system_settings` key `'config'`), 1 audit write | None | Firestore dual-write, FCM push | `configMemoryCache.delete('config')` |
| `/api/settings/bus-fees` | `GET` | Public | None | 1 DB read (`system_settings`) | None | Firestore fallback | Hits L1 memory cache |
| `/api/settings/bus-fees` | `POST` | Admin Only | `RateLimits.UPDATE` | 1 DB upsert (`system_settings`), 1 audit write, N notification inserts | None | Firestore dual-write, FCM push | `configMemoryCache.delete('config')` |
| `/api/settings/deadline-preview` | `POST` | Admin / Mod | None | 1 DB read (`system_settings`), 1 batch student query (`student_profiles` `IN (...)`) | None | None | None (Read-only projection) |
| `/api/settings/deadline-preview` | `GET` | Admin / Mod | None | 1 DB read (`system_settings`), 1 student query (`student_profiles` `uid = ?`) | None | None | None (Read-only projection) |
| `/api/settings/simulation-config` | `GET` / `POST`| Admin Only | None | 0 DB queries (Local filesystem `simulation-config.json`) | None | None | None |
| `/api/admin/simulate-deadlines` | `POST` (Dry Run) | Admin Only | `RateLimits.CREATE` | 1 DB read (`system_settings`), 1 DB read (`student_profiles` all) | None | None | None (Read-only simulation) |
| `/api/admin/simulate-deadlines` | `POST` (Execute) | Admin Only | `RateLimits.CREATE` | 1 DB read, N `soft_block_student_with_seat_release` RPCs, N `delete_student_cascade_v1` RPCs | None | Cloudinary destroy, FCM delete, Firebase Auth delete | L1/L2 student assignment caches |
| `/api/admin/run-session-activation` | `POST` | Admin Only | None | 1 DB read, N `identity_activate_student_with_capacity` RPCs, 1 audit insert | None | None | L1/L2 student assignment caches |
| `/api/admin/migrations/run-calendar` | `POST` | Admin Only | None | 0 DB queries (Façade confirmation) | None | None | None |

---

---

