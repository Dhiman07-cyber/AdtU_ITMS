import { readFileSync } from 'fs';
import { join } from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ROOT = process.cwd();

describe('ADTU ITMS Forensic Remediation — Waves 1–5 Verification Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ── Wave 1: Static SQL & Firestore Invariant Assertions ─────────────────────
  describe('Wave 1: Database Security, Schema, RLS & RPC SQL Contracts', () => {
    const completeSchema = readFileSync(join(ROOT, 'supabase/COMPLETE_SCHEMA.sql'), 'utf8');
    const prodSync = readFileSync(join(ROOT, 'supabase/PRODUCTION_SYNC.sql'), 'utf8');
    const migration = readFileSync(join(ROOT, 'supabase/migrations/20261214_forensic_audit_remediation.sql'), 'utf8');
    const firestoreRules = readFileSync(join(ROOT, 'firestore.rules'), 'utf8');

    it('F-DB-01: PRODUCTION_SYNC.sql and migration enforce SECURITY DEFINER service_role-only ACL lockdown', () => {
      expect(prodSync).toContain('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated');
      expect(prodSync).toContain('GRANT EXECUTE ON FUNCTION %s TO service_role');
      expect(migration).toContain('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated');
    });

    it('F-DB-02: notifications_select_own is restricted TO authenticated and is_faculty() is granted', () => {
      expect(completeSchema).toContain('CREATE POLICY "notifications_select_own" ON public.notifications FOR SELECT TO authenticated');
      expect(prodSync).toContain('CREATE POLICY "notifications_select_own" ON public.notifications FOR SELECT TO authenticated');
      expect(completeSchema).toContain('GRANT EXECUTE ON FUNCTION public.is_faculty() TO authenticated, service_role');
    });

    it('F-DB-03: notifications.id defines DEFAULT gen_random_uuid()::text', () => {
      expect(completeSchema).toContain('id                          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text');
      expect(migration).toContain('ALTER COLUMN id SET DEFAULT gen_random_uuid()::text');
    });

    it('F-DB-04: reassign_students_atomically does not combine FOR UPDATE with ARRAY_AGG', () => {
      const fnMatch = completeSchema.match(/CREATE OR REPLACE FUNCTION\s+(?:public\.)?reassign_students_atomically[\s\S]*?\$\$;/);
      expect(fnMatch).toBeTruthy();
      expect(fnMatch![0]).not.toMatch(/SELECT\s+ARRAY_AGG[\s\S]{0,600}FOR\s+UPDATE/i);
    });

    it('F-DB-05: applications.processing_result uses valid JSONB to_jsonb() literals', () => {
      expect(completeSchema).not.toContain("processing_result           = 'success'");
      expect(completeSchema).not.toContain("processing_result = 'expired'");
      expect(completeSchema).toContain("to_jsonb('success'::text)");
      expect(completeSchema).toContain("to_jsonb('expired'::text)");
    });

    it('F-DB-06: active_trips defines fcm_start_sent and fcm_end_sent columns', () => {
      expect(completeSchema).toContain('fcm_start_sent BOOLEAN NOT NULL DEFAULT false');
      expect(completeSchema).toContain('fcm_end_sent BOOLEAN NOT NULL DEFAULT false');
      expect(migration).toContain('ADD COLUMN IF NOT EXISTS fcm_start_sent BOOLEAN NOT NULL DEFAULT false');
    });

    it('F-DB-07 & F-DB-10: get_payment_analytics_aggregates & mark_notification_read revoked from authenticated; user_has_role enforces self-check', () => {
      expect(completeSchema).toContain('REVOKE EXECUTE ON FUNCTION public.get_payment_analytics_aggregates() FROM authenticated');
      expect(completeSchema).toContain('REVOKE ALL ON FUNCTION public.mark_notification_read(TEXT, TEXT) FROM PUBLIC, anon, authenticated');
      expect(completeSchema).toContain("IF auth.role() <> 'service_role' AND (auth.uid() IS NULL OR p_uid <> auth.uid()::text) THEN");
    });

    it('F-DB-09 & F-P3-05: firestore.rules enforces user_id ownership on /feedbacks and explicit catch-all deny', () => {
      expect(firestoreRules).toContain('resource.data.user_id == request.auth.uid');
      expect(firestoreRules).toContain('request.resource.data.user_id == request.auth.uid');
      expect(firestoreRules).toContain('match /{document=**}');
    });

    it('F-TRP-01: end_trip_atomically matches strictly by trip_id when provided and validates p_driver_id', () => {
      expect(completeSchema).toContain("IF p_driver_id IS NOT NULL AND p_driver_id <> '' AND v_trip.driver_id <> p_driver_id THEN");
      expect(prodSync).toContain("IF p_driver_id IS NOT NULL AND p_driver_id <> '' AND v_trip.driver_id <> p_driver_id THEN");
    });

    it('F-FLT-01: release_trip_lock guards pointer cleanup on IF v_updated > 0', () => {
      expect(completeSchema).toContain('IF v_updated > 0 THEN');
      expect(migration).toContain('IF v_updated > 0 THEN');
    });
  });

  // ── Wave 2 & 4: Runtime Behavioral Checks ──────────────────────────────────
  describe('Wave 4: WebSocket ConnectionCleanupService snapshots subscriptions before clear (F-WS-03)', () => {
    it('deletes session (snapshotting subscriptions) before unsubscribeAll clears the Set', async () => {
      const cleanupSrc = readFileSync(join(ROOT, 'server/connection-cleanup-service.ts'), 'utf8');
      const deleteIdx = cleanupSrc.indexOf('sessionManager.delete(socketId)');
      const unsubIdx = cleanupSrc.indexOf('subscriptionManager.unsubscribeAll(socketId, session)');
      expect(deleteIdx).toBeGreaterThan(-1);
      expect(unsubIdx).toBeGreaterThan(-1);
      expect(deleteIdx).toBeLessThan(unsubIdx);
    });
  });

  describe('Wave 4: GPS Redis Guard fail-closed policy in production (F-GPS-01)', () => {
    it('fails closed returning redis_unavailable in production when Redis is not ready', async () => {
      const origEnv = process.env.NODE_ENV;
      (process.env as any).NODE_ENV = 'production';
      try {
        const { atomicGpsGuardAndUpdate } = await import('@/domains/gps/services/gps-redis-guard');
        const result = await atomicGpsGuardAndUpdate('bus_test_prod', 26.18, 91.75, Date.now(), Date.now(), 20, 90, 5);
        expect(result).toBe('redis_unavailable');
      } finally {
        (process.env as any).NODE_ENV = origEnv;
      }
    });
  });

  describe('Wave 3: Legacy /api/renew-services disabled with 410 Gone (F-PAY-02)', () => {
    it('source contains 410 LEGACY_ENDPOINT_DISABLED guard before body parsing', () => {
      const src = readFileSync(join(ROOT, 'src/app/api/renew-services/route.ts'), 'utf8');
      expect(src).toContain("code: 'LEGACY_ENDPOINT_DISABLED'");
      expect(src).toContain('{ status: 410 }');
    });
  });

  describe('Wave 5: Config persistence fail-closed, Notification arg order, Route partial update & Honest GPS UI', () => {
    it('F-ADM-01: config.service.ts inspects Supabase { error } and throws on write failure', () => {
      const src = readFileSync(join(ROOT, 'src/domains/admin/services/config.service.ts'), 'utf8');
      expect(src).toContain("const { error } = await supabase.from('system_settings').upsert(");
      expect(src).toContain('throw new Error(`Failed to persist ${key}: ${error.message}`)');
    });

    it('F-NTF-02: /api/notifications/[id]/read calls Notification.markAsRead(id, auth.uid)', () => {
      const src = readFileSync(join(ROOT, 'src/app/api/notifications/[id]/read/route.ts'), 'utf8');
      expect(src).toContain('await Notification.markAsRead(id, auth.uid);');
    });

    it('F-FE-02: /api/routes/[id]/update does not zero totalStops on partial update', () => {
      const src = readFileSync(join(ROOT, 'src/app/api/routes/[id]/update/route.ts'), 'utf8');
      expect(src).toContain('if (Array.isArray(updatedRouteData.stops))');
      expect(src).not.toContain('updatedRouteData.stops.length : 0');
    });

    it('F-FE-04: student/track-bus/page.tsx does not render hardcoded fake 14 min / 3.2 km telemetry', () => {
      const src = readFileSync(join(ROOT, 'src/app/student/track-bus/page.tsx'), 'utf8');
      expect(src).not.toContain('eta || "14 min"');
      expect(src).not.toContain('"3.2 km"');
      expect(src).not.toContain('"~ 3 min"');
    });
  });
});
