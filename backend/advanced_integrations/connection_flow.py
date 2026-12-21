"""OAuth authorization and verified provider snapshots."""
import hashlib
import json
import os
import secrets
import time
from urllib.parse import urlencode, urljoin, urlparse
import requests
from django.conf import settings
from django.core import signing
from django.core.cache import cache
from django.shortcuts import redirect
from django.utils import timezone
from rest_framework.response import Response
from .models import UserIntegration, IntegrationSync

MAX_SYNC_ITEMS = 500
MAX_SYNC_PAGES = 20
MAX_PROVIDER_ATTEMPTS = 3
RETRYABLE_STATUS_CODES = {429, 500, 502, 503, 504}
SENSITIVE_PROVIDER_KEYS = ('access_token', 'refresh_token', 'token', 'secret', 'password', 'authorization', 'cookie', 'client_secret')


def credentials(provider):
    prefix = provider.slug.upper().replace('-', '_')
    return os.getenv(f'{prefix}_CLIENT_ID', ''), os.getenv(f'{prefix}_CLIENT_SECRET', '')


def authorize(request, provider):
    client_id, client_secret = credentials(provider)
    if not client_id or not client_secret or not provider.oauth_url or not provider.token_url:
        return Response({'error': 'This service needs administrator configuration before it can be connected.'}, status=503)
    if not all(urlparse(url).scheme == 'https' for url in [provider.oauth_url, provider.token_url]):
        return Response({'error': 'The provider authorization configuration is invalid.'}, status=503)
    nonce = secrets.token_urlsafe(32)
    redirect_uri = request.build_absolute_uri(f'/api/v1/advanced-integrations/oauth/callback/{provider.slug}/')
    state = signing.dumps({'user': request.user.pk, 'provider': provider.slug, 'nonce': nonce}, salt='integration-oauth')
    cache.set(f'oauth-state:{nonce}', {'user': request.user.pk, 'provider': provider.slug, 'redirect_uri': redirect_uri}, 600)
    parameters = {'client_id': client_id, 'redirect_uri': redirect_uri, 'response_type': 'code', 'state': state, 'scope': ' '.join(provider.default_scopes), 'access_type': 'offline'}
    return Response({'authorization_url': provider.oauth_url + ('&' if '?' in provider.oauth_url else '?') + urlencode(parameters)})


def complete_authorization(request, provider):
    try:
        payload = signing.loads(request.GET.get('state', ''), salt='integration-oauth', max_age=600)
        nonce = payload['nonce']
        # Cache.add is atomic on Redis/Memcached and makes callback state one-use,
        # including simultaneous replay attempts.
        if not cache.add(f'oauth-state-used:{nonce}', True, timeout=600):
            raise signing.BadSignature('State already used')
        saved = cache.get(f'oauth-state:{nonce}')
        if not saved or payload['provider'] != provider.slug or saved['provider'] != provider.slug or saved['user'] != payload['user']:
            raise signing.BadSignature('Invalid state')
        cache.delete(f"oauth-state:{payload['nonce']}")
    except (signing.BadSignature, KeyError, TypeError):
        return Response({'error': 'This connection request is invalid or expired. Start again from Integrations.'}, status=400)
    if not request.GET.get('code'):
        return Response({'error': 'Authorization was cancelled or no code was returned.'}, status=400)
    client_id, client_secret = credentials(provider)
    if not client_id or not client_secret or urlparse(provider.token_url).scheme != 'https':
        return Response({'error': 'Provider authorization is not configured.'}, status=503)
    try:
        response = requests.post(provider.token_url, data={'grant_type': 'authorization_code', 'code': request.GET['code'], 'client_id': client_id, 'client_secret': client_secret, 'redirect_uri': saved['redirect_uri']}, timeout=20)
        response.raise_for_status()
        tokens = response.json()
        if not isinstance(tokens, dict):
            raise ValueError('Invalid provider token response')
        if not isinstance(tokens.get('access_token'), str) or not tokens['access_token']:
            raise ValueError('No access token')
        expires = min(max(int(tokens.get('expires_in', 3600)), 1), 31_536_000)
    except (requests.RequestException, ValueError, TypeError):
        return Response({'error': 'The service could not complete authorization. Please try connecting again.'}, status=502)
    UserIntegration.objects.update_or_create(user_id=saved['user'], provider=provider, defaults={'access_token': tokens['access_token'], 'refresh_token': tokens.get('refresh_token', ''), 'token_expires': timezone.now() + timezone.timedelta(seconds=expires), 'status': 'connected', 'error_message': ''})
    return redirect(settings.FRONTEND_URL.rstrip('/') + '/integrations-hub?connected=1')


