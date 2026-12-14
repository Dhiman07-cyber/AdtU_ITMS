/**
 * Unified API Security Wrapper for ADTU Bus Services
 * 
 * SECURITY: Provides a single composable function that applies:
 * - Firebase token authentication (from Authorization header)
 * - Role-based access control
 * - Rate limiting per endpoint
 * - Input validation via Zod schema
 * - Safe error handling (no sensitive leaks in production)
 * - Request ID tracking for audit trails
 * 
 * Usage:
 *   import { withSecurity } from '@/lib/security/api-security';
 *   import { RateLimits } from '@/lib/security/rate-limiter';
 *   import { z } from 'zod';
 *   
 *   const MySchema = z.object({ busId: z.string() });
 *   
 *   export const POST = withSecurity(
 *     async (req, { auth, body, requestId }) => {
 *       // auth.uid is guaranteed here
 *       return NextResponse.json({ success: true });
 *     },
 *     { 
 *       requiredRoles: ['driver'],
 *       rateLimit: RateLimits.CREATE,
 *       schema: MySchema
 *     }
 *   );
 */

import { adminAuth } from '@/lib/firebase-admin';
import { isDriverActive } from '@/lib/security/driver-status';
import { isModeratorActive } from '@/lib/security/moderator-permissions';
import { applyRateLimit,createRateLimitId,RateLimits } from '@/lib/security/rate-limiter';
import { resolveUserRole } from '@/lib/security/role-cache';
import { validateInput } from '@/lib/security/validation-schemas';
import crypto from 'crypto';
import { NextRequest,NextResponse } from 'next/server';
import { z } from 'zod';

const MAX_JSON_BODY_BYTES = 256 * 1024; // 256KB per API request body

// ============================================================================
// TYPES
// ============================================================================

export interface SecurityAuth {
    uid: string;
    email: string;
    role: string;
    name: string;
}

export interface SecurityContext<T = any> {
    /** Verified auth info — guaranteed present when handler is called */
    auth: SecurityAuth;
    /** Validated + typed request body (null for GET/DELETE) */
    body: T;
    /** Unique request ID for audit trail */
    requestId: string;
    /** Raw request headers */
    headers: Headers;
    /** Client IP */
    ip: string;
}

export interface SecurityOptions<T = any> {
    /** Roles allowed to access this endpoint. Empty array = any authenticated user. */
    requiredRoles?: string[];
    /** Rate limit config. Defaults to RateLimits.DEFAULT */
    rateLimit?: { maxRequests: number; windowMs: number };
    /** Zod schema for request body validation (POST/PUT/PATCH) */
    schema?: z.ZodSchema<T>;
    /** If true, also accept `idToken` in body for backward compatibility */
    allowBodyToken?: boolean;
    /** Skip auth (for public endpoints that still want rate limiting/validation) */
    skipAuth?: boolean;
    /** If true, attempt token verification if present, but do not fail with 401 if missing/invalid */
    optionalAuth?: boolean;
    /** Custom rate limit key prefix (defaults to route path) */
    rateLimitKey?: string;
}

export type SecureHandler<T = any> = (
    request: NextRequest | Request,
    context: SecurityContext<T>
) => Promise<NextResponse>;

// ============================================================================
// TOKEN EXTRACTION
// ============================================================================

/**
 * Extract the Firebase ID token from the request.
 * Priority: Authorization header > body.idToken (backward compat)
 */
function extractToken(request: Request, body: any, allowBodyToken: boolean): string | null {
    // 1. Authorization header (preferred)
    const authHeader = request.headers.get('authorization') || request.headers.get('Authorization');
    if (authHeader?.startsWith('Bearer ')) {
        const token = authHeader.substring(7).trim();
        if (token.length >= 10) return token;
    }

    // 2. Body idToken (backward compatibility)
    if (allowBodyToken && body?.idToken && typeof body.idToken === 'string') {
        return body.idToken;
    }

    return null;
}

// ============================================================================
// ROLE RESOLUTION (delegated to canonical role-cache)
// ============================================================================

// ============================================================================
// IP EXTRACTION
// ============================================================================

export function getClientIp(request: Request): string {
    const realIp = request.headers.get('x-real-ip') || request.headers.get('cf-connecting-ip');
    if (realIp) return realIp.trim();

    const xff = request.headers.get('x-forwarded-for');
    if (xff) {
        // Rightmost entry is appended by the trusted reverse proxy / edge hop.
        // Using the rightmost hop prevents client-spoofed leftmost entries (INV-AUTH-006).
        const parts = xff.split(',').map(s => s.trim()).filter(Boolean);
        if (parts.length > 0) return parts[parts.length - 1];
    }
    return '127.0.0.1';
}

