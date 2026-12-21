import pytest
from django.core.exceptions import ValidationError
from django.utils import timezone
from datetime import timedelta
from rest_framework.test import APIClient

from projects.models import Project
from projects.version_models import ProjectSnapshot
from whitelabel.models import Agency, Client, ClientApproval, ClientPortal


@pytest.fixture
def client_portal_case(db, user):
    agency = Agency.objects.create(owner=user, name='North Studio', slug='north-studio')
    client = Client.objects.create(agency=agency, name='Acme reviewer', email='reviewer@example.com', notes='Private agency notes')
    portal = ClientPortal.objects.create(client=client, welcome_message='Please review the saved draft.')
    visible = Project.objects.create(user=user, name='Acme campaign', project_type='graphic', design_data={'objects': [{'id': 'shape', 'type': 'rect'}]})
    hidden = Project.objects.create(user=user, name='Another client secret', project_type='graphic', design_data={'private': True})
    portal.visible_projects.add(visible)
    revision = ProjectSnapshot.objects.create(
        project=visible, version_number=4, design_data={'project_design': visible.design_data},
        canvas_settings={'width': 800, 'height': 600, 'background': '#fff'},
        version_label='Client proof', created_by=user,
    )
    return agency, client, portal, visible, hidden, revision


def test_client_approval_records_exact_saved_revision_without_project_write(client_portal_case):
    _, client, portal, project, _, revision = client_portal_case
    api = APIClient()
    url = f'/api/v1/whitelabel/portal/{portal.access_token}/approvals/'
    project_before = Project.objects.get(pk=project.pk)

    response = api.post(url, {
        'project_id': project.pk,
        'snapshot_version': revision.version_number,
        'decision': 'approved',
        'message': 'Approved for production.',
    }, format='json')

    assert response.status_code == 201
    approval = ClientApproval.objects.get()
    assert approval.client_id == client.pk
    assert approval.project_id == project.pk
    assert approval.snapshot_id == revision.pk
    assert approval.revision_number == revision.version_number
    assert approval.revision_hash == revision.content_hash
    assert approval.decision == 'approved'
    project_after = Project.objects.get(pk=project.pk)
    assert project_after.design_data == project_before.design_data
    assert project_after.updated_at == project_before.updated_at

    history = api.get(url)
    assert history.status_code == 200
    assert history.json()[0]['revision_hash'] == revision.content_hash
    assert history.json()[0]['trace_id'] == str(approval.trace_id)
    with pytest.raises(ValidationError, match='immutable'):
        approval.save()
    with pytest.raises(ValidationError, match='immutable'):
        approval.delete()


def test_repeated_review_decisions_append_audit_events_instead_of_overwriting(client_portal_case):
    _, _, portal, project, _, revision = client_portal_case
    api = APIClient()
    url = f'/api/v1/whitelabel/portal/{portal.access_token}/approvals/'
    payload = {'project_id': project.pk, 'snapshot_version': revision.version_number, 'decision': 'changes_requested', 'message': 'Please adjust the title.'}

    first = api.post(url, payload, format='json')
    second = api.post(url, payload, format='json')
    assert first.status_code == second.status_code == 201
    assert first.json()['id'] != second.json()['id']
    assert ClientApproval.objects.filter(client=portal.client, revision_hash=revision.content_hash).count() == 2


def test_public_portal_only_lists_shared_project_metadata_and_does_not_leak_client_fields(client_portal_case):
    _, _, portal, visible, hidden, revision = client_portal_case
    response = APIClient().get(f'/api/v1/whitelabel/portal/{portal.access_token}/')
    assert response.status_code == 200
    payload = response.json()
    assert [item['id'] for item in payload['projects']] == [str(visible.pk)]
    assert payload['projects'][0]['revisions'][0]['version_number'] == revision.version_number
    assert 'design_data' not in payload['projects'][0]['revisions'][0]
    assert 'email' not in payload['client']
    assert 'notes' not in payload['client']
    assert hidden.name not in str(payload)
    assert 'no-store' in response['Cache-Control'].lower()


def test_portal_audit_isolated_per_client_even_when_same_project_is_shared(client_portal_case, user2):
    agency, client, portal, project, _, revision = client_portal_case
    other_agency = Agency.objects.create(owner=user2, name='Other Studio', slug='other-studio')
    other_client = Client.objects.create(agency=other_agency, name='Other reviewer', email='other@example.com')
    other_portal = ClientPortal.objects.create(client=other_client)
    other_portal.visible_projects.add(project)
    ClientApproval.objects.create(
        client=client, project=project, snapshot=revision,
        revision_number=revision.version_number, revision_hash=revision.content_hash,
        decision='approved', reviewer_name=client.name, reviewer_email=client.email,
    )
    response = APIClient().get(f'/api/v1/whitelabel/portal/{other_portal.access_token}/approvals/')
    assert response.status_code == 200
    assert response.json() == []


