# ADR-006: Auth session model (Bearer + optional httpOnly refresh cookie)

**Status:** Accepted  
**Date:** 2026-11-24  
**Slice:** 00-auth-session-hardening

## Context

The app already issues JWTs via SimpleJWT (`/api/token/`, `/api/token/refresh/`) and stores access/refresh in `localStorage`. Settings claimed `ROTATE_REFRESH_TOKENS` + `BLACKLIST_AFTER_ROTATION`, but `rest_framework_simplejwt.token_blacklist` was **not** installed — rotation/replay protection was ineffective. Logout only cleared the browser; refresh tokens remained usable. There was no tab sync and refresh network failures could leave ambiguous auth state.

## Decision

1. **Keep Bearer access tokens** in `Authorization: Bearer` as the primary API credential (backwards compatible with existing clients and tests).
2. **Enable SimpleJWT token blacklist** and keep refresh **rotation + blacklist-after-rotation**.
3. **Server logout** at `POST /api/token/logout/` blacklists the presented refresh (body or cookie).
4. **Optional httpOnly refresh cookie** (`aid_refresh`, path `/api/`, SameSite=Lax, Secure when HTTPS) set on obtain/refresh when `AUTH_REFRESH_COOKIE_ENABLED=True` (default). Body refresh remains supported.
5. **CSRF required** only for cookie-only refresh/logout (no refresh in JSON body). Bearer/body refresh does not require CSRF.
6. **Access JWT is not server-revoked** on logout (stateless). Clients must discard access tokens; documents this honest limit.
7. **Frontend** uses `session-sync` (BroadcastChannel + storage) for tab logout, and treats refresh network/timeout as **not authenticated** (no silent fallback).

## Consequences

- Migrations for `token_blacklist` required on all environments.
- Replay of a rotated refresh returns `401` with `code=refresh_invalid` + `trace_id`.
- Cross-origin SPA must send `credentials: 'include'` to use cookies; CORS already allows credentials for trusted origins.
- Full httpOnly-only (no localStorage refresh) is a future hardening step, not this slice.

## Alternatives considered

- **Pure Django session cookies** — rejected for API/mobile clients already on JWT.
- **Immediate access-token denylist** — deferred (needs shared cache; higher ops cost).
- **Remove localStorage entirely in this slice** — rejected (breaks many call sites); dual-write cookie + body instead.
