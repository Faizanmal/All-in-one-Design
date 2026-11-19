"""OAuth authorization and verified provider snapshots."""
import os
import secrets
from urllib.parse import urlencode, urljoin, urlparse
import requests
from django.conf import settings
from django.core import signing
from django.core.cache import cache
from django.shortcuts import redirect
from django.utils import timezone
from rest_framework.response import Response
from .models import UserIntegration, IntegrationSync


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
        saved = cache.get(f"oauth-state:{payload['nonce']}")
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
        if not isinstance(tokens.get('access_token'), str) or not tokens['access_token']:
            raise ValueError('No access token')
        expires = min(max(int(tokens.get('expires_in', 3600)), 1), 31_536_000)
    except (requests.RequestException, ValueError, TypeError):
        return Response({'error': 'The service could not complete authorization. Please try connecting again.'}, status=502)
    UserIntegration.objects.update_or_create(user_id=saved['user'], provider=provider, defaults={'access_token': tokens['access_token'], 'refresh_token': tokens.get('refresh_token', ''), 'token_expires': timezone.now() + timezone.timedelta(seconds=expires), 'status': 'connected', 'error_message': ''})
    return redirect(settings.FRONTEND_URL.rstrip('/') + '/integrations-hub?connected=1')


def sync_snapshot(integration):
    if integration.status != 'connected' or not integration.access_token:
        return Response({'error': 'Connect this service before refreshing its data.'}, status=400)
    defaults = {'google-drive': ('files', 'get'), 'slack': ('conversations.list', 'get'), 'notion': ('search', 'post'), 'dropbox': ('files/list_folder', 'post')}
    path, method = defaults.get(integration.provider.slug, ('', 'get'))
    path = integration.settings.get('sync_path', path)
    if not path or not integration.provider.api_base_url or urlparse(integration.provider.api_base_url).scheme != 'https' or urlparse(path).scheme or path.startswith('//'):
        return Response({'error': 'A provider data endpoint must be configured before refreshing this service.'}, status=400)
    url = urljoin(integration.provider.api_base_url.rstrip('/') + '/', path.lstrip('/'))
    sync = IntegrationSync.objects.create(user_integration=integration, sync_type='import', status='in_progress', started_at=timezone.now())
    try:
        headers = {'Authorization': f'Bearer {integration.access_token}'}
        if integration.provider.slug == 'notion':
            headers['Notion-Version'] = '2022-06-28'
        body = {'path': ''} if integration.provider.slug == 'dropbox' else {}
        response = requests.post(url, json=body, headers=headers, timeout=20) if method == 'post' else requests.get(url, headers=headers, timeout=20)
        response.raise_for_status()
        data = response.json()
        if isinstance(data, dict) and data.get('ok') is False:
            raise ValueError('Provider rejected request')
        items = data if isinstance(data, list) else next((data[key] for key in ['files', 'results', 'items', 'issues', 'entries', 'channels', 'data'] if isinstance(data.get(key), list)), [])
        integration.metadata = {**integration.metadata, 'last_snapshot': items[:500]}
        integration.last_sync = timezone.now()
        integration.save(update_fields=['metadata', 'last_sync'])
        sync.items_synced = len(items)
        sync.status = 'completed'
    except (requests.RequestException, ValueError, TypeError, AttributeError):
        sync.status = 'failed'
        sync.error_details = [{'message': 'The provider data request failed. Check the connection and service configuration.'}]
    sync.completed_at = timezone.now()
    sync.save()
    if sync.status == 'failed':
        return Response({'error': sync.error_details[0]['message']}, status=502)
    return Response({'status': sync.status, 'items_synced': sync.items_synced, 'completed_at': sync.completed_at})