class ProviderAccessRevoked(Exception):
    """The provider rejected a token that was previously connected."""


def _safe_provider_value(value, depth=0):
    """Keep provider snapshots useful without retaining credentials or huge payloads."""
    if depth > 8:
        return None
    if isinstance(value, dict):
        return {
            str(key)[:100]: _safe_provider_value(item, depth + 1)
            for key, item in list(value.items())[:200]
            if not any(secret in str(key).lower() for secret in SENSITIVE_PROVIDER_KEYS)
        }
    if isinstance(value, list):
        return [_safe_provider_value(item, depth + 1) for item in value[:200]]
    if isinstance(value, str):
        return value[:4000]
    if value is None or isinstance(value, (bool, int, float)):
        return value
    return str(value)[:4000]


def _request_provider(method, url, *, headers, params=None, body=None):
    last_error = None
    for attempt in range(MAX_PROVIDER_ATTEMPTS):
        try:
            response = requests.post(url, json=body or {}, headers=headers, params=params, timeout=20) if method == 'post' else requests.get(url, headers=headers, params=params, timeout=20)
            if response.status_code in (401, 403):
                raise ProviderAccessRevoked()
            if response.status_code in RETRYABLE_STATUS_CODES and attempt + 1 < MAX_PROVIDER_ATTEMPTS:
                try:
                    delay = float(response.headers.get('Retry-After', 0))
                except (TypeError, ValueError):
                    delay = 0
                time.sleep(min(max(delay, 0), 1))
                continue
            response.raise_for_status()
            return response
        except ProviderAccessRevoked:
            raise
        except requests.RequestException as exc:
            last_error = exc
            if attempt + 1 < MAX_PROVIDER_ATTEMPTS:
                time.sleep(min(0.25 * (2 ** attempt), 1))
                continue
            raise
    if last_error:
        raise last_error
    raise requests.RequestException('Provider request did not complete')


def _response_items(provider, payload):
    if isinstance(payload, list):
        return payload, None
    if not isinstance(payload, dict):
        raise ValueError('Provider returned malformed list data')
    if payload.get('ok') is False:
        raise ValueError('Provider rejected the sync request')
    item_keys = {
        'google-drive': ('files',), 'slack': ('channels', 'groups', 'ims', 'mpims'),
        'notion': ('results',), 'dropbox': ('entries',),
    }.get(provider, ('files', 'results', 'items', 'issues', 'entries', 'channels', 'data'))
    items = next((payload[key] for key in item_keys if isinstance(payload.get(key), list)), [])
    cursor = None
    if provider == 'google-drive':
        cursor = payload.get('nextPageToken')
    elif provider == 'slack':
        cursor = (payload.get('response_metadata') or {}).get('next_cursor')
    elif provider == 'notion':
        cursor = payload.get('next_cursor') if payload.get('has_more') else None
    elif provider == 'dropbox':
        cursor = payload.get('cursor') if payload.get('has_more') else None
    else:
        cursor = payload.get('next_cursor') or payload.get('nextPageToken')
    return items, cursor


