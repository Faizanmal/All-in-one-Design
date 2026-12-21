from rest_framework import viewsets, status, permissions
from rest_framework.decorators import action, api_view, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from django.utils import timezone
import secrets
import hmac
import hashlib

from .models import (
    IntegrationProvider, UserIntegration, SlackIntegration, JiraIntegration,
    AdobeIntegration, GoogleDriveIntegration, DropboxIntegration,
    NotionIntegration, WordPressIntegration, WebhookEndpoint, WebhookLog,
    ZapierIntegration, IntegrationSync
)
from .serializers import (
    IntegrationProviderSerializer, UserIntegrationSerializer,
    SlackIntegrationSerializer, JiraIntegrationSerializer,
    AdobeIntegrationSerializer, GoogleDriveIntegrationSerializer,
    DropboxIntegrationSerializer, NotionIntegrationSerializer,
    WordPressIntegrationSerializer, WebhookEndpointSerializer,
    WebhookLogSerializer, ZapierIntegrationSerializer, IntegrationSyncSerializer
)


class IntegrationProviderViewSet(viewsets.ReadOnlyModelViewSet):
    """ViewSet for available integration providers"""
    queryset = IntegrationProvider.objects.filter(is_active=True)
    serializer_class = IntegrationProviderSerializer
    permission_classes = [permissions.IsAuthenticated]
    
    @action(detail=True, methods=['post'])
    def authorize(self, request, pk=None):
        from .connection_flow import authorize
        return authorize(request, self.get_object())

    @action(detail=False, methods=['get'])
    def by_type(self, request):
        """Get providers grouped by type"""
        providers = {}
        for provider_type, _ in IntegrationProvider.PROVIDER_TYPES:
            providers[provider_type] = IntegrationProviderSerializer(
                self.queryset.filter(provider_type=provider_type),
                many=True
            ).data
        return Response(providers)


