# Razorpay Payment Lifecycle, Pricing Engine & Webhook Verification (Forensic Truth)

**Module:** Server-Authoritative Fee Pricing, Checkout Initiation, HMAC-SHA256 Signatures & Dual-Path Webhook Reconciliation  
**File Authority:** `src/app/api/payment/razorpay/create-order/route.ts`, `src/app/api/payment/razorpay/verify/route.ts`, `src/app/api/payment/webhook/razorpay/route.ts`  
**Database Tables:** `payments`, `payment_orders`, `system_settings`, `buses`  

---

# PART 2: Server-Authoritative Bus Fee Configuration, Pricing Engine & Dynamic Academic Calendar Derivation

### 2.1 Sub-Domain Architecture & Exact Execution Pipeline

The Bus Fee Configuration, Pricing Engine, and Academic Calendar subsystem enforces server-side pricing integrity and derives commuter lifecycle timelines without client-side trust. All monetary and calendar decisions are anchored to the canonical PostgreSQL table `public.system_settings` with memory-level TTL caching and real-time invalidation.

#### Architectural Dataflow & State Sequence

```
   [Admin Browser]                                     [Student Checkout / Cron]
          │                                                       │
          │ 1. POST /api/settings/bus-fees                        │ 1. getCurrentBusFee()
          ▼                                                       ▼
┌──────────────────────────────────────┐        ┌──────────────────────────────────────┐
│ withSecurity() Rate Limit & Auth     │        │ configMemoryCache (5-min TTL Map)    │
│ - RateLimit: RateLimits.UPDATE       │        │ - Cache Hit: Return cached object    │
│ - Role: 'admin'                      │        │ - Cache Miss: Query PostgreSQL       │
│ - Schema: BusFeeUpdateSchema         │        └──────────────────┬───────────────────┘
└──────────────────┬───────────────────┘                           │
                   │                                               ▼
                   ▼                                    ┌──────────────────────┐
┌──────────────────────────────────────┐                │ public.system_       │
│ getSystemConfig()                    │                │ settings             │
│ - Fetch current config & busFee      │                │ WHERE key = 'config' │
│ - Push current fee to history        │                └──────────┬───────────┘
│ - Cap history: .slice(-3)            │                           │
│ - Bump version: version + 1          │                           ▼
└──────────────────┬───────────────────┘                ┌──────────────────────┐
                   │                                    │ Strict Validation    │
                   ▼                                    │ typeof amount ===    │
┌──────────────────────────────────────┐                │ 'number' && > 0      │
│ cleanConfigForStorage()              │                └──────────────────────┘
│ - Strips UI fields (icon, gradient)  │
│ - Writes to public.system_settings   │
│ - In-memory TTL cache (5m)     │
│ - Deletes configMemoryCache key      │
└──────────────────┬───────────────────┘
                   │
                   ▼
┌──────────────────────────────────────┐
│ notifyBusFeeChange()                 │
│ - Inserts announcement notification  │
│   via pgInsertNotification()         │
└──────────────────────────────────────┘
```

#### Academic Calendar Derivation Architecture

```
                          ┌─────────────────────────────────────┐
                          │    Academic Session Start Config    │
                          │   (month: 0-11, day: 1-31, year: Y) │
                          └──────────────────┬──────────────────┘
                                             │
                       ┌─────────────────────┴─────────────────────┐
                       │   deriveAcademicLifecycle(month, day, Y)  │
                       └─────────────────────┬─────────────────────┘
                                             │
      ┌────────────────────────┬─────────────┴──────────┬────────────────────────┐
      │                        │                        │                        │
      ▼                        ▼                        ▼                        ▼
┌──────────────┐         ┌──────────────┐         ┌──────────────┐         ┌──────────────┐
│ sessionStart │         │    expiry    │         │  reminder1   │         │  hardDelete  │
│ UTC(Y-1,     │         │ UTC(Y, M, D) │         │ 3 months     │         │ UTC(Y+2,     │
│     M, D)    │         │ minus 1 day, │         │ before       │         │     M, D)    │
│              │         │ 23:59:59.999 │         │ expiry (1st) │         │ (Purge date) │
└──────────────┘         └──────┬───────┘         └──────────────┘         └──────────────┘
                                │
         ┌──────────────────────┼──────────────────────┐
         ▼                      ▼                      ▼
   ┌──────────────┐       ┌──────────────┐       ┌──────────────┐
   │  reminder2   │       │finalReminder │       │  softBlock   │
   │ 2 months     │       │ 15 days      │       │ UTC(Y, M, D) │
   │ before       │       │ before       │       │ at 00:00:00  │
   │ expiry (1st) │       │ expiry       │       │ (Seat Free)  │
   └──────────────┘       └──────────────┘       └──────────────┘
```

---

