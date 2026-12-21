"""
Signals for automatic analytics tracking
"""
from django.db.models.signals import post_save
from django.contrib.auth.signals import user_logged_in, user_logged_out
from django.dispatch import receiver
from django.utils import timezone
from projects.models import Project, DesignComponent
from ai_services.models import AIGenerationRequest
from .models import UserActivity, ProjectAnalytics, AIUsageMetrics, DailyUsageStats
from decimal import Decimal, InvalidOperation
from .privacy import run_with_product_analytics_consent


@receiver(user_logged_in)
def log_user_login(sender, request, user, **kwargs):
    """Track login as a minimal event; security IP history is stored separately."""
    from teams.models import WorkspaceMembership
    previous_activity = UserActivity.objects.filter(user=user).exclude(
        activity_type__in=('login', 'logout', 'retention_return')
    ).order_by('-timestamp').values_list('timestamp', flat=True).first()

    def record_login_and_retention():
        UserActivity.objects.create(user=user, activity_type='login')
        if previous_activity is None:
            return
        days = (timezone.now() - previous_activity).days
        bucket = '30d' if days >= 30 else '7d' if days >= 7 else '1d' if days >= 1 else None
        if not bucket:
            return
        for workspace_id in WorkspaceMembership.objects.filter(
            user=user, is_active=True, workspace__is_active=True,
        ).values_list('workspace_id', flat=True):
            UserActivity.objects.create(
                user=user,
                activity_type='retention_return',
                metadata={'workspace_id': str(workspace_id), 'day_bucket': bucket},
            )

    run_with_product_analytics_consent(user, record_login_and_retention)


@receiver(user_logged_out)
def log_user_logout(sender, request, user, **kwargs):
    """Track user logout"""
    if user:
        run_with_product_analytics_consent(
            user, lambda: UserActivity.objects.create(user=user, activity_type='logout')
        )


@receiver(post_save, sender=Project)
def track_project_activity(sender, instance, created, **kwargs):
    """Track project creation and updates"""
    if created:
        def record_project_creation():
            UserActivity.objects.create(
                user=instance.user,
                activity_type='project_create',
                metadata={
                    'project_id': instance.id,
                    **({'workspace_id': str(instance.workspace_id)} if instance.workspace_id else {}),
                },
            )
            if not UserActivity.objects.filter(user=instance.user, activity_type='project_create').exclude(metadata__project_id=instance.id).exists():
                UserActivity.objects.create(
                    user=instance.user,
                    activity_type='activation',
                    metadata={
                        'milestone': 'first_project',
                        **({'workspace_id': str(instance.workspace_id)} if instance.workspace_id else {}),
                    },
                )
            ProjectAnalytics.objects.get_or_create(project=instance)
            update_daily_stats(instance.user, 'projects_created')
        run_with_product_analytics_consent(instance.user, record_project_creation)
    else:
        def record_project_update():
            analytics, _ = ProjectAnalytics.objects.get_or_create(project=instance)
            analytics.edit_count += 1
            analytics.last_edited = timezone.now()
            analytics.save()
        run_with_product_analytics_consent(instance.user, record_project_update)


@receiver(post_save, sender=DesignComponent)
def update_project_component_analytics(sender, instance, created, **kwargs):
    """Update project analytics when components are added"""
    def update():
        analytics, _ = ProjectAnalytics.objects.get_or_create(project=instance.project)
        analytics.total_components = instance.project.components.count()
        analytics.ai_generated_components = instance.project.components.filter(ai_generated=True).count()
        analytics.save()
    run_with_product_analytics_consent(instance.project.user, update)


@receiver(post_save, sender=AIGenerationRequest)
def track_ai_usage(sender, instance, created, **kwargs):
    """Track AI generation for usage metrics"""
    if instance.status in ('completed', 'failed'):
            
        tokens_used = instance.tokens_used or 0  # Default to 0 if None
        
        # Create AI usage metric
        service_type = {
            'layout': 'layout_generation', 'logo': 'logo_generation',
            'image': 'image_generation', 'refinement': 'design_refinement',
        }.get(instance.request_type, instance.request_type)
        metric, metric_created = AIUsageMetrics.objects.get_or_create(
            generation_request=instance,
            defaults={
                'user': instance.user,
                'service_type': service_type,
                'tokens_used': tokens_used,
                'estimated_cost': calculate_cost(tokens_used, instance.model_used),
                'model_used': instance.model_used,
                'request_duration_ms': 0,
                'success': instance.status == 'completed',
                'error_message': instance.error_message if instance.status == 'failed' else '',
            },
        )
        if not metric_created or instance.status == 'failed':
            return
        
        # Update daily stats
        update_daily_stats(instance.user, 'ai_generations_count', tokens_used, cost=metric.estimated_cost)



def calculate_cost(tokens, model):
    """Calculate estimated cost based on tokens and model (returns Decimal)."""
    # Use Decimal for all monetary arithmetic to avoid mixing with floats
    pricing = {
        'gpt-4': Decimal('0.00003'),       # $0.03 per 1K tokens
        'gpt-3.5-turbo': Decimal('0.000002'),
        'dall-e-3': Decimal('0.04'),       # $0.04 per image
    }

    model_name = (model or '').lower()

    # Normalize tokens to Decimal
    try:
        token_decimal = Decimal(str(tokens or 0))
    except (InvalidOperation, TypeError):
        token_decimal = Decimal('0')

    for model_key, price in pricing.items():
        if model_key in model_name:
            return (token_decimal / Decimal('1000')) * price

    return Decimal('0')


def update_daily_stats(user, field_name, tokens=None, cost=None):
    """Update or create daily usage stats"""
    today = timezone.now().date()
    def update():
        stats, _ = DailyUsageStats.objects.get_or_create(user=user, date=today)
        current_value = getattr(stats, field_name, 0)
        setattr(stats, field_name, current_value + 1)
        if tokens:
            stats.ai_tokens_used += tokens
        if cost is not None:
            stats.ai_cost += cost
        stats.save()
    run_with_product_analytics_consent(user, update)
