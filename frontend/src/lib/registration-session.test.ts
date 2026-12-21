import { beforeEach, describe, expect, it } from 'vitest';
import { getAccessToken } from '@/lib/auth-token';
import { storeRegistrationSession } from './registration-session';

describe('registration session contract', () => {
  beforeEach(() => localStorage.clear());

  it('stores the nested tokens and account returned by the registration endpoint', () => {
    const stored = storeRegistrationSession({
      tokens: { access: 'fresh-access-token', refresh: 'fresh-refresh-token' },
      user: { id: 301, username: 'fresh-user', email: 'fresh@example.invalid' },
    });

    expect(stored).toBe(true);
    expect(getAccessToken()).toBe('fresh-access-token');
    expect(localStorage.getItem('refresh_token')).toBe('fresh-refresh-token');
    expect(JSON.parse(localStorage.getItem('user') || '{}')).toMatchObject({ id: 301, username: 'fresh-user' });
  });

  it('continues accepting legacy flat token responses', () => {
    expect(storeRegistrationSession({ access: 'legacy-access', refresh: 'legacy-refresh' })).toBe(true);
    expect(getAccessToken()).toBe('legacy-access');
  });

  it('does not create a partial session from missing or corrupted tokens', () => {
    expect(storeRegistrationSession({ tokens: { access: 'access-only' } })).toBe(false);
    expect(storeRegistrationSession('{broken-json')).toBe(false);
    expect(getAccessToken()).toBeNull();
    expect(localStorage.getItem('refresh_token')).toBeNull();
  });
});