### 2.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Components | Callers (Who calls it) | Callees (What it calls) | Database Tables / Caches Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `src/domains/admin/services/config.service.ts` | `getSystemConfig`, `updateSystemConfig`, `invalidateConfigCache`, `getLandingConfig`, `updateLandingConfig`, `getUiConfig`, `updateUiConfig`, `getLegalConfig`, `updateLegalConfig`, `findMarker`, `upsertMarker` | `bus-fee-service.ts`, `/api/settings/bus-fees`, `/api/settings/system-config`, checkout APIs | `getSupabaseServer()`, `public.system_settings` | Mutates `public.system_settings`, invalidates in-memory `configMemoryCache` (5-min TTL) |
| `src/lib/bus-fee-service.ts` | `getCurrentBusFee`, `updateBusFee`, `getBusFeeHistory`, `notifyBusFeeChange`, `initializeBusFee` | Payment checkout routes, student renewal pages, admin bus-fee APIs | `getSystemConfig`, `updateSystemConfig`, `pgInsertNotification` | Reads/writes config via config service, creates notifications |
| `src/app/api/settings/bus-fees/route.ts` | `GET`, `POST` | Admin Settings UI, Student Checkout Preflight | `getSystemConfig`, `updateSystemConfig`, `notifyBusFeeChange`, `withSecurity` | Mutates `public.system_settings` |
| `src/domains/calendar/repositories/calendar.repository.ts` | `findActiveConfig`, `saveConfig`, `invalidateActiveConfigCache`, `setActiveConfigForTesting` | `calendar.service.ts`, `deadline-config-service.ts` | `getSupabaseServer()`, `public.system_settings`, `deriveAcademicLifecycle` | Reads/writes `system_settings` (key = 'deadline'), in-memory `activeConfigCache` |
| `src/domains/calendar/services/calendar.service.ts` | `getActiveConfig`, `updateConfig`, `computeSession` | Lifecycle crons, admin calendar UI, application review | `calendar.repository.ts`, `deriveAcademicLifecycle` | In-memory computation |
| `src/lib/utils/deadline-computation.ts` | `deriveAcademicLifecycle`, `normalizeLeapYearDate`, `computeDatesForStudent`, `computeBlockDatesFromValidUntil`, `shouldSoftBlockStudent`, `shouldHardDeleteStudent`, `getDaysUntilSoftBlockForStudent`, `getDaysUntilHardDeleteForStudent`, `generateDatePreview` | Calendar service, lifecycle crons, student profile resolvers, admin previews | Pure mathematical and Date computation | In-memory evaluation |
| `src/lib/deadline-config-service.ts` | `getDeadlineConfig`, `updateDeadlineConfig` | Compatibility façade for legacy callers (20+ routes) | `getActiveConfig`, `updateConfig` from `@/domains/calendar` | No direct storage mutations |
| `src/app/api/settings/deadline-config/route.ts` | `GET`, `POST` | Admin Deadline Settings Page | `getDeadlineConfig`, `updateDeadlineConfig`, `checkDependencies`, `adminAuth` | Mutates `system_settings` key 'deadline' |

---

### 2.3 Method-by-Method Low-Level Walkthrough

#### 1. `getSystemConfig()` (Config Service)
- **Signature:** `export async function getSystemConfig(): Promise<ConfigResult<SystemConfig>>`
- **Control Flow:**
  1. Checks in-memory cache: `configMemoryCache.get('config')`. If cached and `Date.now() < cached.expiresAt`, returns cached `ConfigResult` immediately.
  2. Authoritative PostgreSQL Lookup: Calls `getFromPg<SystemConfig>('config')` querying `SELECT value, updated_at, updated_by FROM public.system_settings WHERE key = 'config'`.
  3. If found and non-empty, sets cache with 5-minute TTL (`Date.now() + 300,000ms`) and returns.
  4. Fallback: If not in PostgreSQL, queries Firestore document `settings/config`.
  5. Default Fallback: If both fail, returns default object: `{ appName: 'AdtU Bus Services', busFee: { amount: 5000, version: 1 } }`.

#### 2. `updateSystemConfig(data, updatedByUid)`
- **Signature:** `export async function updateSystemConfig(data: Partial<SystemConfig>, updatedByUid: string): Promise<SystemConfig>`
- **Control Flow:**
  1. Fetches current config via `getSystemConfig()`.
  2. Merges `{ ...previous, ...data }`.
  3. Sanitizes via `cleanConfigForStorage`:
     - Strips prototype pollution / unsafe keys via `stripUnsafeObjectKeys`.
     - Deletes UI display fields (`icon`, `gradient`, `color`, `description`, `label`).
     - Truncates `busFee.history` to at most 3 entries (`slice(-3)`).
  4. Sets timestamps: `cleaned.lastUpdated = new Date().toISOString()`, `cleaned.updatedBy = updatedByUid`.
  5. Writes to PostgreSQL via `saveToPg('config', cleaned, updatedByUid)` executing `UPSERT INTO public.system_settings (key, value, updated_at, updated_by)`.
  6. Dual-writes to Firestore `settings/config` if initialized.
  7. Invalidates memory cache: `configMemoryCache.delete('config')`.
  8. Returns cleaned config.

#### 3. `getCurrentBusFee()` (Bus Fee Service)
- **Signature:** `export async function getCurrentBusFee(): Promise<BusFeeData>`
- **Control Flow:**
  1. Calls `getSystemConfig()`.
  2. Extracts `const amount = config.busFee?.amount`.
  3. Strict Server-Authoritative Guard: Evaluates `typeof amount !== 'number' || amount <= 0`.
  4. If invalid, **DOES NOT FALLBACK** to hardcoded values; throws explicit error:
     `'Bus fee configuration is missing in settings database. Please configure settings and try again later.'`
  5. Returns `{ amount, updatedAt, updatedBy, version: 1 }`.

#### 4. `POST /api/settings/bus-fees` (API Route Handler)
- **Guard:** Wrapped with `withSecurity` requiring role `'admin'`, schema `BusFeeUpdateSchema` (`amount: z.number().min(0).max(1000000)`), and rate limit `RateLimits.UPDATE`.
- **Control Flow:**
  1. Extracts `uid = auth.uid` and `{ amount } = body`.
  2. Validates `amount > 0`, returning 400 if invalid.
  3. Fetches current config via `getSystemConfig()`.
  4. Appends current active fee to history:
     `combinedHistory = [...existingHistory, { amount: oldAmount, updatedAt: ... }].slice(-3)`.
  5. Builds `updatedConfig` with new fee, new timestamp, bumped `version = (version || 0) + 1`, and capped history.
  6. Calls `updateSystemConfig(updatedConfig, uid)`.
  7. Dispatches broadcast notification via `notifyBusFeeChange(uid, oldAmount, amount)` inserting an announcement into `notifications` table.
  8. Returns 200 with `{ message: 'Bus fee updated successfully', fees: amount, notificationSent }`.

#### 5. `deriveAcademicLifecycle(startMonth, startDay, effectiveYear)`
- **Signature:** `export function deriveAcademicLifecycle(startMonth: number, startDay: number, effectiveYear: number): DerivedLifecycle`
- **Parameter Definitions:**
  - `startMonth`: 0-indexed integer (0 = January, 6 = July).
  - `startDay`: Day of month (e.g. 1).
  - `effectiveYear`: The commuter's target academic session end year (e.g. 2026).
