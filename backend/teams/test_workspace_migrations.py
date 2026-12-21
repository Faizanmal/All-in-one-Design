"""Forward migration coverage: retain personal ownership and only attach explicit team shares."""
from django.contrib.auth import get_user_model
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TransactionTestCase


class WorkspaceMigrationTests(TransactionTestCase):
    reset_sequences = True

    migrate_from = [('teams', '0004_alter_task_assigned_to_alter_task_created_by_and_more'), ('projects', '0010_project_content_revision_deleted_at')]
    migrate_to = [('teams', '0005_workspace_rbac'), ('projects', '0011_project_workspace')]

    def setUp(self):
        executor = MigrationExecutor(connection)
        executor.migrate(self.migrate_from)
        self.old_apps = executor.loader.project_state(self.migrate_from).apps
        OldUser = self.old_apps.get_model('auth', 'User')
        OldTeam = self.old_apps.get_model('teams', 'Team')
        OldMembership = self.old_apps.get_model('teams', 'TeamMembership')
        OldProject = self.old_apps.get_model('projects', 'Project')
        OldTeamProject = self.old_apps.get_model('teams', 'TeamProject')
        self.user = OldUser.objects.create(username='migration-owner', email='migration-owner@example.test')
        teammate = OldUser.objects.create(username='migration-teammate', email='migration-teammate@example.test')
        self.personal_project = OldProject.objects.create(user=self.user, name='Personal', project_type='graphic', design_data={'vector_paths': [{'id': 'v'}]})
        self.team_project = OldProject.objects.create(user=self.user, name='Shared', project_type='graphic', design_data={'whiteboard_elements': [{'id': 'w'}]})
        ambiguous_project = OldProject.objects.create(user=self.user, name='Ambiguous', project_type='graphic', design_data={'unknown_legacy_field': True})
        private_project = OldProject.objects.create(user=self.user, name='Private link', project_type='graphic', design_data={'private': True})
        team_a = OldTeam.objects.create(name='Team A', slug='team-a-migration', owner=self.user)
        team_b = OldTeam.objects.create(name='Team B', slug='team-b-migration', owner=self.user)
        OldMembership.objects.create(team=team_a, user=self.user, role='owner')
        OldMembership.objects.create(team=team_a, user=teammate, role='member')
        OldTeamProject.objects.create(team=team_a, project=self.team_project, created_by=self.user)
        OldTeamProject.objects.create(team=team_a, project=ambiguous_project, created_by=self.user)
        OldTeamProject.objects.create(team=team_b, project=ambiguous_project, created_by=self.user)
        OldTeamProject.objects.create(team=team_a, project=private_project, created_by=self.user, is_shared=False)
        self.team_a_id, self.team_b_id = team_a.pk, team_b.pk
        self.teammate_id = teammate.pk
        self.personal_project_id, self.team_project_id, self.ambiguous_project_id, self.private_project_id = self.personal_project.pk, self.team_project.pk, ambiguous_project.pk, private_project.pk
        executor = MigrationExecutor(connection)
        executor.migrate(self.migrate_to)
        self.apps = executor.loader.project_state(self.migrate_to).apps

    def tearDown(self):
        MigrationExecutor(connection).migrate(MigrationExecutor(connection).loader.graph.leaf_nodes())

    def test_solo_project_stays_personal_and_workspace_membership_is_created(self):
        Project = self.apps.get_model('projects', 'Project')
        Workspace = self.apps.get_model('teams', 'Workspace')
        Membership = self.apps.get_model('teams', 'WorkspaceMembership')
        solo = Project.objects.get(pk=self.personal_project_id)
        self.assertIsNone(solo.workspace_id)
        personal = Workspace.objects.get(slug=f'personal-{self.user.pk}')
        self.assertTrue(personal.personal)
        self.assertEqual(Membership.objects.get(workspace=personal, user_id=self.user.pk).role, 'owner')

    def test_only_unambiguous_team_project_moves_and_unknown_design_fields_survive(self):
        Project = self.apps.get_model('projects', 'Project')
        Workspace = self.apps.get_model('teams', 'Workspace')
        Membership = self.apps.get_model('teams', 'WorkspaceMembership')
        team_project = Project.objects.get(pk=self.team_project_id)
        ambiguous = Project.objects.get(pk=self.ambiguous_project_id)
        private = Project.objects.get(pk=self.private_project_id)
        self.assertEqual(team_project.workspace_id, Workspace.objects.get(legacy_team_id=self.team_a_id).pk)
        self.assertIsNone(ambiguous.workspace_id)
        self.assertIsNone(private.workspace_id)
        self.assertEqual(ambiguous.design_data, {'unknown_legacy_field': True})
        workspace_a = Workspace.objects.get(legacy_team_id=self.team_a_id)
        self.assertEqual(Membership.objects.get(workspace=workspace_a, user_id=self.teammate_id).role, 'editor')
        self.assertEqual(Workspace.objects.get(legacy_team_id=self.team_b_id).owner_id, self.user.pk)
