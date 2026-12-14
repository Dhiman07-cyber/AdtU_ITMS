# Student Application, Prospective Onboarding & Administrative Review Pipeline (Forensic Truth)

**Module:** Student Applications, Verification Codes, Multi-Step Wizard & Approval State Transitions  
**File Authority:** `src/app/apply/page.tsx`, `src/app/student/apply/page.tsx`, `src/domains/student/`, `src/app/api/admin/applications/`  
**Database Tables:** `applications`, `student_profiles`, `unauth_users`, `buses`, `routes`  

---

# PART 2: Prospective Student Onboarding, Unauthenticated User Flow, Moderator Verification Codes & Multi-Step Application Wizard (`/apply` & `/student/apply`)

### 2.1 Sub-Domain Architecture & Exact Execution Pipeline

The onboarding lifecycle for new student commuters bridges three distinct identity states:
1. **Unregistered Visitor / Google Auth Session**: Authenticated with Firebase Auth, but possesses NO record in PostgreSQL `public.users` or `public.student_profiles`.
2. **Pending Unauth User (`public.unauth_users`)**: Staged during the multi-step application wizard with role `'student'`, status `'pending'` / `'pending_application'`, and `needsApplication: true`.
3. **Application Lifecycle State Machine (`public.applications`)**: Transitions from `draft` to `submitted` directly via `submitFinal`, embedding personal data, academic data, bus/stop selection, and payment confirmation (Online Razorpay vs. Offline Bank Challan).

#### Onboarding & Multi-Step Application Flow (ASCII Trace)

```
[ New Student Commuter (Browser/Mobile) ]
                  │
                  ▼
  1. Signs in via Google OAuth (Firebase Auth)
                  │
                  ▼
  2. POST /api/unauth-users/create (Rate Limit: 5 req/min)
     ├─ Authenticates Firebase ID Token (adminAuth.verifyIdToken)
     ├─ Checks public.users by UID -> If exists, returns hasUserDoc: true
     ├─ Checks public.unauth_users by UID:
     │  ├─ If exists: updates last_login_at
     │  └─ If absent: creates row (role: 'student', status: 'pending_application', needsApplication: true)
     └─ Redirects client to /apply/form
                  │
                  ▼
  3. Multi-Step Wizard: /apply/form (ApplicationFormContent)
     ├─ Step 1: Personal Information (Step1Personal.tsx)
     │   └─ Validates name, phone, parent details, address, blood group, DOB.
     │   └─ Uploads Profile Photo -> POST /api/upload (Cloudinary, 5MB cap, JPEG/PNG/WebP, strip EXIF)
     │   └─ Debounced Auto-Save -> POST /api/applications/save-draft (state: 'draft')
     │
     ├─ Step 2: Academic Information (Step2Academic.tsx)
     │   └─ Validates faculty, department, semester, enrollment ID.
     │   └─ Debounced Auto-Save -> POST /api/applications/save-draft
     │
     ├─ Step 3: Bus & Route Selection (Step3Bus.tsx)
     │   └─ Fetches active routes and buses (GET /api/routes, GET /api/buses).
     │   └─ Selects route -> Selects stop -> Selects shift ('Morning' | 'Evening').
     │   └─ Runs client-side & server-side capacity check:
     │       └─ If bus full on chosen shift -> needsCapacityReview = true
     │
     ├─ Step 4: Payment & Service Entitlement (Step4ServicePayment.tsx)
     │   ├─ OPTION A: Online Payment (Razorpay SDK via PaymentModeSelector.tsx)
     │   │   ├─ Creates Order -> POST /api/payment/razorpay/create-order
     │   │   ├─ Student pays ₹5,000 / ₹1,200 via UPI/Netbanking/Card
     │   │   ├─ Verifies Payment -> POST /api/payment/razorpay/verify-payment
     │   │   │   └─ Saves payment session in localStorage + sets applicationState = 'verified'
     │   │   └─ CRASH RECOVERY:
     │   │       If user phone crashes before Step 5:
     │   │       └─ Wizard re-mount checks hasCompletedPayment(uid, 'new_registration')
     │   │       └─ Polling hook usePaymentRecovery polls GET /api/payment/recover
     │   │       └─ Recovers captured payment from Razorpay/payments table without re-paying!
     │   │
     │   └─ OPTION B: Offline Bank Challan / NEFT / RTGS
     │       ├─ Uploads Bank Challan/Receipt -> POST /api/upload
     │       └─ Enters Transaction Reference (UTR / Challan No.)
     │
     └─ Step 5: Review & Final Submission (Step5Review.tsx)
         ├─ Client accepts Legal Declaration (`declarationAccepted = true`).
         ├─ Optionally downloads client-rendered PDF summary (jsPDF).
         └─ Submits Application -> POST /api/applications/submit-final
             ├─ Preflight Anti-Replay: Verifies offlineTxId is NOT already used in payments or applications.
             ├─ Bypasses obsolete manual verification code step:
             │   └─ Automatically sets verifiedBy = 'system_online_payment' (Online)
             │      or 'system_offline_submission_bypass' (Offline).
             ├─ Directly transitions application state to 'submitted'.
             ├─ Upserts public.applications row via repository.upsert.
             └─ Client purges localStorage draft and payment session keys.
```

