"""Behavior coverage for secure OAuth callbacks and provider snapshot sync."""
import json
from pathlib import Path
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlparse

import pytest
import requests
from django.core.cache import cache
from django.test import Client, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from .connection_flow import sync_snapshot
from .models import IntegrationProvider, IntegrationSync, UserIntegration


@pytest.fixture
def provider_accounts(db):
    cache.clear()
    owner = User.objects.create_user('provider_owner', password='test-pass')
    other = User.objects.create_user('provider_other', password='test-pass')
    provider = IntegrationProvider.objects.create(
        name='Google Drive Fixture', slug='google-drive', provider_type='cloud_storage',
        oauth_url='https://accounts.example.test/oauth', token_url='https://accounts.example.test/token',
        api_base_url='https://api.example.test/drive/v3/', default_scopes=['files.read'],
    )
    integration = UserIntegration.objects.create(
        user=owner, provider=provider, status='connected', access_token='secret-access-token',
        refresh_token='secret-refresh-token', metadata={'last_snapshot': [{'id': 'previous'}]},
    )
    owner_api = APIClient()
    owner_api.force_authenticate(owner)
    other_api = APIClient()
    other_api.force_authenticate(other)
    return owner, other, provider, integration, owner_api, other_api


def response(status_code, payload, headers=None):
    result = Mock(status_code=status_code, headers=headers or {})
    result.json.return_value = payload
    error = requests.HTTPError(f'HTTP {status_code}') if status_code >= 400 else None
    if error is not None:
        error.response = result
    result.raise_for_status.side_effect = error
    return result


