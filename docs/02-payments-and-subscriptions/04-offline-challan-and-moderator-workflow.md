# Offline Bank Challan / Receipt Workflow, Moderator Queue & Audit Verification (Forensic Truth)

**Module:** Bank Challans, Counter Cash Receipts, Moderator Verification Queue, Document Audit & Approval RPCs  
**File Authority:** `src/app/api/applications/submit-final/route.ts`, `src/app/api/student/renew-service-v2/route.ts`, `src/app/api/payments/approve/route.ts`, `src/app/api/payments/reject/route.ts`, `src/app/api/renewal-requests/approve-v2/route.ts` (note: legacy `/api/renew-services` returns `410 Gone`)  
**Database Tables:** `payments`, `applications`, `audit_events`  

---

# PART 5: Offline Bank Challan / Receipt Workflow, Moderator Verification Queue & Granular RBAC

### 5.1 Sub-Domain Architecture & Exact Execution Pipeline

The offline payment lifecycle enforces a strict financial ledger invariant: **Student submission of an offline payment reference or bank receipt creates NO row in `public.payments`**. The submission exists solely as an application in `state = 'submitted'` with the payment reference, amount, and Cloudinary receipt URL stored inside `form_data`. 

An immutable completed payment row is created in `public.payments` **ONLY when an authorized Admin or Moderator reviews and approves the application**.

```
  STUDENT APPLICANT                  CLOUDINARY / SERVER               ADMIN / MODERATOR
         │                                   │                                 │
         │─── 1. POST /api/upload ──────────►│                                 │
         │    (Image buffer, 5MB cap,        │                                 │
         │     strip EXIF, unique public_id) │                                 │
         │◄── Returns secure_url ────────────│                                 │
         │                                                                     │
         │─── 2. POST /api/student/renew-service-v2 (or /submit-final) ───────►│
         │    (paymentMode: 'offline', transactionId, receiptImageUrl)         │
         │    [Inserts into public.applications with state='submitted']        │
         │    [ZERO writes to public.payments at this stage]                   │
         │                                                                     │
         │                                   ┌─────────────────────────────────┴─────────────────────────────────┐
         │                                   │                                                                   │
         │                                   ▼                                                                   ▼
         │                        [PATH A: APPROVAL]                                                  [PATH B: REJECTION]
         │                                   │                                                                   │
         │                    POST /api/renewal-requests/approve-v2                               POST /api/renewal-requests/reject
         │                    (or /api/applications/approve)                                      (or /api/applications/reject)
         │                                   │                                                                   │
         │                    requireModeratorPermission(                                         requireModeratorPermission(
         │                      auth, 'payments',                                                   auth, 'payments',
         │                      'canApproveOfflinePayment'                                          'canRejectOfflinePayment'
         │                    )                                                                   )
         │                                   │                                                                   │
         │                    Application.approve(applicationId, approver)                        Application.reject(applicationId, rejector, reason)
         │                                   │                                                                   │
         │                    1. RPC approve_application (Lock row)                               1. RPC reject_application (Lock row)
         │                    2. If Renewal & Seat Released:                                      2. RPC finalize_application_rejection
         │                       RPC approve_renewal_with_seat                                    3. Audit event ('application_rejected')
         │                       Else Fresh:                                                      4. Dispatch rejection email
         │                       RPC identity_activate_student_with_capacity                      5. Delete receipt image from Cloudinary
         │                    3. RPC finalize_application_approval                                               │
         │                    4. Post-Commit Side Effects:                                                       ▼
         │                       - createOfflinePaymentAtApproval()                                        HTTP 200 { success: true }
         │                         [status='Completed', method='Offline',
         │                          paymentId='ORTF_...' or 'OADF_...']
         │                       - Audit event ('application_approved')
         │                       - Dispatch approval email
         │                       - Delete receipt image from Cloudinary
         │                                   │
         │                                   ▼
         │◄──────────────────────── HTTP 200 { success: true }
```

---

