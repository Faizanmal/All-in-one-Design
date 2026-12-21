import pytest
from analytics.models import AIUsageMetrics, DailyUsageStats, ProjectAnalytics, UserActivity
from projects.models import Project
from rest_framework import status


@pytest.mark.django_db
def test_event_schema_rejects_sensitive_and_unknown_metadata_without_writing(auth_client, user):
    before = UserActivity.objects.filter(user=user).count()
    invalid = auth_client.post('/api/v1/analytics/track/', {
        'activity_type': 'project_export',
        'metadata': {'format': 'pdf', 'nested': {'prompt': 'private design prompt'}},
    }, format='json', HTTP_X_REQUEST_ID='analytics-test-123')
    unknown = auth_client.post('/api/v1/analytics/track/', {
        'activity_type': 'project_export', 'metadata': {'format': 'pdf', 'document_name': 'Private'},
    }, format='json')
    bogus = auth_client.post('/api/v1/analytics/track/', {
        'activity_type': 'project_export', 'metadata': {'format': 'html'},
    }, format='json')
    missing = auth_client.post('/api/v1/analytics/track/', {'metadata': {}}, format='json')
    assert invalid.status_code == status.HTTP_400_BAD_REQUEST
    assert invalid.data['trace_id'] == 'analytics-test-123'
    assert unknown.status_code == status.HTTP_400_BAD_REQUEST
    assert bogus.status_code == status.HTTP_400_BAD_REQUEST
    assert missing.status_code == status.HTTP_400_BAD_REQUEST
    assert UserActivity.objects.filter(user=user).count() == before


@pytest.mark.django_db
def test_valid_event_is_allowlisted_and_traceable(auth_client, user):
    response = auth_client.post('/api/v1/analytics/track/', {
        'activity_type': 'project_export', 'metadata': {'format': 'pdf'}, 'duration_ms': 20,
    }, format='json', HTTP_X_REQUEST_ID='safe-event-456', REMOTE_ADDR='203.0.113.4', HTTP_USER_AGENT='private-browser')
    event = UserActivity.objects.get(user=user)
    assert response.status_code == status.HTTP_201_CREATED
    assert response.data['trace_id'] == 'safe-event-456'
    assert event.metadata == {'format': 'pdf'}
    assert event.ip_address is None
    assert event.user_agent == ''


@pytest.mark.django_db
def test_event_retry_with_same_idempotency_key_does_not_duplicate(auth_client, user):
    payload = {'activity_type': 'activation', 'metadata': {'milestone': 'first_project'}, 'idempotency_key': 'first-project-activation'}
    first = auth_client.post('/api/v1/analytics/track/', payload, format='json')
    second = auth_client.post('/api/v1/analytics/track/', payload, format='json')
    assert first.status_code == status.HTTP_201_CREATED
    assert second.status_code == status.HTTP_200_OK
    assert second.data['id'] == first.data['id']
    assert UserActivity.objects.filter(user=user, idempotency_key='first-project-activation').count() == 1
    conflict = auth_client.post('/api/v1/analytics/track/', {
        'activity_type': 'activation', 'metadata': {'milestone': 'first_export'}, 'idempotency_key': 'first-project-activation',
    }, format='json')
    assert conflict.status_code == status.HTTP_409_CONFLICT


@pytest.mark.django_db
def test_opt_out_purges_optional_analytics_but_retains_billing_usage(auth_client, user):
    project = Project.objects.create(user=user, name='Private design', design_data={'vector_paths': [{'id': 'keep'}]})
    UserActivity.objects.create(user=user, activity_type='project_export', metadata={'format': 'pdf'})
    DailyUsageStats.objects.create(user=user, date='2026-11-29', projects_created=1)
    ProjectAnalytics.objects.filter(project=project).update(view_count=4)
    usage = AIUsageMetrics.objects.create(user=user, service_type='layout_generation', model_used='test', request_duration_ms=1, tokens_used=12)

    response = auth_client.patch('/api/v1/auth/preferences/', {'product_analytics_opt_out': True}, format='json')
    assert response.status_code == status.HTTP_200_OK
    assert not UserActivity.objects.filter(user=user).exists()
    assert not DailyUsageStats.objects.filter(user=user).exists()
    assert not ProjectAnalytics.objects.filter(project=project).exists()
    assert AIUsageMetrics.objects.filter(pk=usage.pk).exists()

    rejected = auth_client.post('/api/v1/analytics/track/', {'activity_type': 'project_export', 'metadata': {'format': 'pdf'}}, format='json')
    dashboard = auth_client.get('/api/v1/analytics/dashboard/')
    assert rejected.status_code == status.HTTP_202_ACCEPTED
    assert rejected.data['accepted'] is False
    assert dashboard.data['privacy']['product_analytics_opt_out'] is True
    assert dashboard.data['privacy']['billing_usage_retained'] is True


