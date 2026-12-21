"""
Session cookie helpers for JWT refresh hardening.

Primary auth remains Bearer JWT in Authorization (ADR-006).
Optional httpOnly refresh cookie enables browser session continuity
without exposing the refresh token to JavaScript when the client
opts into credentials: 'include'.
"""
from __future__ import annotations

from django.conf import settings


REFRESH_COOKIE_NAME = getattr(settings, "AUTH_REFRESH_COOKIE_NAME", "aid_refresh")
ACCESS_COOKIE_NAME = getattr(settings, "AUTH_ACCESS_COOKIE_NAME", "aid_access")


def refresh_cookie_enabled() -> bool:
    return bool(getattr(settings, "AUTH_REFRESH_COOKIE_ENABLED", True))


def cookie_common_kwargs() -> dict:
    """Shared Secure / HttpOnly / SameSite / Path for auth cookies."""
    return {
        "httponly": True,
        "secure": bool(getattr(settings, "SESSION_COOKIE_SECURE", False)),
        "samesite": getattr(settings, "AUTH_COOKIE_SAMESITE", "Lax"),
        "path": getattr(settings, "AUTH_COOKIE_PATH", "/api/"),
        "domain": getattr(settings, "AUTH_COOKIE_DOMAIN", None) or None,
    }


def set_refresh_cookie(response, refresh_token: str) -> None:
    if not refresh_cookie_enabled():
        return
    lifetime = getattr(settings, "SIMPLE_JWT", {}).get("REFRESH_TOKEN_LIFETIME")
    max_age = int(lifetime.total_seconds()) if lifetime is not None else 7 * 24 * 3600
    kwargs = cookie_common_kwargs()
    if kwargs.get("domain") is None:
        kwargs.pop("domain", None)
    response.set_cookie(
        REFRESH_COOKIE_NAME,
        refresh_token,
        max_age=max_age,
        **kwargs,
    )


def clear_auth_cookies(response) -> None:
    kwargs = cookie_common_kwargs()
    if kwargs.get("domain") is None:
        kwargs.pop("domain", None)
    response.delete_cookie(REFRESH_COOKIE_NAME, path=kwargs.get("path", "/api/"), samesite=kwargs.get("samesite"))
    response.delete_cookie(ACCESS_COOKIE_NAME, path=kwargs.get("path", "/api/"), samesite=kwargs.get("samesite"))


def get_refresh_from_request(request) -> str | None:
    """Prefer body/query refresh; fall back to httpOnly cookie."""
    data = getattr(request, "data", None) or {}
    if isinstance(data, dict):
        body_refresh = data.get("refresh")
        if body_refresh:
            return str(body_refresh)
    cookie_val = request.COOKIES.get(REFRESH_COOKIE_NAME)
    if cookie_val:
        return str(cookie_val)
    return None


def request_used_refresh_cookie(request) -> bool:
    """True when refresh came only from cookie (CSRF-sensitive path)."""
    data = getattr(request, "data", None) or {}
    if isinstance(data, dict) and data.get("refresh"):
        return False
    return bool(request.COOKIES.get(REFRESH_COOKIE_NAME))