### 5.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Components | Callers (Who calls it) | Callees (What it calls) | Database Tables / Caches Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `src/app/api/upload/route.ts` | `POST` | Student checkout / application forms | `verifyTokenOnly`, `checkRateLimit`, `cloudinary.uploader.upload_stream`, `sanitizeFolder` | Rate limit in-memory cache; External Cloudinary asset store |
| `src/lib/security/moderator-permissions.ts` | `getModeratorPermissions`, `requireModeratorPermission`, `requireAdminPermission`, `isModeratorActive`, `invalidateModeratorPermissionCache` | API Route Handlers across `/api/applications/*`, `/api/renewal-requests/*`, `/api/students/*` | `getModeratorById` (Identity domain), `mergeWithDefaults` | Reads `moderator_profiles` (with 60-second in-memory LRU cache: `permissionCache`) |
| `src/lib/types/moderator-permissions.ts` | `DEFAULT_MODERATOR_PERMISSIONS`, `FULL_MODERATOR_PERMISSIONS`, `ZERO_MODERATOR_PERMISSIONS`, `mergeWithDefaults` | `moderator-permissions.ts` | Pure configuration & types | None |
| `src/app/api/renewal-requests/approve-v2/route.ts` | `POST` | Admin / Moderator Renewal Workbench | `verifyToken`, `getUserById`, `requireModeratorPermission`, `Application.getById`, `Application.approve`, `extractPublicId`, `deleteAsset`, `sendApplicationApprovedNotification` | Reads/mutates `public.applications`, `public.student_profiles`, `public.payments` |
| `src/app/api/renewal-requests/reject/route.ts` | `POST` | Admin / Moderator Renewal Workbench | `adminAuth.verifyIdToken`, `getUserById`, `requireModeratorPermission`, `Application.getById`, `Application.reject`, `extractPublicId`, `deleteAsset` | Mutates `public.applications`, `public.audit_events` |
| `src/app/api/applications/approve/route.ts` | `POST` | Admin / Moderator Application Workbench | `withSecurity`, `getUpdaterInfo`, `requireModeratorPermission`, `Application.approve` | Reads/mutates `public.applications`, `public.student_profiles`, `public.buses`, `public.payments` |
| `src/app/api/applications/reject/route.ts` | `POST` | Admin / Moderator Application Workbench | `withSecurity`, `getUpdaterInfo`, `requireModeratorPermission`, `Application.reject` | Mutates `public.applications`, `public.audit_events` |
| `src/domains/application/services/application.service.ts` | `approve`, `reject`, `postCommitApprovalSideEffects` | Application approval/rejection API routes | DB RPCs (`approve_application`, `approve_renewal_with_seat`, `identity_activate_student_with_capacity`, `finalize_application_approval`, `release_application_lock`, `reject_application`, `finalize_application_rejection`), `createOfflinePaymentAtApproval`, `upsertApprovalPayment` | Mutates `public.applications`, `public.buses`, `public.student_profiles`, `public.payments`, `public.audit_events` |
| `src/lib/payment/payment.service.ts` | `createOfflinePaymentAtApproval` | `postCommitApprovalSideEffects` in Application service | `generateOfflinePaymentId`, `paymentsSupabaseService.createPayment` | Mutates `public.payments` (status: Completed, method: Offline) |
| `src/lib/types/payment.ts` | `generateOfflinePaymentId`, `generateOnlinePaymentId` | `createOfflinePaymentAtApproval`, admin create user | `getSecureRandomString` (crypto PRNG) | None |

---

### 5.3 Method-by-Method Low-Level Walkthrough

#### 1. Secure Proof Upload: `POST /api/upload` (`src/app/api/upload/route.ts`)
- **Authentication:** Mandatory Firebase auth token via `verifyTokenOnly(request)`. Unauthenticated calls yield HTTP 401.
- **Rate Limiting:** Enforces strict 5 uploads per 60 seconds per user (`createRateLimitId(user.uid, 'upload')`). Violations return HTTP 429 with `Retry-After` header.
- **File Validation:**
  - MIME Allowlist: Strictly JPEG (`image/jpeg`), PNG (`image/png`), and WebP (`image/webp`). Reject all others with HTTP 400.
  - File Size: Maximum 5 MB (`MAX_FILE_SIZE = 5 * 1024 * 1024`). Reject larger with HTTP 400.
- **Cloudinary Ingestion:**
  - Folder sanitization: Restricts upload targets to allowlisted directory prefixes.
  - Generates unique random `public_id` on the server; `overwrite: false`.
  - Strips EXIF and geolocation metadata via transformation `[{ flags: 'strip_profile' }]`.
  - Returns `{ url: result.secure_url, public_id: result.public_id }`.

---

