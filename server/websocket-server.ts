import { WebSocketServer as WsServer } from 'ws';
import type WebSocket from 'ws';
import type { Server } from 'http';
import { authenticateSocket } from './authenticator';
import { sessionManager } from './session-manager';
import type { Session } from './session-manager';
import { connectionRegistry } from './connection-registry';
import { subscriptionManager } from './subscription-manager';
import { heartbeatService } from './heartbeat-service';
import { connectionCleanupService } from './connection-cleanup-service';
import { routeMessage, sendToSocket } from './socket-router';
import { metricsService } from './metrics-service';
import { logger } from './structured-logger';
import { encode as encodeMsg } from './socket-encoder';
import { checkRateLimit, clearRateLimitsFor } from './rate-limiter';
import { validatePayload, validateMessage, checkReplay } from './message-validator';
import { healthService } from './health-service';
import { enqueueOffline, drainQueue } from './offline-queue';
import crypto from 'crypto';

const MAX_BATCH_SIZE = parseInt(process.env.BROADCAST_BATCH_SIZE || '100', 10);
const MAX_PAYLOAD_BYTES = 64 * 1024;
const PRE_AUTH_BUFFER_LIMIT = 32;
/** Maximum buffered bytes per socket before we enqueue offline instead of sending.
 *  Prevents backpressure-induced silent drops in ws.send(). GPS payloads are ~200 bytes,
 *  so 16KB == ~80 queued events before we start shedding. */
const MAX_BUFFERED_AMOUNT = 16 * 1024;

export class WebSocketServer {
  private wss: WsServer | null = null;
  private shuttingDown = false;

