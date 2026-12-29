import { ExpiryPolicy } from './protocol';
import { createBgInterval } from './bgTimer';

export interface IceServerConfig {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface ClientConfigResponse {
  ice_servers: IceServerConfig[];
  default_ttl_seconds: number;
  max_ttl_seconds: number;
  has_turn_relay: boolean;
}

export interface CreateSessionResponse {
  session_id: string;
  sender_token: string;
  recipient_token: string;
  pairing_code: string;
  expiry_policy: ExpiryPolicy;
  expires_at_ms: number | null;
}

export interface ResolveCodeResponse {
  session_id: string;
  recipient_token: string;
  label: string | null;
  expiry_policy: ExpiryPolicy;
  expires_at_ms: number | null;
}

export interface PublicSessionInfo {
  session_id: string;
  label: string | null;
  expiry_policy: ExpiryPolicy;
  state: string;
  expires_at_ms: number | null;
  sender_online: boolean;
  recipient_count: number;
}

export type ServerSignal =
  | {
      type: 'joined';
      role: 'sender' | 'recipient';
      session_id: string;
      recipient_id: string | null;
      sender_online: boolean;
    }
  | {
      type: 'peer_joined';
      role: 'recipient';
      recipient_id: string;
    }
  | {
      type: 'peer_left';
      role: 'recipient';
      recipient_id: string | null;
    }
  | {
      type: 'offer';
      sdp: string;
      recipient_id: string;
    }
  | {
      type: 'answer';
      sdp: string;
      recipient_id: string;
    }
  | {
      type: 'ice_candidate';
      candidate: RTCIceCandidateInit;
      recipient_id: string;
    }
  | {
      type: 'session_ended';
      reason: string;
    }
  | {
      type: 'error';
      code: string;
      message: string;
    }
  | {
      type: 'pong';
    };

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, '') || '';
const PING_INTERVAL_MS = 12_000;
const PONG_SILENCE_TIMEOUT_MS = 32_000;
const MAX_PENDING_MESSAGES = 64;
const PENDING_MESSAGE_TTL_MS = 30_000;
const MAX_RECONNECT_ATTEMPTS = 25;

export interface HealthzResponse {
  status: string;
}

/**
 * Lightweight signalling availability probe (GET /healthz).
 * Never cached and bounded by an explicit AbortController timeout.
 */
export async function checkBackendHealth(
  timeoutMs = 5000,
  externalSignal?: AbortSignal
): Promise<boolean> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      window.clearTimeout(timer);
      return false;
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(`${API_BASE}/healthz`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) return false;
    const data = (await res.json().catch(() => null)) as HealthzResponse | null;
    return data?.status === 'ok';
  } catch {
    if (timedOut || externalSignal?.aborted) return false;
    return false;
  } finally {
    window.clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export async function fetchClientConfig(): Promise<ClientConfigResponse> {
  const res = await fetch(`${API_BASE}/api/config`);
  if (!res.ok) {
    throw new Error('Failed to load Ferry configuration');
  }
  return res.json();
}

export async function createTransferSession(params: {
  expiryPolicy: ExpiryPolicy;
  ttlSeconds?: number;
  label?: string;
}): Promise<CreateSessionResponse> {
  const res = await fetch(`${API_BASE}/api/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      expiry_policy: params.expiryPolicy,
      ttl_seconds: params.ttlSeconds,
      label: params.label,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: 'Could not create transfer session' }));
    throw new Error(err.message || 'Could not create transfer session');
  }
  return res.json();
}

export async function resolvePairingCode(code: string): Promise<ResolveCodeResponse> {
  const res = await fetch(`${API_BASE}/api/sessions/resolve-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: code.replace(/\D/g, '').slice(0, 6) }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: 'Invalid or expired pairing code.' }));
    throw new Error(err.message || 'Invalid or expired pairing code.');
  }
  return res.json();
}