def test_portal_rejects_other_client_projects_and_missing_revisions(client_portal_case):
    _, _, portal, _, hidden, _ = client_portal_case
    api = APIClient()
    url = f'/api/v1/whitelabel/portal/{portal.access_token}/approvals/'
    data = {'project_id': hidden.pk, 'snapshot_version': 4, 'decision': 'approved'}
    denied = api.post(url, data, format='json')
    assert denied.status_code == 404
    assert denied.json()['code'] == 'project_not_shared'
    assert not ClientApproval.objects.exists()

    no_revision = api.post(url, {'project_id': portal.visible_projects.first().pk, 'snapshot_version': 99, 'decision': 'approved'}, format='json')
    assert no_revision.status_code == 404
    assert no_revision.json()['code'] == 'revision_not_found'


def test_expired_revoked_and_disabled_portal_links_are_unavailable(client_portal_case):
    _, _, portal, _, _, _ = client_portal_case
    api = APIClient()
    url = f'/api/v1/whitelabel/portal/{portal.access_token}/'

    portal.token_expires = timezone.now() - timedelta(seconds=1)
    portal.save(update_fields=['token_expires'])
    expired = api.get(url)
    assert expired.status_code == 410
    assert expired.json()['code'] == 'portal_unavailable'

    portal.token_expires = timezone.now() + timedelta(days=1)
    portal.is_active = False
    portal.save(update_fields=['token_expires', 'is_active'])
    revoked = api.get(url)
    assert revoked.status_code == 410
    assert revoked.json()['code'] == 'portal_unavailable'


def test_agency_can_issue_and_revoke_seven_day_invitation_but_other_account_cannot(client_portal_case, user2):
    agency, client, portal, _, _, _ = client_portal_case
    outsider = APIClient()
    outsider.force_authenticate(user=user2)
    base = f'/api/v1/whitelabel/agencies/{agency.pk}/clients/{client.pk}'
    assert outsider.post(f'{base}/generate_portal_link/', {}, format='json').status_code == 404

    owner = APIClient()
    owner.force_authenticate(user=agency.owner)
    issued = owner.post(f'{base}/generate_portal_link/', {}, format='json')
    assert issued.status_code == 200
    portal.refresh_from_db()
    assert issued.json()['expires_at']
    assert portal.token_expires > timezone.now()
    assert issued.json()['portal_url'].endswith(portal.access_token)

    revoked = owner.post(f'{base}/revoke_portal_link/', {}, format='json')
    assert revoked.status_code == 200
    portal.refresh_from_db()
    assert not portal.is_active
    assert APIClient().get(f'/api/v1/whitelabel/portal/{portal.access_token}/').status_code == 410


def test_agency_cannot_share_another_account_private_project(client_portal_case, user2):
    agency, client, portal, _, _, _ = client_portal_case
    private_project = Project.objects.create(user=user2, name='Private project', project_type='graphic')
    owner = APIClient()
    owner.force_authenticate(user=agency.owner)
    response = owner.patch(
        f'/api/v1/whitelabel/agencies/{agency.pk}/portals/{portal.pk}/',
        {'visible_projects': [private_project.pk]}, format='json',
    )
    assert response.status_code == 400
    portal.refresh_from_db()
    assert not portal.visible_projects.filter(pk=private_project.pk).exists()


def test_approval_permission_flag_and_invalid_inputs(client_portal_case):
    _, _, portal, project, _, _ = client_portal_case
    api = APIClient()
    url = f'/api/v1/whitelabel/portal/{portal.access_token}/approvals/'
    portal.allow_approvals = False
    portal.save(update_fields=['allow_approvals'])
    forbidden = api.post(url, {'project_id': project.pk, 'snapshot_version': 4, 'decision': 'approved'}, format='json')
    assert forbidden.status_code == 403
    assert forbidden.json()['code'] == 'approvals_disabled'

    portal.allow_approvals = True
    portal.save(update_fields=['allow_approvals'])
    malformed = api.post(url, {'project_id': 'bad', 'snapshot_version': None, 'decision': 'maybe'}, format='json')
    assert malformed.status_code == 400
    assert malformed.json()['trace_id']
    assert not ClientApproval.objects.exists()


def test_portal_comments_cannot_write_to_unshared_project(client_portal_case):
    _, _, portal, _, hidden, _ = client_portal_case
    response = APIClient().post(
        f'/api/v1/whitelabel/portal/{portal.access_token}/feedback/',
        {'project_id': hidden.pk, 'type': 'comment', 'content': 'Leak probe'}, format='json',
    )
    assert response.status_code == 404
    assert response.json()['code'] == 'project_not_shared'
