"""
Analytics API Views and Endpoints
"""
from rest_framework import viewsets, status
from rest_framework.decorators import api_view, permission_classes, action
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated
from django.utils import timezone
from django.db.models import Sum, Count, Avg, FloatField, Case, When
from datetime import timedelta
from .models import UserActivity, ProjectAnalytics, AIUsageMetrics, DailyUsageStats
from .serializers import (
    UserActivitySerializer,
    ProjectAnalyticsSerializer,
    AIUsageMetricsSerializer,
    DailyUsageStatsSerializer
)
from .event_schema import TrackActivitySerializer
from .privacy import run_with_product_analytics_consent


class UserActivityViewSet(viewsets.ReadOnlyModelViewSet):
    """View user activity history"""
    serializer_class = UserActivitySerializer
    permission_classes = [IsAuthenticated]
    
    def get_queryset(self):
        return UserActivity.objects.filter(user=self.request.user)
    
    @action(detail=False, methods=['get'])
    def recent(self, request):
        """Get recent activities (last 24 hours)"""
        cutoff = timezone.now() - timedelta(hours=24)
        activities = UserActivity.objects.filter(
            user=request.user,
            timestamp__gte=cutoff
        )[:50]
        serializer = self.get_serializer(activities, many=True)
        return Response(serializer.data)


