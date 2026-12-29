import { clearAuthTokens, getAccessToken, REFRESH_TOKEN_KEY, setAccessToken } from './auth-token';
import { publishSessionEvent, refreshSession } from './session-sync';

let refreshInFlight: Promise<string | null> | null = null;

/** Refresh once for concurrent 401s and keep rotated JWTs in canonical storage. */
export function refreshAccessToken(apiBase: string): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const refreshToken = localStorage.getItem(REFRESH_TOKEN_KEY);
    const result = await refreshSession({ apiBase, refreshToken });
    if (!result.ok) {
      const currentRefresh = localStorage.getItem(REFRESH_TOKEN_KEY);
      const currentAccess = getAccessToken();
      if (currentRefresh && currentRefresh !== refreshToken && currentAccess) return currentAccess;
      clearAuthTokens();
      publishSessionEvent({ type: 'refresh_failed', reason: result.reason, traceId: result.traceId });
      return null;
    }

    setAccessToken(result.access);
    if (result.refresh) localStorage.setItem(REFRESH_TOKEN_KEY, result.refresh);
    publishSessionEvent({ type: 'tokens_updated' });
    return result.access;
  })().finally(() => {
    refreshInFlight = null;
  });

  return refreshInFlight;
}
