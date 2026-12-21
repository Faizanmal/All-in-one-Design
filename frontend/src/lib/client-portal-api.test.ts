import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClientPortalRequestError, getClientPortal } from './client-portal-api';

describe('client portal API recovery', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('turns an API timeout into an actionable retry error', async () => {
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(new AbortController().signal);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('deadline elapsed', 'TimeoutError')));
    await expect(getClientPortal('expired-or-slow')).rejects.toMatchObject({
      name: 'ClientPortalRequestError',
      message: 'The request timed out. Retry to check the current portal state.',
    } satisfies Partial<ClientPortalRequestError>);
  });

  it('reports unavailable responses without trying to parse corrupted JSON', async () => {
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(new AbortController().signal);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false, status: 410, json: vi.fn().mockRejectedValue(new SyntaxError('invalid JSON')),
    }));
    await expect(getClientPortal('bad-token')).rejects.toMatchObject({
      name: 'ClientPortalRequestError', status: 410, message: 'The client review link is unavailable.',
    });
  });
});
