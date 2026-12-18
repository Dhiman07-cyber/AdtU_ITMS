import { verifyCronAuth } from '@/lib/security/cron-auth';
import { upsertMarker } from '@/domains/admin';
import { createAuditEvent, SYSTEM_ACTOR, type AuditEventInsert } from '@/domains/audit';
import { getStudentById, getStudentsByStatusesPaged, getUserById, updateStudent } from '@/domains/identity';
import * as Notification from '@/domains/notification';
import { invalidateStudentAssignment } from '@/domains/student';
import { deleteUserAndData } from '@/lib/cleanup-helpers';
import { isSeatReleaseAtSoftBlockEnabled, wasSeatReleased } from '@/lib/config/capacity-flags';
import { getDeadlineConfig } from '@/lib/deadline-config-service';
import { adminReconcileBusLoads } from '@/lib/services/admin-reconcile-bus-loads';
import { getCurrentSessionStartYear } from '@/lib/services/session-activation.service';
import { getSupabaseServer } from '@/lib/supabase-server';
import { computeBlockDatesFromValidUntil } from '@/lib/utils/deadline-computation';
import { shouldBlockAccessFromStoredDates, shouldHardDeleteFromStoredDates } from '@/lib/utils/renewal-utils';
import { v2 as cloudinary } from 'cloudinary';
import { NextRequest, NextResponse } from 'next/server';

export const maxDuration = 300;

// Configure Cloudinary
if (process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME) {
    cloudinary.config({
        cloud_name: process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME,
        api_key: process.env.CLOUDINARY_API_KEY,
        api_secret: process.env.CLOUDINARY_API_SECRET,
    });
}

/**
 * AUTOMATED CRON JOB for Soft Block & Hard Delete
 * 
 * Scheduled to run daily (or as configured).
 * Uses PRE-STORED softBlock and hardBlock dates from student documents.
 * Migrates legacy students without these fields by computing from validUntil.
 * 
 * - Soft Blocks students who have passed the soft block date.
 * - Hard Deletes students who have passed the hard delete date.
 * - Keyset paginated with a 240s time budget to safely handle populations up to 10,000+ (CRON-04).
 */