- **Exact Date Derivations:**
  1. `sessionStart = Date.UTC(effectiveYear - 1, startMonth, startDay, 0, 0, 0, 0)`
  2. `expiry`: Starts at `Date.UTC(effectiveYear, startMonth, startDay, 0, 0, 0, 0)`, decrements by 1 UTC day, sets time to `23:59:59.999` UTC.
  3. `reminder1`: Subtracts 3 UTC months from expiry, sets date to 1st of that month, time to `00:00:00.000` UTC (e.g. April 1st).
  4. `reminder2`: Subtracts 2 UTC months from expiry, sets date to 1st of that month, time to `00:00:00.000` UTC (e.g. May 1st).
  5. `finalReminder`: Subtracts 15 UTC days from expiry, time to `00:00:00.000` UTC (e.g. June 15th).
  6. `deadline`: Exactly matches `expiry`.
  7. `softBlock = Date.UTC(effectiveYear, startMonth, startDay, 0, 0, 0, 0)` UTC (e.g. July 1st, 00:00:00).
  8. `activation = Date.UTC(effectiveYear, startMonth, startDay, 0, 0, 0, 0)` UTC (matches softBlock).
  9. `hardDelete = Date.UTC(effectiveYear + 2, startMonth, startDay, 0, 0, 0, 0)` UTC (two full academic cycles after expiry).
  10. **Leap Year Normalization:** Iterates through all 9 derived date objects. If `month === 1 && day === 29` (Feb 29) on a non-leap year, normalizes to Feb 28.
  11. Returns `DerivedLifecycle` object containing all 9 dates.

#### 6. `computeBlockDatesFromValidUntil(validUntil, config)`
- **Signature:** `export function computeBlockDatesFromValidUntil(validUntil: string | Date, config: DeadlineConfig): { softBlock: string; hardBlock: string }`
- **Control Flow:**
  1. Parses `validUntil` date and extracts `validUntilYear = validUntilDate.getUTCFullYear()`.
  2. Validates `config.academicSessionStart.month`. Throws if missing.
  3. Calls `deriveAcademicLifecycle(startMonth, startDay, validUntilYear)`.
  4. Returns `{ softBlock: lifecycle.softBlock.toISOString(), hardBlock: lifecycle.hardDelete.toISOString() }`.

---

### 2.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Scenario / Flow | PostgreSQL Queries / RPCs Executed | Redis Commands | External Network Calls |
| :--- | :--- | :--- | :--- |
| **(a) Cold Cache (System Config / Bus Fee Resolution via `getCurrentBusFee()`)** | 1x `SELECT value, updated_at, updated_by FROM public.system_settings WHERE key = 'config' LIMIT 1` | 0 | 0 (Firestore queried only if PostgreSQL returns null) |
| **(b) Warm Cache (Subsequent Bus Fee Lookup within 5-min TTL)** | 0 (Resolved entirely from in-memory `configMemoryCache` Map) | 0 | 0 |
| **(c) Admin Bus Fee Update via `POST /api/settings/bus-fees`** | 1x `SELECT system_settings WHERE key = 'config'`<br>1x `UPSERT INTO public.system_settings (key, value, updated_at, updated_by)`<br>1x `INSERT INTO public.notifications` | 0 | 1x Firestore `settings/config` write (dual-write compat) |
| **(d) Academic Calendar Lookup & Derivation via `computeSession(sessionEndYear)`** | **Cold:** 1x `SELECT system_settings WHERE key = 'deadline'`<br>**Warm:** 0 (Served from `activeConfigCache` 5-min TTL)<br>0 DB queries for math derivation (pure CPU in-memory) | 0 | 0 |

---

---



---

# PART 3: Student Admission & Renewal Checkout Initiation (Online Razorpay Order Creation & Offline Application Submission)

### 3.1 Sub-Domain Architecture & Exact Execution Pipeline

The checkout initiation subsystem handles two distinct transactional pathways:
1. **Online Razorpay Order Creation:** Preflight server-side price calculation, cryptographic receipt generation, server-derived session bounds, pre-checkout durable ledger persistence in `public.payments`, and order dispatch to Razorpay Orders API.
2. **Offline Bank Challan / Receipt Submission:** Upload of physical receipt evidence to Cloudinary, application creation in `public.applications` in state `submitted`, and assignment of deterministic deduplication IDs without creating premature financial ledger entries.

#### Dual-Pathway Checkout Execution Flow

```
                                  [Student Client]
                                         │
                   ┌─────────────────────┴─────────────────────┐
                   │                                           │
         [Mode: 'online']                             [Mode: 'offline']
                   │                                           │
                   ▼                                           ▼
┌──────────────────────────────────────┐    ┌──────────────────────────────────────┐
│ POST /api/payment/razorpay/          │    │ POST /api/student/renew-service-v2   │
│ create-order                         │    │ (or /api/applications/submit-final)  │
├──────────────────────────────────────┤    ├──────────────────────────────────────┤
│ 1. withSecurity() RateLimit & Auth   │    │ 1. withSecurity() Role: 'student'    │
│ 2. getCurrentBusFee() from PG        │    │ 2. getCurrentBusFee() from PG        │
│ 3. expectedAmount = fee * years      │    │ 3. totalFee = currentBusFee * years  │
│ 4. amountsMatch(client, expected)    │    │ 4. Generate daily deterministic ID:  │
│ 5. Derive isRenewal server-side      │    │    renewal_{uid}_{YYYY-MM-DD}        │
│ 6. Derive sessionStart & sessionEnd  │    │ 5. Check duplicate 'submitted' app   │
│ 7. generateReceiptId('ADTU_BUS')     │    │ 6. Upload receipt to Cloudinary      │
│ 8. createRazorpayOrder(expected,...) │    │ 7. submitFinal() to PostgreSQL:      │
│ 9. paymentsSupabaseService.          │    │    - state = 'submitted'             │
│    upsertPayment({                   │    │    - sessionStartYear = sessionEnd   │
│      paymentId: order.id,            │    │    - NO payments row created         │
│      status: 'Pending',              │    │ 8. createNotification() to staff     │
│      metadata: { ... }               │    └──────────────────┬───────────────────┘
│    })                                │                       │
└──────────────────┬───────────────────┘                       ▼
                   │                                ┌──────────────────────┐
                   ▼                                │ Staff Review Queue   │
┌──────────────────────────────────────┐            │ (Moderator / Admin)  │
│ Return { order, key_id } to Client   │            └──────────────────────┘
└──────────────────┬───────────────────┘
                   │
                   ▼
┌──────────────────────────────────────┐
│ Client opens Razorpay Modal          │
│ via useRazorpay()                    │
└──────────────────────────────────────┘
```

