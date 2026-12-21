import { setAccessToken } from '@/lib/auth-token';

type RegistrationResponse = {
  tokens?: { access?: string; refresh?: string };
  access?: string;
  refresh?: string;
  token?: string;
  user?: unknown;
};

/** Persist the registration API's nested JWT contract (and legacy flat tokens). */
export function storeRegistrationSession(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const response = payload as RegistrationResponse;
  const access = response.tokens?.access || response.access || response.token;
  const refresh = response.tokens?.refresh || response.refresh;
  if (typeof access !== 'string' || !access || typeof refresh !== 'string' || !refresh) return false;

  setAccessToken(access);
  localStorage.setItem('refresh_token', refresh);
  if (response.user && typeof response.user === 'object') {
    localStorage.setItem('user', JSON.stringify(response.user));
  }
  return true;
}