@pytest.mark.django_db
def test_opt_out_retracts_user_contribution_from_brand_reuse_aggregate(auth_client, user, django_user_model):
    from design_analytics.models import ComponentUsage, UsageEvent
    from design_systems.models import DesignSystem
    other = django_user_model.objects.create_user(username='brand-reuse-other', password='pw')
    project = Project.objects.create(user=user, name='Optout project')
    other_project = Project.objects.create(user=other, name='Other project')
    system = DesignSystem.objects.create(user=user, name='Shared system')
    UsageEvent.objects.create(design_system=system, user=user, project=project, event_type='insert', component_id='cmp-opaque')
    other_event = UsageEvent.objects.create(design_system=system, user=other, project=other_project, event_type='insert', component_id='cmp-opaque')
    aggregate = ComponentUsage.objects.create(
        design_system=system, component_id='cmp-opaque', component_name='cmp-opaque',
        usage_count=2, project_count=2, last_used_by=other,
    )
    response = auth_client.patch('/api/v1/auth/preferences/', {'product_analytics_opt_out': True}, format='json')
    aggregate.refresh_from_db()
    assert response.status_code == status.HTTP_200_OK
    assert not UsageEvent.objects.filter(user=user).exists()
    assert UsageEvent.objects.filter(pk=other_event.pk).exists()
    assert aggregate.usage_count == 1
    assert aggregate.project_count == 1
    assert aggregate.last_used_by_id == other.id


def test_design_system_tracking_contract_rejects_sensitive_details():
    from design_analytics.serializers import TrackUsageSerializer
    from uuid import uuid4
    serializer = TrackUsageSerializer(data={
        'design_system_id': str(uuid4()),
        'event_type': 'insert',
        'component_id': 'opaque-component-12',
        'metadata': {'prompt': 'private draft content'},
    })
    assert not serializer.is_valid()
    assert 'metadata' in serializer.errors


@pytest.mark.django_db
def test_project_analytics_is_account_scoped(auth_client, user, django_user_model):
    other = django_user_model.objects.create_user(username='analytics-other', password='pw')
    project = Project.objects.create(user=other, name='Other account')
    response = auth_client.get(f'/api/v1/analytics/projects/{project.id}/')
    assert response.status_code == status.HTTP_404_NOT_FOUND
    denied_event = auth_client.post('/api/v1/analytics/track/', {
        'activity_type': 'project_export', 'metadata': {'project_id': project.id, 'format': 'pdf'},
    }, format='json')
    assert denied_event.status_code == status.HTTP_404_NOT_FOUND
    denied_log = auth_client.post('/api/v1/analytics/activity-logs/', {
        'action_type': 'project_save', 'project': project.id,
        'details': {'prompt': 'private other-account data'},
    }, format='json')
    assert denied_log.status_code == status.HTTP_404_NOT_FOUND


