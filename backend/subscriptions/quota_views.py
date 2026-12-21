"""
AI Quota Management API Views and Serializers
"""
from rest_framework import viewsets, status
from rest_framework.decorators import api_view, permission_classes, action
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated
from rest_framework import serializers
from .quota_models import AIUsageQuota, AIUsageRecord, BudgetAlert, AIModelPricing
from .quota_service import QuotaService


# ============================================
# SERIALIZERS
# ============================================

class AIUsageQuotaSerializer(serializers.ModelSerializer):
    """Serializer for AI usage quota — opaque credits, no provider USD prices."""
    requests_remaining = serializers.ReadOnlyField()
    tokens_remaining = serializers.ReadOnlyField()
    credits_remaining = serializers.ReadOnlyField()
    success_rate = serializers.ReadOnlyField()
    is_request_limit_reached = serializers.ReadOnlyField()
    is_credits_exhausted = serializers.ReadOnlyField()
    
    class Meta:
        model = AIUsageQuota
        fields = [
            'id', 'period_start', 'period_end',
            'ai_requests_used', 'ai_requests_limit', 'requests_remaining',
            'ai_tokens_used', 'ai_tokens_limit', 'tokens_remaining',
            'image_generations_used', 'image_generations_limit',
            'credits_used', 'credits_reserved', 'credits_limit', 'credits_remaining',
            'successful_requests', 'failed_requests', 'success_rate',
            'is_request_limit_reached', 'is_credits_exhausted',
            'created_at', 'updated_at',
        ]
        read_only_fields = [
            'id', 'ai_requests_used', 'ai_tokens_used', 
            'image_generations_used', 'credits_used', 'credits_reserved',
            'successful_requests', 'failed_requests',
            'created_at', 'updated_at',
        ]


class AIUsageRecordSerializer(serializers.ModelSerializer):
    """Serializer for AI usage records (no raw cost/price fields)."""
    total_tokens = serializers.ReadOnlyField()
    request_type_display = serializers.CharField(source='get_request_type_display', read_only=True)
    
    class Meta:
        model = AIUsageRecord
        fields = [
            'id', 'request_type', 'request_type_display', 'model',
            'input_tokens', 'output_tokens', 'total_tokens',
            'images_generated', 'success', 'error_message',
            'latency_ms', 'project_id', 'prompt_preview',
            'metadata', 'created_at',
        ]
        read_only_fields = ['id', 'created_at']


class BudgetAlertSerializer(serializers.ModelSerializer):
    """Serializer for budget alerts."""
    alert_type_display = serializers.CharField(source='get_alert_type_display', read_only=True)
    
    class Meta:
        model = BudgetAlert
        fields = [
            'id', 'alert_type', 'alert_type_display',
            'threshold_percent', 'spending_limit',
            'email_enabled', 'push_enabled',
            'is_active', 'last_triggered',
            'created_at', 'updated_at',
        ]
        read_only_fields = ['id', 'last_triggered', 'created_at', 'updated_at']


class QuotaCheckSerializer(serializers.Serializer):
    """Serializer for quota check requests."""
    request_type = serializers.CharField(required=True)
    dry_run = serializers.BooleanField(default=False)


class UsageSummarySerializer(serializers.Serializer):
    """Serializer for usage summary."""
    period = serializers.ChoiceField(
        choices=['day', 'week', 'month', 'year'],
        default='month'
    )


class AIModelPricingSerializer(serializers.ModelSerializer):
    """Serializer for AI model pricing."""
    
    class Meta:
        model = AIModelPricing
        fields = [
            'id', 'model_name', 'display_name',
            'input_cost_per_1k', 'output_cost_per_1k', 'cost_per_image',
            'max_tokens', 'supports_images', 'supports_vision',
            'is_active',
        ]


# ============================================
# VIEWS
# ============================================

class AIUsageQuotaViewSet(viewsets.ReadOnlyModelViewSet):
    """ViewSet for viewing AI usage quotas."""
    serializer_class = AIUsageQuotaSerializer
    permission_classes = [IsAuthenticated]
    
    def get_queryset(self):
        return AIUsageQuota.objects.filter(user=self.request.user)
    
    @action(detail=False, methods=['get'])
    def current(self, request):
        """Get current month's quota."""
        service = QuotaService(request.user)
        quota = service.get_current_quota()
        serializer = self.get_serializer(quota)
        return Response(serializer.data)
    
    @action(detail=False, methods=['post'])
    def check(self, request):
        """
        Check if a request would be allowed.
        
        POST /api/v1/subscriptions/quotas/check/
        Body: {"request_type": "layout_generation", "dry_run": true}
        """
        serializer = QuotaCheckSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        
        service = QuotaService(request.user)
        result = service.check_quota(
            request_type=serializer.validated_data['request_type'],
            dry_run=serializer.validated_data['dry_run']
        )
        
        return Response(result)


class AIUsageRecordViewSet(viewsets.ReadOnlyModelViewSet):
    """ViewSet for viewing AI usage records."""
    serializer_class = AIUsageRecordSerializer
    permission_classes = [IsAuthenticated]
    filterset_fields = ['request_type', 'model', 'success']
    
    def get_queryset(self):
        queryset = AIUsageRecord.objects.filter(user=self.request.user)
        
        # Filter by date range
        start_date = self.request.query_params.get('start_date')
        end_date = self.request.query_params.get('end_date')
        
        if start_date:
            queryset = queryset.filter(created_at__date__gte=start_date)
        if end_date:
            queryset = queryset.filter(created_at__date__lte=end_date)
        
        return queryset