export async function GET(request: NextRequest) {
    try {
        if (!verifyCronAuth(request)) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const cronStartTime = Date.now();
        // Time budget: 240 seconds (leaving 60s of maxDuration=300 for upcoming apps pass, reconciliation, audit log)
        const MAX_STUDENTS_TIME_MS = 240_000;
        const PAGE_SIZE = 100;

        // Load deadline config dynamically from Firestore
        const config = await getDeadlineConfig() as any;

        console.log(`🔄 Running Automated Cleanup Cron Job`);
        // Handle config.softBlock potentially being undefined or different structure if casting failed
        const softBlockStr = config.softBlock ? `${config.softBlock.month + 1}/${config.softBlock.day}` : 'Unknown';
        const hardDeleteStr = config.hardDelete ? `${config.hardDelete.month + 1}/${config.hardDelete.day}` : 'Unknown';

        console.log(`   Config: SoftBlock=${softBlockStr}, HardDelete=${hardDeleteStr}`);
        console.log(`   Using PRE-STORED softBlock/hardBlock dates from student documents`);

        // 2. Query target students from PostgreSQL (canonical source) via Domain using Keyset Pagination (CRON-04)
        const results = {
            totalChecked: 0,
            softBlocked: 0,
            hardDeleted: 0,
            blockDatesAdded: 0,
            pagesProcessed: 0,
            truncated: false,
            lastProcessedUid: null as string | null,
            errors: [] as string[],
            softBlockErrors: [] as string[],
            hardDeleteErrors: [] as string[],
        };

        let lastUid: string | undefined = undefined;
        let hasMore = true;

        while (hasMore) {
            // Guard against approaching function timeout
            if (Date.now() - cronStartTime > MAX_STUDENTS_TIME_MS) {
                console.warn(`⏳ Time budget reached (${Date.now() - cronStartTime}ms). Halting student pagination loop.`);
                results.truncated = true;
                break;
            }

            const page = await getStudentsByStatusesPaged(
                ['active', 'soft_blocked', 'pending_deletion'],
                { limit: PAGE_SIZE, lastUid }
            );

            if (!page.students || page.students.length === 0) {
                break;
            }

            results.pagesProcessed++;

            for (const studentData of page.students) {
                results.totalChecked++;
                const uid = studentData.uid;
                results.lastProcessedUid = uid;

                if (Date.now() - cronStartTime > MAX_STUDENTS_TIME_MS) {
                    console.warn(`⏳ Time budget reached during student processing. Halting student loop.`);
                    results.truncated = true;
                    break;
                }

            try {
                // Parse validUntil
                let validUntilStr: string | null = null;
                if (studentData.validUntil) {
                    if (typeof studentData.validUntil === 'string') {
                        validUntilStr = studentData.validUntil;
                    } else if (studentData.validUntil.toDate) {
                        validUntilStr = studentData.validUntil.toDate().toISOString();
                    }
                }

                // Parse lastRenewalDate
                let lastRenewalDateStr: string | null = null;
                if (studentData.lastRenewalDate) {
                    if (typeof studentData.lastRenewalDate === 'string') {
                        lastRenewalDateStr = studentData.lastRenewalDate;
                    } else if (studentData.lastRenewalDate.toDate) {
                        lastRenewalDateStr = studentData.lastRenewalDate.toDate().toISOString();
                    }
                }

                // MIGRATION: If student has no softBlock/hardBlock fields, compute from validUntil
                let softBlockStr = studentData.softBlock;
                let hardBlockStr = studentData.hardBlock;

                if ((!softBlockStr || !hardBlockStr) && validUntilStr) {
                    // Compute from validUntil date (the single source of truth) with dynamic configuration
                    const blockDates = computeBlockDatesFromValidUntil(validUntilStr, config);

                    // Update student document with computed block dates in PostgreSQL
                    await updateStudent(uid, {
                        softBlock: blockDates.softBlock,
                        hardBlock: blockDates.hardBlock,
                        blockDatesComputedAt: new Date().toISOString()
                    });

                    softBlockStr = blockDates.softBlock;
                    hardBlockStr = blockDates.hardBlock;
                    results.blockDatesAdded++;
                    console.log(`📅 Added block dates for ${uid.substring(0,8)}...: softBlock=${softBlockStr.split('T')[0]}, hardBlock=${hardBlockStr.split('T')[0]}`);
                }

                // Prepare student data object for optimized checks
                const studentCheckData = {
                    softBlock: softBlockStr,
                    hardBlock: hardBlockStr,
                    validUntil: validUntilStr,
                    lastRenewalDate: lastRenewalDateStr,
                    status: studentData.status,
                    sessionEndYear: studentData.sessionEndYear
                };

                // SAFETY CHECK: Skip students without sessionEndYear (likely new/incomplete)
                if (!studentData.sessionEndYear) {
                    console.warn(`🛡️ SAFETY CANCELLED: Student ${uid} has no sessionEndYear. Likely new student - skipping deletion.`);
                    continue;
                }
                
                // Check using optimized stored-date functions with dynamic config override
                const needsSoftBlock = shouldBlockAccessFromStoredDates(studentCheckData, null, config);
                const needsHardDelete = shouldHardDeleteFromStoredDates(studentCheckData, null, config);
                // --- HARD DELETE EXECUTION ---
                if (needsHardDelete) {
                    // CRON-02 Re-read fresh student state from PG to prevent destroying a newly renewed or reactivated student
                    const freshStudent = await getStudentById(uid);
                    if (!freshStudent) {
                        console.warn(`🛡️ Student ${uid} no longer exists in database. Skipping hard delete.`);
                        continue;
                    }
                    const freshValidUntil = freshStudent.validUntil ? (typeof freshStudent.validUntil === 'string' ? freshStudent.validUntil : new Date(freshStudent.validUntil).toISOString()) : null;
                    const freshCheckData = {
                        softBlock: freshStudent.softBlock || softBlockStr,
                        hardBlock: freshStudent.hardBlock || hardBlockStr,
                        validUntil: freshValidUntil,
                        lastRenewalDate: freshStudent.lastRenewalDate ? String(freshStudent.lastRenewalDate) : lastRenewalDateStr,
                        status: freshStudent.status || studentData.status,
                        sessionEndYear: freshStudent.sessionEndYear || studentData.sessionEndYear
                    };
                    const freshNeedsHardDelete = shouldHardDeleteFromStoredDates(freshCheckData, null, config);
                    if (!freshNeedsHardDelete || freshStudent.status === 'active') {
                        console.warn(`🛡️ SAFETY ABORT (CRON-02): Student ${uid} state changed to ${freshStudent.status} or renewed (${freshValidUntil}). Skipping deletion.`);
                        continue;
                    }

                    // SAFETY CHECK: Log before deletion
                    console.log(`🗑️ HARD DELETE triggered for ${uid.substring(0,8)}...`);
                    console.log(`   hardBlock date: ${hardBlockStr}`);
                    console.log(`   validUntil: ${freshValidUntil}`);
                    console.log(`   status: ${freshStudent.status}`);
                    
                    // SAFETY CHECK: Verify student is actually expired (Fail-closed on missing or malformed timestamp)
                    const today = new Date();
                    if (!validUntilStr) {
                        console.warn(`🛡️ SAFETY CANCELLED: Student ${uid} has missing/null validUntil. Failing closed to prevent accidental deletion.`);
                        continue;
                    }
                    const validUntilDate = new Date(validUntilStr);
                    if (isNaN(validUntilDate.getTime()) || validUntilDate > today) {
                        console.warn(`🛡️ SAFETY CANCELLED: Student ${uid} has invalid or future validUntil (${validUntilStr}). Skipping deletion.`);
                        continue;
                    }
                    
                    // SAFETY CHECK: Don't delete if student was recently active (last 30 days)
                    // Note: student_profiles does not store last_login_at; verify against users table.
                    // DO NOT use studentData.updatedAt as proxy for login activity.
                    let lastActiveAt = studentData.lastActiveAt || studentData.lastLoginAt;
                    if (!lastActiveAt) {
                        try {
                            const userRecord = await getUserById(uid);
                            lastActiveAt = userRecord?.lastLoginAt || (userRecord as any)?.last_login_at;
                        } catch {}
                    }
                    if (lastActiveAt) {
                        const lastActiveDate = new Date(lastActiveAt);
                        const daysSinceActive = Math.floor((today.getTime() - lastActiveDate.getTime()) / (1000 * 60 * 60 * 24));
                        if (daysSinceActive < 30) {
                            console.warn(`🛡️ SAFETY CANCELLED: Student ${uid} was active ${daysSinceActive} days ago. Skipping deletion.`);
                            continue;
                        }
                    }

                    const freshBusId = studentData.busId || studentData.busId || null;
                    const freshShift = studentData.shift || null;
                    const freshShouldDecrement = !!freshBusId && !wasSeatReleased(studentData);
                    const fullName = studentData.fullName || studentData.name || '';

                    // Call the consolidated canonical deletion flow
                    const result = await deleteUserAndData(uid, 'student');

                    if (!result.success) {
                        console.error(`❌ Automated hard delete failed for student ${uid}:`, result.error);
                        const msg = `Hard delete failed for student ${uid}: ${result.error}`;
                        results.hardDeleteErrors.push(msg);
                        results.errors.push(msg);
                        continue;
                    }

                    // Emit audit event only after successful completion of the entire deletion workflow
                    const auditEvent: AuditEventInsert = {
                        action: 'student_hard_deleted',
                        actor_id: SYSTEM_ACTOR.id,
                        actor_name: SYSTEM_ACTOR.name,
                        actor_role: SYSTEM_ACTOR.role,
                        target_id: uid,
                        target_type: 'student',
                        target_name: fullName,
                        category: 'system',
                        summary: 'Student hard-deleted: ' + fullName,
                        severity: 'high',
                        metadata: {
                            before: {
                                enrollmentId: studentData.enrollmentId || null,
                                busId: freshBusId || null,
                                shift: freshShift || null,
                                status: studentData.status || null,
                                validUntil: validUntilStr,
                                sessionEndYear: studentData.sessionEndYear || null,
                                hardBlock: hardBlockStr || null,
                                seatReleasedAt: studentData.seatReleasedAt || null,
                            },
                            after: { deleted: true },
                            seatDecremented: freshShouldDecrement,
                            busId: freshBusId || null,
                            reason: 'lifecycle_hard_delete_expired',
                            correlationId: uid,
                        },
                    };

                    void createAuditEvent(auditEvent);

                    console.log(`   ✅ Hard-deleted student ${uid} successfully`);
                    await invalidateStudentAssignment(uid).catch(() => {});
                    results.hardDeleted++;
                    continue; // Skip soft block check since user is gone
                }

                // --- SOFT BLOCK EXECUTION ---
                // Only if not already blocked and not just deleted. The
                // `status === 'active'` guard makes this idempotent: an already
                // soft-blocked student is skipped, so the seat is released at most once.
                if (needsSoftBlock && studentData.status === 'active') {
                    console.log(`🔒 SOFT BLOCK triggered for ${uid.substring(0,8)}...`);
                    console.log(`   softBlock date: ${softBlockStr}`);

                    const releaseSeat = isSeatReleaseAtSoftBlockEnabled();
                    const nowIso = new Date().toISOString();

                    let didBlock = false;
                    let auditEvent: AuditEventInsert | null = null;
                    try {
                        // Read fresh student data from PG via Domain
                        const freshStudent = await getStudentById(uid);

                        if (!freshStudent) {
                            throw new Error('Student could not be reloaded for soft block');
                        }
                        const currentStatus = freshStudent.status;
                        const freshValidUntil = freshStudent?.validUntil ? (typeof freshStudent.validUntil === 'string' ? freshStudent.validUntil : new Date(freshStudent.validUntil).toISOString()) : validUntilStr;
                        const freshCheckData = {
                            softBlock: freshStudent?.softBlock || softBlockStr,
                            hardBlock: freshStudent?.hardBlock || hardBlockStr,
                            validUntil: freshValidUntil,
                            lastRenewalDate: freshStudent?.lastRenewalDate ? String(freshStudent.lastRenewalDate) : lastRenewalDateStr,
                            status: currentStatus,
                            sessionEndYear: freshStudent?.sessionEndYear || studentData.sessionEndYear
                        };
                        const freshNeedsSoftBlock = shouldBlockAccessFromStoredDates(freshCheckData, null, config);

                        if (currentStatus !== 'active' || !freshNeedsSoftBlock) {
                            didBlock = false;
                        } else {
                            const sbBusId = freshStudent?.busId || freshStudent?.busId || studentData.busId || null;
                            const sbShift = freshStudent?.shift || studentData.shift;
                            const sbFullName = freshStudent?.fullName || studentData.fullName || '';

                            // Call the atomic RPC to soft-block and release the seat
                            const supabase = getSupabaseServer();
                            const { data: rpcResult, error: rpcError } = await supabase.rpc('soft_block_student_with_seat_release', {
                                p_student_uid: uid,
                                p_bus_id: releaseSeat ? sbBusId : null,
                                p_shift: sbShift,
                                p_release_seat: releaseSeat,
                                p_soft_blocked_at: nowIso,
                                p_seat_released_at: nowIso,
                                p_expected_soft_block: freshStudent.softBlock || null,
                                p_expected_valid_until: freshStudent.validUntil || null
                            });

                            if (rpcError) {
                                console.error(`   ❌ Atomic soft-block RPC failed for student ${uid}:`, rpcError.message);
                                didBlock = false;
                            } else if (!rpcResult || !rpcResult.success) {
                                console.warn(`   ⚠️ Atomic soft-block RPC warning for student ${uid}:`, rpcResult?.error || 'Unknown RPC warning');
                                didBlock = false;
                            } else {
                                auditEvent = {
                                    action: releaseSeat ? 'student_soft_blocked_seat_released' : 'student_soft_blocked',
                                    actor_id: SYSTEM_ACTOR.id,
                                    actor_name: SYSTEM_ACTOR.name,
                                    actor_role: SYSTEM_ACTOR.role,
                                    target_id: uid,
                                    target_type: 'student',
                                    target_name: sbFullName,
                                    category: 'system',
                                    summary: (releaseSeat ? 'Dashboard & live bus tracking access restricted due to expired service (bus seat released): ' : 'Service expired — access to dashboard and live bus tracking restricted until renewal: ') + sbFullName,
                                    severity: 'high',
                                    metadata: {
                                        before: { status: 'active', busId: sbBusId, shift: sbShift || null },
                                        after: { status: 'soft_blocked', seatReleased: releaseSeat, seatDecremented: releaseSeat && sbBusId !== null },
                                        busId: sbBusId,
                                        at: nowIso,
                                        reason: 'soft_block',
                                        correlationId: uid,
                                    },
                                };
                                didBlock = true;
                            }
                        }
                        if (didBlock) {
                            if (auditEvent) void createAuditEvent(auditEvent);
                            await invalidateStudentAssignment(uid).catch(() => {});
                            results.softBlocked++;
                            console.log(`   ✅ Soft-blocked ${uid}${releaseSeat ? ' (seat released)' : ''}`);
                        }
                    } catch (sbErr: any) {
                        console.warn(`   ⚠️ Soft-block failed for ${uid} — will retry next run:`, sbErr);
                        const msg = `Soft-block failed for ${uid}: ${sbErr?.message || sbErr}`;
                        results.softBlockErrors.push(msg);
                        results.errors.push(msg);
                    }
                }

                } catch (err: any) {
                    console.error(`❌ Error processing student ${uid}:`, err);
                    const msg = `Error processing student ${uid}: ${err?.message || err}`;
                    results.errors.push(msg);
                    if (studentData.status === 'active') {
                        results.softBlockErrors.push(msg);
                    }
                }
            }

            if (results.truncated) {
                break;
            }

            lastUid = page.nextLastUid;
            hasMore = page.hasMore && Boolean(lastUid);
        }

        // ── UPCOMING (future-session) APPLICATIONS PASS ──────────────────────
        //   Independent of the June renewal calendar. For applications with
        //   applicationType === 'future' still sitting in state 'submitted':
        //     (1) when eligibleApproval has arrived, send a ONE-TIME "eligible now"
        //         reminder to the applicant (idempotent via eligibleReminderSentAt).
        //     (2) expire (state: 'expired') applications left unapproved for longer
        //         than the grace window past their eligibility date, so stale
        //         upcoming applications do not linger forever.
        //   These applications are NOT students and never touch bus capacity, so
        //   this pass only reads/writes the `applications` table in PG.
        const upcomingResults = { reminded: 0, expired: 0, errors: [] as string[] };
        // Grace window after eligibility before an unapproved upcoming application
        // is auto-expired. No dedicated config field exists; this constant is the
        // single tunable. (Days.)
        const UPCOMING_GRACE_DAYS = 60;
        try {
            const nowMs = Date.now();
            const db = getSupabaseServer();

            // Read future/submitted applications from PG
            const { data: upcomingApps, error: pgErr } = await db
                .from('applications')
                .select('application_id, eligible_approval, eligible_reminder_sent_at, applicant_uid, target_session')
                .eq('application_type', 'future')
                .eq('state', 'submitted');

            if (pgErr) {
                console.error('⚠️ Failed to read upcoming applications from PG:', pgErr);
                upcomingResults.errors.push('PG read failed: ' + pgErr.message);
            } else if (upcomingApps) {
                for (const appData of upcomingApps) {
                    const appId = appData.application_id;
                    try {
                        const eligibleIso = appData.eligible_approval;
                        if (!eligibleIso) continue; // no frozen date → leave untouched
                        const eligibleMs = new Date(eligibleIso).getTime();
                        if (Number.isNaN(eligibleMs)) continue;

                        // Not yet eligible → nothing to do this run.
                        if (nowMs < eligibleMs) continue;

                        const graceCutoffMs = eligibleMs + UPCOMING_GRACE_DAYS * 24 * 60 * 60 * 1000;

                        if (nowMs >= graceCutoffMs) {
                            // (2) Past grace window → expire the stale application conditionally
                            const nowIso = new Date().toISOString();
                            const { data: updatedRows, error: updateErr } = await db
                                .from('applications')
                                .update({
                                    state: 'expired',
                                    expired_at: nowIso,
                                    expiry_reason: 'Upcoming application grace period expired',
                                    updated_at: nowIso,
                                })
                                .eq('application_id', appId)
                                .eq('state', 'submitted')
                                .eq('application_type', 'future')
                                .select('application_id');
                            if (!updateErr && updatedRows && updatedRows.length > 0) {
                                upcomingResults.expired++;
                            }
                        } else if (!appData.eligible_reminder_sent_at) {
                            // (1) Eligible now, within grace, not yet reminded → notify once.
                            await Notification.createNotification(
                                { userId: 'system', userName: 'System', userRole: 'admin' },
                                { type: 'specific_users', specificUserIds: [appData.applicant_uid || appId] },
                                `Seats for your upcoming session (${appData.target_session?.startYear || ''}-${appData.target_session?.endYear || ''}) are now available. Visit the Bus Office to complete your approval.`,
                                'Your application is now eligible',
                                { applicationId: appId, statusPage: `/apply/status/${appId}` }
                            );
                            await db
                                .from('applications')
                                .update({ eligible_reminder_sent_at: new Date().toISOString() })
                                .eq('application_id', appId);
                            upcomingResults.reminded++;
                        }
                    } catch (appErr: any) {
                        console.error(`❌ Error processing upcoming application ${appId}:`, appErr);
                        upcomingResults.errors.push(`Error processing application ${appId}`);
                    }
                }
            }
            console.log(`📅 Upcoming applications pass:`, upcomingResults);
        } catch (upcomingErr: any) {
            console.error('⚠️ Upcoming applications pass failed:', upcomingErr);
            upcomingResults.errors.push(upcomingErr?.message || 'upcoming pass failed');
        }

        // POST-BATCH RECONCILIATION (self-healing tail).
        //   Recounts active seat-owners and repairs any bus left over-counted by a
        //   failed soft-block decrement (or under-counted by any other drift).
        //   Gated on the flag: the active-only recount is authoritative ONLY under
        //   the new seat-release semantics. In legacy (flag-off) mode, soft-blocked
        //   students still own seats, so an active-only recount would wrongly drop
        //   them — therefore we skip the auto-correction entirely when the flag is off.
        let reconciliation: unknown = { skipped: true, reason: 'seat-release flag disabled' };
        if (isSeatReleaseAtSoftBlockEnabled()) {
            if (results.softBlocked > 0 || results.hardDeleted > 0) {
                try {
                    const summary = await adminReconcileBusLoads({ dryRun: false, alertOnLargeDelta: true });
                    reconciliation = {
                        busesWithDiscrepancies: summary.busesWithDiscrepancies,
                        busesCorrected: summary.busesCorrected,
                        largeDeltaBuses: summary.largeDeltaBuses,
                        invalidShiftStudents: summary.invalidShiftStudents,
                    };
                    console.log(`🔧 Cron tail reconciliation:`, reconciliation);
                } catch (reconErr: any) {
                    console.error('⚠️ Cron tail reconciliation failed (counts may be stale until next run):', reconErr);
                    reconciliation = { error: reconErr?.message || 'reconciliation failed' };
                }
            } else {
                reconciliation = { skipped: true, reason: 'zero students soft-blocked or deleted' };
            }
        }

        // Tier B — operational visibility. Surface the run summary (and any healed
        //   drift) into the audit stream so admins can SEE what the cron did without
        //   reading server logs. Best-effort with audit_failure capture on write loss.
        await createAuditEvent({
            action: 'cron_cleanup_expired_students_completed',
            actor_id: SYSTEM_ACTOR.id,
            actor_name: SYSTEM_ACTOR.name,
            actor_role: SYSTEM_ACTOR.role,
            target_id: 'cron:cleanup-expired-students',
            target_type: 'cron',
            target_name: '',
            category: 'system',
            summary: 'Cron cleanup completed',
            severity: 'medium',
            metadata: { results, upcomingApplications: upcomingResults, reconciliation, reason: 'scheduled_run' },
        });

        // Write the Soft Block Completion Marker to allow session activation to proceed.
        // As long as softBlockErrors is 0 and pagination was not truncated, soft-block completion succeeded
        // and seats are freed. Hard delete errors do not block seat allocation or session activation.
        if (results.softBlockErrors.length > 0 || results.truncated) {
            console.warn(`⚠️ Soft Block completion marker NOT written due to ${results.softBlockErrors.length} soft-block error(s) or truncated run.`);
        } else {
            try {
                const config = await getDeadlineConfig();
                const currentSessionStartYear = getCurrentSessionStartYear(config);
                await upsertMarker(`soft_block_completed_${currentSessionStartYear}`, {
                    completedAt: new Date().toISOString(),
                    softBlockedCount: results.softBlocked,
                    hardDeletedCount: results.hardDeleted,
                    reconciliationRun: true
                });
                console.log(`✅ Written Soft Block completion marker 'soft_block_completed_${currentSessionStartYear}'`);
            } catch (markerErr) {
                console.error('⚠️ Failed to write soft block completion marker:', markerErr);
            }
        }

        console.log(`✅ Cron Job Completed:`, results);
        return NextResponse.json({ success: true, results, upcomingApplications: upcomingResults, reconciliation });

    } catch (error: any) {
        console.error('❌ Cron Job Fatal Error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