#### Database Deduping Invariant: `idx_applications_active_student_session`

The database enforces a strict partial unique index:
```sql
CREATE UNIQUE INDEX idx_applications_active_student_session 
ON public.applications (applicant_uid, COALESCE(session_start_year, 0)) 
WHERE state NOT IN ('rejected', 'cancelled', 'expired');
```
- For fresh registrations: `sessionStartYear` defaults to current academic start year.
- For renewals: `sessionStartYear` is explicitly mapped to the commuter's current `sessionEndYear` (e.g. 2025). This ensures the renewal does not collide with the currently approved fresh pass (which has `session_start_year = 2024`).
- If a student attempts to submit two concurrent applications for the same target session year, PostgreSQL raises unique violation (`23505`), preventing duplicate queues.

---

### 3.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Components | Callers (Who calls it) | Callees (What it calls) | Database Tables / Caches Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `src/app/api/payment/razorpay/create-order/route.ts` | `POST` | Student checkout modal, renewal page, registration page | `getCurrentBusFee`, `getSystemConfig`, `getStudentByUid`, `createRazorpayOrder`, `paymentsSupabaseService.upsertPayment` | Inserts initial pending record into `public.payments` |
| `src/lib/payment/razorpay.service.ts` | `createRazorpayOrder`, `initializeRazorpay`, `verifyRazorpaySignature`, `fetchOrderDetails`, `fetchPaymentDetails`, `generateReceiptId` | `create-order/route.ts`, `verify-payment/route.ts`, `webhook/route.ts` | Razorpay Node.js SDK (`razorpay.orders.create`) | No direct DB mutations |
| `src/app/api/student/renew-service-v2/route.ts` | `POST` | Student renewal UI (`handleOfflinePayment`, online fallback) | `getById`, `getCurrentBusFee`, `createRazorpayOrder`, `Application.submitFinal`, `createNotification` | Inserts row into `public.applications` (offline), dispatches notifications |
| `src/app/api/applications/submit-final/route.ts` | `POST` | Student application wizard (Step 4 Submit) | `getById`, `submitFinal` | Inserts/updates `public.applications` |
| `src/domains/application/services/application.service.ts` | `submitFinal`, `submit`, `saveDraft`, `verifyUpcoming` | `submit-final/route.ts`, `renew-service-v2/route.ts` | `Seat.getCapacity`, `application.repository.pg.ts` | Mutates `public.applications` |
| `src/hooks/useRazorpay.ts` | `useRazorpay` | `PaymentModeSelector.tsx`, registration wizard | `fetch('/api/payment/razorpay/create-order')`, Razorpay Checkout script | In-memory React state |
| `src/components/PaymentModeSelector.tsx` | `PaymentModeSelector` (Client Component) | `src/app/student/renew/page.tsx`, `src/app/student/apply/page.tsx` | `useRazorpay`, `usePaymentRecovery`, `uploadImage` (Cloudinary) | Local storage / session storage |
| `src/app/student/renew/page.tsx` | `StudentRenewalPage` (Client Page) | Next.js Router (`/student/renew`) | `fetch('/api/settings/bus-fees')`, `PaymentModeSelector` | Client view state |

---

### 3.3 Method-by-Method Low-Level Walkthrough

#### 1. `POST /api/payment/razorpay/create-order` (API Route Handler)
- **Signature:** `export const POST = withSecurity<CreateOrderBody>(async (_request, { auth, body }) => ...)`
- **Validation Guard:**
  - `withSecurity` enforces `CreateOrderSchema`:
    - `amount`: positive number, max 1,000,000 INR.
    - `durationYears`: integer between 1 and 5.
    - `notes`: string-to-string dictionary, max 500 chars per value.
  - Rate limit: `RateLimits.PAYMENT_CREATE` (5 calls per minute per user).
- **Control Flow:**
  1. Resolves trusted identity: `trustedUserId = auth.uid`.
  2. Resolves duration: `trustedDurationYears = durationYears || Number(notes?.duration || 1)`.
  3. Parallel Preflight Lookups:
     - `getCurrentBusFee()`: Fetches authoritative bus fee from PostgreSQL.
     - `getSystemConfig()`: Fetches system config.
     - `getStudentByUid(trustedUserId)`: Fetches existing commuter profile.
  4. Server-Authoritative Fee Calculation:
     - `busFeeAmount = Number(busFeeResult?.amount ?? systemConfigResult.data.busFee?.amount ?? 0)`.
     - `expectedAmount = busFeeAmount * trustedDurationYears`.
  5. Amount Anti-Tampering Assertion:
     - Calls `amountsMatch(amount, expectedAmount)`: asserts `Math.round(clientAmount * 100) === Math.round(expectedAmount * 100)`.
     - If client tampered with amount or submitted mismatched total, returns **400 Bad Request**:
       `{ success: false, error: 'Payment amount does not match the official bus fee' }`.
  6. Server-Side Purpose Derivation:
     - Checks `studentData?.validUntil || studentData?.sessionEndYear`.
     - `orderType = isRenewal ? 'renewal' : 'new_registration'`.
     - Client-submitted `purpose` is completely ignored to prevent fee-tier bypass.
  7. Server-Side Session Boundary Calculation:
     - For renewal: `baseYear = studentData.sessionEndYear || new Date().getUTCFullYear()`.
       `trustedSessionStartYear = baseYear`, `trustedSessionEndYear = baseYear + trustedDurationYears`.
     - For new registration: `trustedSessionStartYear = currentYear`, `trustedSessionEndYear = currentYear + trustedDurationYears`.
  8. Cryptographic Receipt Generation:
     - Calls `generateReceiptId('ADTU_BUS')` -> `ADTU_BUS_{timestamp}_{16-char-random-hex}`.
  9. Order Notes Binding:
     - Binds `userId`, `enrollmentId`, `studentName`, `durationYears`, `sessionStartYear`, `sessionEndYear`, `purpose`, `type`, `timestamp`.
  10. Razorpay Gateway Dispatch:
      - Calls `createRazorpayOrder(expectedAmount, receipt, orderNotes)`.
      - Converts amount to paise: `Math.round(expectedAmount * 100)`.
      - Executes with automatic retry (up to 2 retries on 502/503/504 gateway errors).
  11. Durable Pre-Checkout Persistence (Fail-Closed):
      - Invariant: Committer **MUST** record pending order in PostgreSQL before client receives order ID.
      - Calls `paymentsSupabaseService.upsertPayment`:
        - `paymentId: order.id`
        - `studentUid: trustedUserId`
        - `amount: expectedAmount`
        - `status: 'Pending'`
        - `sessionStartYear`, `sessionEndYear`, `durationYears`
        - `metadata: { order_type, receipt_id, checkout_initiated_at, entitlement_status: 'pending_checkout' }`
      - If DB insert fails or returns null, aborts checkout and returns **500 Internal Server Error**.
  12. Returns 200 with `{ success: true, order: { id, amount, currency, receipt, status, notes }, key_id }`.

