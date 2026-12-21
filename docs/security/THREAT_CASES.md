# Auth / session threat cases

**Slice:** 00-auth-session-hardening  
Evidence: `authentication/test_session_hardening.py`, `frontend/src/__tests__/session-sync.test.ts`

| ID | Threat | Expected control | Test |
| --- | --- | --- | --- |
| T-01 | Stolen refresh reused after rotation | Old refresh → 401 `refresh_invalid` | `test_replay_of_rotated_refresh_rejected` |
| T-02 | Concurrent double-refresh race | First 200; second 401 | `test_concurrent_second_refresh_fails_after_first_rotation` |
| T-03 | Logout without server revoke | Refresh blacklisted | `test_logout_blacklists_refresh` |
| T-04 | CSRF on cookie-only refresh | Missing CSRF → 403 `csrf_failed` | `test_cookie_refresh_without_csrf_rejected` |
| T-05 | Valid CSRF + cookie refresh | 200 + new access | `test_cookie_refresh_with_csrf_succeeds` |
| T-06 | Garbage / expired cookie | 401 `refresh_invalid` | `test_invalid_refresh_cookie_401` |
| T-07 | Missing refresh body+cookie | 400 `refresh_missing` | `test_missing_refresh_400` |
| T-08 | Other account revoke-all | 403 `revoke_forbidden` | `test_negative_other_account_cannot_revoke` |
| T-09 | Unauthenticated revoke-all | 401/403 | `test_unauthenticated_revoke_all_401` |
| T-10 | Tab A logout while Tab B open | Tab B clears via sync | `session-sync` tab sync tests |
| T-11 | Refresh network failure | Not authenticated; error shown | `network failure on refresh does not return ok` |
| T-12 | Refresh timeout | `reason=timeout`; no silent fallback | `timeout on refresh is honest` |
| T-13 | XSS reading localStorage refresh | Residual risk — mitigate with httpOnly cookie + future removal of LS refresh | Documented residual (not claimed fixed) |

## Residual risks (honest)

- Access JWTs remain valid until expiry after logout (no access denylist yet).  
- Refresh still may exist in `localStorage` for legacy clients — XSS can steal it until call sites migrate to cookie-only.  
- OAuth provider token exchange depends on external networks (not covered here).
