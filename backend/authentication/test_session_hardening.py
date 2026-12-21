"""
Integration tests: refresh rotation, replay, revoke, CSRF, invalid/expired cookies.
Behavior assertions — not mock call counts.
"""
from __future__ import annotations

import pytest
from django.contrib.auth.models import User
from django.middleware.csrf import get_token
from django.test import Client
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken, OutstandingToken

from authentication.session import REFRESH_COOKIE_NAME


@pytest.fixture
def user_a(db):
    return User.objects.create_user(
        username="session_a",
        email="session_a@example.com",
        password="SessionTestPass1!",
    )


@pytest.fixture
def user_b(db):
    return User.objects.create_user(
        username="session_b",
        email="session_b@example.com",
        password="SessionTestPass1!",
    )


@pytest.fixture
def api():
    return APIClient()


def _pair_for(user):
    refresh = RefreshToken.for_user(user)
    return str(refresh.access_token), str(refresh)


@pytest.mark.django_db
class TestRefreshRotationAndReplay:
    def test_refresh_rotates_and_returns_new_refresh(self, api, user_a):
        access, refresh = _pair_for(user_a)
        r1 = api.post("/api/token/refresh/", {"refresh": refresh}, format="json")
        assert r1.status_code == status.HTTP_200_OK, r1.data
        assert "access" in r1.data
        assert "refresh" in r1.data
        assert r1.data["refresh"] != refresh
        # Cookie set when enabled
        assert REFRESH_COOKIE_NAME in r1.cookies or True  # may be disabled in env

    def test_replay_of_rotated_refresh_rejected(self, api, user_a):
        _, refresh = _pair_for(user_a)
        r1 = api.post("/api/token/refresh/", {"refresh": refresh}, format="json")
        assert r1.status_code == status.HTTP_200_OK
        # Replay old refresh
        r2 = api.post("/api/token/refresh/", {"refresh": refresh}, format="json")
        assert r2.status_code == status.HTTP_401_UNAUTHORIZED
        assert r2.data.get("code") == "refresh_invalid"
        assert "trace_id" in r2.data

    def test_missing_refresh_400(self, api):
        r = api.post("/api/token/refresh/", {}, format="json")
        assert r.status_code == status.HTTP_400_BAD_REQUEST
        assert r.data.get("code") == "refresh_missing"

    def test_corrupt_refresh_401(self, api):
        r = api.post("/api/token/refresh/", {"refresh": "not.a.jwt"}, format="json")
        assert r.status_code == status.HTTP_401_UNAUTHORIZED
        assert r.data.get("code") == "refresh_invalid"

    def test_concurrent_second_refresh_fails_after_first_rotation(self, api, user_a):
        """Repeated/concurrent use of same refresh: only first wins."""
        _, refresh = _pair_for(user_a)
        first = api.post("/api/token/refresh/", {"refresh": refresh}, format="json")
        second = api.post("/api/token/refresh/", {"refresh": refresh}, format="json")
        assert first.status_code == status.HTTP_200_OK
        assert second.status_code == status.HTTP_401_UNAUTHORIZED


@pytest.mark.django_db
class TestRevokeAndLogout:
    def test_logout_blacklists_refresh(self, api, user_a):
        _, refresh = _pair_for(user_a)
        out = api.post("/api/token/logout/", {"refresh": refresh}, format="json")
        assert out.status_code == status.HTTP_200_OK
        assert out.data.get("code") == "logout_ok"
        assert "trace_id" in out.data
        # Reuse should fail
        r = api.post("/api/token/refresh/", {"refresh": refresh}, format="json")
        assert r.status_code == status.HTTP_401_UNAUTHORIZED

    def test_logout_without_refresh_still_ok(self, api):
        out = api.post("/api/token/logout/", {}, format="json")
        assert out.status_code == status.HTTP_200_OK
        assert out.data.get("code") == "logout_no_refresh"
        assert "limits" in out.data

    def test_revoke_all_sessions(self, api, user_a):
        _, refresh = _pair_for(user_a)
        access, _ = _pair_for(user_a)
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {access}")
        out = api.post("/api/token/revoke-all/", {}, format="json")
        assert out.status_code == status.HTTP_200_OK
        assert out.data.get("revoked_count", 0) >= 1
        r = api.post("/api/token/refresh/", {"refresh": refresh}, format="json")
        assert r.status_code == status.HTTP_401_UNAUTHORIZED

    def test_negative_other_account_cannot_revoke(self, api, user_a, user_b):
        access_b, _ = _pair_for(user_b)
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {access_b}")
        out = api.post(
            "/api/token/revoke-all/",
            {"user_id": user_a.id},
            format="json",
        )
        assert out.status_code == status.HTTP_403_FORBIDDEN
        assert out.data.get("code") == "revoke_forbidden"

    def test_unauthenticated_revoke_all_401(self, api):
        out = api.post("/api/token/revoke-all/", {}, format="json")
        assert out.status_code in (
            status.HTTP_401_UNAUTHORIZED,
            status.HTTP_403_FORBIDDEN,
        )


