"use client";

/**
 * usePaymentRecovery
 *
 * Drives the automatic recovery polling loop.
 * Rules:
 *  - Retry every ~9 seconds
 *  - Maximum 5 attempts (~45 s total)
 *  - Stop after limit and surface the timeout message
 *  - Caller can trigger a manual attempt at any time via `triggerManualCheck`
 */

import {
	mapRecoverStatusToState,
	PaymentFrontendStatus,
	RECOVERY_MAX_ATTEMPTS,
	RECOVERY_POLL_INTERVAL_MS,
} from '@/lib/payment/payment-state';
import { useCallback, useEffect, useRef, useState } from 'react';

export interface RecoveryState {
  status: PaymentFrontendStatus | null; // null = not yet run
  isPolling: boolean;
  attemptsDone: number;
  timedOut: boolean;
  rawApiStatus: string | null; // preserved for internal logging
}

export interface UsePaymentRecoveryOptions {
  /** JWT token (already fetched by caller) */
  getToken: () => Promise<string | null>;
  /** Fired whenever recovery resolves to success/already_processed */
  onSuccess?: (payment: { paymentId: string; orderId?: string }) => void;
  sessionKey?: string;
  /** Whether to start polling immediately on mount */
  autoStart?: boolean;
  /** Query params forwarded to /api/payment/recover */
  orderId?: string;
  paymentId?: string;
}

export function usePaymentRecovery(opts: UsePaymentRecoveryOptions) {
  const { getToken, onSuccess, autoStart = true, orderId, paymentId } = opts;

  const [state, setState] = useState<RecoveryState>({
    status: null, isPolling: false, attemptsDone: 0, timedOut: false, rawApiStatus: null,
  });
  const callbacks = useRef({ getToken, onSuccess });
  useEffect(() => { callbacks.current = { getToken, onSuccess }; }, [getToken, onSuccess]);

  const attempts = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const controller = useRef<AbortController | null>(null);
  const cancel = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    controller.current?.abort();
    controller.current = null;
  }, []);

  const run = useCallback(async function poll(manual = false): Promise<void> {
    cancel();
    const request = new AbortController();
    controller.current = request;
    const timeout = setTimeout(() => request.abort(), 15_000);
    setState(prev => ({ ...prev, isPolling: true, timedOut: false }));
    let rawStatus = 'verification_pending';
    let confirmedPaymentId: string | undefined;
    let confirmedOrderId: string | undefined;
    try {
      const token = await callbacks.current.getToken();
      if (token && !request.signal.aborted) {
        const params = new URLSearchParams();
        // The order is persisted before checkout opens. Its captured payment ID
        // may not have reached the local ledger when the browser reconnects.
        if (orderId) params.set('orderId', orderId);
        else if (paymentId) params.set('paymentId', paymentId);
        const response = await fetch(`/api/payment/recover?${params}`, {
          signal: request.signal, headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
        });
        if (response.ok) {
          const data = await response.json();
          rawStatus = data.status ?? rawStatus;
          confirmedPaymentId = data.paymentId;
          confirmedOrderId = data.orderId;
        }
      }
    } catch {
      // Transport and sign-in failures leave the transaction unresolved.
    } finally {
      clearTimeout(timeout);
    }
    if (controller.current !== request) return;
    let status = mapRecoverStatusToState(rawStatus);
    const matchesSession = orderId ? confirmedOrderId === orderId : !!paymentId && confirmedPaymentId === paymentId;
    if (status === 'success' && (!confirmedPaymentId || !matchesSession)) {
      status = 'verification_pending';
    }
    const pending = status === 'verification_pending' || status === 'processing' || status === 'banking_issue';
    attempts.current++;
    const retry = pending && !manual && attempts.current < RECOVERY_MAX_ATTEMPTS;
    setState({
      status, isPolling: retry, attemptsDone: attempts.current,
      timedOut: pending && !retry, rawApiStatus: rawStatus,
    });
    if (status === 'success' && confirmedPaymentId) {
      callbacks.current.onSuccess?.({ paymentId: confirmedPaymentId, orderId: confirmedOrderId });
    }
    if (retry) timer.current = setTimeout(() => void poll(), RECOVERY_POLL_INTERVAL_MS);
  }, [orderId, paymentId, cancel]);

  const start = useCallback(() => {
    attempts.current = 0;
    void run();
  }, [run]);

  useEffect(() => {
    if (autoStart) start();
    return cancel;
  }, [autoStart, opts.sessionKey, start, cancel]);

  return { state, start, triggerManualCheck: () => void run(true) };
}
