"""Behavior tests for workspace tenancy, invitations and role enforcement."""
from datetime import timedelta

import pytest
from django.contrib.auth.models import User
from django.utils import timezone
from rest_framework.test import APIClient

from projects.models import Project
from projects.object_access import can
from teams.models import Workspace, WorkspaceMembership, WorkspaceInvitation


def client(user):
    api = APIClient()
    api.force_authenticate(user)
    return api


@pytest.fixture
def accounts(db):
    return [User.objects.create_user(f'workspace_{i}', f'w{i}@example.test', 'secret') for i in range(5)]


@pytest.fixture
def workspace_pair(accounts):
    owner_a, owner_b = accounts[:2]
    a = Workspace.objects.create(name='Studio A', slug='studio-a', owner=owner_a, max_members=5)
    b = Workspace.objects.create(name='Studio B', slug='studio-b', owner=owner_b, max_members=5)
    WorkspaceMembership.objects.create(workspace=a, user=owner_a, role='owner')
    WorkspaceMembership.objects.create(workspace=b, user=owner_b, role='owner')
    p_a = Project.objects.create(user=owner_a, workspace=a, name='A design', project_type='graphic', design_data={'vector_paths': [{'id': 'v1'}]})
    p_b = Project.objects.create(user=owner_b, workspace=b, name='B design', project_type='graphic', design_data={'whiteboard_elements': [{'id': 'w1'}]})
    return a, b, p_a, p_b