#### 2. `POST /api/student/renew-service-v2` (Offline Renewal Submission)
- **Signature:** `export const POST = withSecurity<RenewServiceBody>(...)`
- **Validation Guard:**
  - Role: `'student'`.
  - Schema: `RenewServiceV2Schema` (`durationYears: 1-10`, `paymentMode: 'online' | 'offline'`, `transactionId`, `receiptImageUrl`, `paidAt`).
- **Control Flow for Offline Mode:**
  1. Computes total fee: `totalFee = currentBusFee * durationYears`.
  2. Generates daily deterministic deduplication key:
     `dailyBucket = new Date().toISOString().slice(0, 10)`
     `applicationId = 'renewal_' + userId + '_' + dailyBucket`
  3. Checks existing application: `Application.getById(applicationId)`. If state is `submitted`, rejects with **409 Conflict**:
     `'A pending renewal request already exists. Please wait for it to be reviewed.'`
  4. Calls `Application.submitFinal`:
     - Inserts application into `public.applications` with `state = 'submitted'`, `application_type = 'renewal'`.
     - Explicitly passes `sessionStartYear = student.sessionEndYear`.
     - Sets `formData.transactionId = transactionId`, `formData.receiptImageUrl = receiptImageUrl`, `formData.paidAt = paidAt`.
     - **FINANCIAL LEDGER INVARIANT:** No row is inserted into `public.payments` at offline submission time. Ledger entries are created only upon staff approval.
  5. Dispatches Notification:
     - Queries all `admin` and `moderator` user IDs.
     - Calls `createNotification` alerting staff of a new offline renewal pending review.
  6. Returns 200 with `{ success: true, message: 'Offline renewal request submitted successfully', requestId: applicationId }`.

#### 3. `Application.submitFinal` (Domain Service)
- **Control Flow:**
  1. Enforces `LIVE_STATES` check on applicant: If student has an existing application in `('submitted', 'approved', 'verified', 'awaiting_verification', 'verified_upcoming', 'pending_seat_allocation')`, blocks duplicate submission unless it is a renewal for a new session.
  2. Normalizes shift (`Morning` or `Evening`). Throws if missing.
  3. Capacity pre-check: Calls `Seat.getCapacity(busId, shift)`. If `shiftLoad >= capacity`, flags `needsCapacityReview = true`.
  4. Writes to PostgreSQL `applications` table via `repository.upsert`.
  5. Returns `{ success: true, applicationId }`.

---

### 3.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Scenario / Flow | PostgreSQL Queries / RPCs Executed | Redis Commands | External Network Calls |
| :--- | :--- | :--- | :--- |
| **(a) Cold Cache (Online Razorpay Order Creation via `/api/payment/razorpay/create-order`)** | 1x `SELECT system_settings WHERE key = 'config'`<br>1x `SELECT student_profiles WHERE uid = $1`<br>1x `SELECT student_profiles (profile pre-lookup)`<br>1x `SELECT payments WHERE payment_id = $1` (concurrency check)<br>1x `INSERT INTO public.payments (payment_id, status = 'Pending', ...)` | 0 | 1x Razorpay Orders API (`POST https://api.razorpay.com/v1/orders`) |
| **(b) Warm Cache (Subsequent Order Creation within 5-min Config TTL)** | 1x `SELECT student_profiles WHERE uid = $1`<br>1x `SELECT student_profiles (pre-lookup)`<br>1x `SELECT payments WHERE payment_id = $1`<br>1x `INSERT INTO public.payments` | 0 | 1x Razorpay Orders API |
| **(c) Offline Renewal Submission via `/api/student/renew-service-v2`** | 1x `SELECT student_profiles WHERE uid = $1`<br>1x `SELECT system_settings WHERE key = 'config'`<br>1x `SELECT applications WHERE application_id = $1` (dedup check)<br>1x `SELECT applications WHERE applicant_uid = $1` (live states check)<br>1x `SELECT buses WHERE id = $1` (capacity check)<br>1x `UPSERT INTO public.applications (state = 'submitted')`<br>1x `SELECT users WHERE role IN ('admin', 'moderator')`<br>1x `INSERT INTO public.notifications` | 0 | 1x Cloudinary Upload (executed by client prior to submission) |
| **(d) Concurrent Duplicate Application Race (Two identical renewal requests for same student & session)** | 2x concurrent `UPSERT INTO public.applications`:<br>- 1st succeeds, inserts row.<br>- 2nd hits partial unique index `idx_applications_active_student_session` on `(applicant_uid, session_start_year)`, raises Postgres error `23505`, aborts with 409 Conflict. | 0 | 0 |

---

---

---



---

# PART 4: Online Payment Verification, Cryptographic Binding & Dual-Path Razorpay Webhook vs. Client Callback Concurrency

### 4.1 Sub-Domain Architecture & Exact Execution Pipeline

The online payment verification architecture operates across two concurrent pathways:
1. **Path 1: Client-Side Callback (`POST /api/payment/razorpay/verify-payment`)**: Invoked by the student browser upon successful Razorpay modal checkout completion.
2. **Path 2: Server-to-Server Webhook (`POST /api/payment/webhook/razorpay` / alias `/api/payment/razorpay/webhook`)**: Pushed directly by Razorpay infrastructure to the server upon payment capture (`payment.captured`) or gateway failure/refund events (`payment.failed`, `refund.processed`, `refund.created`, `refund.failed`).