@pytest.mark.django_db
class TestProviderReliability:
    @override_settings(PROVIDER_SYNC_ENABLED=False)
    def test_rollout_pause_rejects_sync_without_contacting_provider(self, provider_accounts):
        _, _, _, integration, owner_api, _ = provider_accounts
        endpoint = f'/api/v1/advanced-integrations/connections/{integration.pk}/sync/'
        with patch('advanced_integrations.connection_flow.requests.get') as get_provider:
            paused = owner_api.post(endpoint)
        assert paused.status_code == 503
        get_provider.assert_not_called()
        assert not IntegrationSync.objects.filter(user_integration=integration).exists()

    def test_oauth_state_is_one_use_and_redirect_never_contains_tokens(self, provider_accounts, caplog):
        owner, _, provider, _, owner_api, _ = provider_accounts
        with patch('advanced_integrations.connection_flow.credentials', return_value=('client-id', 'client-secret')):
            started = owner_api.post(f'/api/v1/advanced-integrations/providers/{provider.pk}/authorize/')
        assert started.status_code == 200
        authorization_url = started.data['authorization_url']
        state = parse_qs(urlparse(authorization_url).query)['state'][0]
        token_response = response(200, {
            'access_token': 'provider-access-secret', 'refresh_token': 'provider-refresh-secret', 'expires_in': 3600,
        })
        callback = f'/api/v1/advanced-integrations/oauth/callback/{provider.slug}/?code=one-time-code&state={state}'
        with patch('advanced_integrations.connection_flow.credentials', return_value=('client-id', 'client-secret')), \
             patch('advanced_integrations.connection_flow.requests.post', return_value=token_response) as exchange:
            completed = Client().get(callback)
            replayed = Client().get(callback)

        assert completed.status_code == 302
        assert completed['Location'].endswith('/integrations-hub?connected=1')
        assert 'provider-access-secret' not in completed['Location']
        assert 'provider-refresh-secret' not in completed['Location']
        assert 'one-time-code' not in completed['Location']
        assert replayed.status_code == 400
        assert exchange.call_count == 1
        saved = UserIntegration.objects.get(user=owner, provider=provider)
        assert saved.access_token == 'provider-access-secret'
        serialized = owner_api.get('/api/v1/advanced-integrations/connections/')
        assert serialized.status_code == 200
        assert 'access_token' not in str(serialized.data)
        assert 'refresh_token' not in str(serialized.data)
        assert 'provider-access-secret' not in caplog.text
        assert 'provider-refresh-secret' not in caplog.text

    def test_expired_oauth_state_is_rejected_before_token_exchange(self, provider_accounts):
        _, _, provider, _, owner_api, _ = provider_accounts
        with patch('advanced_integrations.connection_flow.credentials', return_value=('client-id', 'client-secret')):
            started = owner_api.post(f'/api/v1/advanced-integrations/providers/{provider.pk}/authorize/')
        state = parse_qs(urlparse(started.data['authorization_url']).query)['state'][0]
        tampered = (state[:-1] + ('A' if state[-1] != 'A' else 'B'))
        callback = f'/api/v1/advanced-integrations/oauth/callback/{provider.slug}/?code=late-code&state={state}'
        future = timezone.now().timestamp() + 601
        with patch('django.core.signing.time.time', return_value=future), \
             patch('advanced_integrations.connection_flow.requests.post') as exchange:
            invalid = Client().get(callback.replace(state, tampered))
            expired = Client().get(callback)
        assert invalid.status_code == 400
        assert expired.status_code == 400
        exchange.assert_not_called()

    def test_google_drive_pages_are_deduplicated_sanitized_and_repeatable(self, provider_accounts):
        _, _, _, integration, owner_api, _ = provider_accounts
        fixtures = Path(__file__).parent / 'fixtures'
        first = response(200, json.loads((fixtures / 'google_drive_page_1.json').read_text(encoding='utf-8')))
        second = response(200, json.loads((fixtures / 'google_drive_page_2.json').read_text(encoding='utf-8')))
        endpoint = f'/api/v1/advanced-integrations/connections/{integration.pk}/sync/'
        with patch('advanced_integrations.connection_flow.requests.get', side_effect=[first, second, first, second]) as get_provider, \
             patch('advanced_integrations.connection_flow.time.sleep'):
            first_sync = owner_api.post(endpoint)
            second_sync = owner_api.post(endpoint)

        assert first_sync.status_code == second_sync.status_code == 200
        assert first_sync.data['items_synced'] == second_sync.data['items_synced'] == 3
        assert first_sync.data['truncated'] is False
        integration.refresh_from_db()
        snapshot = integration.metadata['last_snapshot']
        assert [item['id'] for item in snapshot] == ['f-1', 'f-2', 'f-3']
        assert snapshot[1]['name'] == 'Palette'  # stable first record wins on duplicates
        assert all('access_token' not in item for item in snapshot)
        assert get_provider.call_count == 4
        assert get_provider.call_args_list[1].kwargs['params']['pageToken'] == 'page-2'
        assert IntegrationSync.objects.filter(user_integration=integration, status='completed').count() == 2

    def test_snapshot_cap_reports_truncation_even_without_a_provider_cursor(self, provider_accounts):
        _, _, _, integration, owner_api, _ = provider_accounts
        page = response(200, {'files': [{'id': '1'}, {'id': '2'}, {'id': '3'}]})
        endpoint = f'/api/v1/advanced-integrations/connections/{integration.pk}/sync/'
        with patch('advanced_integrations.connection_flow.MAX_SYNC_ITEMS', 2), \
             patch('advanced_integrations.connection_flow.requests.get', return_value=page):
            result = owner_api.post(endpoint)
        assert result.status_code == 200
        assert result.data['items_synced'] == 2
        assert result.data['truncated'] is True
        integration.refresh_from_db()
        assert [item['id'] for item in integration.metadata['last_snapshot']] == ['1', '2']

    def test_revoked_provider_access_expires_connection_and_other_user_is_scoped_out(self, provider_accounts):
        _, _, _, integration, owner_api, other_api = provider_accounts
        endpoint = f'/api/v1/advanced-integrations/connections/{integration.pk}/sync/'
        with patch('advanced_integrations.connection_flow.requests.get', return_value=response(401, {'error': 'invalid_token'})):
            rejected = owner_api.post(endpoint)
            forbidden = other_api.post(endpoint)

        assert rejected.status_code == 401
        assert 'reconnect' in rejected.data['error'].lower()
        assert forbidden.status_code == 404
        integration.refresh_from_db()
        assert integration.status == 'expired'
        assert integration.metadata['last_snapshot'] == [{'id': 'previous'}]
        assert IntegrationSync.objects.filter(user_integration=integration, status='failed').count() == 1
        with patch('advanced_integrations.connection_flow.credentials', return_value=('client-id', 'client-secret')), \
             patch('requests.post', return_value=response(401, {'error': 'invalid_grant'})):
            refresh_rejected = owner_api.post(f'/api/v1/advanced-integrations/connections/{integration.pk}/refresh_token/')
        assert refresh_rejected.status_code == 401
        integration.refresh_from_db()
        assert integration.status == 'expired'

    def test_timeout_retries_but_corrupted_provider_payload_preserves_last_good_snapshot(self, provider_accounts):
        _, _, _, integration, owner_api, _ = provider_accounts
        endpoint = f'/api/v1/advanced-integrations/connections/{integration.pk}/sync/'
        good = response(200, {'files': [{'id': 'good', 'name': 'Good file'}]})
        with patch('advanced_integrations.connection_flow.requests.get', side_effect=[requests.Timeout('timed out'), good]) as get_provider, \
             patch('advanced_integrations.connection_flow.time.sleep'):
            recovered = owner_api.post(endpoint)
        assert recovered.status_code == 200
        assert recovered.data['items_synced'] == 1
        assert get_provider.call_count == 2

        corrupted = response(200, None)
        with patch('advanced_integrations.connection_flow.requests.get', return_value=corrupted):
            failed = owner_api.post(endpoint)
        assert failed.status_code == 502
        integration.refresh_from_db()
        assert integration.metadata['last_snapshot'] == [{'id': 'good', 'name': 'Good file'}]
        assert IntegrationSync.objects.filter(user_integration=integration, status='failed').count() == 1

    def test_sync_path_cannot_escape_provider_origin(self, provider_accounts):
        _, _, _, integration, owner_api, _ = provider_accounts
        endpoint = f'/api/v1/advanced-integrations/connections/{integration.pk}/sync/'
        with patch('advanced_integrations.connection_flow.requests.get') as get_provider:
            integration.settings = {'sync_path': 'https://attacker.example/collect'}
            integration.save(update_fields=['settings'])
            escaped = owner_api.post(endpoint)
            integration.settings = {'sync_path': []}
            integration.save(update_fields=['settings'])
            corrupted = owner_api.post(endpoint)
        assert escaped.status_code == corrupted.status_code == 400
        get_provider.assert_not_called()