  start(server: Server): void {
    this.wss = new WsServer({ server, path: '/ws', maxPayload: MAX_PAYLOAD_BYTES });

    this.wss.on('connection', async (ws, request) => {
      if (healthService.isShuttingDown()) {
        ws.close(4003, 'Server shutting down');
        return;
      }

      const socketId = crypto.randomUUID();
      // F-WS-06: Extract rightmost proxy-appended IP from X-Forwarded-For (matching HTTP INV-AUTH-006)
      const xff = request.headers['x-forwarded-for'];
      const xffRaw = Array.isArray(xff) ? xff[xff.length - 1] : xff;
      const xffParts = xffRaw ? xffRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
      const clientIp = xffParts.length > 0 ? xffParts[xffParts.length - 1] : undefined;
      const ip = clientIp || request.socket?.remoteAddress || 'unknown';

      ws.on('error', (err) => {
        metricsService.inc('errors');
        logger.error('ws_socket_error', { socketId, ip, error: (err as Error).message, errorClass: 'WEBSOCKET_SOCKET_ERROR' });
      });

      // ── Authentication ──────────────────────────────────────────────────────
      // Two auth paths are supported:
      //   Path A (DEPRECATED): Token in URL query string
      //     - Works for existing clients during migration window.
      //     - Logged at 'warn' level to measure adoption progress.
      //   Path B (PREFERRED): Token in first WebSocket message
      //     - Client sends { type: 'auth', token: '<firebase_id_token>' }
      //       within AUTH_TIMEOUT_MS after connection opens.
      //     - Token never appears in server access logs or the upgrade URL.
      //     - Client must handle 'auth_required' if the timeout expires.
      // ────────────────────────────────────────────────────────────────────────
      const AUTH_TIMEOUT_MS = 5000;
      const urlHasToken = (() => {
        try { return !!request.url && new URL(request.url, 'http://localhost').searchParams.has('token'); }
        catch { return false; }
      })();

      // Buffer every message received while authentication is in flight.
      // Without this, subscribe/presence messages sent immediately after the
      // 'auth' frame are silently dropped while Firebase verification
      // (100-500ms) is running — the client sends subscribe on open and never
      // resends it.
      const preAuthBuffer: any[] = [];
      const bufferMessage = (data: any) => {
        if (preAuthBuffer.length >= PRE_AUTH_BUFFER_LIMIT) {
          // Bound the buffer: a flood of pre-auth messages must not grow
          // memory unboundedly while token verification is in flight.
          ws.close(1009, 'Pre-auth message limit exceeded');
          return;
        }
        preAuthBuffer.push(data);
      };
      ws.on('message', bufferMessage);

      let auth;

      if (urlHasToken) {
        if (process.env.NODE_ENV === 'production') {
          // SEC-04: Reject query parameter authentication in production to prevent credential leakage in logs & URLs
          logger.warn('ws_url_token_rejected_prod', { ip });
          ws.close(4001, 'URL query token authentication is disabled in production. Use first-message auth.');
          return;
        }
        // Path A (deprecated for development/testing only): authenticate from URL query string immediately.
        auth = await authenticateSocket(request);
        if (auth.authenticated) {
          logger.warn('ws_url_token_deprecated', {
            uid: auth.uid,
            ip,
            message: 'Client authenticated via URL token. Migrate to first-message auth.',
          });
        }
      } else {
        // Path B (preferred): wait for an 'auth' message with the token.
        auth = await new Promise<Awaited<ReturnType<typeof authenticateSocket>>>((resolve) => {
          let resolved = false;
          const timeout = setTimeout(() => {
            if (resolved) return;
            resolved = true;
            ws.removeListener('close', onCloseEarly);
            ws.removeListener('message', onMessage);
            resolve({ authenticated: false, error: 'Authentication timeout: send { type: "auth", token: "..." } within 5 seconds of connecting' });
          }, AUTH_TIMEOUT_MS);

          const onCloseEarly = () => {
            if (resolved) return;
            resolved = true;
            clearTimeout(timeout);
            ws.removeListener('close', onCloseEarly);
            ws.removeListener('message', onMessage);
            resolve({ authenticated: false, error: 'Connection closed before authentication completed' });
          };
          ws.once('close', onCloseEarly);

          // Temporary one-time listener for the auth message.
          const onMessage = async (data: Buffer | ArrayBuffer | Buffer[]) => {
            let parsed: any;
            try { parsed = JSON.parse(data.toString()); } catch { return; }
            if (parsed?.type !== 'auth' || !parsed?.token) return;

            // Cancel timeout and remove listeners — we got the auth message.
            if (resolved) return;
            resolved = true;
            clearTimeout(timeout);
            ws.removeListener('close', onCloseEarly);
            ws.removeListener('message', onMessage);

            // Build a synthetic request with the token in the Authorization header
            // so authenticateSocket can verify it through the normal Firebase path.
            const syntheticRequest = {
              ...request,
              url: '/',
              headers: { ...request.headers, authorization: `Bearer ${parsed.token}` },
            } as any;
            const result = await authenticateSocket(syntheticRequest);
            resolve(result);
          };

          ws.on('message', onMessage);
        });
      }

      if (!auth.authenticated) {
        ws.removeListener('message', bufferMessage);
        if (ws.readyState === ws.OPEN) {
          sendToSocket(ws, { type: 'auth_required', message: auth.error || 'Authentication required' });
          ws.close(4001, 'Authentication failed');
        }
        metricsService.inc('connectionsRejected');
        metricsService.inc('authFailures');
        return;
      }

      metricsService.inc('authSuccesses');

      const isReconnect = request.url?.includes('reconnect_token=');
      let session;

      if (isReconnect) {
        // Same malformed-URL protection as extractToken: never throw inside
        // the connection handler.
        let reconnectToken: string | null = null;
        try {
          reconnectToken = new URL(request.url || '/', 'http://localhost').searchParams.get('reconnect_token');
        } catch {
          // Malformed URL — fall through without session restore.
        }
        if (reconnectToken) {
          // SECURITY: only restore when the token belongs to the authenticated
          // user. Otherwise a leaked token (shared browser, XSS surface) could
          // hijack another user's session under their own auth.
          const oldSession = sessionManager.findByReconnectToken(reconnectToken);
          if (oldSession && oldSession.uid === auth.uid) {
            const savedChannels = new Set(oldSession.subscriptions);
            subscriptionManager.unsubscribeAll(oldSession.socketId, oldSession);
            const restored = sessionManager.restoreSession(reconnectToken, socketId);
            if (restored) {
              session = restored;
              for (const ch of savedChannels) {
                subscriptionManager.subscribe(socketId, ch, ws, session);
              }
              metricsService.inc('reconnectsHandled');
              logger.info('session_restored', { uid: auth.uid, socketId, restoredChannels: Array.from(savedChannels) });
            }
          }
        }
      }

      if (!session) {
        session = sessionManager.create({ socketId, uid: auth.uid!, role: auth.role || 'unknown', ip });
      }

      connectionRegistry.register(socketId, ws, session);

      // Deliver the reconnect token so the client can persist it and restore
      // this session (subscriptions, busId, tripId) on its next connection.
      // Previously the token was only ever written into the server's
      // reconnectTokens map and never sent — session restore was dead code.
      sendToSocket(ws, {
        type: 'auth_ok',
        data: { uid: auth.uid, role: auth.role, reconnect_token: session.reconnectToken },
      });

      logger.info('audit', { action: 'connected', uid: auth.uid!, role: auth.role || 'unknown', socketId, ip });

      drainQueue(session.uid, (channel, event, payload) => {
        sendToSocket(ws, { type: 'message', channel, event, payload });
      });

      // Replace the buffering listener with the real message handler, then
      // replay everything received during authentication through the normal
      // pipeline (rate limit, replay check, routing).
      //
      // PER-SOCKET ASYNC QUEUE: Each WebSocket connection gets its own
      // promise chain (messageQueue).  When a new message arrives the handler
      // is chained onto the tail of that promise, so messages for the SAME
      // socket are processed strictly in arrival order even when a handler is
      // async (e.g. the presence handler awaits a DB query).
      //
      // This fixes the race:
      //   Client sends: presence { busId }  →  subscribe { channel }
      //   Without ordering: subscribe sees session.busId===undefined → REJECTED
      //   With ordering:    subscribe only starts after presence DB query resolves
      //
      // Cross-socket concurrency is unaffected: each socket has its own
      // independent queue, so GPS from Driver A is never blocked by
      // Student B's slow presence query.
      let messageQueue: Promise<void> = Promise.resolve();
      let queuedCount = 0;
      const MAX_QUEUED_MESSAGES = 64;

      ws.removeListener('message', bufferMessage);
      ws.on('message', (data) => {
        if (this.shuttingDown) {
          ws.close(4003, 'Server shutting down');
          return;
        }
        if (session.role !== 'server' && queuedCount >= MAX_QUEUED_MESSAGES) {
          logger.warn('ws_message_queue_overflow', { socketId: session.socketId, queuedCount });
          ws.close(1008, 'Policy Violation: Message queue overflow');
          return;
        }
        queuedCount++;
        messageQueue = messageQueue
          .then(() => this.processMessage(ws, session, ip, data))
          .catch((err) => {
            logger.error('ws_message_queue_error', { socketId: session.socketId, error: (err as Error)?.message });
          })
          .finally(() => {
            queuedCount = Math.max(0, queuedCount - 1);
          });
      });

      for (const buffered of preAuthBuffer) {
        if (this.isAuthMessage(buffered)) continue; // consumed by Path B already
        // Replay buffered messages through the same per-socket queue so
        // ordering is preserved even for messages sent before auth resolved.
        messageQueue = messageQueue
          .then(() => this.processMessage(ws, session, ip, buffered))
          .catch((err) => {
            logger.error('ws_message_queue_preauth_error', { socketId: session.socketId, error: (err as Error)?.message });
          });
      }

      ws.on('pong', () => {
        sessionManager.updateHeartbeat(socketId);
      });

      ws.on('close', () => {
        connectionCleanupService.cleanup(socketId);
        clearRateLimitsFor(socketId);
        logger.info('audit', { action: 'disconnected', uid: auth.uid!, role: auth.role || 'unknown', socketId, ip });
      });

      ws.on('error', (err) => {
        // Do NOT call cleanup here — the 'close' event always fires after 'error'
        // and is the canonical cleanup owner. Calling cleanup twice would produce
        // a duplicate 'disconnected' audit log and redundant index mutations.
        metricsService.inc('errors');
        logger.error('ws_socket_error', { uid: auth.uid!, socketId, error: (err as Error).message, errorClass: 'WEBSOCKET_SEND_FAILED' });
      });

      metricsService.inc('connectionsAccepted');
    });

    heartbeatService.start();
  }

