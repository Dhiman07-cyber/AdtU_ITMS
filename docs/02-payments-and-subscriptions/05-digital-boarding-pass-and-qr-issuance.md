# Digital Boarding Pass Issuance, 128-Bit Cryptographic QR Tokens & Verification (Forensic Truth)

**Module:** Boarding Pass Generation, AES/HMAC QR Tokens, Client-Side Canvas PDF Receipts & 4-Gate Scanner Validation  
**File Authority:** `src/app/student/pass/page.tsx`, `src/lib/services/qr-token.service.ts`, `src/components/pass/BoardingPassCard.tsx`  
**Security Standard:** 128-Bit Token Rotation, Anti-Replay Nonce, Offline Driver Validation  

---

# PART 7: Digital Boarding Pass Issuance, 128-Bit Cryptographic QR Tokens, PDF Receipts & Scanner Verification

### 7.1 Sub-Domain Architecture & Exact Execution Pipeline

The Boarding Pass and Document Verification subsystem provides cryptographically authenticated digital passes and university-stamped transaction receipts.

The architecture supports two distinct verification channels:
1. **Physical Bus Boarding Channel (Driver / Conductor Terminal)**:
   - Scans either a **Version 2 128-bit encrypted QR token** or a **Raw Student UID**.
   - Validates live account entitlement (`getTransportEntitlement`) and route assignment (`scannerBusMatchesStudent`).
   - Cross-checks with the active trip context in `public.active_trips`.
2. **Financial Proof & Receipt Channel (Audit / Admin / Conductor Verification)**:
   - Scans document QR tokens embedded on PDF receipts (`ADTU-R2-...` or legacy `ADTU-R1-...`).
   - Validates digital document signatures against `public.payments.document_signature` via RSA-2048 / HMAC-SHA256.

```
                                  STUDENT DIGITAL PASS / RECEIPT
                                                │
                ┌───────────────────────────────┴───────────────────────────────┐
                │                                                               │
     [STUDENT BUS PASS DISPLAY]                                     [PDF RECEIPT VERIFICATION]
   (InlineQRDisplay / bus-pass page)                                (Scanned from Printed/PDF Receipt)
                │                                                               │
   Renders QRCodeCanvas(value)                                      Token format: 'ADTU-R2-...' / 'ADTU-R1-...'
   Either AES-256-GCM Token or UID                                              │
                │                                                               ▼
                ▼                                                   POST /api/receipt/verify
     DRIVER / MODERATOR SCANNER                                     (Role: admin / moderator with payment perms)
  (detectScanType -> verifyStudent)                                             │
                │                                                   1. Parse parseSecureQRData (rid, sig)
   scannedData.length > 60 && base64url?                            2. Fetch payments by ID from Supabase
    ├── YES ──► POST /api/bus-pass/verify-secure-qr                 3. Check status === 'Completed'
    │            │                                                  4. verifyReceiptIntegrity:
    │            ├── 1. quickValidateQRToken (Fast HMAC check)      │  RSA-2048 verification against
    │            ├── 2. decryptQRCodeData (AES-256-GCM + PBKDF2)    │  payment.document_signature
    │            ├── 3. DerivedKeyCache (5,000 LRU check)           │
    │            ├── 4. Token Expiry Check (24h window)             ▼
    │            └── 5. Resolve student profile from DB             HTTP 200 { valid: true, status: 'valid' }
    │
    └── NO  ──► POST /api/bus-pass/verify-student (Raw UID)
                 │
                 ▼
         COMMON LIVE BUS VERIFICATION:
         ├── Query public.active_trips (Trip status and 12h expiry check)
         ├── getTransportEntitlement(studentData):
         │    - Rejects 'soft_blocked'
         │    - Rejects expired 'valid_until'
         │    - Rejects pending renewal applicants
         │    - Rejects future students
         ├── scannerBusMatchesStudent(scannerBusId, student.busId)
         └── Return Privacy-Minimal Response:
              { canBoard: accountValid && busMatchesScanner,
                status: 'success' | 'bus_mismatch' | 'session_expired' }
```

---

