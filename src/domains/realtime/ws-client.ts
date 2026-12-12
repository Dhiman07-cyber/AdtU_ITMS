type EventHandler = (payload: any) => void;
type StatusHandler = (status: 'connected' | 'disconnected' | 'reconnecting' | 'error') => void;

const STORAGE_KEY = 'ws_reconnect_token';
const MAX_RECONNECT_JITTER_MS = 1000;

function getStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  return localStorage;
}

function getConnectCount(): number {
  if (typeof window === 'undefined') return 0;
  return parseInt(sessionStorage.getItem('ws_connect_count') || '0', 10);
}

function incConnectCount(): number {
  if (typeof window === 'undefined') return 0;
  const next = getConnectCount() + 1;
  sessionStorage.setItem('ws_connect_count', String(next));
  return next;
}

export interface WsClientConfig {
  url: string;
  token: string;
  reconnectMaxRetries?: number;
  reconnectBaseDelay?: number;
  pingInterval?: number;
  getNewToken?: () => Promise<string>;
  keepAliveInBackground?: boolean;
}

export class WebSocketClient {
  private ws: WebSocket | null = null;
  private config: WsClientConfig;
  private handlers = new Map<string, Set<EventHandler>>();
  private statusHandlers = new Set<StatusHandler>();
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private destroyed = false;
  private paused = false;
  private keepAliveInBackground = false;
  private pendingSubscriptions = new Set<string>();
  private confirmedSubscriptions = new Set<string>();
  private currentPresence: Record<string, unknown> | null = null;
  private currentToken: string;
  private visibilityHandler: (() => void) | null = null;
  private lastActivity = 0;

  constructor(config: WsClientConfig) {
    this.config = {
      reconnectMaxRetries: 10,
      reconnectBaseDelay: 1000,
      pingInterval: 25000,
      ...config,
    };
    this.currentToken = config.token;
    this.keepAliveInBackground = !!config.keepAliveInBackground;
  }

  getToken(): string { return this.currentToken; }

  setToken(token: string): void {
    this.currentToken = token;
  }

  setKeepAliveInBackground(keepAlive: boolean): void {
    this.keepAliveInBackground = keepAlive;
    if (keepAlive && this.paused) {
      this.paused = false;
      if (this.isConnected()) {
        this.startPing();
      }
    }
  }

  connect(): void {
    if (this.destroyed) return;
    if (this.isConnected() || this.ws?.readyState === WebSocket.CONNECTING) return;
    this.connectInternal();
    this.watchVisibility();
  }

  private watchVisibility(): void {
    if (this.visibilityHandler) return;
    const handler = () => {
      if (document.hidden) {
        if (this.config.keepAliveInBackground || this.keepAliveInBackground) {
          return;
        }
        this.paused = true;
        this.stopPing();
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
      } else {
        this.paused = false;
        this.lastActivity = Date.now();
        if (this.isConnected()) {
          this.startPing();
        } else if (!this.destroyed) {
          this.reconnectAttempts = 0;
          this.connectInternal();
        }
      }
    };
    document.addEventListener('visibilitychange', handler);
    this.visibilityHandler = () => document.removeEventListener('visibilitychange', handler);
  }

  private cleanupVisibility(): void {
    if (this.visibilityHandler) {
      this.visibilityHandler();
      this.visibilityHandler = null;
    }
  }

  private connectInternal(): void {
    if (this.destroyed || this.paused) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) this.close();
    // Phase-05 Hardening: Do not send token in URL query params to prevent credential leakage.
    // Auth token is transmitted over the wire as the first message frame on open (Path B).
    // Only reconnect_token is sent in query params for session restoration.
    const params = new URLSearchParams();
    const store = getStorage();
    const storedReconnectToken = store?.getItem(STORAGE_KEY);
    if (storedReconnectToken) params.set('reconnect_token', storedReconnectToken);

    let baseUrl = this.config.url.trim();
    if (baseUrl.startsWith('https://')) {
      baseUrl = 'wss://' + baseUrl.slice(8);
    } else if (baseUrl.startsWith('http://')) {
      baseUrl = 'ws://' + baseUrl.slice(7);
    }
    const queryIndex = baseUrl.indexOf('?');
    if (queryIndex !== -1) {
      baseUrl = baseUrl.substring(0, queryIndex);
    }
    baseUrl = baseUrl.replace(/\/+$/, '');
    if (!baseUrl.endsWith('/ws')) {
      baseUrl = `${baseUrl}/ws`;
    }
    const paramStr = params.toString();
    const url = paramStr ? `${baseUrl}?${paramStr}` : baseUrl;
    this.ws = new WebSocket(url);