class BudgetAlertViewSet(viewsets.ModelViewSet):
    """ViewSet for managing budget alerts."""
    serializer_class = BudgetAlertSerializer
    permission_classes = [IsAuthenticated]
    
    def get_queryset(self):
        return BudgetAlert.objects.filter(user=self.request.user)
    
    def perform_create(self, serializer):
        serializer.save(user=self.request.user)


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def usage_summary(request):
    """
    Get usage summary for a given period.
    
    GET /api/v1/subscriptions/quota/usage-summary/?period=month
    """
    serializer = UsageSummarySerializer(data=request.query_params)
    if not serializer.is_valid():
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
    
    service = QuotaService(request.user)
    summary = service.get_usage_summary(
        period=serializer.validated_data.get('period', 'month')
    )
    
    return Response(summary)


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def quota_dashboard(request):
    """
    Get comprehensive quota dashboard data.
    
    GET /api/v1/subscriptions/quota/dashboard/
    """
    service = QuotaService(request.user)
    quota = service.get_current_quota()
    
    # Get usage breakdown
    month_summary = service.get_usage_summary('month')
    week_summary = service.get_usage_summary('week')
    
    # Get recent records
    recent_records = AIUsageRecord.objects.filter(
        user=request.user
    ).order_by('-created_at')[:10]
    
    # Get alerts
    alerts = BudgetAlert.objects.filter(
        user=request.user,
        is_active=True
    )
    
    def _strip_cost(summary):
        """Remove internal USD aggregates from client payload."""
        out = dict(summary)
        totals = dict(out.get('totals') or {})
        totals.pop('cost', None)
        out['totals'] = totals
        by_type = {}
        for k, v in (out.get('by_type') or {}).items():
            row = dict(v)
            row.pop('cost', None)
            by_type[k] = row
        out['by_type'] = by_type
        return out

    return Response({
        'quota': AIUsageQuotaSerializer(quota).data,
        'monthly_summary': _strip_cost(month_summary),
        'weekly_summary': _strip_cost(week_summary),
        'recent_usage': AIUsageRecordSerializer(recent_records, many=True).data,
        'active_alerts': BudgetAlertSerializer(alerts, many=True).data,
        'recommendations': _get_usage_recommendations(quota, month_summary),
        'credits': {
            'remaining': quota.credits_remaining,
            'limit': quota.credits_limit,
            'used': quota.credits_used,
            'reserved': quota.credits_reserved,
        },
    })


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def cost_estimate(request):
    """
    Estimate cost for a series of AI operations.
    
    GET /api/v1/subscriptions/quota/estimate/?operations=layout_generation,image_generation,color_palette
    """
    operations = request.query_params.get('operations', '').split(',')
    operations = [op.strip() for op in operations if op.strip()]
    
    if not operations:
        return Response(
            {'error': 'No operations specified'},
            status=status.HTTP_400_BAD_REQUEST
        )
    
    from .abuse_limits import credits_for

    service = QuotaService(request.user)
    estimates = []
    total_credits = 0
    total_tokens = 0
    
    for operation in operations:
        result = service.check_quota(operation, dry_run=True)
        needed = credits_for(operation)
        estimates.append({
            'operation': operation,
            'credits_this_request': needed,
            'estimated_tokens': result['estimated_tokens'],
        })
        total_credits += needed
        total_tokens += result['estimated_tokens']
    
    quota = service.get_current_quota()
    
    return Response({
        'operations': estimates,
        'total_estimated_credits': total_credits,
        'total_estimated_tokens': total_tokens,
        'credits_remaining': quota.credits_remaining,
        'tokens_remaining': quota.tokens_remaining,
        'within_credit_limit': (
            total_credits <= quota.credits_remaining
            if quota.credits_limit > 0 else True
        ),
        'within_token_limit': total_tokens <= quota.tokens_remaining if quota.ai_tokens_limit > 0 else True,
    })


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def ai_model_pricing(request):
    """
    Model capability listing — pricing numbers omitted from public clients.
    
    GET /api/v1/subscriptions/quota/pricing/
    """
    models = AIModelPricing.objects.filter(is_active=True)
    # Opaque: expose capability flags only (no USD rates)
    data = [
        {
            'id': m.id,
            'model_name': m.model_name,
            'display_name': m.display_name,
            'max_tokens': m.max_tokens,
            'supports_images': m.supports_images,
            'supports_vision': m.supports_vision,
            'is_active': m.is_active,
        }
        for m in models
    ]
    return Response(data)


def _get_usage_recommendations(quota, summary):
    """Generate usage recommendations based on patterns."""
    recommendations = []
    
    # High usage warning
    if quota.ai_requests_limit > 0:
        usage_percent = (quota.ai_requests_used / quota.ai_requests_limit) * 100
        if usage_percent > 80:
            recommendations.append({
                'type': 'warning',
                'title': 'High Usage Alert',
                'message': f"You've used {usage_percent:.0f}% of your monthly AI requests. Consider upgrading your plan.",
                'action': 'upgrade_plan'
            })
    
    if quota.credits_limit > 0:
        credit_pct = (quota.credits_used / quota.credits_limit) * 100
        if credit_pct > 80:
            recommendations.append({
                'type': 'warning',
                'title': 'Credit Usage Alert',
                'message': f"You've used {credit_pct:.0f}% of your monthly AI credits.",
                'action': 'upgrade_plan',
            })

    # Low success rate
    if quota.success_rate < 90 and (quota.successful_requests + quota.failed_requests) > 5:
        recommendations.append({
            'type': 'warning',
            'title': 'Low Success Rate',
            'message': f"Your AI request success rate is {quota.success_rate:.1f}%. Check your prompts or inputs.",
            'action': 'view_failed_requests'
        })
    
    return recommendations