Both pathways converge on the server-authoritative `processCapturedPayment` engine in `src/lib/payment/payment.service.ts`.

```
                                  STUDENT BROWSER / RAZORPAY GATEWAY
                                                  │
                 ┌────────────────────────────────┴────────────────────────────────┐
                 │                                                                 │
      [PATH 1: Client Callback]                                         [PATH 2: Server Webhook]
                 │                                                                 │
  POST /api/payment/razorpay/verify-payment                      POST /api/payment/webhook/razorpay
  (withSecurity, JWT Cookie/Body Token)                          (Raw Body + X-Razorpay-Signature)
                 │                                                                 │
  crypto.timingSafeEqual(                                        crypto.timingSafeEqual(
    order_id + "|" + payment_id,                                   rawBody HMAC-SHA256,
    RAZORPAY_KEY_SECRET                                            RAZORPAY_WEBHOOK_SECRET
  )                                                              )
                 │                                                                 │
  fetchOrderDetails(razorpay_order_id)                           fetchOrderDetails(order_id)
  fetchPaymentDetails(razorpay_payment_id)                                         │
                 │                                               Amount Binding (paise match)
  Verify auth.uid === order.notes.userId                         Currency Invariant ('INR' match)
  Amount Binding (order.amount === payment.amount)                                 │
  Currency Invariant (order/payment === 'INR')                                     │
  Status Check (payment.status === 'captured')                                     │
                 │                                                                 │
                 └────────────────────────────────┬────────────────────────────────┘
                                                  │
                                                  ▼
                                     processCapturedPayment(details)
                                                  │
                                  inFlightPayments.has(paymentId)?
                                   ├── YES ──► Await in-flight Promise (Deduplication)
                                   └── NO  ──► Register Promise in Map & Execute
                                                  │
                                  isPaymentProcessed(paymentId)?
                                   ├── YES ──► Check Status:
                                   │            ├── Duplicate_Pending_Refund ──► 'already_paid_for_session'
                                   │            ├── Captured_Pending_Review  ──► 'captured_pending_review'
                                   │            └── Completed ───────────────► Self-Healing Check / 'already_processed'
                                   └── NO  ──► Proceed to Processing Pipeline
                                                  │
                             Is Registration or Renewal (from order notes.type)?
                                   │
              ┌────────────────────┴────────────────────┐
              │                                         │
        [Registration]                              [Renewal]
              │                                         │
    Resolve sessionStartYear                  Resolve student by UID (getStudentByUid)
    & sessionEndYear from                     Compute newValidUntil via calculateValidUntilDate
    targetSession / order notes                         │
              │                               Check Pre-Insert in public.payments:
    If session unresolved:                     student_uid + session_start_year + session_end_year
    createDuplicatePaymentRecord                        │
    (status: 'Captured_Pending_Review')       Found completed for same session?
              │                                ├── YES (Same payment_id)      ──► 'already_processed'
    paymentsSupabaseService.createPayment      ├── YES (Different payment_id) ──► throws DUPLICATE_SESSION_PAYMENT
    (status: 'Completed')                      └── NO                         ──► Insert 'Completed' payment row
              │                                                                           │
    Set initial entitlement_status                                               Insert Application:
    ('active' if app exists,                                                      submitFinal(applicationType: 'renewal',
     else 'pending_registration_submission')                                                 applicationId: 'online_' + paymentId)
              │                                                                           │
              │                                                                  Notify Staff (Admins & Moderators)
              │                                                                           │
              └────────────────────┬──────────────────────────────────────────────────────┘
                                   │
                          Evict inFlightPayments
                                   │
                    Return { status: 'success' }
```

---

### 4.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Components | Callers (Who calls it) | Callees (What it calls) | Database Tables / Caches Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `src/app/api/payment/razorpay/verify-payment/route.ts` | `POST`, `OPTIONS` | Student browser checkout callback | `withSecurity`, `verifyRazorpaySignature`, `fetchOrderDetails`, `fetchPaymentDetails`, `processCapturedPayment` | Reads `payments` via `processCapturedPayment` |
| `src/app/api/payment/webhook/razorpay/route.ts` | `POST` | Razorpay gateway webhook triggers | `crypto.timingSafeEqual`, `fetchOrderDetails`, `processCapturedPayment`, `paymentsSupabaseService.getPaymentByRazorpayId`, `confirmManualRefundRecord`, `updatePaymentMetadata` | Mutates `public.payments` (`status`, `metadata`, `refund_history`) |
| `src/app/api/payment/razorpay/webhook/route.ts` | `POST` (Re-export) | Legacy/alternative Razorpay webhook webhook config | Re-exports canonical `POST` from `src/app/api/payment/webhook/razorpay/route.ts` | None directly |
| `src/lib/payment/razorpay.service.ts` | `verifyRazorpaySignature`, `fetchOrderDetails`, `fetchPaymentDetails` | `verify-payment`, `webhook/razorpay`, checkout flows | Razorpay Node SDK (`razorpay.orders.fetch`, `razorpay.payments.fetch`), `crypto.createHmac` | None (External gateway I/O) |
| `src/lib/payment/payment.service.ts` | `processCapturedPayment`, `isPaymentProcessed` | `verify-payment`, `webhook/razorpay` | `isPaymentProcessed`, `paymentsSupabaseService.createPayment`, `createDuplicatePaymentRecord`, `getStudentByUid`, `calculateValidUntilDate`, `submitFinal`, `createAuditEvent`, `Notification.createNotification` | Mutates `public.payments`, `public.applications`, `public.audit_events`; Mutates in-memory `inFlightPayments` Map |
| `src/lib/services/payments-supabase.ts` | `createPayment`, `createDuplicatePaymentRecord`, `confirmManualRefundRecord`, `updatePaymentMetadata` | `payment.service.ts`, `webhook/razorpay` | Supabase Client (`from('payments')`), `encryptData` | Mutates `public.payments` |

---

### 4.3 Method-by-Method Low-Level Walkthrough

