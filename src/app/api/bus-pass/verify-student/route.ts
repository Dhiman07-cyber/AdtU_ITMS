/**
 * API Route: Verify Student by UID
 * POST /api/bus-pass/verify-student
 */

import { getByUid } from '@/domains/student';
import { createAuditEvent } from '@/domains/audit';
import { getTransportEntitlement } from '@/lib/entitlement/transport-entitlement';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { checkRateLimit,createRateLimitId,RateLimits } from '@/lib/security/rate-limiter';
import {
	resolveScannerBusId,
	scannerBusMatchesStudent,
	validateStudentScannerContext,
} from '@/lib/security/scanner-auth';
import { getSupabaseServer } from '@/lib/supabase-server';
import { getValidUntilDate } from '@/lib/utils/date-utils';
import { NextRequest,NextResponse } from 'next/server';

export async function POST(request: NextRequest) {
    try {
        const auth = await verifyApiAuth(request, ['driver', 'admin', 'moderator']);
        if (!auth.authenticated) return auth.response;

        const rateLimitId = createRateLimitId(auth.uid, 'student-verify');
        const rateCheck = checkRateLimit(
            rateLimitId,
            RateLimits.BUS_PASS_VERIFY.maxRequests,
            RateLimits.BUS_PASS_VERIFY.windowMs
        );
        if (!rateCheck.allowed) {
            return NextResponse.json(
                { status: 'rate_limited', message: 'Too many scan requests. Please wait.' },
                { status: 429 }
            );
        }

        const body = await request.json();
        const { studentUid, scannerBusId } = body;

        // Basic Client-side Validation (prevent noise)
        if (typeof studentUid !== 'string' || !studentUid.trim() || studentUid.length < 5 || studentUid.length > 128 || studentUid.includes('http')) {
            return NextResponse.json(
                { status: 'invalid', message: 'Invalid Student ID format' },
                { status: 400 }
            );
        }

        const scannerDenied = await validateStudentScannerContext(auth, scannerBusId);
        if (scannerDenied) return scannerDenied;

        // F-SCN-02: Bind driver legacy UID verification to authoritative active trip, bus & shift
        // while preserving admin/moderator desk checkpoint lookup and active-trip legacy ID cards.
        const isDeskCheckpointMode = auth.role === 'admin' || auth.role === 'moderator';
        const resolvedScanner = await resolveScannerBusId(
            { uid: auth.uid, role: auth.role || 'driver' },
            typeof scannerBusId === 'string' ? scannerBusId : null
        );
        const effectiveScannerBusId = resolvedScanner.scannerBusId;
        const activeTripId = resolvedScanner.activeTripId;
        const tripShift = resolvedScanner.tripShift;
        const isTripStale = resolvedScanner.isTripStale;

        let studentData: any = null;
        try {
            studentData = await getByUid(studentUid.trim()) as Record<string, any> | null;
        } catch {
            return NextResponse.json({
                status: 'invalid',
                message: 'Invalid Student ID format',
                studentData: null,
                isAssigned: false,
                sessionActive: false,
            }, { status: 400 });
        }

        if (!studentData) {
            return NextResponse.json({
                status: 'invalid',
                message: 'Student not found. This QR code is not registered.',
                studentData: null,
                isAssigned: false,
                sessionActive: false,
                isTripStale
            });
        }

        const validUntilDate = getValidUntilDate(studentData.validUntil);
        const busId = studentData.assignedBus || studentData.busId || studentData.currentBusId;
        const busMatchesScanner = isDeskCheckpointMode
            ? true
            : Boolean(effectiveScannerBusId && scannerBusMatchesStudent(effectiveScannerBusId, busId));

        // CANONICAL entitlement (Phase 3)
        const { entitled: accountValid, reason: entitlementReason } = getTransportEntitlement(studentData);

        const studentShiftRaw = String(studentData.assignedShift || studentData.shift || 'Morning');
        const studentShift = studentShiftRaw.toLowerCase();
        const tripShiftNorm = tripShift ? tripShift.toLowerCase() : null;
        const isShiftMismatch = isDeskCheckpointMode
            ? false
            : Boolean(tripShiftNorm && studentShift !== 'both' && studentShift !== tripShiftNorm);

        let rejectionCode: 'NO_ACTIVE_TRIP' | 'TRIP_STALE' | 'SOFT_BLOCKED' | 'EXPIRED_PASS' | 'WRONG_BUS' | 'SHIFT_MISMATCH' | null = null;
        if (!isDeskCheckpointMode && isTripStale) {
            rejectionCode = 'TRIP_STALE';
        } else if (!isDeskCheckpointMode && !activeTripId) {
            rejectionCode = 'NO_ACTIVE_TRIP';
        } else if (studentData.status === 'soft_blocked' || entitlementReason === 'past_soft_block') {
            rejectionCode = 'SOFT_BLOCKED';
        } else if (studentData.status !== 'active' || (validUntilDate && validUntilDate.getTime() < Date.now()) || !accountValid) {
            rejectionCode = 'EXPIRED_PASS';
        } else if (!busMatchesScanner) {
            rejectionCode = 'WRONG_BUS';
        } else if (isShiftMismatch) {
            rejectionCode = 'SHIFT_MISMATCH';
        }

        let status = 'success';
        let message = 'Student verified';
        if (rejectionCode === 'NO_ACTIVE_TRIP') {
            status = 'no_active_trip';
            message = 'Driver must have an active trip to verify boarding.';
        } else if (rejectionCode === 'TRIP_STALE') {
            status = 'trip_stale';
            message = 'Active trip has expired or is stale. Restart trip before scanning.';
        } else if (rejectionCode === 'SOFT_BLOCKED') {
            status = 'soft_blocked';
            message = 'Service expired — access restricted until renewal.';
        } else if (rejectionCode === 'EXPIRED_PASS') {
            status = 'session_expired';
            message = 'Transport access inactive — boarding not permitted';
        } else if (rejectionCode === 'WRONG_BUS') {
            status = 'bus_mismatch';
            message = 'Student is assigned to a different bus';
        } else if (rejectionCode === 'SHIFT_MISMATCH') {
            status = 'shift_mismatch';
            message = `Student shift (${studentShiftRaw}) does not match active trip shift (${tripShift}).`;
        }

        // FIX 58: Log legacy scan and add warning to response
        void createAuditEvent({
            action: 'legacy_unencrypted_qr_scanned',
            category: 'security',
            severity: 'low',
            actor_id: auth.uid,
            actor_name: auth.name || auth.email || 'Scanner',
            actor_role: (auth.role as any) || 'driver',
            target_id: studentUid.trim(),
            target_type: 'student',
            target_name: studentData.fullName || studentData.name || studentUid.trim(),
            summary: `Static unencrypted QR code scanned for student ${studentUid.trim()} on bus ${effectiveScannerBusId || 'desk'}`,
            metadata: { scannerBusId: effectiveScannerBusId, studentBusId: busId, activeTripId },
        }).catch(() => {});

        return NextResponse.json({
            status,
            message,
            isLegacyScan: true,
            warning: 'Static unencrypted QR code scanned — pass presented without dynamic cryptographic signature',
            // PRIVACY-MINIMAL: Do not return phone, email, payment details, or admin notes.
            studentData: {
                uid: studentUid.trim(),
                fullName: studentData.fullName || studentData.name,
                enrollmentId: studentData.enrollmentId || studentData.enrollmentId,
                gender: studentData.gender,
                profilePhotoUrl: studentData.profilePhotoUrl || studentData.photoURL || studentData.avatar,
                assignedBus: busId,
                busId: busId,
                assignedShift: studentData.assignedShift || studentData.shift,
                shift: studentData.assignedShift || studentData.shift,
                validUntil: validUntilDate ? validUntilDate.toISOString() : undefined,
                status: studentData.status,
            },
            isAssigned: Boolean(busId),
            matchesScannerBus: busMatchesScanner,
            rejectionCode,
            canBoard: !rejectionCode,
            sessionActive: accountValid && !rejectionCode,
            entitlementReason,
            verifiedAt: new Date().toISOString(),
            verifiedBy: auth.uid,
            isTripStale
        });

    } catch (error: any) {
        console.error('Error in verify student API:', error);
        return NextResponse.json(
            {
                status: 'invalid',
                message: 'Internal server error',
            },
            { status: 500 }
        );
    }
}