---

### 2.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Components | Callers (Who calls it) | Callees (What it calls) | Database Tables / Caches Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `src/app/api/unauth-users/create/route.ts` | `POST` (API Handler) | Next.js Auth flow, sign-in redirect | `adminAuth`, `getUserById`, `getUnauthUserById`, `createUnauthUser`, `updateUnauthUser` | Reads `public.users`, mutates `public.unauth_users` |
| `src/app/api/unauth-users/cleanup/route.ts` | `POST`, `GET` (Cron / Admin API) | Scheduled cron job (`CRON_SECRET`), manual admin trigger | `getAllUnauthUsers`, `adminAuth.deleteUser`, `deleteUnauthUser`, `getUserById`, `createUser`, `createStudent` | Mutates `public.unauth_users`, `public.users`, `public.student_profiles`, deletes Firebase Auth users |
| `src/app/api/applications/save-draft/route.ts` | `POST` (API Handler) | `/apply/form` debounced draft autosave | `adminAuth.verifyIdToken`, `saveDraft` | Reads and updates `public.applications` (`state = 'draft'`) |
| `src/app/api/applications/submit-final/route.ts` | `POST` (API Handler) | Step 5 Review (`Step5Review.tsx`) submission button | `withSecurity`, `getById`, `submitFinal` | Upserts `public.applications` (`state = 'submitted'`), checks `public.payments` |
| `src/app/api/applications/submit/route.ts` | `POST` (API Handler) | Legacy submission endpoint | `adminAuth.verifyIdToken`, `getById`, `submit` | Calls RPC `transition_application_state` (`state = 'submitted'`) |
| `src/app/api/upload/route.ts` | `POST` (API Handler) | Profile photo uploader (`ProfileImageAddModal.tsx`), payment proof uploader (`PaymentModeSelector.tsx`) | `verifyTokenOnly`, `checkRateLimit`, `cloudinary.uploader.upload_stream` | Uploads image to Cloudinary CDN, strips EXIF metadata |
| `src/hooks/usePaymentRecovery.ts` | `usePaymentRecovery` (React Hook) | `PaymentModeSelector.tsx`, `/apply/form` mount recovery | `fetch('/api/payment/recover')`, `mapRecoverStatusToState` | Reads recovery API status, manages polling interval (9s x 5 attempts) |
| `src/app/api/payment/recover/route.ts` | `GET`, `OPTIONS` (API Handler) | `usePaymentRecovery`, direct recovery checks | `withSecurity`, `getByApplicantUid`, `paymentsSupabaseService`, `isRecoveryThrottled`, `fetchPaymentDetails`, `processCapturedPayment` | Reads/updates `public.payments`, `public.applications`, checks Upstash Redis throttle |
| `src/lib/payment/application-payment.service.ts` | `savePaymentSession`, `getCurrentPaymentSession`, `getPaymentSession`, `hasCompletedPayment`, `clearPaymentSession`, `storePaymentReceipt` | Wizard step components, `PaymentModeSelector.tsx`, recovery hooks | Browser `localStorage` API | Mutates browser `localStorage` keys (`currentPaymentSession`, `paymentSessions`) |
| `src/app/(auth)/apply/page.tsx` | `ApplyLandingPage` (React Page) | Prospective commuter entering `/apply` | `useAuth`, `router.push`, `/api/settings/deadline-config` | Read-only |
| `src/app/(auth)/apply/form/page.tsx` | `ApplicationFormContent` (React Page) | Routed from `/apply` | `useAuth`, `useToast`, `useDebouncedStorage`, Step 1–5 components, `/api/applications/submit-final` | Mutates localStorage draft, calls upload and submission APIs |
| `src/app/(auth)/apply/form/steps/Step1Personal.tsx` | `Step1Personal` (React Component) | Step 1 of form wizard | `ProfileImageAddModal`, `OptimizedInput` | Local form state |
| `src/app/(auth)/apply/form/steps/Step2Academic.tsx` | `Step2Academic` (React Component) | Step 2 of form wizard | Form inputs | Local form state |
| `src/app/(auth)/apply/form/steps/Step3Bus.tsx` | `Step3Bus` (React Component) | Step 3 of form wizard | `getAllRoutes`, `getAllBuses`, `checkBusCapacity` | Local form state |
| `src/app/(auth)/apply/form/steps/Step4ServicePayment.tsx` | `Step4ServicePayment` (React Component) | Step 4 of form wizard | `PaymentModeSelector` | Local form state |
| `src/app/(auth)/apply/form/steps/Step5Review.tsx` | `Step5Review` (React Component) | Step 5 of form wizard | `jsPDF`, `Checkbox`, `handleSubmitApplication` | Triggers final submission |
| `src/app/(auth)/apply/verify/page.tsx` | `VerifyApplicationPage` (React Page) | Direct navigation to `/apply/verify` | Informational stub ("Verification system is being loaded...") | Read-only |