export async function fetchPublicSession(sessionId: string): Promise<PublicSessionInfo> {
  const res = await fetch(`${API_BASE}/api/sessions/${encodeURIComponent(sessionId)}`);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: 'Session not found or expired' }));
    throw new Error(err.message || 'Session not found or expired');
  }
  return res.json();
}

export async function revokeTransferSession(
  sessionId: string,
  senderToken: string
): Promise<void> {
  await fetch(`${API_BASE}/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    headers: {
      'x-sender-token': senderToken,
    },
  });
}

export function getWebSocketUrl(): string {
  const envWs = import.meta.env.VITE_WS_BASE as string | undefined;
  if (envWs && envWs.trim().length > 0) {
    return `${envWs.replace(/\/$/, '')}/ws`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

interface PendingOutbound {
  payload: Record<string, unknown>;
  queuedAt: number;
}

export class SignallingClient {
  private ws: WebSocket | null = null;
  private stopPingTimer: (() => void) | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;
  private hasOpenedOnce = false;
  private connecting = false;
  private closedByUser = false;
  private lastInboundTs = 0;
  private joinPayload: Record<string, unknown> | null = null;
  private pendingQueue: PendingOutbound[] = [];
  private onSignal: (signal: ServerSignal) => void;
  private onClose: () => void;
  private onReconnect?: () => void;
  private onlineHandler: () => void;
  private visibilityHandler: () => void;

  constructor(
    onSignal: (signal: ServerSignal) => void,
    onClose: () => void,
    onReconnect?: () => void
  ) {
    this.onSignal = onSignal;
    this.onClose = onClose;
    this.onReconnect = onReconnect;

    this.onlineHandler = () => {
      if (this.closedByUser) return;
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        this.forceReconnectNow();
      } else {
        // Confirm the existing TCP socket survived the network transition
        this.lastInboundTs = Math.min(this.lastInboundTs, Date.now() - (PONG_SILENCE_TIMEOUT_MS - 6_000));
        this.sendRaw({ type: 'ping' });
      }
    };

    this.visibilityHandler = () => {
      if (document.hidden || this.closedByUser) return;
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        this.forceReconnectNow();
      } else if (Date.now() - this.lastInboundTs > PING_INTERVAL_MS) {
        this.sendRaw({ type: 'ping' });
      }
    };

    window.addEventListener('online', this.onlineHandler);
    document.addEventListener('visibilitychange', this.visibilityHandler);
  }

  connect(): Promise<void> {
    this.closedByUser = false;
    this.reconnectAttempts = 0;
    return this.openSocket();
  }

  /** Stores the last recipient_id so reconnects reclaim the same slot after network switches. */
  setResumeRecipientId(recipientId: string): void {
    if (this.joinPayload && this.joinPayload.type === 'join_recipient') {
      this.joinPayload = { ...this.joinPayload, recipient_id: recipientId };
    }
  }

  private forceReconnectNow(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempts = 0;
    if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
      return;
    }
    if (this.ws) {
      const stale = this.ws;
      stale.onclose = null;
      stale.onerror = null;
      stale.onmessage = null;
      try {
        stale.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }
    this.connecting = false;
    this.openSocket().catch(() => {});
  }

  private openSocket(): Promise<void> {
    if (this.connecting || this.closedByUser) {
      return Promise.resolve();
    }
    this.connecting = true;

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(getWebSocketUrl());
      this.ws = ws;
      let opened = false;

      ws.onopen = () => {
        opened = true;
        this.connecting = false;
        const isReconnect = this.hasOpenedOnce;
        this.hasOpenedOnce = true;
        this.reconnectAttempts = 0;
        this.lastInboundTs = Date.now();
        this.cleanupTimers();

        this.stopPingTimer = createBgInterval(() => {
          if (!this.ws || this.ws !== ws || ws.readyState !== WebSocket.OPEN) {
            return;
          }
          // Zombie TCP detection: actively drop socket if no pong/message arrived
          if (Date.now() - this.lastInboundTs > PONG_SILENCE_TIMEOUT_MS) {
            try {
              ws.close();
            } catch {
              // Ignore
            }
            return;
          }
          this.sendRaw({ type: 'ping' });
        }, PING_INTERVAL_MS);

        if (this.joinPayload) {
          this.sendRaw(this.joinPayload);
        }

        // Flush signalling messages buffered while offline / switching networks
        const cutoff = Date.now() - PENDING_MESSAGE_TTL_MS;
        const queued = this.pendingQueue.filter((item) => item.queuedAt >= cutoff);
        this.pendingQueue = [];
        for (const item of queued) {
          this.sendRaw(item.payload);
        }

        if (isReconnect) {
          this.onReconnect?.();
        }
        resolve();
      };

      ws.onerror = () => {
        if (!opened) {
          this.connecting = false;
          reject(new Error('Could not connect to Ferry signalling service'));
        }
      };

      ws.onmessage = (event) => {
        this.lastInboundTs = Date.now();
        try {
          const parsed = JSON.parse(event.data) as ServerSignal;
          if (parsed.type === 'joined' && parsed.role === 'recipient' && parsed.recipient_id) {
            this.setResumeRecipientId(parsed.recipient_id);
          }
          this.onSignal(parsed);
        } catch {
          // Ignore malformed messages
        }
      };

      ws.onclose = () => {
        this.connecting = false;
        this.cleanupTimers();
        if (this.ws === ws) {
          this.ws = null;
        }
        if (this.closedByUser) {
          this.onClose();
          return;
        }
        if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
          this.onClose();
          return;
        }
        this.reconnectAttempts += 1;
        const base = Math.min(10_000, 750 * Math.pow(1.45, this.reconnectAttempts - 1));
        const jitter = base * 0.2 * (Math.random() * 2 - 1);
        const delay = Math.max(400, Math.round(base + jitter));
        this.reconnectTimer = window.setTimeout(() => {
          this.reconnectTimer = null;
          if (!this.closedByUser) {
            this.openSocket().catch(() => {});
          }
        }, delay);
      };
    });
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(payload));
      } catch {
        // Queue handled by caller when needed
      }
    }
  }

  send(payload: Record<string, unknown>): void {
    if (payload.type === 'join_sender' || payload.type === 'join_recipient') {
      this.joinPayload = payload;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(payload));
        return;
      } catch {
        // Fall through to queue
      }
    }
    if (payload.type === 'ping' || payload.type === 'join_sender' || payload.type === 'join_recipient') {
      return;
    }
    // Preserve critical handshake/ICE messages across transient WS drops
    const now = Date.now();
    this.pendingQueue = this.pendingQueue.filter((item) => now - item.queuedAt < PENDING_MESSAGE_TTL_MS);
    if (payload.type === 'offer' || payload.type === 'answer' || payload.type === 'status_update') {
      // Only keep the latest offer/answer/status so stale SDP doesn't replay
      this.pendingQueue = this.pendingQueue.filter((item) => item.payload.type !== payload.type);
    }
    if (this.pendingQueue.length >= MAX_PENDING_MESSAGES) {
      this.pendingQueue.shift();
    }
    this.pendingQueue.push({ payload, queuedAt: now });
  }

  close(): void {
    this.closedByUser = true;
    this.connecting = false;
    this.pendingQueue = [];
    window.removeEventListener('online', this.onlineHandler);
    document.removeEventListener('visibilitychange', this.visibilityHandler);
    this.cleanupTimers();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      const ws = this.ws;
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      this.ws = null;
      try {
        ws.close();
      } catch {
        // Ignore
      }
    }
  }

  private cleanupTimers(): void {
    if (this.stopPingTimer !== null) {
      this.stopPingTimer();
      this.stopPingTimer = null;
    }
  }
}