#### 2. Granular Moderator RBAC Guard: `requireModeratorPermission` (`src/lib/security/moderator-permissions.ts`)
- **Signature:** `requireModeratorPermission<C extends PermissionCategory>(auth: SecurityAuth, category: C, permission: PermissionKey<C>, requestId?: string): Promise<NextResponse | null>`
- **Control Flow:**
  1. **Admin Exemption:** If `auth.role === 'admin'`, immediately returns `null` (allowed unconditionally).
  2. **Non-Moderator Check:** If `auth.role !== 'moderator'`, returns **HTTP 403 Forbidden** (`'Insufficient permissions'`).
  3. **Permission Resolution with 60-Second In-Memory LRU Cache:**
     - Checks `permissionCache.get(uid)`. If valid and `Date.now() < cached.expiresAt`, returns cached permissions object.
     - On cache miss, fetches moderator record via `getModeratorById(uid)` from `moderator_profiles`.
     - If moderator profile is suspended or `status !== 'active'`, returns `ZERO_MODERATOR_PERMISSIONS` (all flags `false`).
     - Otherwise merges stored permissions with `DEFAULT_MODERATOR_PERMISSIONS`.
     - Caches result for 60 seconds (`PERMISSION_CACHE_TTL_MS = 60_000`), capped at 1,000 entries.
  4. **Evaluation:** Checks `Boolean(permissions[category]?.[permission])`.
     - If `true`, returns `null` (access permitted).
     - If `false`, returns **HTTP 403 Forbidden** (`'Moderator permission not granted'`).
- **Granular Categories & Keys for Payments/Applications:**
  - `category: 'applications'`, `permission: 'canApprove'` (general admission approval)
  - `category: 'applications'`, `permission: 'canReject'` (general admission rejection)
  - `category: 'payments'`, `permission: 'canApproveOfflinePayment'` (renewal offline approval)
  - `category: 'payments'`, `permission: 'canRejectOfflinePayment'` (renewal offline rejection)

---

#### 3. Renewal Approval Handler: `POST /api/renewal-requests/approve-v2` (`src/app/api/renewal-requests/approve-v2/route.ts`)
- **Authentication & RBAC:**
  - Reads Bearer token, verifies via `verifyToken(token)`.
  - Checks approver profile in Identity domain (`getUserById`). Must have role `admin` or `moderator`.
  - Enforces `requireModeratorPermission(auth, 'payments', 'canApproveOfflinePayment')`.
- **Pre-Conditions:**
  - Fetches application via `Application.getById(requestId)`. Must exist, else HTTP 404.
  - State check: `app.state === 'submitted'`. If already processed, returns HTTP 400.
  - Type check: `app.applicationType === 'renewal' || 'renewal_after_soft_block'`.
- **Execution via `Application.approve`:**
  - Invokes `Application.approve(requestId, { uid, name, role })`.
  - If approval fails, returns HTTP 500 or error status from domain.
- **Post-Commit Side Effects (Executed via `Promise.allSettled`):**
  1. Cloudinary Cleanup: Extracts public ID from `fd.receiptImageUrl` via `extractPublicId` and calls `deleteAsset(publicId)`.
  2. Email Notification: Calls `sendApplicationApprovedNotification` to student with assigned bus, shift, and new `validUntil` date.
  3. Returns HTTP 200 `{ success: true, message: 'Renewal approved successfully' }`.

---

#### 4. Renewal Rejection Handler: `POST /api/renewal-requests/reject` (`src/app/api/renewal-requests/reject/route.ts`)
- **Authentication & RBAC:**
  - Enforces `requireModeratorPermission(auth, 'payments', 'canRejectOfflinePayment')`.
- **Pre-Conditions:**
  - Requires `requestId` and `reason`.
  - Validates application is a renewal in `state = 'submitted'`.
- **Execution via `Application.reject`:**
  - Invokes `Application.reject(requestId, { uid, name, role }, reason)`.
  - Rejection identity is extracted strictly from the authenticated session, ignoring client-provided names.
- **Post-Commit Side Effects:**
  - Rejection email dispatched inside `Application.reject`.
  - If `receiptImageUrl` is present, deletes proof asset from Cloudinary via `deleteAsset(publicId)`.
  - Returns HTTP 200 `{ success: true, message: 'Renewal request rejected successfully' }`.

---

#### 5. Application Orchestration: `Application.approve` (`src/domains/application/services/application.service.ts`)
- **Step 1: Application Lock RPC (`approve_application`):**
  - Calls PostgreSQL RPC `approve_application(p_application_id, p_approver_uid)`.
  - Atomically locks the application row (`FOR UPDATE`), verifies `state = 'submitted'`, and assigns the lock.
- **Step 2A: Renewal Execution Path:**
  - If commuter was soft-blocked and their seat was released (`seatWasReleased = !!student.seatReleasedAt` and `renewalBusId` exists):
    - Invokes atomic RPC `approve_renewal_with_seat`.
    - Atomically locks `public.buses` row, checks load against capacity, increments load, updates `student_profiles`, clears `seat_released_at`, and commits application approval in a single database transaction.
    - Sets `renewalAlreadyFinalized = true`.
  - If standard renewal (seat not released):
    - Computes updated validity (`calculateValidUntilDate`, `computeBlockDatesFromValidUntil`).
    - Prepares student update payload for `finalize_application_approval`.
