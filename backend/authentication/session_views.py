"""
Hardened JWT session endpoints: rotate refresh, revoke, CSRF for cookie path.
"""
from __future__ import annotations

import logging
import uuid

from django.middleware.csrf import CsrfViewMiddleware, get_token
from django.views.decorators.csrf import ensure_csrf_cookie
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework_simplejwt.exceptions import InvalidToken, TokenError
from rest_framework_simplejwt.serializers import TokenRefreshSerializer
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.views import TokenObtainPairView, TokenRefreshView

from authentication.models import SecurityAuditLog
from authentication.session import (
    clear_auth_cookies,
    get_refresh_from_request,
    request_used_refresh_cookie,
    set_refresh_cookie,
)

logger = logging.getLogger("security")


def _trace_id() -> str:
    return str(uuid.uuid4())


def _error(message: str, code: str, http_status: int, extra: dict | None = None) -> Response:
    body = {
        "error": message,
        "code": code,
        "trace_id": _trace_id(),
    }
    if extra:
        body.update(extra)
    return Response(body, status=http_status)


def _csrf_failure_reason(request) -> str | None:
    """
    Return CSRF failure reason string, or None if OK.

    Always enforces checks — including under Django/DRF test clients that set
    ``_dont_enforce_csrf_checks`` (cookie session path must stay CSRF-safe).
    """

    class _Probe(CsrfViewMiddleware):
        def _reject(self, request, reason):  # noqa: N802
            return reason

    previous = getattr(request, "_dont_enforce_csrf_checks", False)
    request._dont_enforce_csrf_checks = False
    try:
        return _Probe(get_response=lambda r: None).process_view(request, None, (), {})
    finally:
        request._dont_enforce_csrf_checks = previous


class HardenedTokenObtainPairView(TokenObtainPairView):
    """Issue access+refresh and optionally set httpOnly refresh cookie."""

    def post(self, request, *args, **kwargs):
        response = super().post(request, *args, **kwargs)
        if response.status_code == 200 and isinstance(response.data, dict):
            refresh = response.data.get("refresh")
            if refresh:
                set_refresh_cookie(response, refresh)
            get_token(request)
        return response


class HardenedTokenRefreshView(TokenRefreshView):
    """
    Refresh with rotation + blacklist (SIMPLE_JWT settings).

    Accepts refresh from JSON body OR httpOnly cookie.
    Cookie-only refresh requires a valid CSRF token.
    Replay of a rotated refresh returns 401.
    """

    def post(self, request, *args, **kwargs):
        refresh_value = get_refresh_from_request(request)
        if not refresh_value:
            return _error(
                "Refresh token missing",
                "refresh_missing",
                status.HTTP_400_BAD_REQUEST,
            )

        if request_used_refresh_cookie(request):
            reason = _csrf_failure_reason(request)
            if reason:
                return _error(
                    "CSRF verification failed",
                    "csrf_failed",
                    status.HTTP_403_FORBIDDEN,
                    {"detail": str(reason)},
                )

        serializer = TokenRefreshSerializer(data={"refresh": refresh_value})
        try:
            valid = serializer.is_valid(raise_exception=False)
        except (InvalidToken, TokenError) as exc:
            logger.warning("Refresh rejected: %s", exc)
            return _error(
                "Invalid or expired refresh token",
                "refresh_invalid",
                status.HTTP_401_UNAUTHORIZED,
            )

        if not valid:
            logger.warning("Refresh invalid: %s", serializer.errors)
            return _error(
                "Invalid or expired refresh token",
                "refresh_invalid",
                status.HTTP_401_UNAUTHORIZED,
                {"detail": serializer.errors},
            )

        data = dict(serializer.validated_data)
        # Ensure JSON-serializable strings
        if "access" in data:
            data["access"] = str(data["access"])
        if "refresh" in data:
            data["refresh"] = str(data["refresh"])
        response = Response(data, status=status.HTTP_200_OK)
        new_refresh = data.get("refresh")
        if new_refresh:
            set_refresh_cookie(response, new_refresh)
        return response


