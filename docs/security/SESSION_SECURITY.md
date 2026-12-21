# Session security implementation

**Slice:** 00-auth-session-hardening  
**ADR:** `docs/architecture/ADR-006-auth-session-model.md`  
**Threat cases:** `docs/security/THREAT_CASES.md`

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/token/` | Obtain pair; sets httpOnly `aid_refresh` when enabled |
| POST | `/api/token/refresh/` | Rotate refresh; body **or** cookie; CSRF if cookie-only |
| POST | `/api/token/verify/` | Verify access JWT |
| POST | `/api/token/logout/` | Blacklist refresh; clear cookies |
| GET | `/api/token/csrf/` | Bootstrap CSRF cookie + return `csrfToken` |
| POST | `/api/token/revoke-all/` | Authenticated: blacklist all outstanding refresh tokens for **self** |

## Cookie policy

| Attribute | Value |
| --- | --- |
| Name | `aid_refresh` (`AUTH_REFRESH_COOKIE_NAME`) |
| HttpOnly | Yes |
| Secure | Follows `SESSION_COOKIE_SECURE` / `FORCE_HTTPS` |
| SameSite | `Lax` (default) |
| Path | `/api/` |
| Feature flag | `AUTH_REFRESH_COOKIE_ENABLED` (default true) |

Access tokens stay in memory/`localStorage` for Bearer calls. Refresh may also remain in `localStorage` for backwards compatibility; cookie is the preferred browser store when credentials are included.

## Error affordances

All hardened session errors include:

- `error` — human message  
- `code` — machine code (`refresh_missing`, `refresh_invalid`, `csrf_failed`, `revoke_forbidden`, …)  
- `trace_id` — correlation id  
- `limits` — honest capability notes on logout/revoke where relevant  

## Frontend behavior

| Event | Behavior |
| --- | --- |
| Reload | Rehydrate from storage; verify access; else refresh; else clear |
| Tab logout | `BroadcastChannel` + `storage` → all tabs clear session |
| Refresh network/timeout | `isAuthenticated=false`, error message, tokens cleared — **no silent stay-logged-in** |
| Logout | `POST /api/token/logout/` then clear local; publish tab event |

## Editability note

Session hardening does **not** alter `design_data`. Canvas create→edit→save→reopen→export remains the editable SoT (ADR-001). Auth failures must surface errors; they must not replace designs with placeholders.

## Rollback

1. Set `AUTH_REFRESH_COOKIE_ENABLED=False`.  
2. Point `/api/token/` and `/api/token/refresh/` back to stock SimpleJWT views in `backend/urls.py`.  
3. Optionally leave `token_blacklist` installed (safe) or reverse migrations after draining outstanding tokens.