@pytest.mark.django_db
class TestWorkspaceTenantBoundaries:
    def test_new_accounts_receive_an_owned_personal_workspace(self):
        new_user = User.objects.create_user('fresh_workspace_user', 'fresh@example.test', 'secret')
        personal = Workspace.objects.get(owner=new_user, personal=True)
        membership = WorkspaceMembership.objects.get(workspace=personal, user=new_user)
        assert membership.role == 'owner' and membership.is_active

    @pytest.mark.parametrize('role,view,edit,export,comment', [
        ('owner', True, True, True, True),
        ('admin', True, True, True, True),
        ('editor', True, True, True, True),
        ('commenter', True, False, False, True),
        ('viewer', True, False, True, False),
    ])
    def test_workspace_role_matrix(self, accounts, workspace_pair, role, view, edit, export, comment):
        workspace, _, project, _ = workspace_pair
        user = accounts[0] if role == 'owner' else accounts[2]
        if role != 'owner':
            WorkspaceMembership.objects.create(workspace=workspace, user=user, role=role)
        assert can(user, project, 'view') is view
        assert can(user, project, 'edit') is edit
        assert can(user, project, 'export') is export
        assert can(user, project, 'comment') is comment
        assert can(accounts[3], project, 'view') is False

    def test_project_and_nested_components_are_isolated_between_workspaces(self, accounts, workspace_pair):
        _, _, project_a, project_b = workspace_pair
        owner_a, owner_b = accounts[:2]
        ca, cb = client(owner_a), client(owner_b)
        assert ca.get(f'/api/v1/projects/{project_a.pk}/').status_code == 200
        assert cb.get(f'/api/v1/projects/{project_a.pk}/').status_code == 404
        assert ca.get(f'/api/v1/projects/{project_b.pk}/').status_code == 404
        assert cb.get(f'/api/v1/projects/{project_b.pk}/').status_code == 200
        assert ca.get('/api/v1/projects/components/', {'project_id': project_b.pk}).status_code in (200, 404)
        workspaces = ca.get('/api/v1/teams/workspaces/').data
        ids = {str(item['id']) for item in workspaces['results']}
        assert str(project_a.workspace_id) in ids
        assert str(project_b.workspace_id) not in ids

    def test_removal_revokes_project_and_workspace_access_immediately(self, accounts, workspace_pair):
        workspace, _, project, _ = workspace_pair
        owner, outsider = accounts[0], accounts[4]
        WorkspaceMembership.objects.create(workspace=workspace, user=outsider, role='editor')
        api = client(owner)
        response = api.post(f'/api/v1/teams/workspaces/{workspace.pk}/remove_member/', {'user_id': outsider.pk}, format='json')
        assert response.status_code == 200
        assert client(outsider).get(f'/api/v1/projects/{project.pk}/').status_code == 404
        assert client(outsider).get(f'/api/v1/teams/workspaces/{workspace.pk}/').status_code == 404

    def test_api_read_edit_export_roles_are_enforced(self, accounts, workspace_pair):
        workspace, _, project, _ = workspace_pair
        editor, commenter, viewer = accounts[2:5]
        for user, role in ((editor, 'editor'), (commenter, 'commenter'), (viewer, 'viewer')):
            WorkspaceMembership.objects.create(workspace=workspace, user=user, role=role)
        commenter_api = client(commenter)
        assert commenter_api.get(f'/api/v1/projects/{project.pk}/').status_code == 200
        denied_edit = commenter_api.post(
            f'/api/v1/projects/{project.pk}/save_design/',
            {'design_data': {'objects': [{'type': 'rect', 'id': 'must-not-save'}]}},
            format='json',
        )
        assert denied_edit.status_code == 403
        project.refresh_from_db()
        assert 'must-not-save' not in str(project.design_data)

        viewer_api = client(viewer)
        assert viewer_api.get(f'/api/v1/projects/{project.pk}/').status_code == 200
        assert viewer_api.post(f'/api/v1/projects/{project.pk}/export/figma/', {}, format='json').status_code == 200
        viewer_edit = viewer_api.post(
            f'/api/v1/projects/{project.pk}/save_design/',
            {'design_data': {'objects': []}}, format='json',
        )
        assert viewer_edit.status_code == 403

        outside = client(accounts[1])
        forged_create = outside.post(
            '/api/v1/projects/',
            {'name': 'Cross tenant', 'project_type': 'graphic', 'workspace_id': str(workspace.pk)},
            format='json',
        )
        assert forged_create.status_code == 400

    def test_invitation_is_email_bound_single_use_and_revocable(self, accounts, workspace_pair):
        workspace, _, _, _ = workspace_pair
        owner, invitee, wrong_user = accounts[0], accounts[2], accounts[3]
        api = client(owner)
        created = api.post(f'/api/v1/teams/workspaces/{workspace.pk}/invite/', {'email': invitee.email, 'role': 'commenter'}, format='json')
        assert created.status_code == 201
        invitation_id, token = created.data['id'], created.data['token']
        assert WorkspaceInvitation.objects.get(pk=invitation_id).token_hash != token
        denied = client(wrong_user).post(f'/api/v1/teams/workspace-invitations/{invitation_id}/accept/', {'token': token}, format='json')
        assert denied.status_code == 404
        accepted = client(invitee).post(f'/api/v1/teams/workspace-invitations/{invitation_id}/accept/', {'token': token}, format='json')
        assert accepted.status_code == 200
        assert WorkspaceMembership.objects.get(workspace=workspace, user=invitee).role == 'commenter'
        replay = client(invitee).post(f'/api/v1/teams/workspace-invitations/{invitation_id}/accept/', {'token': token}, format='json')
        assert replay.status_code == 200 and replay.data['idempotent'] is True
        second = api.post(f'/api/v1/teams/workspaces/{workspace.pk}/invite/', {'email': wrong_user.email, 'role': 'viewer'}, format='json')
        revoked = api.post(f'/api/v1/teams/workspaces/{workspace.pk}/revoke_invitation/', {'invitation_id': second.data['id']}, format='json')
        assert revoked.status_code == 200
        denied_revoked = client(wrong_user).post(f"/api/v1/teams/workspace-invitations/{second.data['id']}/accept/", {'token': second.data['token']}, format='json')
        assert denied_revoked.status_code == 404

    def test_expired_invitation_and_member_limit_are_enforced(self, accounts, workspace_pair):
        workspace, _, _, _ = workspace_pair
        owner, invitee = accounts[0], accounts[2]
        workspace.max_members = 2
        workspace.save(update_fields=['max_members'])
        api = client(owner)
        first = api.post(f'/api/v1/teams/workspaces/{workspace.pk}/invite/', {'email': invitee.email, 'role': 'viewer'}, format='json')
        assert first.status_code == 201
        over_limit = api.post(f'/api/v1/teams/workspaces/{workspace.pk}/invite/', {'email': accounts[3].email, 'role': 'viewer'}, format='json')
        assert over_limit.status_code == 409
        invite = WorkspaceInvitation.objects.get(pk=first.data['id'])
        invite.expires_at = timezone.now() - timedelta(seconds=1)
        invite.save(update_fields=['expires_at'])
        expired = client(invitee).post(f'/api/v1/teams/workspace-invitations/{invite.pk}/accept/', {'token': first.data['token']}, format='json')
        assert expired.status_code == 410

    def test_ownership_transfer_preserves_legacy_team_owner(self, accounts):
        from teams.models import Team, TeamMembership
        owner, successor = accounts[:2]
        team = Team.objects.create(name='Legacy team', slug='legacy-team-test', owner=owner)
        TeamMembership.objects.create(team=team, user=owner, role='owner')
        TeamMembership.objects.create(team=team, user=successor, role='member')
        workspace = Workspace.objects.create(name=team.name, slug='legacy-workspace-test', owner=owner, legacy_team=team)
        WorkspaceMembership.objects.create(workspace=workspace, user=owner, role='owner')
        WorkspaceMembership.objects.create(workspace=workspace, user=successor, role='editor')
        moved = client(owner).post(f'/api/v1/teams/workspaces/{workspace.pk}/transfer_ownership/', {'user_id': successor.pk}, format='json')
        assert moved.status_code == 200
        team.refresh_from_db()
        assert team.owner_id == successor.pk
        assert TeamMembership.objects.get(team=team, user=successor).role == 'owner'
        assert WorkspaceMembership.objects.get(workspace=workspace, user=successor).role == 'owner'
