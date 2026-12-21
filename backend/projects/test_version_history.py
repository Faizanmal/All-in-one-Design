import pytest
from rest_framework.test import APIClient

from projects.models import Project
from projects.version_models import ProjectSnapshot, VersionService


@pytest.fixture
def versioned_project(db, user):
    project = Project.objects.create(
        user=user,
        name='History test',
        project_type='graphic',
        design_data={'schema_version': 1, 'objects': [{'id': 'shape', 'type': 'rect', 'left': 1}]},
    )
    service = VersionService(project)
    first = service.create_snapshot(user=user, label='First')
    project.design_data = {'schema_version': 1, 'objects': [{'id': 'shape', 'type': 'rect', 'left': 42}]}
    project.save(update_fields=['design_data'])
    second = VersionService(project).create_snapshot(user=user, label='Later')
    return project, first, second


def test_restore_keeps_later_revision_and_redo_can_recover_it(versioned_project, user):
    project, first, later = versioned_project
    current = later.design_data['project_design']

    restored, backup = VersionService(project).restore_snapshot(first, user, create_backup=False)
    project.refresh_from_db()
    assert project.design_data == first.design_data['project_design']
    assert backup.design_data['project_design'] == current
    assert restored.design_data['project_design'] == first.design_data['project_design']
    assert ProjectSnapshot.objects.filter(project=project, change_type='restore').count() == 1

    VersionService(project).restore_snapshot(backup, user)
    project.refresh_from_db()
    assert project.design_data == current


def test_branch_starts_from_selected_immutable_snapshot_without_mutating_main(versioned_project, user):
    project, first, later = versioned_project
    main_before = project.design_data.copy()
    branch = VersionService(project).create_branch(first, 'experiment', user)
    project.refresh_from_db()

    assert branch.parent_snapshot_id == first.id
    assert branch.design_data['project_design'] == first.design_data['project_design']
    assert project.design_data == main_before
    assert later.design_data['project_design'] != branch.design_data['project_design']
    with pytest.raises(ValueError, match='already exists'):
        VersionService(project).create_branch(first, 'EXPERIMENT', user)


def test_restore_rejects_corrupt_or_legacy_editable_payload_without_mutation(versioned_project, user):
    project, first, _ = versioned_project
    original = project.design_data.copy()
    first.design_data = {'components': [{'id': 'legacy-only'}]}
    first.save(update_fields=['design_data'])

    with pytest.raises(ValueError, match='legacy snapshot'):
        VersionService(project).restore_snapshot(first, user)
    project.refresh_from_db()
    assert project.design_data == original
    assert ProjectSnapshot.objects.filter(project=project).count() == 2

    first.design_data = {'project_design': {'objects': 'corrupt'}}
    first.save(update_fields=['design_data'])
    with pytest.raises(ValueError, match='invalid editable canvas data'):
        VersionService(project).restore_snapshot(first, user)
    assert ProjectSnapshot.objects.filter(project=project).count() == 2


def test_branch_rejects_source_from_another_project(versioned_project, user):
    project, _, _ = versioned_project
    other = Project.objects.create(user=user, name='Other', project_type='graphic')
    foreign = VersionService(other).create_snapshot(user=user)
    with pytest.raises(ValueError, match='does not belong'):
        VersionService(project).create_branch(foreign, 'foreign-copy', user)


def test_other_account_cannot_list_compare_branch_restore_or_export(versioned_project, user2):
    project, first, current = versioned_project
    client = APIClient()
    client.force_authenticate(user=user2)
    base = f'/api/v1/projects/{project.pk}'

    assert client.get(f'{base}/snapshots/').status_code == 404
    assert client.get(f'{base}/snapshots/compare/?v1=1&v2=2').status_code == 404
    assert client.post(f'{base}/snapshots/branch/', {'branch_name': 'stolen', 'from_version': 1}, format='json').status_code == 404
    assert client.post(f'{base}/snapshots/{first.version_number}/restore/', {}, format='json').status_code == 404
    export = client.post(f'{base}/export_svg/', {}, format='json')
    assert export.status_code in (403, 404)
    project.refresh_from_db()
    assert project.design_data == current.design_data['project_design']
    assert not project.snapshots.filter(branch_name='stolen').exists()


def test_invalid_compare_and_list_parameters_have_actionable_responses(versioned_project, user):
    project, _, _ = versioned_project
    client = APIClient()
    client.force_authenticate(user=user)
    base = f'/api/v1/projects/{project.pk}'

    bad_compare = client.get(f'{base}/snapshots/compare/?v1=NaN&v2=2')
    assert bad_compare.status_code == 400
    assert bad_compare.json()['trace_id']
    bad_limit = client.get(f'{base}/snapshots/?limit=1000')
    assert bad_limit.status_code == 400
    assert bad_limit.json()['code'] == 'invalid_limit'
    assert client.get(f'{base}/snapshots/999/').status_code == 404
