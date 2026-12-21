"""Failure-injection coverage for persisted export and AI job outcomes."""
from io import BytesIO
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
import zipfile

import pytest
from django.contrib.auth.models import User
from django.db import connection
from django.test import override_settings
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from projects.models import ExportJob, Project
from projects.tasks import _batch_export_artifact_name, enqueue_batch_export, process_batch_export
from subscriptions.quota_models import AICreditLedgerEntry
from ai_services.tasks import generate_layout_async


def make_zip():
    stream = BytesIO()
    with zipfile.ZipFile(stream, 'w') as archive:
        archive.writestr('design.svg', '<svg><text>Editable design</text></svg>')
    return stream.getvalue()


@pytest.mark.django_db(transaction=True)
@override_settings(CELERY_TASK_ALWAYS_EAGER=True)
def test_worker_death_after_storage_write_recovers_one_artifact_without_charge(tmp_path):
    assert process_batch_export.acks_late is True
    assert process_batch_export.reject_on_worker_lost is True
    owner = User.objects.create_user('job_owner', password='test-pass')
    project = Project.objects.create(
        user=owner, name='Recovery design', project_type='graphic',
        design_data={'objects': [{'type': 'text', 'text': 'Editable'}]},
    )
    job = ExportJob.objects.create(user=owner, format='svg')
    job.projects.set([project])
    archive = make_zip()
    ledger_before = AICreditLedgerEntry.objects.filter(user=owner).count()
    real_save = ExportJob.save

    def die_after_artifact_write(instance, *args, **kwargs):
        if instance.pk == job.pk and instance.status == 'completed' and instance.output_file.name:
            raise SystemExit('simulated worker termination before transaction commit')
        return real_save(instance, *args, **kwargs)

    with override_settings(MEDIA_ROOT=tmp_path):
        with patch('projects.tasks._notify_export_ready'), patch('projects.tasks.ExportService.export_batch', return_value=archive) as render:
            with patch.object(ExportJob, 'save', die_after_artifact_write):
                with pytest.raises(SystemExit, match='simulated worker termination'):
                    process_batch_export.run(job.pk)

            # The DB transaction rolled back, but storage kept the durable output.
            job.refresh_from_db()
            assert job.status == 'pending'
            artifact_name = _batch_export_artifact_name(job)
            assert job.output_file.storage.exists(artifact_name)

            recovered = process_batch_export.run(job.pk)
            job.refresh_from_db()
            assert recovered['recovered_artifact'] is True
            assert job.status == 'completed'
            assert job.output_file.name == artifact_name
            assert job.file_size == len(archive)

            # A duplicate Celery delivery is a no-op and cannot create a second file.
            replay = process_batch_export.run(job.pk)
            assert replay['idempotent_replay'] is True
            stored = [name for name in job.output_file.storage.listdir(artifact_name.rsplit('/', 1)[0])[1]]
            assert stored == [artifact_name.rsplit('/', 1)[-1]]
            render.assert_called_once_with([project], 'svg')

            api = APIClient()
            api.credentials(HTTP_AUTHORIZATION=f'Bearer {str(RefreshToken.for_user(owner).access_token)}')
            jobs_response = api.get('/api/v1/projects/export-jobs/')
            job_data = jobs_response.data.get('results', jobs_response.data)[0]
            assert f'/projects/export-jobs/{job.pk}/download/' in job_data['file_url']
            assert str(tmp_path) not in job_data['file_url']

    assert AICreditLedgerEntry.objects.filter(user=owner).count() == ledger_before


@pytest.mark.django_db(transaction=True)
@override_settings(CELERY_TASK_ALWAYS_EAGER=True)
def test_duplicate_concurrent_deliveries_render_once(tmp_path):
    owner = User.objects.create_user('parallel_job_owner', password='test-pass')
    project = Project.objects.create(user=owner, name='Parallel', project_type='graphic', design_data={'objects': []})
    job = ExportJob.objects.create(user=owner, format='svg')
    job.projects.set([project])
    archive = make_zip()

    with override_settings(MEDIA_ROOT=tmp_path):
        with patch('projects.tasks._notify_export_ready'), patch('projects.tasks.ExportService.export_batch', return_value=archive) as render:
            if connection.vendor == 'sqlite':
                # SQLite does not implement SELECT FOR UPDATE; preserve duplicate
                # delivery semantics sequentially in the local Windows profile.
                results = [process_batch_export.run(job.pk), process_batch_export.run(job.pk)]
            else:
                with ThreadPoolExecutor(max_workers=2) as pool:
                    results = list(pool.map(lambda _: process_batch_export.run(job.pk), range(2)))
            job.refresh_from_db()
            assert job.status == 'completed'
            assert all(result['success'] for result in results)
            assert render.call_count == 1
            directory, files = job.output_file.storage.listdir(_batch_export_artifact_name(job).rsplit('/', 1)[0])
            assert files == [_batch_export_artifact_name(job).rsplit('/', 1)[-1]]


@pytest.mark.django_db
def test_broker_enqueue_failure_becomes_retryable_traceable_job_state():
    owner = User.objects.create_user('queue_failure_owner', password='test-pass')
    project = Project.objects.create(user=owner, name='Queue failure', project_type='graphic', design_data={'objects': []})
    job = ExportJob.objects.create(user=owner, format='svg', status='pending')
    job.projects.set([project])

    with patch('projects.tasks.process_batch_export.delay', side_effect=RuntimeError('broker credential detail')):
        assert enqueue_batch_export(job.pk) is None

    job.refresh_from_db()
    assert job.status == 'failed'
    assert job.error_details['code'] == 'export_queue_unavailable'
    assert job.error_details['retryable'] is True
    assert job.error_details['trace_id']
    assert 'Retry the job' in job.error_message
    assert 'broker credential detail' not in job.error_message