---

### 2.3 Method-by-Method Low-Level Walkthrough

#### 1. Unauthenticated User Lifecycle (`/api/unauth-users/create` & `/api/unauth-users/cleanup`)
- **Creation Endpoint (`POST /api/unauth-users/create`):**
  - Secured via `withSecurity` with rate limiting: maximum 5 requests per 60,000 ms.
  - Verifies Firebase Auth session from `auth` context. If `email` is absent, aborts with 400.
  - Queries `public.users` via `getUserById(uid)`. If a row already exists, returns `{ success: false, message: 'User already exists in users table', hasUserDoc: true }`.
  - Queries `public.unauth_users` via `getUnauthUserById(uid)`.
    - If row exists: executes `updateUnauthUser(uid, { lastLoginAt: now })` to update timestamp without violating primary key uniqueness. Returns `{ success: true, isNewUser: false }`.
    - If absent: executes `createUnauthUser` inserting `{ uid, email, displayName, photoURL: null, createdAt: now, lastLoginAt: now, status: 'pending_application', needsApplication: true }`. Returns `{ success: true, isNewUser: true }`.
- **Cleanup Worker (`POST /api/unauth-users/cleanup`):**
  - Authenticates via either `verifyCronSecret(request)` or admin session (`verifyApiAuth(request, ['admin'])`).
  - Computes `fortyFiveDaysAgo = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000)`.
  - Queries all rows in `public.unauth_users`.
  - **Forensic Finding — Missing Payment / In-Flight Application Guard:**
    - If `lastLoginAt < fortyFiveDaysAgo`: Immediately calls `adminAuth.deleteUser(userId)` and `deleteUnauthUser(userId)`.
    - **Crucial Code Reality:** The cleanup handler does **NOT** query `public.applications` to check if the student has a `submitted`, `verified_upcoming`, or `pending_seat_allocation` application, nor does it query `public.payments` to check if the unauth user has captured Razorpay payments. Any applicant whose unauth record is older than 45 days will have their Firebase Auth account and unauth record purged regardless of in-flight application status!
  - If `userData.status === 'approved'`: Checks if already migrated to `users`. If not, migrates to `public.users` (`role = 'student'`), `public.student_profiles`, and deletes `unauth_users` record.
  - If `userData.status === 'rejected'`: Deletes Firebase Auth user and deletes `unauth_users` row.

#### 2. Multi-Step Form Wizard & Draft Persistence (`saveDraft`)
- **Autosave Endpoint (`POST /api/applications/save-draft`):**
  - Validates `Authorization: Bearer <token>` against Firebase Admin.
  - Strips blacklisted client fields (e.g. `delete formData.age`).
  - Calls `saveDraft(uid, applicationId, formData)`:
    - If `applicationId` provided: fetches existing application. Enforces ownership (`existing.applicantUid === uid`).
    - Enforces state immutability: if existing application is in `['verified', 'submitted', 'verified_upcoming', 'pending_seat_allocation', 'approved', 'rejected']`, aborts with 400 (`"Cannot edit application in current state"`).
    - If editable (`state = 'draft'`), updates `form_data` and timestamps.
    - If `applicationId` omitted: creates new draft with ID `app_<timestamp>_<uuid12>`, sets `state = 'draft'`, `verificationAttempts = 0`.

#### 3. Moderator Verification Code Pipeline vs. Direct Submission Bypass
- **Architectural Shift in Production Code:**
  - In earlier schema designs, the state transition was: `draft -> awaiting_verification -> (moderator issues code) -> verified -> submitted`.
  - In `src/app/(auth)/apply/verify/page.tsx`, the page is an inactive stub stating `"Verification system is being loaded... Contact a moderator to get your verification code"`.
  - In `src/domains/application/services/application.service.ts` line 161:
    - `submitFinal(...)` explicitly states in docstring: `"Submit a new application directly (bypass verification). Creates application in submitted state."`
    - When `submitFinal` is invoked, it sets `state = 'submitted'` and stamps:
      ```typescript
      verifiedBy: formData.paymentInfo?.paymentMode === 'online'
        ? 'system_online_payment'
        : 'system_offline_submission_bypass',
      verifiedAt: now,
      ```
    - Thus, manual moderator verification codes are completely bypassed in the active production submission path.

