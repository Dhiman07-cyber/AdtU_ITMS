# Authentication Architecture, Edge Perimeter Proxy & Dual Identity Spine (Forensic Truth)

**Module:** Firebase Auth, Edge Proxy (`src/proxy.ts`), Timing-Safe First Admin Bootstrap, Dual-Layer Identity & WS Auth (`server/authenticator.ts`)  
**File Authority:** `src/proxy.ts`, `src/lib/security/api-security.ts`, `src/lib/security/role-cache.ts`, `src/app/api/create-first-admin/route.ts`, `server/authenticator.ts`  
**Security Gate:** OWASP ASVS V2 & V3, Cloudflare/Reverse-Proxy IP Spoof Guard  

---

# PART 2: Edge Perimeter Proxy, API Security Gateway, Anti-Spoofing IP Resolution & CSRF Protection

### 2.1 Sub-Domain Architecture & Exact Execution Pipeline

The Edge Perimeter Proxy (`src/proxy.ts`) acts as the L7 ingress firewall. Every HTTP request passes through `proxy.ts` before reaching Next.js route handlers or page renderers.

```
Incoming Request
      │
      ▼
┌────────────────────────────────────────────────────────┐
│ Edge Proxy Perimeter (src/proxy.ts)                   │
├────────────────────────────────────────────────────────┤
│ 1. Static asset bypass (/_next, /images, favicon)      │
│ 2. Scanner path rejection (wp-admin, .env, .git) -> 404│
│ 3. HTTP method validation (GET/POST/PUT/PATCH/DELETE)  │
│ 4. Anti-Spoofing Client IP extraction (Rightmost XFF)  │
│ 5. Campus NAT 2-Tier Rate Limiting (600 vs 6000 req/m) │
│ 6. CSRF Origin Whitelist Check (State-changing verbs)  │
│ 7. Inject Security Headers & `X-Proxy-Auth: none` (if no Auth) │
└───────────────────────────┬────────────────────────────┘
                            │
                            ▼
┌────────────────────────────────────────────────────────┐
│ API Security Gateway (withSecurity in api-security.ts) │
├────────────────────────────────────────────────────────┤
│ 1. Verify Authorization Bearer JWT (Firebase Admin)    │
│ 3. Resolve user role from PostgreSQL (via RoleCache)   │
│ 4. Suspended-moderator gate (RBAC-11)                  │
│ 5. Endpoint-specific rate limiting (per UID or IP)     │
│ 6. Payload size limit (MAX_JSON_BODY_BYTES = 256KB)    │
│ 7. Zod schema validation for request bodies            │
│ 8. Execute business route handler                      │
│ 9. Inject audit requestId & sanitise errors (500)      │
└────────────────────────────────────────────────────────┘
```

---

### 2.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Entities / Functions | Callers | Callees | State / Invariants Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `src/proxy.ts` | `proxy`, `middleware`, `config`, `isOriginAllowed`, `validateOrigin` | Next.js Engine (L7 Ingress) | In-memory `ipRequestCounts` Map | Edge rate limiter map, response headers |
| `src/lib/security/api-security.ts` | `withSecurity`, `withCronSecurity`, `withWebhookSecurity`, `getClientIp`, `isOriginAllowed` | All `/api/**` route handlers | `adminAuth.verifyIdToken`, `resolveUserRole`, `isModeratorActive`, `applyRateLimit`, `validateInput` | Enforces authentication, authorization, rate limits |

---

### 2.3 Method-by-Method Low-Level Walkthrough

1. **`getClientIp(request: NextRequest): string`:**
   Extracts client IP with anti-spoofing guarantees. Reads `x-real-ip` or `cf-connecting-ip`. When reading `x-forwarded-for`, it selects `parts[parts.length - 1]` (the rightmost hop). Because reverse proxies append client IPs to the end, using the rightmost entry prevents clients from spoofing upstream addresses by injecting artificial `X-Forwarded-For` headers.
