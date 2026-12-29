import { beforeEach, describe, expect, it, vi } from 'vitest';
import { refreshAccessToken } from './auth-refresh';

describe('refreshAccessToken', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('refreshes using the canonical endpoint and stores rotated tokens', async () => {
    localStorage.setItem('refresh_token', 'old-refresh');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ access: 'new-access', refresh: 'new-refresh' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(refreshAccessToken('https://api.example/api')).resolves.toBe('new-access');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example/api/token/refresh/',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ refresh: 'old-refresh' }) }),
    );
    expect(localStorage.getItem('access_token')).toBe('new-access');
    expect(localStorage.getItem('auth_token')).toBe('new-access');
    expect(localStorage.getItem('refresh_token')).toBe('new-refresh');
  });

  it('shares one refresh request across concurrent unauthorized requests', async () => {
    localStorage.setItem('refresh_token', 'refresh');
    let resolveFetch: ((value: unknown) => void) | undefined;
    const fetchMock = vi.fn(() => new Promise((resolve) => { resolveFetch = resolve; }));
    vi.stubGlobal('fetch', fetchMock);

    const first = refreshAccessToken('https://api.example/api');
    const second = refreshAccessToken('https://api.example/api');
    resolveFetch?.({ ok: true, json: async () => ({ access: 'access' }) });

    await expect(Promise.all([first, second])).resolves.toEqual(['access', 'access']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps a newer session written by another tab when this refresh is rejected', async () => {
    localStorage.setItem('refresh_token', 'stale-refresh');
    const fetchMock = vi.fn(async () => {
      localStorage.setItem('access_token', 'other-tab-access');
      localStorage.setItem('auth_token', 'other-tab-access');
      localStorage.setItem('refresh_token', 'other-tab-refresh');
      return { ok: false, status: 401, json: async () => ({ detail: 'Token is blacklisted' }) };
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(refreshAccessToken('https://api.example/api')).resolves.toBe('other-tab-access');
    expect(localStorage.getItem('refresh_token')).toBe('other-tab-refresh');
  });
});