#### 1. `verifyRazorpaySignature` (`src/lib/payment/razorpay.service.ts`)
- **Signature:** `verifyRazorpaySignature(paymentResponse: RazorpayPaymentResponse): PaymentVerification`
- **Input Parameters:**
  - `razorpay_order_id`: string
  - `razorpay_payment_id`: string
  - `razorpay_signature`: string
- **Return Value:**
  - On valid: `{ isValid: true, orderId: string, paymentId: string, signature: string }`
  - On invalid: `{ isValid: false, error: string }`
- **Control Flow & Cryptographic Checks:**
  1. Validates presence of all three identifiers (`razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature`). If missing, returns `{ isValid: false, error: 'Missing payment details' }`.
  2. Reads `process.env.RAZORPAY_KEY_SECRET`. Throws error if unconfigured.
  3. Constructs digest body: `body = razorpay_order_id + '|' + razorpay_payment_id`.
  4. Generates HMAC-SHA256 hex digest using `RAZORPAY_KEY_SECRET`.
  5. Performs timing-safe comparison:
     ```typescript
     const signatureBuffer = Buffer.from(razorpay_signature, 'utf8');
     const expectedBuffer = Buffer.from(expectedSignature, 'utf8');
     const isValid = signatureBuffer.length === expectedBuffer.length &&
       crypto.timingSafeEqual(signatureBuffer, expectedBuffer);
     ```
  6. Returns verification object.

---

#### 2. Client Callback: `POST /api/payment/razorpay/verify-payment` (`src/app/api/payment/razorpay/verify-payment/route.ts`)
- **Wrapped with:** `withSecurity<VerifyPaymentBody>` with `RateLimits.PAYMENT_VERIFY` (10 requests / 60 seconds) and `allowBodyToken: true`.
- **Payload Schema (`VerifyPaymentSchema`):**
  - `razorpay_payment_id`: string
  - `razorpay_order_id`: string
  - `razorpay_signature`: string
  - `applicationId` (optional): string
- **Control Flow:**
  1. Invokes `verifyRazorpaySignature`. If invalid, returns HTTP 400 (`{ success: false, error: verification.error }`).
  2. Parallel fetches from Razorpay Gateway:
     ```typescript
     const [orderDetails, paymentDetails] = await Promise.all([
         fetchOrderDetails(razorpay_order_id),
         fetchPaymentDetails(razorpay_payment_id),
     ]);
     ```
     If either gateway fetch fails, returns HTTP 502 Bad Gateway (`{ success: false, error: 'Payment verification service temporarily unavailable...' }`).
  3. **Ownership Verification:** Extracts `trustedUserId = noteString(trustedNotes, 'userId') || noteString(trustedNotes, 'studentId')`. Compares against authenticated user (`auth.uid`). If `trustedUserId !== auth.uid`, rejects with **HTTP 403 Forbidden** (`'Payment order does not belong to the authenticated user'`).
  4. **Amount & Currency Invariant Validation:**
     - Confirms `paymentDetails.id === razorpay_payment_id`.
     - Confirms `paymentDetails.order_id === razorpay_order_id`.
     - Confirms `Number(paymentDetails.amount) === Number(orderDetails.amount)`.
     - Confirms both `orderDetails.currency` and `paymentDetails.currency` strictly equal `'INR'`.
     - If any invariant fails, returns **HTTP 400 Bad Request** (`'Razorpay payment details do not match the order'`).
  5. **Status Verification:** Checks `paymentDetails.status === 'captured'`. If not captured, returns **HTTP 409 Conflict** (`'Payment is not captured yet. Please retry shortly.'`).
  6. **Invokes Engine:** Calls `processCapturedPayment({ paymentId, orderId, amount: trustedAmount, method: paymentDetails.method || 'Online', notes: trustedNotes, source: 'verify-payment' })`.
  7. **Branching on Engine Result:**
     - `result.status === 'error'`: Returns HTTP 500 (`{ success: false, error: result.error }`).
     - `result.status === 'already_paid_for_session'`: Returns HTTP 200 with `duplicatePayment: true`, status `Duplicate_Pending_Refund`.
     - `result.status === 'captured_pending_review'`: Returns HTTP 200 with `pendingReview: true`, status `Captured_Pending_Review`.
     - Default success: Returns HTTP 200 with `success: true`, `pendingApproval: (trustedPurpose === 'renewal')`.

---

#### 3. Canonical Webhook Handler: `POST /api/payment/webhook/razorpay` (`src/app/api/payment/webhook/razorpay/route.ts`)
- **Direct NextRequest Handler** (processes raw text body for HMAC cryptographic validation).
- **Control Flow:**
  1. Extracts `X-Razorpay-Signature` from request headers. If absent, returns HTTP 400.
  2. Reads `process.env.RAZORPAY_WEBHOOK_SECRET`. If missing, returns HTTP 500.
  3. Computes expected HMAC-SHA256 digest of raw string body using secret.
  4. Compares with `crypto.timingSafeEqual`. If mismatched or buffer length unequal, returns HTTP 400 (`'Invalid signature'`).
  5. Parses JSON payload. If malformed, returns HTTP 400.
  6. **Event Handling Dispatch:**
     - **Event `payment.captured`:**
       - Validates `paymentEntity` presence.
       - Fetches authoritative order details from Razorpay: `await fetchOrderDetails(order_id)`.
         - *Critical Retry Guarantee:* If `fetchOrderDetails` fails, returns **HTTP 502**. Razorpay retries non-2xx webhooks, preventing execution against untrusted payment entity notes.
       - Amount binding: Compares `Number(orderDetails.amount) !== Number(paymentEntity.amount)`. If mismatched, returns HTTP 400 (deterministic mismatch halts retries).
       - Currency check: Both `orderDetails.currency` and `paymentEntity.currency` must be `'INR'`. If not, returns HTTP 400.
       - Calls `processCapturedPayment({ paymentId, orderId, amount: amount / 100, method, notes: orderDetails.notes, source: 'webhook' })`.
       - If engine returns `error`, returns **HTTP 500** (triggers Razorpay automatic retry).
       - Otherwise returns HTTP 200 (`{ status: result.status }`).
     - **Event `refund.processed`:**
       - Resolves payment row via `paymentsSupabaseService.getPaymentByRazorpayId` or `getPaymentById`.
       - Executes atomic refund ledger update via `paymentsSupabaseService.confirmManualRefundRecord`.
       - Returns HTTP 200 with `{ status: 'refund_processed', isPartial, cumulativeRefunded }`.
     - **Event `payment.failed`:**
       - Looks up pending payment row by `razorpay_order_id` or `razorpay_payment_id`.
       - Updates payment metadata with gateway failure details (`gateway_payment_failed_at`, `gateway_error_code`, `gateway_error_description`, `requires_student_retry: true`).
       - Returns HTTP 200 (`{ status: 'payment_failed_logged' }`).
     - **Event `refund.created` / `refund.failed`:**
       - Appends/updates `refund_history` array inside `public.payments.metadata`.
       - On failure, sets `requires_refund_review: true` for finance staff.
       - Returns HTTP 200.