#### 4. Anti-Replay Verification on Bank Challan / Offline Transactions
- In `submitFinal`:
  - Extracts `offlineTxId = String(formData.transactionId || formData.paymentInfo?.paymentReference || body.transactionId || '').trim()`.
  - If `paymentMode === 'offline'` and `offlineTxId` is present:
    1. Queries `public.payments` for any existing payment with `offline_transaction_id ILIKE offlineTxId` and `status IN ('Completed', 'Pending')`. If found, rejects submission with 409 Conflict (`"This bank transaction reference ID has already been used."`).
    2. Queries `public.applications` for up to 300 non-terminal applications (`state NOT IN ('rejected', 'cancelled', 'expired')`). Inspects JSON `form_data` for duplicate `transactionId` or `paymentReference`. If matched, rejects with 409 Conflict.
  - Backed at database level by partial unique index `idx_payments_unique_offline_tx_id` on `LOWER(TRIM(offline_transaction_id))` WHERE `status IN ('Completed', 'Pending')`.

#### 5. Online Payment Crash Recovery Pipeline (`usePaymentRecovery` & `/api/payment/recover`)
- **The Crash Scenario:** An applicant completes a ₹5,000 Razorpay transaction. Razorpay captures the payment and returns payment ID `pay_XYZ`. Before `submitFinal` executes or commits, the applicant's mobile browser crashes, battery dies, or tab closes.
- **The Recovery Mechanism:**
  1. When applicant re-opens `/apply/form`, the component mount effect checks:
     `const completedPayment = hasCompletedPayment(currentUser.uid, 'new_registration');`
  2. If `localStorage` holds a completed session (`currentPaymentSession`), it restores `paymentId`, `orderId`, and sets `applicationState = 'verified'`.
  3. If localStorage was cleared or user switches devices, `PaymentModeSelector.tsx` mounts `usePaymentRecovery({ getToken, orderId, paymentId })`.
  4. The hook polls `GET /api/payment/recover?orderId=...&paymentId=...` every 9 seconds (up to 5 attempts / 45s).
  5. The backend endpoint `/api/payment/recover`:
     - Checks if caller is authorized for this UID.
     - Fast-path: checks if an approved application or completed renewal already exists.
     - Resolves pending payment record from `public.payments` or fetches from Razorpay via `fetchPaymentDetails` / `fetchOrderPayments`.
     - When Razorpay status is `'captured'`: invokes `processCapturedPayment(...)`, recording the payment into `public.payments` as `'Completed'` (or `'captured_pending_review'`).
     - Returns `{ success: true, status: 'success', message: 'Payment verified and processed successfully.' }`.
  6. The client hook triggers `onSuccess()`, advancing the wizard to Step 5 Review so the student can submit without double-paying.

---

### 2.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Execution Scenario | PostgreSQL Queries & RPCs | Redis Commands | External Network Calls | Total Operations |
| :--- | :--- | :--- | :--- | :--- |
| **(a) Unauth User Creation (`POST /api/unauth-users/create`)** | **2 Queries:**<br>1. Select `users` WHERE `uid = ...`<br>2. Select `unauth_users` WHERE `uid = ...` (and Insert if new, or Update `last_login_at`) | **0** | **1 Call:**<br>Firebase Admin Auth token verification | **3 Operations** |
| **(b) Wizard Draft Autosave (`POST /api/applications/save-draft`)** | **2 Queries:**<br>1. Select `applications` WHERE `application_id = ...`<br>2. Update `applications` (or Insert new draft row) | **0** | **1 Call:**<br>Firebase Admin Auth token verification | **3 Operations** |
| **(c) Image Upload (`POST /api/upload`)** | **0 DB Queries** | **0** | **2 Calls:**<br>1. Firebase Token Auth<br>2. Cloudinary CDN upload (`uploader.upload_stream`) | **2 Operations** |
| **(d) Final Online Application Submission (`POST /api/applications/submit-final`)** | **2 DB Operations:**<br>1. Select `applications` by applicant UID (Live states check)<br>2. Upsert `applications` row (`state = 'submitted'`) | **0** | **0 External Calls** | **2 Operations** |
| **(e) Final Offline Application Submission (with Anti-Replay)** | **4 DB Operations:**<br>1. Select `applications` by applicant UID<br>2. Select `payments` checking `offline_transaction_id`<br>3. Select `applications` checking duplicate form_data UTR<br>4. Upsert `applications` row (`state = 'submitted'`) | **0** | **0 External Calls** | **4 Operations** |
| **(f) Payment Crash Recovery Poll (`GET /api/payment/recover`)** | **3 to 4 DB Operations:**<br>1. Select `applications` by applicant UID<br>2. Select `payments` (history for student)<br>3. Check/Insert `payments` via `processCapturedPayment` | **1 Redis Command:**<br>`SET payment-recovery:<uid> 1 EX 15 NX` (Throttle check) | **1 to 2 Calls:**<br>Razorpay API (`fetchPaymentDetails` / `fetchOrderPayments`) | **5 to 7 Operations** |
| **(g) Daily Unauth User Cleanup Cron (`POST /api/unauth-users/cleanup`)** | **2 DB Operations per 45d-inactive user:**<br>1. Select all `unauth_users`<br>2. Delete `unauth_users` WHERE `uid = ...` | **0** | **1 Call per user:**<br>Firebase Admin `adminAuth.deleteUser(uid)` | **3 Ops per expired user** |