class AIUsageMetricsViewSet(viewsets.ReadOnlyModelViewSet):
    """View AI usage metrics"""
    serializer_class = AIUsageMetricsSerializer
    permission_classes = [IsAuthenticated]
    
    def get_queryset(self):
        return AIUsageMetrics.objects.filter(user=self.request.user)
    
    @action(detail=False, methods=['get'])
    def summary(self, request):
        """Get usage summary"""
        # Get time period from query params (default: last 30 days)
        try:
            days = int(request.query_params.get('days', 30))
        except (TypeError, ValueError):
            return Response({'error': 'days must be an integer between 1 and 365'}, status=400)
        if not 1 <= days <= 365:
            return Response({'error': 'days must be an integer between 1 and 365'}, status=400)
        cutoff = timezone.now() - timedelta(days=days)
        
        metrics = AIUsageMetrics.objects.filter(
            user=request.user,
            timestamp__gte=cutoff
        )
        
        summary = metrics.aggregate(
            total_requests=Count('id'),
            total_tokens=Sum('tokens_used', default=0),
            total_cost=Sum('estimated_cost', default=0),
            success_rate=Avg(Case(When(success=True, then=1.0), default=0.0, output_field=FloatField())),
        )
        
        # Break down by service type
        by_service = {}
        services = {choice[0] for choice in AIUsageMetrics._meta.get_field('service_type').choices}
        services.update(metrics.values_list('service_type', flat=True).distinct())
        for service in sorted(services):
            service_metrics = metrics.filter(service_type=service).aggregate(
                count=Count('id'),
                tokens=Sum('tokens_used', default=0),
                cost=Sum('estimated_cost', default=0),
            )
            by_service[service] = service_metrics
        
        return Response({
            'period_days': days,
            'summary': summary,
            'by_service': by_service,
        })


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def dashboard_stats(request):
    """
    Get comprehensive dashboard statistics
    """
    user = request.user
    
    # Time ranges
    now = timezone.now()
    today = now.date()
    week_ago = now - timedelta(days=7)
    month_ago = now - timedelta(days=30)
    
    # Project stats
    from projects.models import Project
    total_projects = Project.objects.filter(user=user).count()
    projects_this_week = Project.objects.filter(user=user, created_at__gte=week_ago).count()
    projects_this_month = Project.objects.filter(user=user, created_at__gte=month_ago).count()
    
    # AI usage stats
    ai_usage_today = AIUsageMetrics.objects.filter(user=user, timestamp__gte=today).aggregate(
        requests=Count('id'),
        tokens=Sum('tokens_used', default=0),
        cost=Sum('estimated_cost', default=0),
    )
    
    ai_usage_month = AIUsageMetrics.objects.filter(user=user, timestamp__gte=month_ago).aggregate(
        requests=Count('id'),
        tokens=Sum('tokens_used', default=0),
        cost=Sum('estimated_cost', default=0),
    )
    
    # Activity stats
    activities_today = UserActivity.objects.filter(user=user, timestamp__gte=today).count()
    activities_week = UserActivity.objects.filter(user=user, timestamp__gte=week_ago).count()
    
    # Daily stats for charts (last 30 days)
    daily_stats = DailyUsageStats.objects.filter(
        user=user,
        date__gte=(today - timedelta(days=30))
    ).order_by('date')
    
    # Asset usage
    from assets.models import Asset
    total_assets = Asset.objects.filter(user=user).count()
    storage_used = Asset.objects.filter(user=user).aggregate(
        total=Sum('file_size')
    )['total'] or 0
    from asset_management.models import EnhancedAsset
    managed_assets = EnhancedAsset.objects.filter(user=user)
    total_assets += managed_assets.count()
    storage_used += managed_assets.aggregate(total=Sum('file_size'))['total'] or 0
    
    from accounts.models import UserPreferences
    privacy, _ = UserPreferences.objects.get_or_create(user=user)
    response_data = {
        'privacy': {
            'product_analytics_opt_out': privacy.product_analytics_opt_out,
            'product_analytics_source': 'saved activity events and daily project summaries',
            'billing_usage_retained': True,
        },
        'projects': {
            'total': total_projects,
            'this_week': projects_this_week,
            'this_month': projects_this_month,
        },
        'ai_usage': {
            'today': ai_usage_today,
            'this_month': ai_usage_month,
        },
        'activity': {
            'today': activities_today,
            'this_week': activities_week,
        },
        'assets': {
            'total': total_assets,
            'storage_bytes': storage_used,
            'storage_mb': round(storage_used / (1024 * 1024), 2) if storage_used else 0,
        },
        'daily_chart_data': DailyUsageStatsSerializer(daily_stats, many=True).data,
    }
    
    return Response(response_data)


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def project_analytics(request, project_id):
    """
    Get detailed analytics for a specific project
    """
    from projects.models import Project
    
    try:
        project = Project.objects.get(id=project_id, user=request.user)
    except Project.DoesNotExist:
        return Response(
            {'error': 'Project not found'},
            status=status.HTTP_404_NOT_FOUND
        )
    
    from accounts.models import UserPreferences
    preferences, _ = UserPreferences.objects.get_or_create(user=request.user)
    if preferences.product_analytics_opt_out:
        return Response({
            'analytics': None, 'recent_activities': [], 'ai_generations': AIUsageMetrics.objects.filter(
                user=request.user, project=project,
            ).count(),
            'product_analytics_opt_out': True,
        })

    analytics, created = ProjectAnalytics.objects.get_or_create(project=project)
    
    # Get activity timeline
    activities = UserActivity.objects.filter(
        user=request.user,
        metadata__project_id=project_id
    ).order_by('-timestamp')[:20]
    
    # Get AI generations for this project
    ai_generations = AIUsageMetrics.objects.filter(
        user=request.user,
        project=project
    ).count()
    
    return Response({
        'analytics': ProjectAnalyticsSerializer(analytics).data,
        'recent_activities': UserActivitySerializer(activities, many=True).data,
        'ai_generations': ai_generations,
    })


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def track_activity(request):
    """
    Manually track custom activities
    
    POST /api/analytics/track/
    {
        "activity_type": "project_export",
        "metadata": {"project_id": 123, "format": "pdf"}
    }
    """
    serializer = TrackActivitySerializer(data=request.data)
    if not serializer.is_valid():
        return Response({
            'error': 'activity_event_invalid',
            'details': serializer.errors,
            'trace_id': request.META.get('HTTP_X_REQUEST_ID'),
        }, status=status.HTTP_400_BAD_REQUEST)

    event_type = serializer.validated_data['activity_type']
    metadata = dict(serializer.validated_data.get('metadata', {}))
    project_id = metadata.get('project_id')
    workspace_id = metadata.get('workspace_id')
    trace_id = request.META.get('HTTP_X_REQUEST_ID')
    if project_id is not None:
        from projects.models import Project
        from projects.object_access import can, filter_visible_projects, denial_http_status, decide
        project = filter_visible_projects(Project.objects.all(), request.user).filter(pk=project_id).first()
        if not project:
            return Response({'error': 'Project not found', 'code': 'object_not_found', 'trace_id': trace_id}, status=404)
        required_action = {
            'project_update': 'edit', 'design_edit': 'edit',
            'project_delete': 'delete', 'project_export': 'export',
            'collaboration_invite': 'manage_collaborators',
            'brand_component_reuse': 'edit',
        }.get(event_type, 'view')
        if not can(request.user, project, required_action):
            decision = decide(request.user, project, required_action)
            return Response(decision.as_error_body(trace_id), status=denial_http_status(decision))
        actual_workspace_id = str(project.workspace_id) if project.workspace_id else None
        if workspace_id and workspace_id != actual_workspace_id:
            return Response({'error': 'Workspace scope does not match project', 'code': 'invalid_scope', 'trace_id': trace_id}, status=404)
        if actual_workspace_id:
            metadata['workspace_id'] = actual_workspace_id
    elif workspace_id:
        from teams.models import WorkspaceMembership
        membership = WorkspaceMembership.objects.filter(
            workspace_id=workspace_id, workspace__is_active=True,
            user=request.user, is_active=True,
        ).exists()
        if not membership:
            return Response({'error': 'Workspace not found', 'code': 'invalid_scope', 'trace_id': trace_id}, status=404)

    result = {}
    def create_event():
        defaults = {
            'activity_type': serializer.validated_data['activity_type'],
            'metadata': metadata,
            'duration_ms': serializer.validated_data.get('duration_ms'),
        }
        key = serializer.validated_data.get('idempotency_key')
        if key:
            result['activity'], result['created'] = UserActivity.objects.get_or_create(
                user=request.user, idempotency_key=key, defaults=defaults,
            )
            existing = result['activity']
            result['key_conflict'] = not result['created'] and (
                existing.activity_type != defaults['activity_type'] or existing.metadata != defaults['metadata']
                or existing.duration_ms != defaults['duration_ms']
            )
        else:
            result['activity'] = UserActivity.objects.create(user=request.user, **defaults)
            result['created'] = True

    accepted = run_with_product_analytics_consent(request.user, create_event)
    if not accepted:
        return Response({
            'accepted': False,
            'reason': 'product_analytics_opt_out',
            'trace_id': trace_id,
        }, status=status.HTTP_202_ACCEPTED)
    if result.get('key_conflict'):
        return Response({
            'error': 'idempotency_key_reused',
            'code': 'idempotency_key_conflict',
            'trace_id': trace_id,
        }, status=status.HTTP_409_CONFLICT)
    activity = result['activity']
    return Response({
        'accepted': True,
        'id': activity.id,
        'activity_type': activity.activity_type,
        'timestamp': activity.timestamp,
        'trace_id': trace_id,
    }, status=status.HTTP_201_CREATED if result['created'] else status.HTTP_200_OK)
