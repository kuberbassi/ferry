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

export class SignallingClient {
  private ws: WebSocket | null = null;
  private stopPingTimer: (() => void) | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;
  private closedByUser = false;
  private joinPayload: Record<string, unknown> | null = null;
  private onSignal: (signal: ServerSignal) => void;
  private onClose: () => void;
  private onlineHandler: () => void;

  constructor(onSignal: (signal: ServerSignal) => void, onClose: () => void) {
    this.onSignal = onSignal;
    this.onClose = onClose;
    this.onlineHandler = () => {
      if (!this.closedByUser && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
        if (this.reconnectTimer !== null) {
          window.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.reconnectAttempts = 0;
        this.openSocket().catch(() => {});
      }
    };
    window.addEventListener('online', this.onlineHandler);
  }

  connect(): Promise<void> {
    this.closedByUser = false;
    this.reconnectAttempts = 0;
    return this.openSocket();
  }

  private openSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(getWebSocketUrl());
      this.ws = ws;
      let opened = false;

      ws.onopen = () => {
        opened = true;
        this.reconnectAttempts = 0;
        this.cleanupTimers();
        this.stopPingTimer = createBgInterval(() => {
          this.send({ type: 'ping' });
        }, 15_000);
        if (this.joinPayload) {
          ws.send(JSON.stringify(this.joinPayload));
        }
        resolve();
      };

      ws.onerror = () => {
        if (!opened) {
          reject(new Error('Could not connect to Ferry signalling service'));
        }
      };

      ws.onmessage = (event) => {
        try {
          const parsed = JSON.parse(event.data) as ServerSignal;
          this.onSignal(parsed);
        } catch {
          // Ignore malformed messages
        }
      };

      ws.onclose = () => {
        this.cleanupTimers();
        if (this.closedByUser) {
          this.onClose();
          return;
        }
        if (this.reconnectAttempts >= 10) {
          this.onClose();
          return;
        }
        this.reconnectAttempts += 1;
        const delay = Math.min(8000, 1200 * this.reconnectAttempts);
        this.reconnectTimer = window.setTimeout(() => {
          if (!this.closedByUser) {
            this.openSocket().catch(() => {});
          }
        }, delay);
      };
    });
  }

  send(payload: Record<string, unknown>): void {
    if (payload.type === 'join_sender' || payload.type === 'join_recipient') {
      this.joinPayload = payload;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  close(): void {
    this.closedByUser = true;
    window.removeEventListener('online', this.onlineHandler);
    this.cleanupTimers();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
  }

  private cleanupTimers(): void {
    if (this.stopPingTimer !== null) {
      this.stopPingTimer();
      this.stopPingTimer = null;
    }
  }
}