---

---



---

# PART 4: Admin & Moderator Application Review, Approval, Rejection, `verified_upcoming` Staging & Multi-RPC Transaction Boundaries

---

### 4.1 Sub-Domain Architecture & Exact Execution Pipeline

The Application Review, Approval, and Rejection lifecycle manages the official administrative determination of transport eligibility. It transitions unverified prospective submissions into either fully activated commuters with bus seat entitlements, staged future commuters waiting for an academic semester roll-over, or rejected applicants.

The domain exposes two main entrypoints in `src/domains/application/services/application.service.ts`:
- `approve(applicationId, approverData, notes?, overrides?)`
- `reject(applicationId, rejectorData, reason)`

These operations are invoked via four primary HTTP route handlers:
- `POST /api/applications/approve` (Fresh current or upcoming applications reviewed by Admins/Moderators)
- `POST /api/applications/approve-unauth` (Fresh applications submitted via the unauthenticated wizard)
- `POST /api/renewal-requests/approve-v2` (Renewal applications submitted by existing students)
- `POST /api/applications/reject` & `POST /api/renewal-requests/reject` (Rejection endpoints)

#### Sequence & Dataflow Diagram: The Three Approval Execution Paths

```
                               [ Admin / Moderator Approval Request ]
                                                 │
                                                 │ HTTP POST /api/applications/approve
                                                 ▼
                                     [ verifyApiAuth / withSecurity ]
                                                 │
                                                 ▼
                               [ db.rpc('approve_application') ]
                               (Acquires processing_lock, returns application row)
                                                 │
                                                 ├───────────────────────────────────────────────┐
                                                 │                                               │
                                                 ▼                                               ▼
                              [ Is Upcoming Application? ]                         [ Current Session Application ]
                         (targetSession.startYear > currentYear)                                 │
                                                 │                                               │
                         ┌───────────────────────┴───────────────────────┐                       │
                         ▼                                               ▼                       │
                   [ YES: PATH 1 ]                                 [ NO: PATH 2 & 3 ]            │
                         │                                                                       │
           [ release_application_lock ]                                                          │
                         │                                                                       │
           [ verifyUpcoming(appId) ]                                                             │
                         │                                                                       │
         - state = 'verified_upcoming'                                                           │
         - verified_upcoming_at = now()                                                          │
         - NO student_profiles row created                                                       │
         - NO bus load incremented                                                               │
         - Audit log emitted                                                                     │
                         │                                                                       │
                         ▼                                                                       │
                  [ Return 200 OK ]                                                              │
                                                                                                 │
                         ┌───────────────────────────────────────────────────────────────────────┘
                         │
                         ▼
               [ Is Renewal Application? ]
         (application_type in ('renewal', 'renewal_after_soft_block'))
                         │
          ┌──────────────┴──────────────┐
          ▼                             ▼
   [ YES: PATH 3 ]                [ NO: PATH 2 (FRESH) ]
          │                             │
          │                             ├─► buildStudentData(...)
          │                             │   (computes validUntil, softBlock, hardBlock)
          │                             │
          │                             ├─► db.rpc('identity_activate_student_with_capacity')
          │                             │   - Checks bus capacity (aborts if full)
          │                             │   - Increments buses.morning_load / evening_load
          │                             │   - Upserts public.users (role = 'student')
          │                             │   - Upserts public.student_profiles (status = 'active')
          │                             │   [COMMITS IN POSTGRESQL TRANSACTION 1]
          │                             │
          │                             ├─► deleteUnauthUser(app.applicant_uid) (best-effort)
          │                             │
          │                             ├─► db.rpc('finalize_application_approval')
          │                             │   - Sets application state = 'approved'
          │                             │   - Releases processing_lock
          │                             │   [COMMITS IN POSTGRESQL TRANSACTION 2]
          │                             │
          │                             └─► postCommitApprovalSideEffects(...)
          │                                 - Payment creation/update
          │                                 - Invalidate student:assign:<uid>
          │                                 - Emit audit_events
          │                                 - Send Push/Email Notification
          │
          ├─────────────────────────────────────────────────┐
          ▼                                                 ▼
[ Path 3A: Renewal Post-Soft-Block ]              [ Path 3B: Standard Active Renewal ]
      (seatWasReleased === true)                        (seatWasReleased === false)
          │                                                 │
[ db.rpc('approve_renewal_with_seat') ]           [ studentDataForRpc = { valid_until, ... } ]
- Checks bus capacity (aborts if full)                      │
- Increments buses.morning_load / evening_load    [ db.rpc('finalize_application_approval') ]
- Sets student_profiles.seat_released_at = NULL   - Updates student_profiles validity
- Sets student_profiles.status = 'active'         - Sets application state = 'approved'
- Sets application state = 'approved'             - Releases processing_lock
- Releases processing_lock                                  │
[SINGLE ATOMIC PL/PGSQL TRANSACTION]              [ postCommitApprovalSideEffects(...) ]
          │
[ postCommitApprovalSideEffects(...) ]
```