// ============================================================================
// SAFE JSON PARSE
// ============================================================================

async function safeParseBody(request: Request): Promise<any> {
    try {
        const contentType = request.headers.get('content-type') || '';
        if (!contentType.includes('application/json')) {
            // For non-JSON content types, return empty object
            return {};
        }
        const contentLength = Number(request.headers.get('content-length') || 0);
        if (Number.isFinite(contentLength) && contentLength > MAX_JSON_BODY_BYTES) {
            return '__PAYLOAD_TOO_LARGE__';
        }
        const text = await request.text();
        if (text.length > MAX_JSON_BODY_BYTES) {
            return '__PAYLOAD_TOO_LARGE__';
        }
        if (!text || text.trim().length === 0) return {};
        return JSON.parse(text);
    } catch {
        return null; // Indicates parse failure
    }
}

// ============================================================================
// MAIN SECURITY WRAPPER
// ============================================================================

/**
 * Universal security wrapper for API route handlers.
 * 
 * Applies in this order:
 * 1. Generate unique request ID
 * 2. Parse request body (for POST/PUT/PATCH)
 * 3. Extract and verify Firebase token
 * 4. Resolve user role from Firestore
 * 5. Check role authorization
 * 6. Apply rate limiting (using uid + endpoint)
 * 7. Validate body against Zod schema
 * 8. Call the handler
 * 9. Catch and sanitize errors
 */
function getAllowedOriginHosts(): Set<string> {
    const hosts = new Set<string>();
    const appUrl = process.env.NEXT_PUBLIC_APP_URL;
    if (appUrl) {
        try { hosts.add(new URL(appUrl).host); } catch {}
    }
    if (process.env.VERCEL_URL) {
        try { hosts.add(new URL(`https://${process.env.VERCEL_URL}`).host); } catch {}
    }
    if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
        try { hosts.add(new URL(`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`).host); } catch {}
    }
    if (process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test') {
        hosts.add('localhost:3000');
        hosts.add('127.0.0.1:3000');
    }
    const explicit = (process.env.ALLOWED_ORIGINS || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
    for (const o of explicit) {
        try { hosts.add(new URL(o).host); } catch { hosts.add(o); }
    }
    return hosts;
}

export function isOriginAllowed(origin: string): boolean {
    if (!origin) return false;
    try {
        const parsed = new URL(origin);
        const host = parsed.host;
        const hostname = parsed.hostname;

        // In development / test, allow localhost/127.0.0.1 on any port and dev tunnels
        if (process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test') {
            if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') return true;
            if (hostname.endsWith('.devtunnels.ms') || hostname.endsWith('.ngrok-free.app')) return true;
        }

        const allowedHosts = getAllowedOriginHosts();
        if (allowedHosts.has(host) || allowedHosts.has(hostname)) return true;

        return false;
    } catch {
        return false;
    }
}

