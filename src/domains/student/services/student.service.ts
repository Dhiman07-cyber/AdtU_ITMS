/**
 * StudentService
 *
 * Responsibilities: student lookup, profile, CRUD, transport entitlement
 * (lifecycle status derivation).
 *
 * Delegates to PostgreSQL persistence (student.repository.pg.ts).
 * Approval/rejection/renewal/reassignment stay in dataService and the
 * Application flow; this service covers student domain operations.
 */
import { getDeadlineConfig } from '@/lib/deadline-config-service';
import { getTransportEntitlement,hasTransportEntitlement } from '@/lib/entitlement/transport-entitlement';
import { paymentsSupabaseService } from '@/lib/services/payments-supabase';
import { computeBlockDatesFromValidUntil } from '@/lib/utils/deadline-computation';
import type { Student } from '../repositories/student.repository';
import * as studentRepository from '../repositories/student.repository';

export async function getByUid(uid: string): Promise<Student | null> {
  return studentRepository.findByUid(uid);
}

export async function getById(id: string): Promise<Student | null> {
  return studentRepository.findById(id);
}

export async function getByUids(ids: string[]): Promise<Student[]> {
  return studentRepository.findByUids(ids);
}

export async function getAll(): Promise<Student[]> {
  return studentRepository.findAll();
}

export async function getByBusId(busId: string): Promise<Student[]> {
  return studentRepository.findByBusId(busId);
}

export async function getByEnrollmentId(enrollmentId: string): Promise<Student | null> {
  return studentRepository.findByEnrollmentId(enrollmentId);
}

export class SeatReclaimRequiredError extends Error {
  public readonly seatReleasedAt: string;
  public readonly studentUid: string;

  constructor(studentUid: string, seatReleasedAt: string) {
    super(
      `Student ${studentUid} seat was released at soft-block (seatReleasedAt=${seatReleasedAt}). ` +
      `Reactivation requires renewal approval with seat allocation (approve_renewal_with_seat).`
    );
    this.name = 'SeatReclaimRequiredError';
    this.studentUid = studentUid;
    this.seatReleasedAt = seatReleasedAt;
  }
}

/**
 * Apply payment validity to a student profile.
 * Encapsulates the business rule: older payment cannot overwrite newer validity.
 * This is a domain capability — Payment calls this, not update() directly.
 */
export async function applyPaymentValidity(
  studentUid: string,
  payment: {
    valid_until?: string | null;
    session_start_year?: number | null;
    session_end_year?: number | null;
  }
): Promise<boolean> {
  const student = await getByUid(studentUid);
  if (!student) return false;

  // LC-01 GUARD: If the student's seat was released during a soft-block
  // (SEAT_RELEASE_AT_SOFT_BLOCK=true path), reactivating via a simple status
  // update would make the student active and entitled while the bus load counter
  // remains decremented.  The reconciler (occupiesSeat, admin-reconcile-bus-loads.ts:69)
  // also excludes seat-released students, so the under-count would be cemented
  // by the next integrity sweep → over-allocation.
  //
  // The correct reactivation for a seat-released student is through the renewal
  // approval flow (approve_renewal_with_seat RPC), which atomically reclaims
  // capacity and clears the seatReleasedAt marker in one DB transaction.
  if ((student as any).seatReleasedAt) {
    console.error(
      `[applyPaymentValidity] Refused to reactivate ${studentUid}: seat was released ` +
      `(seatReleasedAt=${(student as any).seatReleasedAt}).  ` +
      `Use the renewal approval path (approve_renewal_with_seat) to atomically ` +
      `reclaim the bus seat and restore the student to active.`
    );
    throw new SeatReclaimRequiredError(studentUid, String((student as any).seatReleasedAt));
  }

  const newValidUntil = payment.valid_until ? new Date(payment.valid_until) : null;
  const existingValidUntil = (student as any).validUntil
    ? new Date((student as any).validUntil)
    : null;

  // Invariant: older payment cannot overwrite newer validity
  const finalValidUntil = (existingValidUntil && newValidUntil && existingValidUntil > newValidUntil)
    ? existingValidUntil
    : newValidUntil;
  const finalSessionEndYear = ((student as any).sessionEndYear && payment.session_end_year && (student as any).sessionEndYear > payment.session_end_year)
    ? (student as any).sessionEndYear
    : payment.session_end_year;

  let softBlock: string | undefined;
  let hardBlock: string | undefined;

  if (finalValidUntil) {
    try {
      const deadlineConfig = await getDeadlineConfig();
      const blockDates = computeBlockDatesFromValidUntil(finalValidUntil, deadlineConfig);
      softBlock = (typeof blockDates.softBlock === 'string' ? blockDates.softBlock : (blockDates.softBlock as any)?.toISOString());
      hardBlock = (typeof blockDates.hardBlock === 'string' ? blockDates.hardBlock : (blockDates.hardBlock as any)?.toISOString());
    } catch (e) {
      console.error('Failed to compute block dates in applyPaymentValidity:', e);
    }
  }

  await update(studentUid, {
    validUntil: finalValidUntil?.toISOString() || undefined,
    softBlock,
    hardBlock,
    sessionStartYear: payment.session_start_year || (student as any).sessionStartYear,
    sessionEndYear: finalSessionEndYear,
    status: 'active',
  } as any);
  return true;
}


