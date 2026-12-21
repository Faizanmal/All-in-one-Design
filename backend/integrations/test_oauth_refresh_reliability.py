"""OAuth refresh tests ensure task results and logs never contain credentials."""
from types import SimpleNamespace
from unittest.mock import Mock, patch

import requests
from django.test import override_settings

from integrations.oauth_service import OAuthTokenRefreshService


def connection():
    item = SimpleNamespace(
        service='google_drive', refresh_token='refresh-secret', access_token='old-access',
        token_expires_at=None, last_synced=None, is_active=True, user_id=42, saved=False,
    )
    item.save = lambda: setattr(item, 'saved', True)
    return item


@override_settings(GOOGLE_CLIENT_ID='client-id', GOOGLE_CLIENT_SECRET='client-secret')
def test_success_updates_connection_but_never_returns_access_token():
    item = connection()
    response = Mock(status_code=200)
    response.json.return_value = {'access_token': 'new-access-secret', 'refresh_token': 'new-refresh-secret', 'expires_in': '3600'}
    response.raise_for_status.return_value = None
    with patch('integrations.oauth_service.requests.post', return_value=response):
        result = OAuthTokenRefreshService().refresh_token(item)

    assert result['success'] is True
    assert 'access_token' not in result and 'new-access-secret' not in str(result)
    assert item.access_token == 'new-access-secret'
    assert item.refresh_token == 'new-refresh-secret'
    assert item.saved is True


@override_settings(GOOGLE_CLIENT_ID='client-id', GOOGLE_CLIENT_SECRET='client-secret')
def test_revoked_grant_error_body_is_not_returned_or_logged(caplog):
    item = connection()
    response = Mock(status_code=401, content=b'')
    response.json.return_value = {'error_description': 'refresh-secret'}
    with patch('integrations.oauth_service.requests.post', return_value=response):
        result = OAuthTokenRefreshService().refresh_token(item)

    assert result == {'success': False, 'error': 'Provider rejected the refresh grant', 'status_code': 401}
    assert item.is_active is False
    assert 'refresh-secret' not in caplog.text


@override_settings(GOOGLE_CLIENT_ID='client-id', GOOGLE_CLIENT_SECRET='client-secret')
def test_timeout_returns_retryable_safe_error_without_echoing_request_data(caplog):
    item = connection()
    with patch('integrations.oauth_service.requests.post', side_effect=requests.Timeout('refresh-secret')):
        result = OAuthTokenRefreshService().refresh_token(item)
    assert result == {'success': False, 'error': 'Provider token refresh request failed'}
    assert 'refresh-secret' not in caplog.text