export function withSecurity<T = any>(
    handler: SecureHandler<T>,
    options: SecurityOptions<T> = {}
): (request: NextRequest | Request) => Promise<NextResponse> {
    const {
        requiredRoles = [],
        rateLimit = RateLimits.DEFAULT,
        schema,
        allowBodyToken = true,
        skipAuth = false,
        optionalAuth = false,
        rateLimitKey,
    } = options;

    return async (request: NextRequest | Request): Promise<NextResponse> => {
        const requestId = crypto.randomUUID();
        const ip = getClientIp(request);
        const reqUrl = request instanceof NextRequest ? request.nextUrl : new URL(request.url);
        const method = request.method;
        const pathname = reqUrl.pathname;
        const url = pathname;

        // ── Cross-Origin Preflight (OPTIONS) ──
        if (method === 'OPTIONS') {
            const origin = request.headers.get('origin') || '*';
            const allowed = isOriginAllowed(origin);
            const allowOrigin = allowed && origin !== '*' ? origin : (origin === '*' ? '*' : '');
            return new NextResponse(null, {
                status: 204,
                headers: {
                    'Access-Control-Allow-Origin': allowOrigin || '*',
                    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
                    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, Accept, Pragma, Cache-Control',
                    'Access-Control-Allow-Credentials': 'true',
                    'Access-Control-Max-Age': '86400',
                },
            });
        }

        try {
            // ── 0. CSRF origin check for state-changing methods ──

            if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
                const origin = request.headers.get('origin');
                if (origin) {
                    const isAllowed = isOriginAllowed(origin);

                    if (!isAllowed) {
                        console.warn(`[${requestId}] CSRF: Rejected origin ${origin} for ${method} ${pathname}`);
                        return NextResponse.json(
                            { success: false, error: 'Invalid request origin', requestId },
                            { status: 403 }
                        );
                    }
                }
            }

            // ── 1. Parse body ──
            let rawBody: any = {};
            if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
                rawBody = await safeParseBody(request);
                if (rawBody === '__PAYLOAD_TOO_LARGE__') {
                    return NextResponse.json(
                        { success: false, error: 'Payload too large', requestId },
                        { status: 413 }
                    );
                }
                if (rawBody === null) {
                    return NextResponse.json(
                        { success: false, error: 'Invalid JSON in request body', requestId },
                        { status: 400 }
                    );
                }
            }

            // Parse and merge query parameters for all requests
            // SECURITY: query-sourced `idToken` is NEVER accepted — tokens in
            // URLs leak into proxy/Vercel logs, browser history, and Referer
            // headers. Body `idToken` remains for mobile backward compat.
            try {
                const queryParams: Record<string, string> = {};
                reqUrl.searchParams.forEach((value, key) => {
                    if (key !== 'idToken') queryParams[key] = value;
                });
                rawBody = { ...queryParams, ...rawBody };
            } catch (e) {
                console.error(`[${requestId}] Failed to parse query params:`, e);
            }

            // ── 2. Authentication ──
            let auth: SecurityAuth = { uid: '', email: '', role: '', name: '' };

            if (!skipAuth) {
                const token = extractToken(request, rawBody, allowBodyToken);
                if (!token) {
                    if (!optionalAuth) {
                        return NextResponse.json(
                            { success: false, error: 'Authentication required', requestId },
                            { status: 401 }
                        );
                    }
                } else if (!adminAuth) {
                    console.error(`[${requestId}] Firebase Admin not initialized`);
                    if (!optionalAuth) {
                        return NextResponse.json(
                            { success: false, error: 'Server authentication unavailable', requestId },
                            { status: 500 }
                        );
                    }
                } else {
                    try {
                        const decodedToken = await adminAuth.verifyIdToken(token);
                        const resolved = await resolveUserRole(decodedToken.uid);
                        auth = {
                            uid: decodedToken.uid,
                            email: decodedToken.email || '',
                            role: resolved.role,
                            name: resolved.name,
                        };
                    } catch (error: any) {
                        if (!optionalAuth) {
                            const isExpired = error?.code === 'auth/id-token-expired';
                            return NextResponse.json(
                                {
                                    success: false,
                                    error: isExpired ? 'Session expired. Please sign in again.' : 'Invalid authentication token',
                                    requestId
                                },
                                { status: 401 }
                            );
                        }
                    }
                }

                // ── 3. Role authorization ──
                if (requiredRoles.length > 0 && (!auth.uid || !requiredRoles.includes(auth.role))) {
                    console.warn(`[${requestId}] Access denied: ${auth.uid.substring(0,8)}... (${auth.role}) tried to access ${url} requiring [${requiredRoles}]`);
                    return NextResponse.json(
                        { success: false, error: 'Insufficient permissions', requestId },
                        { status: 403 }
                    );
                }

                // ── 3a. Suspended-moderator gate (RBAC-11) ──────────────────
                // users.role stays 'moderator' after suspension, so the check above
                // cannot distinguish an active from a suspended moderator.
                // getModeratorPermissions already queries moderator_profiles.status
                // and returns ZERO_MODERATOR_PERMISSIONS for non-active accounts;
                // we reuse that 60-second cached result here at zero extra DB cost.
                if (auth.role === 'moderator' && auth.uid) {
                    const active = await isModeratorActive(auth.uid);
                    if (!active) {
                        console.warn(`[${requestId}] Suspended/inactive moderator blocked: ${auth.uid.substring(0,8)}... on ${url}`);
                        return NextResponse.json(
                            { success: false, error: 'Account suspended or inactive', requestId },
                            { status: 403 }
                        );
                    }
                }

                // ── 3b. Suspended/inactive driver gate (F-DRV-01) ──────────
                if (auth.role === 'driver' && auth.uid) {
                    const active = await isDriverActive(auth.uid);
                    if (!active) {
                        console.warn(`[${requestId}] Suspended/inactive driver blocked: ${auth.uid.substring(0,8)}... on ${url}`);
                        return NextResponse.json(
                            { success: false, error: 'Driver account suspended or inactive', requestId },
                            { status: 403 }
                        );
                    }
                }
            }

            // ── 5. Rate limiting ──
            const limiterKey = rateLimitKey || url;
            const rateLimitId = skipAuth
                ? `ip:${ip}:${limiterKey}`
                : createRateLimitId(auth.uid, limiterKey);

            const rateLimitResult = await applyRateLimit(rateLimitId, rateLimit);

            if (!rateLimitResult.allowed) {
                console.warn(`[${requestId}] Rate limited: ${auth.uid || ip} on ${url}`);
                return NextResponse.json(
                    { success: false, error: 'Too many requests. Please try again later.', requestId },
                    {
                        status: 429,
                        headers: {
                            ...rateLimitResult.headers,
                            'Retry-After': String(Math.ceil(rateLimitResult.resetIn / 1000)),
                        }
                    }
                );
            }

            // ── 6. Input validation ──
            let validatedBody: T = rawBody as T;
            if (schema) {
                // Strip idToken from body before validation (it's a transport field, not data)
                const { idToken, ...dataFields } = rawBody;
                const validation = validateInput(schema, dataFields);
                if (!validation.success) {
                    const failedValidation = validation as { success: false; error: string };
                    return NextResponse.json(
                        { success: false, error: failedValidation.error, requestId },
                        { status: 400 }
                    );
                }
                validatedBody = (validation as { success: true; data: T }).data;
                (request as any).validatedData = validatedBody;
            }

            // ── 7. Execute handler ──
            const response = await handler(request, {
                auth,
                body: validatedBody,
                requestId,
                headers: request.headers,
                ip,
            });

            // ── 8. Add security headers to response ──
            response.headers.set('X-Request-Id', requestId);
            response.headers.set('X-RateLimit-Remaining', rateLimitResult.headers['X-RateLimit-Remaining']);
            response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
            response.headers.set('Pragma', 'no-cache');
            response.headers.set('X-Content-Type-Options', 'nosniff');

            const reqOrigin = request.headers.get('origin');
            if (reqOrigin && isOriginAllowed(reqOrigin)) {
                response.headers.set('Access-Control-Allow-Origin', reqOrigin);
                response.headers.set('Access-Control-Allow-Credentials', 'true');
            }

            return response;

        } catch (error: any) {
            // ── 9. Safe error handling ──
            console.error(`[${requestId}] Unhandled error in ${method} ${url}:`, error?.message || error);

            const isProduction = process.env.NODE_ENV === 'production';
            return NextResponse.json(
                {
                    success: false,
                    error: isProduction ? 'An internal error occurred' : (error?.message || 'Unknown error'),
                    requestId,
                },
                { status: 500 }
            );
        }
    };
}