@pytest.mark.django_db(transaction=True)
@override_settings(CELERY_TASK_ALWAYS_EAGER=True)
def test_failed_export_has_support_trace_and_owner_can_retry(tmp_path):
    owner = User.objects.create_user('retry_owner', password='test-pass')
    project = Project.objects.create(user=owner, name='Retry design', project_type='graphic', design_data={'objects': []})
    job = ExportJob.objects.create(user=owner, format='svg', status='failed', error_message='old')
    job.projects.set([project])
    job.error_details = {'code': 'export_failed', 'trace_id': '37f9f6e0-37a5-449e-831a-4ad7fc5d80cf', 'retryable': True}
    job.save()

    api = APIClient()
    api.credentials(HTTP_AUTHORIZATION=f'Bearer {str(RefreshToken.for_user(owner).access_token)}')
    with override_settings(MEDIA_ROOT=tmp_path):
        with patch('projects.tasks._notify_export_ready'), patch('projects.tasks.ExportService.export_batch', return_value=make_zip()):
            response = api.post(f'/api/v1/projects/export-jobs/{job.pk}/retry/')
    assert response.status_code == 202
    assert response.data['status'] == 'pending'
    job.refresh_from_db()
    assert job.status == 'completed'
    assert job.output_file

    # Pending/processing work cannot be queued repeatedly through the retry route.
    again = api.post(f'/api/v1/projects/export-jobs/{job.pk}/retry/')
    assert again.status_code == 409
    assert again.data['code'] == 'export_job_not_retryable'

    other = User.objects.create_user('retry_other', password='test-pass')
    outsider = APIClient()
    outsider.credentials(HTTP_AUTHORIZATION=f'Bearer {str(RefreshToken.for_user(other).access_token)}')
    denied = outsider.post(f'/api/v1/projects/export-jobs/{job.pk}/retry/')
    assert denied.status_code == 404


@pytest.mark.django_db
def test_ai_provider_failure_persists_same_trace_and_user_recovery_guidance():
    user = User.objects.create_user('ai_job_owner', password='test-pass')
    api = APIClient()
    api.force_authenticate(user=user)
    with patch('ai_services.views.get_generation_engine') as get_engine:
        get_engine.return_value.generate_design.side_effect = TimeoutError('provider secret/detail')
        response = api.post('/api/v1/ai/generate-layout/', {
            'prompt': 'Create a simple editable poster', 'design_type': 'graphic',
        }, format='json')

    assert response.status_code == 503
    trace_id = response.data['trace_id']
    assert response.data['retryable'] is True
    assert 'Retry' in response.data['message'] and 'support' in response.data['message']
    assert 'editable' in response.data['limits'].lower()
    request_record = user.ai_requests.get(request_type='layout', status='failed')
    assert str(request_record.trace_id) == trace_id
    assert 'provider secret' not in request_record.error_message
    assert 'provider secret' not in response.content.decode('utf-8')
    assert response.data['components'] == []

    history = api.get('/api/v1/ai/requests/').data
    if isinstance(history, dict):
        history = history['results']
    assert any(str(item['trace_id']) == trace_id and item['status'] == 'failed' for item in history)


@pytest.mark.django_db(transaction=True)
@override_settings(ABUSE_LIMITS_ENFORCE=False)
def test_async_ai_retry_persists_one_request_and_final_actionable_trace():
    user = User.objects.create_user('async_ai_owner', password='test-pass')
    task_id = 'd930cb3a-9042-4e5d-9db2-e9acb930c456'
    with patch(
        'ai_services.services.AIDesignService.generate_layout_from_prompt',
        side_effect=TimeoutError('provider private response'),
    ):
        generate_layout_async.push_request(id=task_id, retries=0)
        try:
            # Direct Task.run has Celery's called_directly flag, so retry raises
            # the original exception; the persisted request state is still the
            # same state a broker redelivery will reuse.
            with pytest.raises(TimeoutError):
                generate_layout_async.run(user.pk, 'A poster prompt', 'graphic')
        finally:
            generate_layout_async.pop_request()

        request_record = user.ai_requests.get(request_type='layout')
        assert request_record.status == 'pending'
        trace_id = str(request_record.trace_id)

        generate_layout_async.push_request(id=task_id, retries=generate_layout_async.max_retries)
        try:
            with pytest.raises(TimeoutError):
                generate_layout_async.run(user.pk, 'A poster prompt', 'graphic')
        finally:
            generate_layout_async.pop_request()

    request_record.refresh_from_db()
    assert user.ai_requests.filter(request_type='layout').count() == 1
    assert request_record.status == 'failed'
    assert str(request_record.trace_id) == trace_id
    assert 'Retry' in request_record.error_message and 'support' in request_record.error_message
    assert 'provider private response' not in request_record.error_message

    api = APIClient()
    api.force_authenticate(user=user)
    history = api.get('/api/v1/ai/requests/').data
    if isinstance(history, dict):
        history = history['results']
    assert any(str(item['trace_id']) == trace_id and item['status'] == 'failed' for item in history)