    this.ws.onopen = async () => {
      if (this.destroyed) { this.close(); return; }
      this.reconnectAttempts = 0;
      this.confirmedSubscriptions.clear();
      this.startPing();

      // Fix 11: Refresh token before auth frame on connect/reconnect so 24h trips never send expired JWT
      try {
        if (this.config.getNewToken) {
          const fresh = await this.config.getNewToken();
          if (fresh) this.currentToken = fresh;
        } else if (typeof window !== 'undefined') {
          const { auth } = await import('@/lib/firebase');
          if (auth.currentUser) {
            const fresh = await auth.currentUser.getIdToken(false);
            if (fresh) this.currentToken = fresh;
          }
        }
      } catch (err) {
        console.warn('[WS Client] Token refresh on connect failed:', err);
      }

      // Phase-04: Send auth as first message (preferred path).
      this.send({ type: 'auth', token: this.currentToken });
      // Send presence BEFORE resubscribing — server requires busId set
      // before a student/driver can subscribe to bus channels.
      if (this.currentPresence) {
        this.send({ type: 'presence', ...this.currentPresence });
      }

      // Emit connected status after auth & presence frames are queued
      this.emitStatus('connected');

      // Resend ALL active channel subscriptions registered in handlers
      for (const ch of this.handlers.keys()) {
        this.send({ type: 'subscribe', channel: ch });
      }
    };

    this.ws.onmessage = (event) => {
      try {
        this.lastActivity = Date.now();
        const msg = JSON.parse(event.data);
        if (msg.type === 'message' && msg.channel) {
          const channelHandlers = this.handlers.get(msg.channel);
          if (channelHandlers && channelHandlers.size > 0) {
            const payloadWithEvent = (msg.payload && typeof msg.payload === 'object')
              ? { ...msg.payload, event: msg.event || (msg.payload as any).event }
              : (msg.payload || msg);
            // Decouple subscriber execution via macrotask so onmessage completes immediately (<0.05ms).
            // queueMicrotask runs synchronously in the current event loop turn's microtask checkpoint,
            // which Chrome measures as part of the 'message' event handler, causing "[Violation] 'message' handler took Xms".
            setTimeout(() => {
              for (const h of channelHandlers) {
                try {
                  h(payloadWithEvent);
                } catch (err) {
                  console.error('[WS Client] Channel handler error:', err);
                }
              }
            }, 0);
          }
        } else if (msg.type === 'subscribed') {
          this.pendingSubscriptions.delete(msg.channel);
          this.confirmedSubscriptions.add(msg.channel);
        } else if (msg.type === 'auth_ok') {
          const store = getStorage();
          if (msg.data?.reconnect_token && store) {
            store.setItem(STORAGE_KEY, msg.data.reconnect_token);
          }
          // Only re-subscribe channels that haven't been confirmed yet
          for (const ch of this.handlers.keys()) {
            if (!this.confirmedSubscriptions.has(ch)) {
              this.send({ type: 'subscribe', channel: ch });
            }
          }
        } else if (msg.type === 'auth_required') {
          this.handleAuthRequired();
        } else if (msg.type === 'error') {
          console.warn('[WS Client] Server error:', msg.message);
        } else if (msg.type === 'ping') {
          this.send({ type: 'pong' });
        }
      } catch { }
    };

    this.ws.onclose = (event: CloseEvent) => {
      this.stopPing();
      this.emitStatus('disconnected');
      if (
        event.code === 4001 ||
        event.reason === 'Authentication failed' ||
        event.reason === 'auth/id-token-expired' ||
        (event.reason && event.reason.includes('expired'))
      ) {
        this.handleAuthRequired();
      } else if (event.code === 4403 || event.reason === 'SHIFT_MISMATCH') {
        this.destroyed = true;
        this.emitStatus('error');
      } else {
        this.scheduleReconnect();
      }
    };