class UserIntegrationViewSet(viewsets.ModelViewSet):
    """ViewSet for user's connected integrations"""
    serializer_class = UserIntegrationSerializer
    permission_classes = [permissions.IsAuthenticated]

    def create(self, request, *args, **kwargs):
        return Response({'error': 'Connect a provider through its authorization flow.'}, status=400)

    def update(self, request, *args, **kwargs):
        integration = self.get_object()
        settings = request.data.get('settings')
        if not isinstance(settings, dict):
            return Response({'settings': ['Provide a settings object.']}, status=400)
        integration.settings = settings
        integration.save(update_fields=['settings'])
        return Response(self.get_serializer(integration).data)
    
    def get_queryset(self):
        return UserIntegration.objects.filter(user=self.request.user)
    
    @action(detail=False, methods=['get'])
    def connected(self, request):
        """Get all connected integrations"""
        integrations = self.get_queryset().filter(status='connected')
        return Response(UserIntegrationSerializer(integrations, many=True).data)
    
    @action(detail=True, methods=['post'])
    def disconnect(self, request, pk=None):
        """Disconnect an integration"""
        integration = self.get_object()
        integration.status = 'disconnected'
        integration.access_token = ''
        integration.refresh_token = ''
        integration.save()
        return Response({'status': 'disconnected'})
    
    @action(detail=True, methods=['post'])
    def refresh_token(self, request, pk=None):
        """Refresh OAuth token via the provider's token endpoint"""
        integration = self.get_object()

        if not integration.refresh_token:
            return Response(
                {'error': 'No refresh token available. Please reconnect the integration.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Resolve token endpoint from provider
        provider = integration.provider
        token_url = getattr(provider, 'token_url', None) or self._get_token_url(provider.slug)

        from urllib.parse import urlparse
        from .connection_flow import credentials
        client_id, client_secret = credentials(provider)
        if not token_url or urlparse(token_url).scheme != 'https' or not client_id or not client_secret:
            return Response(
                {'error': 'Token refresh endpoint not configured for this provider.'},
                status=status.HTTP_501_NOT_IMPLEMENTED,
            )

        import requests as http_requests
        try:
            resp = http_requests.post(
                token_url,
                data={
                    'grant_type': 'refresh_token',
                    'refresh_token': integration.refresh_token,
                    'client_id': client_id,
                    'client_secret': client_secret,
                },
                timeout=15,
            )
            resp.raise_for_status()
            token_data = resp.json()
            if not isinstance(token_data, dict) or not isinstance(token_data.get('access_token'), str) or not token_data['access_token']:
                raise ValueError('Invalid token response')

            integration.access_token = token_data['access_token']
            if token_data.get('refresh_token'):
                integration.refresh_token = token_data['refresh_token']
            expires_in = min(max(int(token_data.get('expires_in', 3600)), 1), 31_536_000)
            integration.token_expires = timezone.now() + timezone.timedelta(seconds=expires_in)
            integration.status = 'connected'
            integration.error_message = ''
            integration.save(update_fields=['access_token', 'refresh_token', 'token_expires', 'status', 'error_message'])

            return Response({'status': 'refreshed', 'expires': integration.token_expires})
        except http_requests.HTTPError as exc:
            if exc.response is not None and exc.response.status_code in (400, 401, 403):
                integration.status = 'expired'
                integration.error_message = 'Provider access expired or was revoked. Reconnect this service.'
                integration.save(update_fields=['status', 'error_message'])
                return Response({'error': integration.error_message}, status=status.HTTP_401_UNAUTHORIZED)
            return Response(
                {'error': 'Failed to refresh token. Please retry or reconnect the integration.'},
                status=status.HTTP_502_BAD_GATEWAY,
            )
        except (http_requests.RequestException, ValueError, TypeError):
            return Response(
                {'error': 'Failed to refresh token. Please retry or reconnect the integration.'},
                status=status.HTTP_502_BAD_GATEWAY,
            )

    @staticmethod
    def _get_token_url(slug):
        """Map provider slugs to their OAuth token endpoints."""
        TOKEN_URLS = {
            'google': 'https://oauth2.googleapis.com/token',
            'google-drive': 'https://oauth2.googleapis.com/token',
            'dropbox': 'https://api.dropboxapi.com/oauth2/token',
            'slack': 'https://slack.com/api/oauth.v2.access',
            'notion': 'https://api.notion.com/v1/oauth/token',
            'figma': 'https://www.figma.com/api/oauth/token',
        }
        return TOKEN_URLS.get(slug)
    
    @action(detail=True, methods=['post'])
    def sync(self, request, pk=None):
        """Trigger manual sync"""
        integration = self.get_object()
        
        from .connection_flow import sync_snapshot
        return sync_snapshot(integration, request=request)



class SlackIntegrationViewSet(viewsets.ModelViewSet):
    """ViewSet for Slack integration settings"""
    serializer_class = SlackIntegrationSerializer
    permission_classes = [permissions.IsAuthenticated]
    
    def get_queryset(self):
        return SlackIntegration.objects.filter(
            user_integration__user=self.request.user
        )
    
    @action(detail=True, methods=['post'])
    def send_test_message(self, request, pk=None):
        """Send a test message to Slack"""
        slack = self.get_object()
        
        # In production, use Slack API
        return Response({
            'status': 'sent',
            'channel': slack.notification_channel,
            'message': 'Test notification from Design Platform'
        })
    
    @action(detail=True, methods=['get'])
    def channels(self, request, pk=None):
        """Get available Slack channels"""
        # In production, fetch from Slack API
        return Response({
            'channels': [
                {'id': 'C1234567890', 'name': 'general'},
                {'id': 'C0987654321', 'name': 'design-team'},
            ]
        })


class JiraIntegrationViewSet(viewsets.ModelViewSet):
    """ViewSet for Jira integration settings"""
    serializer_class = JiraIntegrationSerializer
    permission_classes = [permissions.IsAuthenticated]
    
    def get_queryset(self):
        return JiraIntegration.objects.filter(
            user_integration__user=self.request.user
        )
    
    @action(detail=True, methods=['get'])
    def projects(self, request, pk=None):
        """Get available Jira projects"""
        # In production, fetch from Jira API
        return Response({
            'projects': [
                {'key': 'DESIGN', 'name': 'Design Project'},
                {'key': 'WEB', 'name': 'Website Redesign'},
            ]
        })
    
    @action(detail=True, methods=['post'])
    def create_issue(self, request, pk=None):
        """Create a Jira issue"""
        jira = self.get_object()
        
        # In production, create issue via Jira API
        return Response({
            'issue_key': f"{jira.default_project_key}-123",
            'summary': request.data.get('summary'),
            'url': f"{jira.site_url}/browse/{jira.default_project_key}-123"
        })


class AdobeIntegrationViewSet(viewsets.ModelViewSet):
    """ViewSet for Adobe CC integration"""
    serializer_class = AdobeIntegrationSerializer
    permission_classes = [permissions.IsAuthenticated]
    
    def get_queryset(self):
        return AdobeIntegration.objects.filter(
            user_integration__user=self.request.user
        )
    
    @action(detail=True, methods=['get'])
    def libraries(self, request, pk=None):
        """Get CC Libraries"""
        # In production, fetch from Adobe API
        return Response({
            'libraries': [
                {'id': 'lib1', 'name': 'Brand Assets'},
                {'id': 'lib2', 'name': 'Icon Library'},
            ]
        })
    
    @action(detail=True, methods=['post'])
    def export_to_library(self, request, pk=None):
        """Export asset to CC Library"""
        return Response({
            'status': 'exported',
            'library_id': request.data.get('library_id'),
            'asset_id': request.data.get('asset_id')
        })


class GoogleDriveIntegrationViewSet(viewsets.ModelViewSet):
    """ViewSet for Google Drive integration"""
    serializer_class = GoogleDriveIntegrationSerializer
    permission_classes = [permissions.IsAuthenticated]
    
    def get_queryset(self):
        return GoogleDriveIntegration.objects.filter(
            user_integration__user=self.request.user
        )
    
    @action(detail=True, methods=['get'])
    def folders(self, request, pk=None):
        """Get Drive folders"""
        return Response({
            'folders': [
                {'id': 'folder1', 'name': 'Design Projects'},
                {'id': 'folder2', 'name': 'Exports'},
            ]
        })
    
    @action(detail=True, methods=['post'])
    def upload(self, request, pk=None):
        """Upload file to Drive"""
        return Response({
            'status': 'uploaded',
            'file_id': 'gdrive_file_123',
            'web_view_link': 'https://drive.google.com/file/...'
        })


class DropboxIntegrationViewSet(viewsets.ModelViewSet):
    """ViewSet for Dropbox integration"""
    serializer_class = DropboxIntegrationSerializer
    permission_classes = [permissions.IsAuthenticated]
    
    def get_queryset(self):
        return DropboxIntegration.objects.filter(
            user_integration__user=self.request.user
        )


class NotionIntegrationViewSet(viewsets.ModelViewSet):
    """ViewSet for Notion integration"""
    serializer_class = NotionIntegrationSerializer
    permission_classes = [permissions.IsAuthenticated]
    
    def get_queryset(self):
        return NotionIntegration.objects.filter(
            user_integration__user=self.request.user
        )
    
    @action(detail=True, methods=['get'])
    def databases(self, request, pk=None):
        """Get Notion databases"""
        return Response({
            'databases': [
                {'id': 'db1', 'title': 'Project Tracker'},
                {'id': 'db2', 'title': 'Asset Library'},
            ]
        })
    
    @action(detail=True, methods=['post'])
    def create_page(self, request, pk=None):
        """Create a Notion page"""
        return Response({
            'page_id': 'notion_page_123',
            'url': 'https://notion.so/page/...'
        })


class WordPressIntegrationViewSet(viewsets.ModelViewSet):
    """ViewSet for WordPress integration"""
    serializer_class = WordPressIntegrationSerializer
    permission_classes = [permissions.IsAuthenticated]
    
    def get_queryset(self):
        return WordPressIntegration.objects.filter(
            user_integration__user=self.request.user
        )
    
    @action(detail=True, methods=['post'])
    def publish(self, request, pk=None):
        """Publish design to WordPress"""
        wp = self.get_object()
        
        return Response({
            'post_id': 123,
            'url': f"{wp.site_url}/?p=123",
            'status': wp.default_status
        })


class WebhookEndpointViewSet(viewsets.ModelViewSet):
    """ViewSet for webhook management"""
    serializer_class = WebhookEndpointSerializer
    permission_classes = [permissions.IsAuthenticated]
    
    def get_queryset(self):
        return WebhookEndpoint.objects.filter(user=self.request.user)
    
    def perform_create(self, serializer):
        # Generate webhook secret
        secret = secrets.token_hex(32)
        serializer.save(user=self.request.user, secret=secret)
    
    @action(detail=True, methods=['post'])
    def test(self, request, pk=None):
        """Send a test webhook"""
        webhook = self.get_object()
        
        # Create test payload
        payload = {
            'event': 'test',
            'timestamp': timezone.now().isoformat(),
            'message': 'This is a test webhook'
        }
        
        # In production, actually send the webhook
        log = WebhookLog.objects.create(
            webhook=webhook,
            event_type='test',
            payload=payload,
            status='success',
            response_code=200,
            completed_at=timezone.now()
        )
        
        webhook.last_triggered = timezone.now()
        webhook.save()
        
        return Response(WebhookLogSerializer(log).data)
    
    @action(detail=True, methods=['get'])
    def logs(self, request, pk=None):
        """Get webhook logs"""
        webhook = self.get_object()
        logs = webhook.logs.all()[:50]
        return Response(WebhookLogSerializer(logs, many=True).data)
    
    @action(detail=True, methods=['post'])
    def regenerate_secret(self, request, pk=None):
        """Regenerate webhook secret"""
        webhook = self.get_object()
        webhook.secret = secrets.token_hex(32)
        webhook.save()
        
        return Response({'secret': webhook.secret})


class ZapierIntegrationViewSet(viewsets.ModelViewSet):
    """ViewSet for Zapier hooks"""
    serializer_class = ZapierIntegrationSerializer
    permission_classes = [permissions.IsAuthenticated]
    
    def get_queryset(self):
        return ZapierIntegration.objects.filter(user=self.request.user)
    
    def perform_create(self, serializer):
        serializer.save(user=self.request.user)


class IntegrationSyncViewSet(viewsets.ReadOnlyModelViewSet):
    """ViewSet for sync history"""
    serializer_class = IntegrationSyncSerializer
    permission_classes = [permissions.IsAuthenticated]
    
    def get_queryset(self):
        return IntegrationSync.objects.filter(
            user_integration__user=self.request.user
        )





@api_view(['GET'])
@permission_classes([AllowAny])
def oauth_callback(request, provider):
    """Handle OAuth callbacks from providers"""
    from django.shortcuts import get_object_or_404
    from .connection_flow import complete_authorization
    service = get_object_or_404(IntegrationProvider, slug=provider, is_active=True)
    return complete_authorization(request, service)


@api_view(['POST'])
@permission_classes([AllowAny])
def webhook_receiver(request, webhook_id):
    """Receive incoming webhooks from external services"""
    try:
        webhook = WebhookEndpoint.objects.get(id=webhook_id, is_active=True)
    except WebhookEndpoint.DoesNotExist:
        return Response({'error': 'Webhook not found'}, status=404)
    
    # Verify signature if secret is set
    if webhook.secret:
        signature = request.headers.get('X-Webhook-Signature')
        if not signature:
            return Response({'error': 'Webhook signature required'}, status=401)
        if signature:
            expected = hmac.new(
                webhook.secret.encode(),
                request.body,
                hashlib.sha256
            ).hexdigest()
            if not hmac.compare_digest(signature, expected):
                return Response({'error': 'Invalid signature'}, status=401)
    
    # Log the received webhook
    WebhookLog.objects.create(
        webhook=webhook,
        event_type='received',
        payload=request.data,
        status='success'
    )
    
    return Response({'status': 'received'})