// ============================================================================
// CRON SECURITY WRAPPER
// ============================================================================

/**
 * Security wrapper specifically for cron job endpoints.
 * Verifies CRON_SECRET and applies rate limiting.
 * Fail-closed: if CRON_SECRET is not configured, all requests are denied.
 */
export function withCronSecurity(
    handler: (request: NextRequest | Request, context: { requestId: string }) => Promise<NextResponse>
): (request: NextRequest | Request) => Promise<NextResponse> {
    return async (request: NextRequest | Request): Promise<NextResponse> => {
        const requestId = crypto.randomUUID();

        try {
            // Verify CRON_SECRET
            const cronSecret = process.env.CRON_SECRET;
            if (!cronSecret) {
                console.error(`[${requestId}] CRON_SECRET not configured — blocking cron request`);
                return NextResponse.json(
                    { success: false, error: 'Server configuration error', requestId },
                    { status: 500 }
                );
            }

            const authHeader = request.headers.get('authorization') || request.headers.get('Authorization');
            const providedSecret = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : '';

            // SECURITY: Use timing-safe comparison to prevent timing attacks
            const secretsMatch = providedSecret.length === cronSecret.length &&
                crypto.timingSafeEqual(Buffer.from(providedSecret), Buffer.from(cronSecret));

            if (!secretsMatch) {
                console.warn(`[${requestId}] Unauthorized cron request`);
                return NextResponse.json(
                    { success: false, error: 'Unauthorized', requestId },
                    { status: 401 }
                );
            }

            return await handler(request, { requestId });

        } catch (error: any) {
            console.error(`[${requestId}] Cron error:`, error?.message || error);
            return NextResponse.json(
                { success: false, error: 'Internal error', requestId },
                { status: 500 }
            );
        }
    };
}

// ============================================================================
// WEBHOOK SECURITY WRAPPER
// ============================================================================

/**
 * Security wrapper for webhook endpoints.
 * Skips Firebase auth but applies rate limiting.
 * Individual webhook handlers must verify their own signatures.
 */
export function withWebhookSecurity(
    handler: SecureHandler,
    options: { rateLimit?: { maxRequests: number; windowMs: number } } = {}
): (request: NextRequest | Request) => Promise<NextResponse> {
    return withSecurity(handler, {
        skipAuth: true,
        rateLimit: options.rateLimit || { maxRequests: 100, windowMs: 60000 },
        allowBodyToken: false,
    });
}