@pytest.mark.django_db
def test_workspace_event_uses_server_scoped_workspace_uuid(auth_client, user):
    from teams.models import Workspace, WorkspaceMembership
    workspace = Workspace.objects.create(name='Private team', slug='private-team', owner=user)
    WorkspaceMembership.objects.create(workspace=workspace, user=user, role='owner')
    project = Project.objects.create(user=user, workspace=workspace, name='Scoped project')
    response = auth_client.post('/api/v1/analytics/track/', {
        'activity_type': 'project_export', 'metadata': {'project_id': project.id, 'format': 'pdf'},
    }, format='json')
    wrong_scope = auth_client.post('/api/v1/analytics/track/', {
        'activity_type': 'project_export', 'metadata': {
            'project_id': project.id, 'format': 'pdf', 'workspace_id': '00000000-0000-0000-0000-000000000000',
        },
    }, format='json')
    event = UserActivity.objects.get(user=user, activity_type='project_export')
    assert response.status_code == status.HTTP_201_CREATED
    assert event.metadata['workspace_id'] == str(workspace.id)
    assert wrong_scope.status_code == status.HTTP_404_NOT_FOUND


@pytest.mark.django_db
def test_analytics_export_is_private_and_redacts_historical_sensitive_keys(auth_client, user, django_user_model):
    other = django_user_model.objects.create_user(username='analytics-export-other', password='pw')
    UserActivity.objects.create(user=user, activity_type='project_export', metadata={
        'format': 'pdf', 'prompt': 'historically captured content', 'project_id': 3,
    })
    UserActivity.objects.create(user=other, activity_type='project_export', metadata={'format': 'svg'})
    response = auth_client.get('/api/v1/analytics/privacy/export/')
    assert response.status_code == status.HTTP_200_OK
    assert response['Content-Disposition'].endswith('product-analytics.json"')
    assert len(response.data['events']) == 1
    assert response.data['events'][0]['metadata'] == {'format': 'pdf', 'project_id': 3}


@pytest.mark.django_db
def test_delete_route_disables_future_collection_and_preserves_billing(auth_client, user):
    event = UserActivity.objects.create(user=user, activity_type='login')
    usage = AIUsageMetrics.objects.create(user=user, service_type='layout_generation', model_used='test', request_duration_ms=1)
    response = auth_client.delete('/api/v1/analytics/privacy/data/', HTTP_X_REQUEST_ID='delete-trace-789')
    assert response.status_code == status.HTTP_200_OK
    assert response.data['trace_id'] == 'delete-trace-789'
    assert not UserActivity.objects.filter(pk=event.pk).exists()
    assert AIUsageMetrics.objects.filter(pk=usage.pk).exists()
    user.preferences.refresh_from_db()
    assert user.preferences.product_analytics_opt_out is True
    rejected = auth_client.post('/api/v1/analytics/track/', {'activity_type': 'login'}, format='json')
    assert rejected.status_code == status.HTTP_202_ACCEPTED


@pytest.mark.django_db
def test_account_deletion_does_not_leave_anonymous_sessions(django_user_model):
    from analytics.realtime_models import DesignSession
    user = django_user_model.objects.create_user(username='analytics-delete', password='pw')
    project = Project.objects.create(user=user, name='Session project')
    session = DesignSession.objects.create(project=project, session_id='identified', user=user, started_at='2026-11-30T10:00:00Z')
    user.delete()
    assert not DesignSession.objects.filter(pk=session.pk).exists()


@pytest.mark.django_db
def test_raw_event_and_daily_summary_retention_boundaries():
    from datetime import timedelta
    from django.utils import timezone
    from analytics.tasks import cleanup_old_activities
    now = timezone.now()
    from django.contrib.auth.models import User
    user = User.objects.create_user(username='retention-test', password='pw')
    expired = UserActivity.objects.create(user=user, activity_type='login')
    current = UserActivity.objects.create(user=user, activity_type='logout')
    UserActivity.objects.filter(pk=expired.pk).update(timestamp=now - timedelta(days=91))
    expired_daily = DailyUsageStats.objects.create(user=user, date=(now - timedelta(days=366)).date())
    current_daily = DailyUsageStats.objects.create(user=user, date=(now - timedelta(days=364)).date())
    result = cleanup_old_activities.run()
    assert result['status'] == 'success'
    assert not UserActivity.objects.filter(pk=expired.pk).exists()
    assert UserActivity.objects.filter(pk=current.pk).exists()
    assert not DailyUsageStats.objects.filter(pk=expired_daily.pk).exists()
    assert DailyUsageStats.objects.filter(pk=current_daily.pk).exists()