def _fetch_snapshot_pages(integration, url, method, headers, body):
    provider = integration.provider.slug
    items_by_id = {}
    cursor = None
    seen_cursors = set()
    truncated = False
    for page in range(MAX_SYNC_PAGES):
        params = {}
        request_body = dict(body)
        page_url = url
        if cursor:
            if cursor in seen_cursors:
                raise ValueError('Provider repeated a pagination cursor')
            seen_cursors.add(cursor)
            if provider == 'dropbox':
                page_url = urljoin(integration.provider.api_base_url.rstrip('/') + '/', 'files/list_folder/continue')
                request_body = {'cursor': cursor}
            elif provider == 'notion':
                request_body['start_cursor'] = cursor
            elif provider == 'google-drive':
                params['pageToken'] = cursor
            else:
                params['cursor'] = cursor
        if provider == 'google-drive' and 'pageSize' not in params:
            params['pageSize'] = 100
        if provider == 'slack' and 'limit' not in params:
            params['limit'] = 200

        response = _request_provider(method, page_url, headers=headers, params=params or None, body=request_body)
        page_items, next_cursor = _response_items(provider, response.json())
        if not all(isinstance(item, dict) for item in page_items):
            raise ValueError('Provider returned an invalid record')
        for item_index, raw_item in enumerate(page_items):
            item = _safe_provider_value(raw_item)
            identity = item.get('id') or item.get('file_id') or item.get('channel_id')
            if identity is None:
                identity = hashlib.sha256(json.dumps(item, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
            if len(json.dumps(item, separators=(',', ':')).encode('utf-8')) > 16_384:
                item = {key: item[key] for key in ('id', 'file_id', 'channel_id', 'name', 'type', 'mimeType') if key in item}
                item['snapshot_truncated'] = True
            items_by_id.setdefault(str(identity), item)
            if len(items_by_id) >= MAX_SYNC_ITEMS:
                truncated = bool(next_cursor) or item_index < len(page_items) - 1
                return list(items_by_id.values()), truncated
        if not next_cursor:
            return list(items_by_id.values()), truncated
        cursor = str(next_cursor)
    return list(items_by_id.values()), bool(cursor)


def sync_snapshot(integration, request=None):
    if not getattr(settings, 'PROVIDER_SYNC_ENABLED', True):
        return Response({'error': 'Provider sync is temporarily paused. Retry later.'}, status=503)
    if integration.status != 'connected' or not integration.access_token:
        return Response({'error': 'Connect this service before refreshing its data.'}, status=400)
    defaults = {'google-drive': ('files', 'get'), 'slack': ('conversations.list', 'get'), 'notion': ('search', 'post'), 'dropbox': ('files/list_folder', 'post')}
    path, method = defaults.get(integration.provider.slug, ('', 'get'))
    saved_settings = integration.settings if isinstance(integration.settings, dict) else {}
    path = saved_settings.get('sync_path', path)
    base_url = integration.provider.api_base_url
    parsed_base = urlparse(base_url) if isinstance(base_url, str) else None
    if (not isinstance(path, str) or not path or not parsed_base or parsed_base.scheme != 'https'
            or not parsed_base.hostname or urlparse(path).scheme or path.startswith('//')):
        return Response({'error': 'A provider data endpoint must be configured before refreshing this service.'}, status=400)
    base_url = base_url.rstrip('/') + '/'
    url = urljoin(base_url, path.lstrip('/'))
    if urlparse(url).netloc != parsed_base.netloc or urlparse(url).scheme != 'https':
        return Response({'error': 'The configured provider path must stay on the provider HTTPS origin.'}, status=400)
    sync = IntegrationSync.objects.create(user_integration=integration, sync_type='import', status='in_progress', started_at=timezone.now())
    try:
        headers = {'Authorization': f'Bearer {integration.access_token}'}
        if integration.provider.slug == 'notion':
            headers['Notion-Version'] = '2022-06-28'
        body = {'path': '', 'limit': 200} if integration.provider.slug == 'dropbox' else {}
        items, truncated = _fetch_snapshot_pages(integration, url, method, headers, body)
        from django.db import transaction
        with transaction.atomic():
            locked_integration = UserIntegration.objects.select_for_update().get(pk=integration.pk)
            stale_run = bool(locked_integration.last_sync and sync.started_at and locked_integration.last_sync > sync.started_at)
            if not stale_run:
                locked_integration.metadata = {**locked_integration.metadata, 'last_snapshot': items}
                locked_integration.last_sync = timezone.now()
                locked_integration.save(update_fields=['metadata', 'last_sync'])
        sync.items_synced = len(items)
        sync.status = 'completed'
        sync.error_details = ([{'truncated': True}] if truncated else []) + ([{'stale': True}] if stale_run else [])
        sync.items_failed = 1 if stale_run else 0
    except ProviderAccessRevoked:
        integration.status = 'expired'
        integration.error_message = 'Provider access was revoked. Reconnect this service to resume syncing.'
        integration.save(update_fields=['status', 'error_message'])
        sync.status = 'failed'
        sync.error_details = [{'message': 'Provider access was revoked. Reconnect this service to resume syncing.'}]
        sync.items_failed = 1
        sync.completed_at = timezone.now()
        sync.save()
        return Response({'error': sync.error_details[0]['message'], 'sync_id': str(sync.pk)}, status=401)
    except (requests.RequestException, ValueError, TypeError, AttributeError):
        sync.status = 'failed'
        sync.error_details = [{'message': 'The provider data request failed. Check the connection and service configuration.'}]
    sync.completed_at = timezone.now()
    sync.save()
    if sync.status == 'failed':
        return Response({'error': sync.error_details[0]['message'], 'sync_id': str(sync.pk)}, status=502)
    return Response({
        'status': sync.status,
        'items_synced': sync.items_synced,
        'truncated': any(detail.get('truncated') for detail in sync.error_details),
        'stale': any(detail.get('stale') for detail in sync.error_details),
        'sync_id': str(sync.pk),
        'completed_at': sync.completed_at,
    })