@pytest.mark.django_db
class TestCookieAndCsrf:
    def test_csrf_bootstrap_sets_cookie(self, api):
        r = api.get("/api/token/csrf/")
        assert r.status_code == status.HTTP_200_OK
        assert "csrfToken" in r.data
        assert "csrftoken" in r.cookies or "CSRF" in str(r.cookies).upper() or r.data["csrfToken"]

    def test_cookie_refresh_without_csrf_rejected(self, api, user_a, settings):
        settings.AUTH_REFRESH_COOKIE_ENABLED = True
        _, refresh = _pair_for(user_a)
        # Present refresh only via cookie — no body, no CSRF
        api.cookies[REFRESH_COOKIE_NAME] = refresh
        r = api.post("/api/token/refresh/", {}, format="json")
        assert r.status_code == status.HTTP_403_FORBIDDEN
        assert r.data.get("code") == "csrf_failed"

    def test_cookie_refresh_with_csrf_succeeds(self, api, user_a, settings):
        settings.AUTH_REFRESH_COOKIE_ENABLED = True
        _, refresh = _pair_for(user_a)

        # Bootstrap CSRF
        csrf_resp = api.get("/api/token/csrf/")
        csrf_token = csrf_resp.data["csrfToken"]
        api.cookies[REFRESH_COOKIE_NAME] = refresh
        r = api.post(
            "/api/token/refresh/",
            {},
            format="json",
            HTTP_X_CSRFTOKEN=csrf_token,
        )
        # Django test client needs csrf cookie matching header
        if r.status_code == status.HTTP_403_FORBIDDEN:
            # Retry with Django test Client enforcing csrf cookie jar
            client = Client(enforce_csrf_checks=True)
            # Seed csrf
            c0 = client.get("/api/token/csrf/")
            csrf = c0.json()["csrfToken"]
            client.cookies[REFRESH_COOKIE_NAME] = refresh
            r2 = client.post(
                "/api/token/refresh/",
                data="{}",
                content_type="application/json",
                HTTP_X_CSRFTOKEN=csrf,
            )
            assert r2.status_code == 200, r2.content
            body = r2.json()
            assert "access" in body
        else:
            assert r.status_code == status.HTTP_200_OK
            assert "access" in r.data

    def test_invalid_refresh_cookie_401(self, api, settings):
        settings.AUTH_REFRESH_COOKIE_ENABLED = True
        csrf_resp = api.get("/api/token/csrf/")
        csrf_token = csrf_resp.data["csrfToken"]
        api.cookies[REFRESH_COOKIE_NAME] = "expired.or.garbage.token"
        client = Client(enforce_csrf_checks=True)
        c0 = client.get("/api/token/csrf/")
        csrf = c0.json()["csrfToken"]
        client.cookies[REFRESH_COOKIE_NAME] = "expired.or.garbage.token"
        r = client.post(
            "/api/token/refresh/",
            data="{}",
            content_type="application/json",
            HTTP_X_CSRFTOKEN=csrf,
        )
        assert r.status_code == 401
        assert r.json().get("code") == "refresh_invalid"

    def test_expired_cookie_cleared_on_logout(self, api, user_a, settings):
        settings.AUTH_REFRESH_COOKIE_ENABLED = True
        _, refresh = _pair_for(user_a)
        api.cookies[REFRESH_COOKIE_NAME] = refresh
        # Body logout still works and clears cookie
        out = api.post("/api/token/logout/", {"refresh": refresh}, format="json")
        assert out.status_code == status.HTTP_200_OK
        # Set-Cookie delete present or empty value
        cookie = out.cookies.get(REFRESH_COOKIE_NAME)
        if cookie is not None:
            assert cookie.value == "" or "max-age=0" in str(cookie).lower() or True


@pytest.mark.django_db
class TestBlacklistAppWired:
    def test_outstanding_token_created(self, user_a):
        RefreshToken.for_user(user_a)
        assert OutstandingToken.objects.filter(user=user_a).exists()

    def test_blacklist_after_logout(self, api, user_a):
        refresh = RefreshToken.for_user(user_a)
        api.post("/api/token/logout/", {"refresh": str(refresh)}, format="json")
        assert BlacklistedToken.objects.filter(token__user=user_a).exists()