#### Critical Forensic Atomicity Trace: The Fresh Application Two-Transaction Split

In the fresh application approval flow (`application.service.ts` lines 535–640), execution is intentionally split across **two separate database transactions**:
1. **Transaction 1 (`identity_activate_student_with_capacity`):**
   - Validates that `morning_load < capacity` or `evening_load < capacity`.
   - Atomically increments the bus shift load.
   - Inserts or updates the `users` row.
   - Inserts or updates the `student_profiles` row with `status = 'active'`.
   - **Commits immediately upon RPC completion.**
2. **Node.js Intermediate Execution:**
   - Calls `deleteUnauthUser(app.applicant_uid)`.
3. **Transaction 2 (`finalize_application_approval`):**
   - Updates `public.applications` setting `state = 'approved'` and `processing_lock = false`.
   - **Commits immediately upon RPC completion.**

**What occurs if Transaction 2 fails or the server process crashes between Transaction 1 and Transaction 2?**
- In the TypeScript `catch (error: any)` block (lines 620–639):
  ```typescript
  if (seatCompensation) {
    await Seat.releaseSeat(seatCompensation.busId, seatCompensation.studentId, seatCompensation.shift)
      .catch(releaseErr => {
        console.error(`CRITICAL: Seat compensation failed for ${seatCompensation?.busId}/${seatCompensation?.studentId}:`, releaseErr);
      });
  }
  try {
    await db.rpc('release_application_lock', { p_application_id: applicationId });
  } catch {}
  return { success: false, error: error.message, status: error.status || 500 };
  ```
- **The Codebase Reality:**
  - The compensating logic calls `Seat.releaseSeat`, which decrements the bus load in `buses` to avoid a phantom seat leak.
  - It calls `release_application_lock` to unlock the application in `applications`.
  - **However, it DOES NOT delete or deactivate the newly inserted rows in `public.student_profiles` or `public.users`!**
  - Result: An active student profile and user account exist in PostgreSQL, but the application record remains in `submitted` state with its lock released. If an admin clicks "Approve" a second time, `identity_activate_student_with_capacity` executes an `ON CONFLICT (uid) DO UPDATE` and re-increments the bus capacity cleanly.

#### Rejection Pipeline Trace (`Application.reject`)

```
[ Admin / Moderator Rejection Request ]
                  │
                  ▼
[ db.rpc('reject_application') ]
- Acquires processing_lock on application row
- Returns application data payload
                  │
                  ▼
[ db.rpc('finalize_application_rejection') ]
- Sets application.state = 'rejected'
- Sets application.rejected_at = now()
- Sets application.rejected_by = rejector_uid
- Releases processing_lock = false
                  │
                  ▼
[ Post-Commit Rejection Side Effects ]
├─► rejectApplicationPayment(app.payment_id)
│   (Marks pending payment record as rejected in public.payments)
├─► createAuditEvent('application_rejected')
├─► sendApplicationRejectedNotification (Email via Resend / SMTP)
└─► deleteAsset(publicId) (Cloudinary payment proof deletion in renewal route)
```

---