@api_view(["POST"])
@permission_classes([AllowAny])
def logout_and_revoke(request):
    """
    Blacklist the refresh token (body or cookie) and clear auth cookies.

    Access token remains valid until expiry (stateless JWT); clients must
    drop it locally. Honest limit documented in SESSION_SECURITY.md.
    """
    refresh_value = get_refresh_from_request(request)

    if not refresh_value:
        response = Response(
            {
                "message": "Logged out",
                "code": "logout_no_refresh",
                "trace_id": _trace_id(),
                "limits": (
                    "No refresh presented; cookies cleared if present. "
                    "Access JWT not server-revoked."
                ),
            },
            status=status.HTTP_200_OK,
        )
        clear_auth_cookies(response)
        return response

    if request_used_refresh_cookie(request):
        reason = _csrf_failure_reason(request)
        if reason:
            return _error(
                "CSRF verification failed",
                "csrf_failed",
                status.HTTP_403_FORBIDDEN,
            )

    try:
        token = RefreshToken(refresh_value)
        token.blacklist()
        user_id = token.get("user_id")
        user = None
        if user_id:
            from django.contrib.auth import get_user_model

            User = get_user_model()
            user = User.objects.filter(id=user_id).first()
        SecurityAuditLog.log_event(
            event_type="logout",
            event_category="authentication",
            event_status="success",
            description="Refresh token revoked (logout)",
            user=user,
            request=request,
        )
    except TokenError:
        response = Response(
            {
                "message": "Logged out",
                "code": "refresh_already_invalid",
                "trace_id": _trace_id(),
                "limits": "Refresh was invalid or already revoked; cookies cleared.",
            },
            status=status.HTTP_200_OK,
        )
        clear_auth_cookies(response)
        return response
    except Exception as exc:
        logger.exception("Logout revoke failed: %s", exc)
        return _error(
            "Logout failed",
            "logout_failed",
            status.HTTP_500_INTERNAL_SERVER_ERROR,
        )

    response = Response(
        {
            "message": "Logged out",
            "code": "logout_ok",
            "trace_id": _trace_id(),
            "limits": (
                "Refresh blacklisted. Access JWT valid until natural expiry; "
                "client must discard it."
            ),
        },
        status=status.HTTP_200_OK,
    )
    clear_auth_cookies(response)
    return response


@api_view(["GET"])
@permission_classes([AllowAny])
@ensure_csrf_cookie
def csrf_bootstrap(request):
    """Issue CSRF cookie for cookie-mode refresh/logout."""
    token = get_token(request)
    return Response(
        {
            "csrfToken": token,
            "message": "CSRF cookie set",
            "trace_id": _trace_id(),
        }
    )


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def revoke_all_sessions(request):
    """
    Blacklist all outstanding refresh tokens for the authenticated user.
    Negative permission: other accounts cannot revoke this user's tokens.
    """
    from rest_framework_simplejwt.token_blacklist.models import (
        OutstandingToken,
        BlacklistedToken,
    )

    user = request.user
    claimed = request.data.get("user_id")
    if claimed is not None:
        try:
            claimed_id = int(claimed)
        except (TypeError, ValueError):
            return _error(
                "Invalid user_id",
                "invalid_user_id",
                status.HTTP_400_BAD_REQUEST,
            )
        if claimed_id != user.id:
            return _error(
                "Cannot revoke another account's sessions",
                "revoke_forbidden",
                status.HTTP_403_FORBIDDEN,
            )

    tokens = OutstandingToken.objects.filter(user=user)
    count = 0
    for outstanding in tokens:
        _, created = BlacklistedToken.objects.get_or_create(token=outstanding)
        if created:
            count += 1

    SecurityAuditLog.log_event(
        event_type="revoke_all_sessions",
        event_category="security_change",
        event_status="success",
        description=f"Revoked {count} refresh token(s)",
        user=user,
        request=request,
    )

    response = Response(
        {
            "message": "All refresh sessions revoked",
            "revoked_count": count,
            "trace_id": _trace_id(),
            "limits": (
                "Access JWTs remain valid until expiry; "
                "clients must re-authenticate after refresh fails."
            ),
        }
    )
    clear_auth_cookies(response)
    return response