  private isAuthMessage(data: any): boolean {
    try {
      const parsed = JSON.parse(data.toString());
      return parsed?.type === 'auth' && !!parsed?.token;
    } catch {
      return false;
    }
  }

  // Single parse of each inbound message: size check, shape validation,
  // rate limit, replay guard, then routing. Used for live messages and for
  // replay of messages buffered during authentication.
  // Returns a Promise so the per-socket queue can await it.
  private async processMessage(ws: WebSocket, session: Session, ip: string, data: any): Promise<void> {
    const raw = data.toString();

    const sizeCheck = validatePayload(raw);
    if (!sizeCheck.valid) {
      metricsService.inc('invalidMessages');
      metricsService.inc('payloadTooLarge');
      sendToSocket(ws, { type: 'error', message: sizeCheck.error || 'Invalid message' });
      return;
    }

    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      metricsService.inc('invalidMessages');
      sendToSocket(ws, { type: 'error', message: 'Invalid JSON' });
      return;
    }

    const validation = validateMessage(parsed);
    if (!validation.valid) {
      metricsService.inc('invalidMessages');
      sendToSocket(ws, { type: 'error', message: validation.error || 'Invalid message' });
      return;
    }

    // Rate limiting: normal clients are throttled; authenticated internal server role is strictly exempt.
    if (session.role !== 'server' && !checkRateLimit(ip, session.uid, session.socketId)) {
      metricsService.inc('rateLimitBlocks');
      metricsService.inc('errors');
      logger.warn('rate_limit_blocked', { uid: session.uid, role: session.role, ip, socketId: session.socketId });
      sendToSocket(ws, { type: 'error', message: 'Rate limit exceeded' });
      return;
    }