import { invalidateStudentAssignment } from './student-assignment-cache';
import { decrementBusCapacity, incrementBusCapacity } from '@/domains/fleet';

export async function create(student: Partial<Student>): Promise<void> {
  await studentRepository.insert(student);
  const uid = student.uid || student.id;
  if (uid) {
    invalidateStudentAssignment(uid).catch(() => {});
  }
}

export async function update(id: string, data: Partial<Student>): Promise<void> {
  const existing = (await getById(id)) || (await getByUid(id));

  if (existing) {
    // LC-01 GUARD: If student seat was released during soft-block,
    // reactivating directly via update({ status: 'active' }) is strictly forbidden.
    if (data.status === 'active' && (existing as any).seatReleasedAt) {
      throw new SeatReclaimRequiredError(existing.uid || id, String((existing as any).seatReleasedAt));
    }

    // Capacity management on bus or shift changes for active seated students
    const isActiveSeated = existing.status === 'active' && !(existing as any).seatReleasedAt;
    if (isActiveSeated) {
      const oldBusId = existing.busId;
      const newBusId = data.busId;
      const oldShift = existing.shift;
      const newShift = data.shift;

      if (newBusId && oldBusId && newBusId !== oldBusId) {
        // F-FLT-06: Claim target bus capacity FIRST (fail closed if full) before releasing old bus
        await incrementBusCapacity(newBusId, newShift || oldShift || undefined);
        try {
          await decrementBusCapacity(oldBusId, oldShift || undefined);
          await studentRepository.update(id, data);
        } catch (err) {
          await decrementBusCapacity(newBusId, newShift || oldShift || undefined).catch(() => {});
          throw err;
        }
        const { invalidateBusTripSnapshot } = await import('@/lib/services/trip-snapshot-cache');
        invalidateBusTripSnapshot(oldBusId);
        invalidateBusTripSnapshot(newBusId);
        invalidateStudentAssignment(id).catch(() => {});
        return;
      } else if (newShift && oldShift && newShift !== oldShift && oldBusId) {
        // F-FLT-06: Claim target shift capacity FIRST (fail closed if full) before releasing old shift
        await incrementBusCapacity(oldBusId, newShift);
        try {
          await decrementBusCapacity(oldBusId, oldShift);
          await studentRepository.update(id, data);
        } catch (err) {
          await decrementBusCapacity(oldBusId, newShift).catch(() => {});
          throw err;
        }
        const { invalidateBusTripSnapshot } = await import('@/lib/services/trip-snapshot-cache');
        invalidateBusTripSnapshot(oldBusId);
        invalidateStudentAssignment(id).catch(() => {});
        return;
      }
    }
  }

  await studentRepository.update(id, data);
  invalidateStudentAssignment(id).catch(() => {});
}

export async function remove(id: string): Promise<void> {
  const existing = (await getById(id)) || (await getByUid(id));
  await studentRepository.remove(id);
  if (existing?.busId && existing.status === 'active' && !(existing as any).seatReleasedAt) {
    decrementBusCapacity(existing.busId, existing.shift || undefined).catch(() => {});
  }
  invalidateStudentAssignment(id).catch(() => {});
}

export async function unassignRoute(routeId: string): Promise<boolean> {
  return studentRepository.unassignRoute(routeId);
}


export async function getPaymentHistory(uid: string, enrollmentId?: string) {
  return paymentsSupabaseService.getPaymentsByStudentUid(uid);
}

export async function getProfile(uid: string): Promise<Student | null> {
  return getByUid(uid);
}

// Canonical entitlement decision — re-exported as-is (see
// src/lib/entitlement/transport-entitlement.ts for the locked business rule).
export { getTransportEntitlement,hasTransportEntitlement };

	export type { Student };
