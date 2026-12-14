# Operational Relief Pool & Dynamic Conductor QR Check-In Architecture (Forensic Truth)

**Module:** Reserve Driver/Relief Pool, Emergency Shift Subbing, Conductor QR Check-In & Multi-Operator Roster Locks  
**File Authority:** `src/app/api/fleet/relief-pool/route.ts`, `src/app/driver/checkin/page.tsx`, `src/domains/fleet/`  
**Operational Scope:** High-concurrency transit dispatch without driver starvation or ghost vehicle trips  

---

# PART 5: The Operational Relief Pool & Dynamic Conductor QR Check-In Architecture

### 5.1 Sub-Domain Architecture & Exact Execution Pipeline

In university transit operations, driver absenteeism and vehicle breakdowns require dynamic relief driver dispatch. ADTU ITMS enforces a **2-Tier Authority Model**:
1. **Tier 1 (On-Duty Live Driver):** Resolved from `public.active_trips`. The driver who currently scanned the vehicle's QR code and holds the distributed lock.
2. **Tier 2 (Off-Duty Primary Bus Fallback):** Resolved from `buses.primary_driver_uid`. Displayed when no active trip is running.

```
Driver Scans Physical Bus QR Sticker
                 │
                 ▼
  POST /api/driver/resolve-bus-qr
                 │
  Validates QR format (`bus:<id>` or raw UUID)
  Queries PostgreSQL `buses` & `active_trips`
                 │
   Is bus already locked by another driver?
   ├─ YES ──> Returns `isOperatedByOther: true`, `activeDriverId: <uid>`
   └─ NO  ──> Returns bus details and preselects shift via IST time
                 │
                 ▼
     Select Shift & Confirm
  (IST Hour < 12 ? 'Morning' : 'Evening')
                 │
                 ▼
    POST /api/driver/initiate-trip
                 │
       acquire_trip_lock RPC
  (Automatic Stale Opposite-Shift Archive)
                 │
                 ▼
Trip Lock Granted -> Redirect to Live Tracking
```

---

---

