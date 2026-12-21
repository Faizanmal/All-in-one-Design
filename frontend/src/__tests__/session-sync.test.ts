/**
 * Browser-oriented session behavior: reload helpers, tab sync, logout, network failure.
 * Uses real BroadcastChannel / fetch stubs — asserts outcomes, not mock call counts alone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  publishSessionEvent,
  refreshSession,
  revokeSession,
  subscribeSessionEvents,
  SESSION_STORAGE_EVENT,
  type SessionSyncEvent,
} from '@/lib/session-sync';

describe('session-sync', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('tab sync: logout event reaches subscriber', async () => {
    const seen: SessionSyncEvent[] = [];
    const unsub = subscribeSessionEvents((e) => seen.push(e));
    publishSessionEvent({ type: 'logout', reason: 'user', traceId: 't-1' });
    await vi.waitFor(() => {
      expect(seen.some((e) => e.type === 'logout' && e.traceId === 't-1')).toBe(true);
    });
    unsub();
  });

  it('tab sync: storage event from other tab clears via subscribe', async () => {
    const seen: SessionSyncEvent[] = [];
    const unsub = subscribeSessionEvents((e) => seen.push(e));
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: SESSION_STORAGE_EVENT,
        newValue: JSON.stringify({ type: 'logout', reason: 'other_tab' }),
      }),
    );
    await vi.waitFor(() => {
      expect(seen.some((e) => e.type === 'logout')).toBe(true);
    });
    unsub();
  });

  it('reload path: corrupt storage event payload ignored', () => {
    const seen: unknown[] = [];
    const unsub = subscribeSessionEvents((e) => seen.push(e));
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: SESSION_STORAGE_EVENT,
        newValue: '{not-json',
      }),
    );
    expect(seen).toHaveLength(0);
    unsub();
  });

  it('network failure on refresh does not return ok', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    );
    const result = await refreshSession({
      apiBase: 'http://localhost:8000/api',
      refreshToken: 'r1',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('network');
      expect(result.message.toLowerCase()).toMatch(/network/);
    }
  });

  it('timeout on refresh is honest (not authenticated)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          }),
      ),
    );
    const result = await refreshSession({
      apiBase: 'http://localhost:8000/api',
      refreshToken: 'r1',
      timeoutMs: 20,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('timeout');
    }
  });

  it('401 refresh returns unauthorized with trace id', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({
          error: 'Invalid or expired refresh token',
          code: 'refresh_invalid',
          trace_id: 'trace-abc',
        }),
      }),
    );
    const result = await refreshSession({
      apiBase: 'http://localhost:8000/api',
      refreshToken: 'dead',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('unauthorized');
      expect(result.traceId).toBe('trace-abc');
    }
  });

  it('successful refresh returns access token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ access: 'a2', refresh: 'r2' }),
      }),
    );
    const result = await refreshSession({
      apiBase: 'http://localhost:8000/api',
      refreshToken: 'r1',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.access).toBe('a2');
      expect(result.refresh).toBe('r2');
    }
  });

  it('logout revoke posts and surfaces network failure message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('offline')),
    );
    const result = await revokeSession({
      apiBase: 'http://localhost:8000/api',
      refreshToken: 'r1',
    });
    expect(result.ok).toBe(false);
    expect(result.message.toLowerCase()).toMatch(/network/);
  });

  it('logout revoke success includes trace id', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ message: 'Logged out', code: 'logout_ok', trace_id: 'out-1' }),
      }),
    );
    const result = await revokeSession({
      apiBase: 'http://localhost:8000/api',
      refreshToken: 'r1',
    });
    expect(result.ok).toBe(true);
    expect(result.traceId).toBe('out-1');
  });

  it('CSRF failure mapped from 403', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        json: async () => ({ error: 'CSRF verification failed', code: 'csrf_failed', trace_id: 'c1' }),
      }),
    );
    const result = await refreshSession({
      apiBase: 'http://localhost:8000/api',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('csrf');
    }
  });
});