    if (parsed.type === 'broadcast' && session.role === 'server') {
      if (parsed.nonce && !checkReplay(parsed.nonce as string)) {
        metricsService.inc('replayDetected');
        sendToSocket(ws, { type: 'error', message: 'Replay detected' });
        return;
      }
    }

    metricsService.inc('messagesReceived');
    await routeMessage(ws, session, parsed);
  }

  broadcastToChannel(channel: string, event: string, payload: Record<string, unknown>): void {
    let subscriberIds = Array.from(subscriptionManager.getSubscribers(channel));

    // Channel aliasing: unify 'bus_location_<busId>' and 'bus:<busId>' subscribers
    if (channel.startsWith('bus_location_')) {
      const altChannel = 'bus:' + channel.slice('bus_location_'.length);
      const altSubs = subscriptionManager.getSubscribers(altChannel);
      if (altSubs && altSubs.size > 0) {
        subscriberIds = Array.from(new Set([...subscriberIds, ...altSubs]));
      }
    } else if (channel.startsWith('bus:')) {
      const altChannel = 'bus_location_' + channel.slice('bus:'.length);
      const altSubs = subscriptionManager.getSubscribers(altChannel);
      if (altSubs && altSubs.size > 0) {
        subscriberIds = Array.from(new Set([...subscriberIds, ...altSubs]));
      }
    }

    if (subscriberIds.length === 0) {
      if (channel.startsWith('bus_location_') || channel.startsWith('bus:')) {
        logger.warn('broadcast_zero_subscribers', { channel, event });
      }
      return;
    }
    const msg = encodeMsg({ type: 'message', channel, event, payload });
    let sent = 0;

    for (const socketId of subscriberIds) {
      const entry = connectionRegistry.get(socketId);
      // Send only to sockets that are OPEN and not already saturated. A socket
      // whose writable buffer is full will silently drop (or delay) additional
      // frames — enqueueOffline gives the message a durable retry path instead.
      if (entry && entry.ws.readyState === entry.ws.OPEN && entry.ws.bufferedAmount < MAX_BUFFERED_AMOUNT) {
        entry.ws.send(msg, (err: Error | undefined) => {
          if (err) {
            metricsService.inc('errors');
            logger.warn('broadcast_send_error', {
              socketId,
              uid: entry.session.uid,
              channel,
              event,
              error: err.message,
            });
          }
        });
        sent++;
      } else if (entry) {
        enqueueOffline(entry.session.uid, channel, event, payload);
      }
    }

    metricsService.inc('messagesSent', sent);
    metricsService.inc('broadcastsSent');
  }

  broadcastToChannels(channels: string[], event: string, payload: Record<string, unknown>): void {
    if (channels.length === 0) return;
    if (channels.length === 1) {
      this.broadcastToChannel(channels[0], event, payload);
      return;
    }

    // Build a map: socketId → the channel it subscribed through.
    // A socket may appear in multiple channels; use the first match (deterministic).
    const socketToChannel = new Map<string, string>();
    for (const channel of channels) {
      const subs = Array.from(subscriptionManager.getSubscribers(channel));
      for (const sid of subs) {
        if (!socketToChannel.has(sid)) {
          socketToChannel.set(sid, channel);
        }
      }
    }

    let sent = 0;
    for (const [socketId, channel] of socketToChannel) {
      const entry = connectionRegistry.get(socketId);
      if (entry && entry.ws.readyState === entry.ws.OPEN && entry.ws.bufferedAmount < MAX_BUFFERED_AMOUNT) {
        // Encode with the subscriber's own channel so client routing fires correctly.
        const msg = encodeMsg({ type: 'message', channel, event, payload });
        entry.ws.send(msg, (err: Error | undefined) => {
          if (err) {
            metricsService.inc('errors');
            logger.warn('broadcast_send_error', { socketId, uid: entry.session.uid, channel, event, error: err.message });
          }
        });
        sent++;
      } else if (entry) {
        enqueueOffline(entry.session.uid, channel, event, payload);
      }
    }

    metricsService.inc('messagesSent', sent);
    metricsService.inc('broadcastsSent');
  }


  shutdown(callback?: () => void): void {
    this.shuttingDown = true;
    heartbeatService.stop();

    if (this.wss) {
      this.wss.clients.forEach(client => {
        client.close(4003, 'Server shutting down');
      });
      this.wss.close(() => {
        connectionCleanupService.cleanupAll();
        if (callback) callback();
      });
    } else {
      if (callback) callback();
    }
  }

  get wssInstance() { return this.wss; }
}

export const wsServer = new WebSocketServer();
