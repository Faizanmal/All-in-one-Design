"""Account-scoped export and deletion endpoints for optional product analytics."""
from django.db import transaction
from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from .event_schema import METADATA_FIELDS, SENSITIVE_KEYS, TrackActivitySerializer
from .models import AIUsageMetrics, DailyUsageStats, FeatureUsage, SearchQuery, UserActivity
from .advanced_analytics_models import UserActivityLog
from .realtime_models import DesignSession
from design_analytics.models import UsageEvent


def _safe_event_metadata(activity_type, metadata):
    schema = METADATA_FIELDS.get(activity_type, {})
    safe = {
        key: value for key, value in (metadata or {}).items()
        if key in schema and key.strip().lower().replace('-', '_') not in SENSITIVE_KEYS
    }
    serializer = TrackActivitySerializer(data={'activity_type': activity_type, 'metadata': safe})
    return serializer.validated_data['metadata'] if serializer.is_valid() else {}


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def export_product_analytics(request):
    trace_id = request.META.get('HTTP_X_REQUEST_ID')
    payload = {
        'schema_version': 1,
        'exported_at': timezone.now().isoformat(),
        'privacy': {'product_analytics_opt_out': request.user.preferences.product_analytics_opt_out},
        'events': [
            {
                'activity_type': row.activity_type,
                'timestamp': row.timestamp.isoformat(),
                'metadata': _safe_event_metadata(row.activity_type, row.metadata),
                'duration_ms': row.duration_ms,
            }
            for row in UserActivity.objects.filter(user=request.user).order_by('timestamp')
        ],
        'daily_summaries': list(
            DailyUsageStats.objects.filter(user=request.user).order_by('date').values(
                'date', 'projects_created', 'projects_edited', 'projects_exported',
                'ai_generations_count', 'assets_uploaded', 'storage_used_bytes',
            )
        ),
        'activity_log': list(
            UserActivityLog.objects.filter(user=request.user).order_by('created_at').values(
                'action_type', 'project_id', 'duration', 'created_at',
            )
        ),
        'feature_usage': list(
            FeatureUsage.objects.filter(user=request.user).values(
                'feature_name', 'feature_category', 'usage_count', 'last_used',
            )
        ),
        'search_activity': list(
            SearchQuery.objects.filter(user=request.user).order_by('timestamp').values(
                'search_type', 'results_count', 'response_time_ms', 'timestamp',
            )
        ),
        'billing_ai_usage': list(
            AIUsageMetrics.objects.filter(user=request.user).order_by('timestamp').values(
                'service_type', 'tokens_used', 'estimated_cost', 'success', 'timestamp',
            )
        ),
        'design_system_usage': list(
            UsageEvent.objects.filter(user=request.user).order_by('created_at').values(
                'design_system_id', 'event_type', 'project_id', 'created_at',
            )
        ),
        'realtime_sessions': list(
            DesignSession.objects.filter(user=request.user).order_by('started_at').values(
                'project_id', 'session_id', 'started_at', 'ended_at', 'total_duration',
                'click_count', 'scroll_depth',
            )
        ),
    }
    response = Response(payload, status=status.HTTP_200_OK)
    response['Content-Disposition'] = 'attachment; filename="product-analytics.json"'
    if trace_id:
        response['X-Request-ID'] = trace_id
    return response


@api_view(['DELETE'])
@permission_classes([IsAuthenticated])
def delete_product_analytics(request):
    from accounts.models import UserPreferences
    from .privacy import purge_product_analytics

    trace_id = request.META.get('HTTP_X_REQUEST_ID')
    with transaction.atomic():
        preferences = UserPreferences.objects.select_for_update().get(user=request.user)
        preferences.product_analytics_opt_out = True
        preferences.save(update_fields=['product_analytics_opt_out'])
        deleted = purge_product_analytics(request.user)
    response = Response({
        'deleted': True,
        'product_analytics_opt_out': True,
        'sessions_deleted': deleted['sessions_deleted'],
        'billing_usage_retained': True,
        'trace_id': trace_id,
    }, status=status.HTTP_200_OK)
    return response
