from datetime import timedelta

import pytest
from django.contrib.auth.models import User
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from granular_permissions.models import ShareLink
from projects.models import Project


@pytest.fixture
def link_fixture(db):
    owner = User.objects.create_user('share_owner', password='test')
    stranger = User.objects.create_user('share_stranger', password='test')
    project = Project.objects.create(user=owner, name='Review file', project_type='graphic')
    link = ShareLink.objects.create(project=project, created_by=owner, token='token-review-123')
    return owner, stranger, project, link


@pytest.mark.django_db
def test_revoked_and_expired_links_are_denied_without_consuming_use(link_fixture):
    _, _, _, link = link_fixture
    client = APIClient()
    url = '/api/v1/permissions/validate-link/'
    link.is_active = False
    link.save(update_fields=['is_active'])
    assert client.post(url, {'token': link.token}, format='json').status_code == 404
    link.is_active = True
    link.expires_at = timezone.now() - timedelta(seconds=1)
    link.save(update_fields=['is_active', 'expires_at'])
    assert client.post(url, {'token': link.token}, format='json').status_code == 404
    link.refresh_from_db()
    assert link.use_count == 0


@pytest.mark.django_db
def test_link_use_limit_is_enforced_and_other_account_cannot_create(link_fixture):
    _, stranger, project, link = link_fixture
    link.max_uses = 1
    link.save(update_fields=['max_uses'])
    client = APIClient()
    url = '/api/v1/permissions/validate-link/'
    assert client.post(url, {'token': link.token}, format='json').status_code == 200
    assert client.post(url, {'token': link.token}, format='json').status_code == 404
    link.refresh_from_db()
    assert link.use_count == 1

    client.force_authenticate(stranger)
    response = client.post('/api/v1/permissions/share-links/', {
        'project': project.pk, 'permission_level': 'viewer',
    }, format='json')
    assert response.status_code == 403
    assert not ShareLink.objects.filter(project=project, created_by=stranger).exists()


@pytest.mark.django_db
def test_password_protected_link_checks_hashed_password(link_fixture):
    _, _, _, link = link_fixture
    from django.contrib.auth.hashers import make_password
    link.password = make_password('correct horse')
    link.save(update_fields=['password'])
    client = APIClient()
    url = '/api/v1/permissions/validate-link/'
    assert client.post(url, {'token': link.token, 'password': 'wrong'}, format='json').status_code == 401
    assert client.post(url, {'token': link.token, 'password': 'correct horse'}, format='json').status_code == 200
    link.refresh_from_db()
    assert link.use_count == 1


@pytest.mark.django_db
def test_revoked_token_cannot_authorize_project_read_or_exports(link_fixture):
    _, _, project, link = link_fixture
    link.is_active = False
    link.save(update_fields=['is_active'])
    client = APIClient()
    paths = [
        ('get', f'/api/v1/projects/{project.pk}/'),
        ('post', f'/api/v1/projects/{project.pk}/export_svg/'),
        ('post', f'/api/v1/projects/{project.pk}/export_pdf/'),
    ]
    for method, path in paths:
        response = getattr(client, method)(path, {'share_token': link.token}, format='json')
        assert response.status_code in (401, 403, 404)
        body = response.data if hasattr(response, 'data') else {}
        assert 'design_data' not in body


@pytest.mark.django_db
def test_shared_read_and_exports_recheck_revocation_and_export_scope(link_fixture):
    _, _, project, link = link_fixture
    project.design_data = {'objects': [{'id': 'node-1', 'type': 'rect', 'width': 10, 'height': 10}]}
    project.save(update_fields=['design_data'])
    link.can_export = True
    link.save(update_fields=['can_export'])

    client = APIClient()
    validation = client.post('/api/v1/permissions/validate-link/', {'token': link.token}, format='json')
    assert validation.status_code == 200
    client.credentials(HTTP_X_SHARE_ACCESS=validation.data['access_token'])
    read_path = f'/api/v1/permissions/shared/{link.token}/'
    assert client.get(read_path).data['design_data']['objects'][0]['id'] == 'node-1'
    for export_format in ('svg', 'pdf'):
        response = client.post(f'{read_path}export/{export_format}/', {}, format='json')
        assert response.status_code == 200

    link.is_active = False
    link.save(update_fields=['is_active'])
    assert client.get(read_path).status_code == 404
    for export_format in ('svg', 'pdf'):
        assert client.post(f'{read_path}export/{export_format}/', {}, format='json').status_code == 404


@pytest.mark.django_db
def test_share_export_denied_without_export_scope(link_fixture):
    _, _, _, link = link_fixture
    client = APIClient()
    validation = client.post('/api/v1/permissions/validate-link/', {'token': link.token}, format='json')
    client.credentials(HTTP_X_SHARE_ACCESS=validation.data['access_token'])
    response = client.post(f'/api/v1/permissions/shared/{link.token}/export/svg/', {}, format='json')
    assert response.status_code == 403


@pytest.mark.django_db
def test_expiry_and_invalid_grant_deny_shared_read_and_every_export(link_fixture):
    _, _, _, link = link_fixture
    client = APIClient()
    validation = client.post('/api/v1/permissions/validate-link/', {'token': link.token}, format='json')
    client.credentials(HTTP_X_SHARE_ACCESS=validation.data['access_token'])
    link.expires_at = timezone.now() - timedelta(seconds=1)
    link.save(update_fields=['expires_at'])
    base = f'/api/v1/permissions/shared/{link.token}/'
    assert client.get(base).status_code == 404
    for export_format in ('svg', 'pdf'):
        assert client.post(f'{base}export/{export_format}/', {}, format='json').status_code == 404

    client.credentials(HTTP_X_SHARE_ACCESS='invalid-or-corrupted-grant')
    assert client.get(base).status_code == 404


@pytest.mark.django_db
@override_settings(SHARE_LINK_ACCESS_ENABLED=False)
def test_share_access_kill_switch_disables_validation(link_fixture):
    _, _, _, link = link_fixture
    response = APIClient().post(
        '/api/v1/permissions/validate-link/', {'token': link.token}, format='json'
    )
    assert response.status_code == 503