2. **`checkGlobalRateLimit(ip: string, isAuthenticated: boolean)`:**
   Two-tier rate limiter: Anonymous clients receive 600 requests/minute (10 req/s); authenticated campus users sharing a NAT receive 6,000 requests/minute (100 req/s). Implements bounded LRU eviction: if `ipRequestCounts.size > 50,000`, it scans up to 1,500 entries to evict expired records, and FIFO-evicts 500 entries if still at capacity.
3. **`validateOrigin(request: NextRequest): boolean`:**
   Enforces CSRF protection for state-changing HTTP methods (`POST`, `PUT`, `PATCH`, `DELETE`). Compares `Origin` or `Referer` headers against `ALLOWED_ORIGINS`, `NEXT_PUBLIC_APP_URL`, and Vercel system preview URLs. For non-browser clients without Origin/Referer, allows only requests bearing a verified `Authorization: Bearer` header.
4. **`withSecurity` Wrapper:**
   Composes all API security gates. Checks internal token, parses body with 256KB cap, extracts and verifies Firebase ID tokens, resolves user roles from PostgreSQL via `RoleCache`, checks suspended moderator status via `isModeratorActive`, enforces endpoint-specific rate limiting, validates against Zod schemas, and returns audit headers (`X-Request-Id`, `X-RateLimit-Remaining`).

---

---



---

# PART 3: Dual-Layer Identity Spine, Role Resolution Caches & Timing-Safe First Admin Bootstrap

### 3.1 Sub-Domain Architecture & Exact Execution Pipeline

The identity spine uses a multi-tier caching architecture to prevent database exhaustion on authenticated routes:
1. **L1 In-Memory LRU Cache:** 2,000 max entries, 5-minute TTL per process.
2. **L2 Redis Pub/Sub Synchronization:** Channels `role_invalidate` and `itms:roles:invalidate`. When an admin changes a user's role on Node A, a Redis message invalidates the cache on Node B immediately.
3. **Timing-Safe First-Admin Bootstrap:** Protected by SHA-256 HMAC constant-time comparison and database-level emptiness verification.

---

### 3.2 File, Component, Hook, API & Service Inventory

| File Path | Exported Entities / Functions | Callers | Callees | State / Invariants Mutated |
| :--- | :--- | :--- | :--- | :--- |
| `src/lib/security/role-cache.ts` | `resolveUserRole`, `getCachedRole`, `setCachedRole`, `invalidateCachedRole`, `clearRoleCache` | `api-security.ts`, `api-auth.ts`, Admin Role Endpoints | `getUserById` (PostgreSQL), `publishRoleInvalidation` | L1 `_roleCache` Map |
| `src/lib/security/role-cache-redis.ts` | `initRoleCacheRedis`, `publishRoleInvalidation` | `role-cache.ts` | Node.js `net`/`tls` sockets (Redis RESP) | Redis Pub/Sub channels |
| `src/app/api/create-first-admin/route.ts` | `POST` | Setup Admin Wizard | `createUser`, `crypto.timingSafeEqual`, `supabase.from('users').select()` | Mints the initial administrative user record |

---

### 3.3 Method-by-Method Low-Level Walkthrough

1. **`resolveUserRole(uid: string)`:**
   Checks L1 in-memory cache. On cache miss, queries `public.users` via `getUserById(uid)`. Caches result with 5-minute TTL. Returns empty role if not found, causing downstream route handlers to reject unauthorized requests with HTTP 403.
2. **`publishRoleInvalidation(uid: string)`:**
   Writes RESP command `PUBLISH role_invalidate <uid>` directly to Redis via raw socket. Subscribing nodes execute `_roleCache.delete(uid)` and `invalidateModeratorPermissionCache(uid)` immediately.
3. **First-Admin Timing-Safe Verification (`create-first-admin`):**
   Derives HMAC-SHA256 digests of the incoming header secret and server `FIRST_ADMIN_BOOTSTRAP_SECRET`. Compares digests via `crypto.timingSafeEqual`. Verifies that `public.users` is completely empty (`count === 0`). Rejects requests with HTTP 400 if any user already exists.

---

---