- **Step 2B: Fresh Application Path:**
  - Builds student data payload via `buildStudentData`.
  - If bus assigned: Calls atomic RPC `identity_activate_student_with_capacity` (fuses bus load increment and identity profile creation).
  - If no bus assigned: Calls RPC `identity_activate_student`.
- **Step 2C: Application Finalization:**
  - If not already finalized, calls RPC `finalize_application_approval` to commit changes.
- **Step 3: Post-Commit Side Effects (`postCommitApprovalSideEffects`):**
  - Offline Payment Generation:
    ```typescript
    createOfflinePaymentAtApproval({
        studentId: studentIdVal,
        studentUid: app.applicant_uid,
        studentName: studentNameVal,
        amount,
        durationYears: studentData.durationYears,
        sessionStartYear: studentData.sessionStartYear,
        sessionEndYear: studentData.sessionEndYear,
        validUntil: studentData.validUntil,
        transactionId: app.form_data?.paymentInfo?.paymentReference || '',
        paidAt: new Date(app.form_data?.paymentInfo?.paidAt),
        receipt: app.form_data?.paymentInfo?.paymentEvidenceUrl || '',
        approverUserId: approverData.uid,
        approverName: approverData.name,
        approverEmpId: '',
        approverRole: approverData.role,
        purpose,
    })
    ```
  - Audit Logging: Logs `application_approved` to `public.audit_events`.

---

#### 6. Offline Payment Creation: `createOfflinePaymentAtApproval` (`src/lib/payment/payment.service.ts`)
- **ID Generation:** Calls `generateOfflinePaymentId(purpose)`.
  - For `new_registration`: Generates `OADF_${Date.now()}_${cryptoRandom8}` (Offline Admission Fee).
  - For `renewal`: Generates `ORTF_${Date.now()}_${cryptoRandom8}` (Offline Renewal Transport Fee).
- **Ledger Insertion:** Calls `paymentsSupabaseService.createPayment`:
  - Sets `method = 'Offline'`.
  - Sets `status = 'Completed'`.
  - Stores `offline_transaction_id = request.transactionId` (the student's bank reference).
  - Records manual approver audit metadata: `approvedBy: { type: 'Manual', userId, name, role }`.
  - Records `transaction_date = request.paidAt` (student's payment timestamp).

---

### 5.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Scenario | PostgreSQL Queries / RPCs | Redis Commands | External Gateway Calls | Total I/O Operations |
| :--- | :--- | :--- | :--- | :--- |
| **(a) Cold Execution: Student Offline Proof Upload (`POST /api/upload`)** | **0 DB Queries** | **0** | **1 Cloudinary Call:**<br>1. `cloudinary.uploader.upload_stream` | **1 I/O Op** |
| **(b) Cold Execution: Moderator Offline Approval (Renewal with Seat Reclamation)** | **7 Queries / RPCs:**<br>1. Select `moderator_profiles` for permissions<br>2. Select `applications` by ID<br>3. RPC `approve_application` (Lock)<br>4. Select `student_profiles` by UID<br>5. RPC `approve_renewal_with_seat` (Atomic capacity check + seat increment + student update + app finalize)<br>6. Insert `public.payments` (`createOfflinePaymentAtApproval`)<br>7. Insert `public.audit_events` | **0** | **2 External Calls:**<br>1. Cloudinary `deleteAsset`<br>2. Resend / SMTP Email API (`sendApplicationApprovedNotification`) | **9 I/O Ops** |
| **(c) Warm Execution: Moderator Offline Approval (Permissions Cached in LRU)** | **6 Queries / RPCs:**<br>(Omits `moderator_profiles` lookup due to 60s memory cache; executes RPCs 2 through 7) | **0** | **2 External Calls** (Cloudinary delete + Email) | **8 I/O Ops** |
| **(d) Rejection Execution (Moderator Rejects Offline Application)** | **4 Queries / RPCs:**<br>1. Check `moderator_profiles` (or warm cache)<br>2. RPC `reject_application` (Lock)<br>3. RPC `finalize_application_rejection`<br>4. Insert `public.audit_events` | **0** | **2 External Calls:**<br>1. Cloudinary `deleteAsset`<br>2. Rejection Email API | **6 I/O Ops** |
| **(e) Concurrent Collision (Two moderators approve same application simultaneously)** | **2 Queries total for loser:**<br>1. Moderator auth check<br>2. RPC `approve_application` fails immediately on row lock (`ALREADY_LOCKED` / `INVALID_STATE`) | **0** | **0 External Calls** (Fails closed before external side effects) | **2 I/O Ops** |

---

---

