"""Product analytics consent, cleanup and user-deletion handling."""
from django.contrib.auth.models import User
from django.db import transaction
from django.db.models.signals import pre_delete
from django.dispatch import receiver


def run_with_product_analytics_consent(user, operation):
    """Serialize optional analytics writes against the user's opt-out purge."""
    from accounts.models import UserPreferences

    with transaction.atomic():
        preferences, _ = UserPreferences.objects.select_for_update().get_or_create(user=user)
        if preferences.product_analytics_opt_out:
            return False
        operation()
        return True


def purge_product_analytics(user):
    """Delete user-level product analytics while keeping billing usage intact."""
    from analytics.models import (
        DailyUsageStats, FeatureUsage, ProjectAnalytics, SearchQuery, UserActivity,
    )
    from analytics.advanced_analytics_models import ReportExecution, UserActivityLog
    from analytics.realtime_models import DesignSession
    session_ids = list(DesignSession.objects.filter(user=user).values_list('id', flat=True))
    DesignSession.objects.filter(user=user).delete()  # interactions/conversions cascade
    UserActivity.objects.filter(user=user).delete()
    DailyUsageStats.objects.filter(user=user).delete()
    FeatureUsage.objects.filter(user=user).delete()
    SearchQuery.objects.filter(user=user).delete()
    UserActivityLog.objects.filter(user=user).delete()
    from django.db.models import Count
    from design_analytics.models import ComponentUsage, UsageEvent
    contributed_components = UsageEvent.objects.filter(user=user, event_type='insert').values(
        'design_system_id', 'component_id',
    ).annotate(count=Count('id'))
    for contribution in contributed_components:
        aggregate = ComponentUsage.objects.filter(
            design_system_id=contribution['design_system_id'], component_id=contribution['component_id'],
        ).first()
        if not aggregate:
            continue
        remaining = UsageEvent.objects.filter(
            design_system_id=contribution['design_system_id'],
            component_id=contribution['component_id'], event_type='insert',
        ).exclude(user=user)
        latest = remaining.order_by('-created_at').first()
        aggregate.usage_count = max(0, aggregate.usage_count - contribution['count'])
        aggregate.project_count = remaining.exclude(project_id__isnull=True).values('project_id').distinct().count()
        aggregate.last_used_at = latest.created_at if latest else None
        aggregate.last_used_by_id = latest.user_id if latest else None
        aggregate.last_used_in_project_id = latest.project_id if latest else None
        aggregate.save(update_fields=[
            'usage_count', 'project_count', 'last_used_at', 'last_used_by',
            'last_used_in_project', 'updated_at',
        ])
    UsageEvent.objects.filter(user=user).delete()
    ProjectAnalytics.objects.filter(project__user=user).delete()
    # Executions contain generated snapshots/files; definitions remain as reusable settings.
    ReportExecution.objects.filter(report__user=user).delete()
    from analytics.realtime_models import RealtimeAnalyticsReport
    RealtimeAnalyticsReport.objects.filter(user=user).update(error_message='', completed_at=None, status='pending')
    for report in RealtimeAnalyticsReport.objects.filter(user=user).exclude(file=''):
        if report.file:
            report.file.delete(save=False)
    return {'sessions_deleted': len(session_ids)}


@receiver(pre_delete, sender=User)
def purge_user_sessions_before_account_deletion(sender, instance, **kwargs):
    # A few telemetry foreign keys use SET_NULL for historic aggregation; purge
    # those rows before deletion can anonymize the subject.
    purge_product_analytics(instance)