---

#### 4. Concurrency Map & Engine: `processCapturedPayment` (`src/lib/payment/payment.service.ts`)
- **In-Memory Concurrency Map:**
  ```typescript
  const inFlightPayments = new Map<string, Promise<{ status: ... }>>();
  ```
- **Race Condition Resolution (Dual-Path Arrival at the exact same millisecond):**
  If Path 1 (`verify-payment`) and Path 2 (`webhook`) execute simultaneously for the same `paymentId`:
  ```typescript
  if (inFlightPayments.has(paymentId)) {
      return await inFlightPayments.get(paymentId)!;
  }
  const execPromise = executeProcessCapturedPayment(paymentDetails);
  inFlightPayments.set(paymentId, execPromise);
  try {
      return await execPromise;
  } finally {
      inFlightPayments.delete(paymentId);
  }
  ```
  The secondary caller attaches to the exact same execution promise as the first caller.
- **Idempotency Check via `isPaymentProcessed(paymentId)`:**
  - Queries `public.payments` by primary `payment_id` and `razorpay_payment_id`.
  - Checks if record exists with status `Completed`, `Duplicate_Pending_Refund`, or `Captured_Pending_Review`.
  - If existing status is `Duplicate_Pending_Refund`, immediately returns `{ status: 'already_paid_for_session' }`.
  - If existing status is `Captured_Pending_Review`, immediately returns `{ status: 'captured_pending_review' }`.
  - **Self-Healing Guarantee:** If existing status is `Completed`, verifies that the corresponding application (`online_${paymentId}`) exists in `public.applications`. If missing due to an earlier transient crash, executes self-heal via `submitFinal` and updates payment metadata to `entitlement_status: 'active'`.
- **Pre-Insert Session Collision Check in `createPayment`:**
  Before inserting a `Completed` row into `public.payments`, queries:
  ```sql
  SELECT payment_id, razorpay_payment_id, status
  FROM payments
  WHERE student_uid = input.studentUid
    AND session_start_year = input.sessionStartYear
    AND session_end_year = input.sessionEndYear
    AND status = 'Completed';
  ```
  - If an existing record exists with the same payment ID: throws `ALREADY_PROCESSED`.
  - If an existing record exists with a DIFFERENT payment ID: throws `DUPLICATE_SESSION_PAYMENT`.
- **Duplicate Session Handling (`DUPLICATE_SESSION_PAYMENT`):**
  1. Catches `DUPLICATE_SESSION_PAYMENT`.
  2. Calls `paymentsSupabaseService.createDuplicatePaymentRecord`:
     - Creates an immutable row in `public.payments` with `status = 'Duplicate_Pending_Refund'`.
     - Encrypts student identifiers (`student_name`, `student_id`) with AES-256-GCM.
     - Notes: `'DUPLICATE_SESSION_PAYMENT - pending refund review'`.
  3. **Fail-Closed Guarantee:** If duplicate record insertion fails, returns `{ status: 'error' }` to cause provider retry, preventing unrecorded captured revenue.
  4. Emits high-severity financial audit event (`duplicate_session_payment_captured`) to `public.audit_events`.
  5. Returns `{ status: 'already_paid_for_session' }`.

---

### 4.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Scenario | PostgreSQL Queries / RPCs | Redis Commands | External Gateway Calls | Total I/O Operations |
| :--- | :--- | :--- | :--- | :--- |
| **(a) Cold Execution: Path 1 (`verify-payment`)** | **4 Queries:**<br>1. Check `payments` by ID (`isPaymentProcessed`)<br>2. Select `system_settings` for deadline config<br>3. Select `payments` for session conflict check<br>4. Insert into `payments` (status: Completed) | **0** | **2 Gateway Calls:**<br>1. `razorpay.orders.fetch`<br>2. `razorpay.payments.fetch` | **6 I/O Ops** |
| **(b) Cold Execution: Path 2 (`webhook` `payment.captured`)** | **4 Queries:**<br>1. Check `payments` by ID (`isPaymentProcessed`)<br>2. Select `system_settings` for deadline config<br>3. Select `payments` for session conflict check<br>4. Insert into `payments` (status: Completed) | **0** | **1 Gateway Call:**<br>1. `razorpay.orders.fetch` | **5 I/O Ops** |
| **(c) Concurrent Race Collision (Path 1 + Path 2 at exact same ms)** | **4 Queries total** (De-duplicated via `inFlightPayments` Map; second request waits for identical promise) | **0** | **3 Gateway Calls total** (`orders.fetch` & `payments.fetch` for Path 1; `orders.fetch` for Path 2 before lock) | **7 I/O Ops total** |
| **(d) Duplicate Session Payment (Commuter already paid for session)** | **4 Queries:**<br>1. Check `payments` by ID (`isPaymentProcessed`)<br>2. Pre-insert conflict query on `payments` (throws `DUPLICATE_SESSION_PAYMENT`)<br>3. Insert into `payments` (status: `Duplicate_Pending_Refund`)<br>4. Insert into `audit_events` (action: `duplicate_session_payment_captured`) | **0** | **1 to 2 Gateway Calls** (`orders.fetch` / `payments.fetch`) | **5 to 6 I/O Ops** |
| **(e) External Gateway / DB Failure (e.g. Razorpay down / DB unreachable)** | **0 to 1 Queries** (Fails at gateway fetch or initial DB check) | **0** | **1 Failed Call** (Returns 502 to client / 502 to Webhook for automatic retry) | **1 to 2 Ops** |

---

---

