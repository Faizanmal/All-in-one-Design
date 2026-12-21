/**
 * Cross-tab session sync + honest refresh failure signaling.
 * Does not silently keep a stale authenticated UI after revoke/network failure.
 */

export const SESSION_CHANNEL = 'aid_session_v1';
export const SESSION_STORAGE_EVENT = 'aid_session_event';

export type SessionSyncEvent =
  | { type: 'logout'; reason?: string; traceId?: string }
  | { type: 'login' }
  | { type: 'refresh_failed'; reason: string; traceId?: string }
  | { type: 'tokens_updated' };

type Listener = (event: SessionSyncEvent) => void;

let channel: BroadcastChannel | null = null;
const listeners = new Set<Listener>();

function getChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
    return null;
  }
  if (!channel) {
    channel = new BroadcastChannel(SESSION_CHANNEL);
    channel.onmessage = (msg) => {
      const data = msg.data as SessionSyncEvent;
      listeners.forEach((l) => l(data));
    };
  }
  return channel;
}

export function publishSessionEvent(event: SessionSyncEvent): void {
  try {
    getChannel()?.postMessage(event);
  } catch {
    // BroadcastChannel unavailable — fall through to storage
  }
  try {
    if (typeof window !== 'undefined') {
      localStorage.setItem(
        SESSION_STORAGE_EVENT,
        JSON.stringify({ ...event, ts: Date.now() }),
      );
      // Same-tab storage listeners do not fire; dispatch manually for tests
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: SESSION_STORAGE_EVENT,
          newValue: JSON.stringify({ ...event, ts: Date.now() }),
        }),
      );
    }
  } catch {
    /* ignore quota / private mode */
  }
}

export function subscribeSessionEvents(listener: Listener): () => void {
  listeners.add(listener);
  getChannel();

  const onStorage = (e: StorageEvent) => {
    if (e.key !== SESSION_STORAGE_EVENT || !e.newValue) return;
    try {
      const parsed = JSON.parse(e.newValue) as SessionSyncEvent & { ts?: number };
      listener(parsed);
    } catch {
      /* corrupt payload — ignore */
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
  }

  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
    }
  };
}

export function readCsrfTokenFromCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(/(?:^|; )csrftoken=([^;]*)/);
  return match ? decodeURIComponent(match[1]) : null;
}

export type RefreshResult =
  | { ok: true; access: string; refresh?: string }
  | {
      ok: false;
      reason: 'network' | 'unauthorized' | 'csrf' | 'invalid' | 'timeout' | 'unknown';
      status?: number;
      traceId?: string;
      message: string;
    };

/**
 * Perform token refresh with credentials + optional CSRF for cookie path.
 * Never returns ok:true on network failure (no silent fallback).
 */
export async function refreshSession(options: {
  apiBase: string;
  refreshToken?: string | null;
  timeoutMs?: number;
}): Promise<RefreshResult> {
  const { apiBase, refreshToken, timeoutMs = 15000 } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const csrf = readCsrfTokenFromCookie();
    if (csrf) headers['X-CSRFToken'] = csrf;

    const body = refreshToken ? JSON.stringify({ refresh: refreshToken }) : '{}';

    const response = await fetch(`${apiBase}/token/refresh/`, {
      method: 'POST',
      headers,
      body,
      credentials: 'include',
      signal: controller.signal,
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      const code = data?.code as string | undefined;
      const reason =
        response.status === 403 || code === 'csrf_failed'
          ? 'csrf'
          : response.status === 401
            ? 'unauthorized'
            : 'invalid';
      return {
        ok: false,
        reason,
        status: response.status,
        traceId: data?.trace_id,
        message: data?.error || data?.detail || 'Session refresh failed',
      };
    }

    if (!data?.access) {
      return {
        ok: false,
        reason: 'invalid',
        message: 'Refresh response missing access token',
        traceId: data?.trace_id,
      };
    }

    return { ok: true, access: data.access, refresh: data.refresh };
  } catch (err) {
    const isAbort = err instanceof DOMException && err.name === 'AbortError';
    return {
      ok: false,
      reason: isAbort ? 'timeout' : 'network',
      message: isAbort
        ? 'Session refresh timed out'
        : 'Network error during session refresh — not authenticated',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function revokeSession(options: {
  apiBase: string;
  refreshToken?: string | null;
}): Promise<{ ok: boolean; traceId?: string; message: string }> {
  const { apiBase, refreshToken } = options;
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const csrf = readCsrfTokenFromCookie();
    if (csrf) headers['X-CSRFToken'] = csrf;

    const response = await fetch(`${apiBase}/token/logout/`, {
      method: 'POST',
      headers,
      body: JSON.stringify(refreshToken ? { refresh: refreshToken } : {}),
      credentials: 'include',
    });
    const data = await response.json().catch(() => ({}));
    return {
      ok: response.ok,
      traceId: data?.trace_id,
      message: data?.message || data?.error || (response.ok ? 'Logged out' : 'Logout failed'),
    };
  } catch {
    return {
      ok: false,
      message: 'Network error during logout — local session cleared anyway',
    };
  }
}
