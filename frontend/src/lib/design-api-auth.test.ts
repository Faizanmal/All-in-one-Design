import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const client = Object.assign(vi.fn(), {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
    interceptors: {
      request: { use: vi.fn() },
      response: { use: vi.fn() },
    },
    defaults: { headers: { common: {} } },
  });
  return { client, refreshAccessToken: vi.fn() };
});

vi.mock('axios', () => ({
  default: { create: vi.fn(() => mocks.client) },
}));
vi.mock('@/lib/auth-refresh', () => ({ refreshAccessToken: mocks.refreshAccessToken }));

import apiClient from './design-api';

describe('design API authentication interceptor', () => {
  beforeEach(() => {
    mocks.client.mockClear();
    mocks.client.get.mockClear();
    mocks.client.post.mockClear();
    mocks.client.put.mockClear();
    mocks.client.patch.mockClear();
    mocks.client.delete.mockClear();
    mocks.refreshAccessToken.mockReset();
    localStorage.clear();
  });

  it('refreshes and retries a stale request instead of clearing the session', async () => {
    localStorage.setItem('access_token', 'expired-access');
    mocks.refreshAccessToken.mockResolvedValue('new-access');
    mocks.client.mockResolvedValue({ data: { ok: true } });

    const [, onRejected] = mocks.client.interceptors.response.use.mock.calls[0];
    const originalRequest = { headers: {} };
    const response = await onRejected({
      response: { status: 401 },
      config: originalRequest,
    });

    expect(mocks.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(mocks.client).toHaveBeenCalledWith(originalRequest);
    expect(originalRequest.headers).toEqual({ Authorization: 'Bearer new-access' });
    expect(localStorage.getItem('access_token')).toBe('expired-access');
    expect(response).toEqual({ data: { ok: true } });
    expect(apiClient).toBe(mocks.client);
  });
});