### 4.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Components | Callers (Who calls it) | Callees (What it calls) | Database Tables / Caches Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `src/domains/application/services/application.service.ts` | `approve`, `approveUnauth`, `reject`, `rejectUnauth`, `verifyUpcoming`, `checkApplication`, `saveDraft`, `submitFinal` | `/api/applications/*`, `/api/renewal-requests/*`, Admin/Moderator pages | `approve_application`, `identity_activate_student_with_capacity`, `approve_renewal_with_seat`, `finalize_application_approval`, `reject_application`, `finalize_application_rejection`, `release_application_lock`, `deleteUnauthUser`, `postCommitApprovalSideEffects` | Mutates `public.applications`, `public.student_profiles`, `public.users`, `public.buses`, `public.unauth_users`, `public.payments`, `public.audit_events`. Invalidates Redis `student:assign:<uid>`. |
| `src/app/api/applications/approve/route.ts` | `POST` (Next.js App Router Route Handler) | Admin UI (`/admin/applications`), Moderator UI | `approve`, `withSecurity`, `requireModeratorPermission`, `getUpdaterInfo` | Mutates database via `Application.approve`. Enforces `RateLimits.UPDATE`. |
| `src/app/api/applications/approve-unauth/route.ts` | `POST` | Moderator UI (`/moderator/applications`) | `approveUnauth`, `adminAuth.verifyIdToken`, `resolveUserRole`, `requireModeratorPermission` | Mutates database via `Application.approveUnauth`. |
| `src/app/api/applications/reject/route.ts` | `POST` | Admin UI, Moderator UI | `reject`, `withSecurity`, `requireModeratorPermission`, `getUpdaterInfo` | Mutates database via `Application.reject`. |
| `src/app/api/renewal-requests/approve-v2/route.ts` | `POST` | Admin Renewal Dashboard, Moderator Renewal Dashboard | `Application.approve`, `verifyToken`, `getUserById`, `requireModeratorPermission`, `sendApplicationApprovedNotification` | Mutates database via `Application.approve`. Sends confirmation email. |
| `src/app/api/renewal-requests/reject/route.ts` | `POST` | Admin Renewal Dashboard, Moderator Renewal Dashboard | `Application.reject`, `verifyToken`, `getUserById`, `requireModeratorPermission`, `deleteAsset` | Mutates database via `Application.reject`. Deletes Cloudinary receipt asset. |

---

### 4.3 Method-by-Method Low-Level Walkthrough

#### 1. `Application.verifyUpcoming` (`src/domains/application/services/application.service.ts`)
- **Signature:** `export async function verifyUpcoming(applicationId: string, verifierData: { uid: string; name: string; role: string }, notes?: string): Promise<{ success: boolean; error?: string; status?: number }>`
- **Control Flow:**
  1. `repository.findByApplicationId(applicationId)`: If missing, returns `{ success: false, error: 'Application not found', status: 404 }`.
  2. State Gate: If `app.state !== 'submitted' && app.state !== 'draft'`, returns `400 Bad Request`.
  3. Updates application in PostgreSQL:
     - Sets `state = 'verified_upcoming'`
     - Sets `verifiedUpcomingAt = now`
     - Sets `verifiedUpcomingBy = verifierData.name`
     - Sets `verifiedUpcomingById = verifierData.uid`
     - Appends entry to `stateHistory`
  4. Emits `createAuditEvent` with `action: 'application_verified_upcoming'`, category `'applications'`, severity `'medium'`.
  5. Returns `{ success: true }`.

#### 2. `Application.approve` (`src/domains/application/services/application.service.ts`)
- **Signature:** `export async function approve(applicationId: string, approverData: { uid: string; name: string; role: string }, notes?: string, overrides?: { busId?: string; startYear?: number; endYear?: number }): Promise<{ success: boolean; studentUid?: string; error?: string; status?: number }>`
- **Control Flow & Branching:**
  1. Calls `db.rpc('approve_application', { p_application_id, p_approver_uid })`.
     - Checks if application exists and is in state `'submitted'`.
     - Acquires lease lock (`processing_lock = true`, lease duration 60s).
     - Returns application record as JSON.
     - If RPC fails or returns `success = false`, immediately returns error and status.
  2. **Path 1 Intercept (Upcoming Applications):**
     - Evaluates `if (isUpcomingApplication(app) && app.state === 'submitted')`.
     - Releases lock via `db.rpc('release_application_lock', { p_application_id })`.
     - Invokes `verifyUpcoming(applicationId, approverData, notes)`.
     - Returns `{ success: true, studentUid: app.applicant_uid }`.
  3. Evaluates `isRenewal = app.application_type === 'renewal' || app.application_type === 'renewal_after_soft_block'`.
  4. **Path 3 (Renewal Applications):**
     - Loads existing student record via `Student.getByUid(app.applicant_uid)`.
     - Computes renewal validity date using `calculateValidUntilDate(baseYear, durationYears, deadlineConfig)`.
     - Enforces max-of-old-and-new invariant: `finalValidUntil = max(existingValidUntil, newValidUntil)`.
     - Computes soft-block and hard-block dates via `computeBlockDatesFromValidUntil`.
     - Evaluates `seatWasReleased = !!student.seatReleasedAt`.
     - **Sub-Path 3A: Post-Soft-Block Renewal (`seatWasReleased && renewalBusId`):**
       - Invokes `db.rpc('approve_renewal_with_seat', { p_application_id, p_approver_uid, p_approved_by, p_student_uid, p_bus_id, p_shift, p_valid_until, p_session_end_year, p_session_duration, p_soft_block, p_hard_block })`.
       - If capacity full, catches `CAPACITY_FULL`, sets `status: 409`, `needsCapacityReview: true`, and throws.
       - If successful, sets `renewalAlreadyFinalized = true`.
     - **Sub-Path 3B: Standard Active Renewal:**
       - Prepares `studentDataForRpc` with updated `valid_until`, `session_end_year`, `status: 'active'`.
  5. **Path 2 (Fresh Applications):**
     - Invokes `buildStudentData(app, approverData, overrides)`.
     - Resolves `targetBusId` and `studentShift`.
     - Calls `db.rpc('identity_activate_student_with_capacity', { p_bus_id, p_shift, p_uid, p_email, p_full_name, p_student_data })`.
     - If bus capacity is exhausted, RPC raises exception `Bus ... is at full capacity`, aborting transaction.
     - On RPC success, sets `seatCompensation = { busId: targetBusId, studentId: app.applicant_uid, shift: studentShift }`.
     - Calls `deleteUnauthUser(app.applicant_uid)` (best effort).
  6. **Step 2: Finalize Application Approval:**
     - If `!renewalAlreadyFinalized`, calls `db.rpc('finalize_application_approval', { p_application_id, p_approver_uid, p_student_data })`.
     - Clears `seatCompensation = null`.
  7. **Step 3: Post-Commit Side Effects:**
     - Calls `postCommitApprovalSideEffects(app, studentData, approverData, isRenewal ? 'renewal' : 'new')`.
       - Online payments: calls `upsertApprovalPayment` or updates `entitlement_status = 'active'`.
       - Offline payments: calls `createOfflinePaymentAtApproval` with retry.
       - Entitlement cache invalidation: calls `invalidateStudentAssignmentCache(app.applicant_uid)` (clears L1 memory, Redis `student:assign:<uid>`, publishes to Redis Pub/Sub).
       - Audit: records `application_approved` event.
       - Notification: sends in-app notification to student.
  8. Returns `{ success: true, studentUid: app.applicant_uid }`.