### 7.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Functions / Components | Callers (Who calls it) | Callees (What it calls) | Database Tables / Caches Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `src/lib/security/encryption.service.ts` | `encryptQRCodeData`, `decryptQRCodeData`, `quickValidateQRToken`, `clearDerivedKeyCache` | `verify-secure-qr`, student bus pass, testing | `crypto.pbkdf2Sync`, `crypto.createCipheriv`, `crypto.createDecipheriv`, `crypto.createHmac`, `crypto.timingSafeEqual` | In-memory LRU key cache (`derivedKeyCache`, max 5,000 entries) |
| `src/app/api/bus-pass/verify-secure-qr/route.ts` | `POST` | Driver / Moderator Scanner (`BusPassScannerModal`, `verification/page.tsx`) | `verifyApiAuth`, `checkRateLimit`, `validateStudentScannerContext`, `quickValidateQRToken`, `decryptQRCodeData`, `getByUid`, `getTransportEntitlement`, `scannerBusMatchesStudent` | Reads `public.active_trips`, `public.student_profiles` |
| `src/app/api/bus-pass/verify-student/route.ts` | `POST` | Driver / Moderator Scanner (fallback for unencrypted UID QR) | `verifyApiAuth`, `checkRateLimit`, `validateStudentScannerContext`, `getByUid`, `getTransportEntitlement`, `scannerBusMatchesStudent` | Reads `public.active_trips`, `public.student_profiles` |
| `src/app/api/receipt/verify/route.ts` | `POST` | Moderator Document Verification Queue | `withSecurity`, `canVerifyPaymentReceipt`, `parseSecureQRData`, `paymentsSupabaseService.getPaymentById`, `buildDocumentPayloadFromPayment`, `verifyReceiptIntegrity` | Reads `public.payments`, `public.moderator_profiles` |
| `src/lib/services/receipt-pdf.ts` | `renderReceiptPdf` | Payment download routes, receipt generators | `jsPDF` (Node / browser vector canvas) | None (Pure PDF rendering to Buffer) |
| `src/app/student/bus-pass/page.tsx` | Default React Page (`StudentBusPassPage`) | Student navigation | `useAuth`, `getStudentByUid`, `getBusById`, `getRouteById`, `hasTransportEntitlement`, `InlineQRDisplay` | None (Client read) |
| `src/components/bus-pass/InlineQRDisplay.tsx` | Default React Component (`InlineQRDisplay`) | `StudentBusPassPage` | `QRCodeCanvas` (`qrcode.react`), HTML Canvas 2D exporter | None |

---

### 7.3 Method-by-Method Low-Level Walkthrough

#### 1. QR Cryptographic Engine: `encryption.service.ts`
- **Key Derivation with 5,000-entry LRU Cache (`deriveKey`):**
  - Algorithm: PBKDF2 with SHA-256, 100,000 iterations (`ITERATION_COUNT = 100000`), 256-bit key length (`KEY_LENGTH = 32`).
  - Cache Key: `salt.toString('hex') + ':' + secret`.
  - Cache Maintenance: When cache reaches `MAX_KEY_CACHE_SIZE = 5000`, evicts oldest 1,000 entries. Prevents Node.js event-loop CPU starvation on high-frequency scan loops.
- **Token Anatomy (`encryptQRCodeData`):**
  1. Payload: JSON object containing `{ uid, enrollmentId, name, busId, issuedAt, expiresAt: issuedAt + 24h, version: 1 }`.
  2. Generates random 16-byte salt and 16-byte IV (`crypto.randomBytes`).
  3. Encrypts payload with `aes-256-gcm` (128-bit authentication tag).
  4. Packs combined buffer:
     ```
     [Version (1 byte = 0x02)] + [Salt (16 bytes)] + [IV (16 bytes)] + [AuthTag (16 bytes)] + [Ciphertext (N bytes)]
     ```
  5. Computes HMAC-SHA256 signature across the entire combined buffer using `SIGNING_KEY`.
  6. Slices the first 16 bytes (128 bits) of the HMAC: `signature.subarray(0, 16)`.
  7. Appends 16-byte signature to the buffer and encodes as `base64url`.
- **Token Verification & Decryption (`decryptQRCodeData`):**
  1. Decodes `base64url` string. Checks minimum length: `1 + 16 + 16 + 16 + 8 + 1`.
  2. Reads version byte:
     - Version 2: Signature length is 16 bytes (128-bit).
     - Version 1: Signature length is 8 bytes (64-bit, legacy backward compatibility).
  3. Extracts `salt`, `iv`, `authTag`, `ciphertext`, and `signature`.
  4. Verifies HMAC signature using `crypto.timingSafeEqual`. Returns `null` if tampered.
  5. Derives key from salt using cached PBKDF2.
  6. Decrypts ciphertext with AES-256-GCM and verifies 16-byte authTag. Returns `null` if corrupted.
  7. Parses JSON and verifies `Date.now() <= payload.expiresAt`. Returns `null` if expired.

---

#### 2. Secure QR Verification Route: `POST /api/bus-pass/verify-secure-qr` (`src/app/api/bus-pass/verify-secure-qr/route.ts`)
- **Authentication & Rate Limiting:**
  - Roles permitted: `['driver', 'admin', 'moderator']`.
  - Rate limit: Capped per user via `RateLimits.BUS_PASS_VERIFY` (60 scans / min). Exceeded returns HTTP 429.