    this.ws.onerror = () => {
      this.emitStatus('error');
    };
  }

  private async handleAuthRequired(): Promise<void> {
    try {
      let newToken: string | null = null;
      if (this.config.getNewToken) {
        newToken = await this.config.getNewToken();
      } else {
        const { auth } = await import('@/lib/firebase');
        if (auth.currentUser) {
          newToken = await auth.currentUser.getIdToken(true);
        }
      }
      if (newToken) {
        this.currentToken = newToken;
        this.reconnectAttempts = 0;
        this.connectInternal();
      } else {
        this.emitStatus('error');
      }
    } catch {
      this.emitStatus('error');
    }
  }

  subscribe(channel: string, handler: EventHandler): () => void {
    if (!this.handlers.has(channel)) this.handlers.set(channel, new Set());
    this.handlers.get(channel)!.add(handler);
    if (!this.isConnected()) {
      this.pendingSubscriptions.add(channel);
    } else {
      // Ensure presence is sent before subscribing to bus-scoped channels if presence data is available
      if (this.currentPresence && /^(?:bus:|bus_location_|trip-status-|waiting_flags_|driver_wait_request_)/.test(channel)) {
        this.send({ type: 'presence', ...this.currentPresence });
      }
      this.send({ type: 'subscribe', channel });
    }
    return () => {
      this.handlers.get(channel)?.delete(handler);
      if (this.handlers.get(channel)?.size === 0) {
        this.handlers.delete(channel);
        if (this.isConnected()) this.send({ type: 'unsubscribe', channel });
      }
    };
  }

  /** Store presence payload to be sent on connection open (before subscriptions) and maintained across reconnects. */
  setPresence(data: Record<string, unknown>): void {
    this.currentPresence = data;
    if (this.isConnected()) {
      this.send({ type: 'presence', ...data });
    }
  }

  unsubscribe(channel: string): void {
    this.handlers.delete(channel);
    this.pendingSubscriptions.delete(channel);
    this.confirmedSubscriptions.delete(channel);
    if (this.isConnected()) this.send({ type: 'unsubscribe', channel });
  }

  onStatus(handler: StatusHandler): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  send(data: Record<string, unknown>): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
    }
  }

  isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  disconnect(): void {
    this.destroyed = true;
    this.cleanupVisibility();
    this.handlers.clear();
    this.statusHandlers.clear();
    this.pendingSubscriptions.clear();
    this.close();
  }

  private close(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopPing();
    this.ws?.close();
    this.ws = null;
  }

  private scheduleReconnect(): void {
    if (this.destroyed || this.paused) return;
    const maxRetries = this.config.reconnectMaxRetries || 10;
    if (this.reconnectAttempts >= maxRetries) {
      this.emitStatus('error');
      // W9: Deep-sleep recovery retry every 60s instead of permanent dead state
      this.reconnectTimer = setTimeout(() => {
        if (!this.destroyed && !this.paused) {
          this.reconnectAttempts = maxRetries;
          this.connectInternal();
        }
      }, 60000);
      return;
    }
    this.emitStatus('reconnecting');
    const baseDelay = this.config.reconnectBaseDelay || 1000;
    const jitter = Math.floor(Math.random() * MAX_RECONNECT_JITTER_MS);
    const delay = Math.min(baseDelay * Math.pow(2, this.reconnectAttempts) + jitter, 30000);
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => this.connectInternal(), delay);
  }

  private startPing(): void {
    this.stopPing();
    this.lastActivity = Date.now();
    // Watchdog: the server replies pong_ack to every app-level pong, so a
    // healthy connection sees a message at least once per ping cycle. If
    // nothing arrives for 3 cycles the server (or network path) is dead —
    // the browser would keep the socket OPEN forever without this. Force a
    // close; onclose triggers the normal reconnect path.
    const watchTimeout = Math.max(30000, (this.config.pingInterval || 25000) * 3);
    this.pingTimer = setInterval(() => {
      if (!this.isConnected()) return;
      if (Date.now() - this.lastActivity > watchTimeout) {
        console.warn('[WS Client] Server heartbeat timeout - reconnecting');
        this.ws?.close();
        return;
      }
      this.send({ type: 'pong' });
    }, this.config.pingInterval || 25000);
  }

  private stopPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private emitStatus(status: 'connected' | 'disconnected' | 'reconnecting' | 'error'): void {
    for (const h of this.statusHandlers) h(status);
  }
}