#### 3. `Application.reject` (`src/domains/application/services/application.service.ts`)
- **Signature:** `export async function reject(applicationId: string, rejectorData: { uid: string; name: string; role: string }, reason: string): Promise<{ success: boolean; error?: string; status?: number }>`
- **Control Flow:**
  1. Calls `db.rpc('reject_application', { p_application_id, p_rejector_uid })`.
     - Locks application row and verifies it is in `submitted` state.
  2. Calls `db.rpc('finalize_application_rejection', { p_application_id, p_rejector_uid })`.
     - Sets `state = 'rejected'`, stamps `rejected_at` and `rejected_by`, releases lock.
  3. If `app.payment_id` exists, calls `rejectApplicationPayment(app.payment_id)` to transition payment to `Rejected`.
  4. Records `application_rejected` event in `audit_events`.
  5. Dispatches rejection email via `sendApplicationRejectedNotification`.
  6. If any step in Step 2 fails, catches error, invokes `release_application_lock`, and returns 500 error.

---

### 4.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Execution Context | PostgreSQL Queries / RPCs Executed | Redis Commands | External Network Calls | Latency Profile |
| :--- | :--- | :--- | :--- | :--- |
| **(a) Path 1: Upcoming Application Review** | 2 RPCs / Queries: `approve_application` (lock), `release_application_lock`, 1 UPDATE: `applications` (via `verifyUpcoming`), 1 INSERT: `audit_events` | 0 | 1 Firebase Auth verification | ~35ms - 55ms |
| **(b) Path 2: Fresh Application Approval (Cold/Success)** | 3 RPCs: `approve_application`, `identity_activate_student_with_capacity`, `finalize_application_approval`; 1 DELETE: `unauth_users`; 1-2 INSERT/UPDATE: `payments`; 1 INSERT: `audit_events`; 1 INSERT: `notifications` | 2 Redis commands: `DEL student:assign:<uid>`, `PUBLISH user:assignment:invalidate` | 1 Firebase Auth verification + optional FCM/Email dispatch | ~85ms - 140ms |
| **(c) Path 3A: Renewal with Seat Reclaim (Post-Soft-Block)** | 1 SELECT: `student_profiles`, 1 RPC: `approve_application`, 1 RPC: `approve_renewal_with_seat` (fused capacity + student update + app finalize in 1 TX); 1 INSERT: `payments`; 1 INSERT: `audit_events`; 1 INSERT: `notifications` | 2 Redis commands: `DEL student:assign:<uid>`, `PUBLISH user:assignment:invalidate` | 1 Firebase Auth verification + 1 Email notification | ~75ms - 120ms |
| **(d) Concurrency / Bus Capacity Full Rejection** | 2 RPCs: `approve_application` (acquires lock), `identity_activate_student_with_capacity` (raises exception: bus full), 1 RPC: `release_application_lock` | 0 | 0 | ~25ms - 40ms |
| **(e) Rejection Execution (`Application.reject`)** | 2 RPCs: `reject_application`, `finalize_application_rejection`; 1 UPDATE: `payments` (if `payment_id`); 1 INSERT: `audit_events` | 0 | 1 Firebase Auth verification + 1 Cloudinary asset delete (`deleteAsset`) + 1 Email notification | ~65ms - 180ms |

---

---