- **Fast Rejection of Camera Noise (`quickValidateQRToken`):**
  - Runs fast HMAC signature check on raw base64 token before performing heavy PBKDF2 key derivation or database lookups.
- **Active Trip Coordination:**
  - Queries `public.active_trips` for `bus_id = scannerBusId AND status = 'active'`.
  - Flags `isTripStale = true` if the trip was initiated > 12 hours ago.
- **Live Entitlement Enforcement (`getTransportEntitlement`):**
  - Resolves live `student_profiles` row via `getByUid(qrPayload.uid)`.
  - Evaluates account status: soft-blocked students, students past `valid_until`, and renewal applicants awaiting approval are strictly rejected with `status = 'session_expired'`, even if presenting a cryptographically valid token.
- **Bus Assignment Matching (`scannerBusMatchesStudent`):**
  - Compares `scannerBusId` with student's assigned bus. Mismatch returns `status = 'bus_mismatch'`.
- **Privacy-Minimal Return:**
  - Returns `canBoard = accountValid && busMatchesScanner`.
  - Omits student email, phone, financial records, and internal notes.

---

#### 3. Receipt Verification Route: `POST /api/receipt/verify` (`src/app/api/receipt/verify/route.ts`)
- **Granular Moderator Permission Check:**
  - Enforces `canVerifyPaymentReceipt` (`permissions.payments.canApproveOfflinePayment || canRejectOfflinePayment`).
- **Token Format Detection:**
  - `ADTU-R2-...`: Version 2 Document QR (RSA-2048 cryptographic signature).
  - `ADTU-R1-...`: Version 1 Document QR (HMAC-SHA256 signature).
- **Integrity Verification:**
  - Looks up payment record in `public.payments` by `receiptId`.
  - Verifies `status === 'Completed'`.
  - For V2: Reconstructs document payload via `buildDocumentPayloadFromPayment(payment)` and calls `verifyReceiptIntegrity` to match against stored `document_signature`.
  - Detects and rejects any altered receipt amounts or falsified dates.

---

#### 4. Vector PDF Receipt Generator: `renderReceiptPdf` (`src/lib/services/receipt-pdf.ts`)
- **Engine:** `jsPDF` generating A4 compressed documents.
- **Layout & Structure:**
  - University Crest & Header (Sankar Madhab Path, Panikhaiti, Guwahati - 781026).
  - Transaction Receipt Number & Formatted Timestamp.
  - Embedded Verification QR Code (PNG image rendered directly at coordinate 159, 43, size 32x32 mm).
  - Student Details Box (Name, Enrollment ID, Department, Payment Method).
  - Subscription Progression Box: Displays `Initial Validity` and `Updated Validity` with academic session years.
  - Total Amount Box with Indian Rupee currency formatting.
  - Approver name and payment reference metadata.
  - Outputs binary `Buffer` suitable for HTTP streaming.

---

### 7.4 Exact I/O, Database Query, Redis & External API Count Matrix

| Scenario | PostgreSQL Queries / RPCs | Redis Commands | External Gateway Calls | Total I/O Operations |
| :--- | :--- | :--- | :--- | :--- |
| **(a) Boarding Scan: Secure QR (`POST /api/bus-pass/verify-secure-qr`)** | **2 DB Queries:**<br>1. Select `active_trips` by `bus_id` and `status='active'`<br>2. Select `student_profiles` by UID (`getByUid`) | **0** | **0** (Cryptographic decryption performed in-memory via `derivedKeyCache`) | **2 I/O Ops** |
| **(b) Boarding Scan: Raw UID (`POST /api/bus-pass/verify-student`)** | **2 DB Queries:**<br>1. Select `active_trips` by `bus_id` and `status='active'`<br>2. Select `student_profiles` by UID (`getByUid`) | **0** | **0** | **2 I/O Ops** |
| **(c) Moderator Document Receipt Scan (`POST /api/receipt/verify`)** | **2 DB Queries:**<br>1. Select `moderator_profiles` for permissions (or warm LRU)<br>2. Select `public.payments` by ID (`getPaymentById`) | **0** | **0** (RSA-2048 / HMAC verification in-memory) | **2 I/O Ops** |
| **(d) Client PDF Receipt Generation (`renderReceiptPdf`)** | **0 DB Queries** (Takes pre-fetched payment record) | **0** | **0** (Pure in-memory CPU/canvas rendering to Buffer) | **0 I/O Ops** |

---

---

