# Digital Student Boarding Pass, Device Sessions & 4-Gate Scanner Verification Engine

**Module:** Boarding Pass Generation, AES-256-GCM 24h QR Tokens, Single-Device Driver Lock (`device_sessions`) & 4-Gate Gatekeeper  
**File Authority:** `src/app/driver/scan-pass/page.tsx`, `src/lib/security/scanner-auth.ts`, `src/lib/security/encryption.service.ts`, `src/app/api/bus-pass/verify-secure-qr/route.ts`, `src/app/api/driver/device-session/route.ts`, `src/lib/services/device-session-cache.ts`  
**Verification Gates:** Gate 1 (Active Trip & Tamper/Expiry), Gate 2 (Transport Entitlement), Gate 3 (Strict Active-Trip Bus Match), Gate 4 (Shift Compatibility)  

---

# PART 6: Digital Student Boarding Pass Lifecycle & 4-Gate Scanner Verification

### 6.1 Sub-Domain Architecture & Exact Execution Pipeline

Every student boarding pass is cryptographically generated and signed. To guarantee offline durability and prevent ticket sharing, passes are protected by:
- **AES-256-GCM Authenticated Encryption**
- **PBKDF2 Key Derivation** with an in-memory 5,000-entry LRU cache
- **128-bit HMAC-SHA256 Signatures** (Version 2 payload)
- **4 Strict Verification Gates** (Tamper, Entitlement, 2-Tier Bus Match, Shift Compatibility)

```
Student Passes Mobile Screen to Conductor
                    │
                    ▼
Conductor Scans QR (POST /api/bus-pass/verify-secure-qr { secureToken, scannerBusId })
                    │
                    ▼
┌────────────────────────────────────────────────────────┐
│ GATE 1: Tamper & Integrity Check                      │
│ - quickValidateQRToken: Verifies 128-bit HMAC-SHA256   │
│ - decryptQRCodeData: Decrypts AES-256-GCM payload     │
│ - Validates 24-hour token expiry                       │
└───────────────────────────┬────────────────────────────┘
                            │ PASS
                            ▼
┌────────────────────────────────────────────────────────┐
│ GATE 2: Transport Entitlement Check                   │
│ - getTransportEntitlement(studentData)                 │
│ - Status must be 'active' (denies 'soft_blocked', etc.)│
│ - Checks validUntil date against server time           │
└───────────────────────────┬────────────────────────────┘
                            │ PASS
                            ▼
┌────────────────────────────────────────────────────────┐
│ GATE 3: Strict Active-Trip Bus Match Verification       │
│ - Resolves conductor's active bus strictly from        │
│   active_trips (driver_id = auth.uid, status='active', │
│   expires_at > NOW()) via scanner-auth.ts (15s cache)  │
│ - No fallback to buses.primary_driver_uid              │
│ - Matches student.busId with scannerBusId              │
└───────────────────────────┬────────────────────────────┘
                            │ PASS
                            ▼
┌────────────────────────────────────────────────────────┐
│ GATE 4: Shift Compatibility Verification               │
│ - Checks active trip shift (Morning vs Evening)        │
│ - Rejects if student shift does not match trip shift   │
│   (Students with shift='Both' allowed on all trips)    │
└───────────────────────────┬────────────────────────────┘
                            │ PASS
                            ▼
           HTTP 200: { status: 'success', canBoard: true } (Read-only; does not mutate waiting_flags)
```

---

## Single-Device Driver Lock (`public.device_sessions`)
- Enforced by `POST /api/driver/device-session` (`src/app/api/driver/device-session/route.ts`) and `src/lib/services/device-session-cache.ts` (process-local in-memory cache).
- `public.device_sessions` uses `id UUID PRIMARY KEY` with `CONSTRAINT unique_user_feature UNIQUE(user_id, feature)`.
- Prevents concurrent multi-device trip/scanner sessions under the same driver identity (`24h` lease, `30s` active heartbeat window).

---

---

