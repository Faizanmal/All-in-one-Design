import uuid
from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


def create_legacy_and_personal_workspaces(apps, schema_editor):
    User = apps.get_model(*settings.AUTH_USER_MODEL.split('.'))
    Team = apps.get_model('teams', 'Team')
    TeamMembership = apps.get_model('teams', 'TeamMembership')
    Workspace = apps.get_model('teams', 'Workspace')
    Membership = apps.get_model('teams', 'WorkspaceMembership')
    db = schema_editor.connection.alias

    for user in User.objects.using(db).all().iterator():
        personal, _ = Workspace.objects.using(db).get_or_create(
            slug=f'personal-{user.pk}',
            defaults={
                'name': f"{user.username}'s workspace",
                'owner_id': user.pk,
                'personal': True,
                'max_members': 1,
            },
        )
        Membership.objects.using(db).update_or_create(
            workspace_id=personal.pk,
            user_id=user.pk,
            defaults={'role': 'owner', 'is_active': True},
        )

    role_map = {'owner': 'owner', 'admin': 'admin', 'member': 'editor', 'viewer': 'viewer'}
    for team in Team.objects.using(db).all().iterator():
        workspace = Workspace.objects.using(db).create(
            name=team.name,
            slug=f'legacy-team-{team.pk}',
            owner_id=team.owner_id,
            personal=False,
            is_active=team.is_active,
            max_members=team.max_members,
            legacy_team_id=team.pk,
        )
        memberships = list(TeamMembership.objects.using(db).filter(team_id=team.pk))
        if not any(member.user_id == team.owner_id and member.is_active for member in memberships):
            Membership.objects.using(db).update_or_create(
                workspace_id=workspace.pk,
                user_id=team.owner_id,
                defaults={'role': 'owner', 'is_active': True},
            )
        for member in memberships:
            role = role_map.get(member.role, 'viewer')
            if member.user_id == team.owner_id:
                role = 'owner'
            Membership.objects.using(db).update_or_create(
                workspace_id=workspace.pk,
                user_id=member.user_id,
                defaults={'role': role, 'is_active': True if member.user_id == team.owner_id else member.is_active},
            )


class Migration(migrations.Migration):
    dependencies = [
        ('teams', '0004_alter_task_assigned_to_alter_task_created_by_and_more'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name='Workspace',
            fields=[
                ('id', models.UUIDField(default=uuid.uuid4, editable=False, primary_key=True, serialize=False)),
                ('name', models.CharField(max_length=255)),
                ('slug', models.SlugField(max_length=255, unique=True)),
                ('personal', models.BooleanField(default=False)),
                ('is_active', models.BooleanField(default=True)),
                ('max_members', models.PositiveIntegerField(default=10)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('legacy_team', models.OneToOneField(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='workspace', to='teams.team')),
                ('owner', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='owned_workspaces', to=settings.AUTH_USER_MODEL)),
            ],
            options={'ordering': ['created_at']},
        ),
        migrations.AddIndex(model_name='workspace', index=models.Index(fields=['owner', 'personal'], name='teams_work_owner_i_0615f2_idx')),
        migrations.CreateModel(
            name='WorkspaceMembership',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('role', models.CharField(choices=[('owner', 'Owner'), ('admin', 'Admin'), ('editor', 'Editor'), ('commenter', 'Commenter'), ('viewer', 'Viewer')], default='editor', max_length=20)),
                ('is_active', models.BooleanField(default=True)),
                ('joined_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('user', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='workspace_memberships', to=settings.AUTH_USER_MODEL)),
                ('workspace', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='memberships', to='teams.workspace')),
            ],
        ),
        migrations.AddConstraint(model_name='workspacemembership', constraint=models.UniqueConstraint(fields=('workspace', 'user'), name='uniq_workspace_user')),
        migrations.AddIndex(model_name='workspacemembership', index=models.Index(fields=['workspace', 'is_active', 'role'], name='teams_ws_mem_act_role_idx')),
        migrations.CreateModel(
            name='WorkspaceInvitation',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('email', models.EmailField(max_length=254)),
                ('role', models.CharField(choices=[('owner', 'Owner'), ('admin', 'Admin'), ('editor', 'Editor'), ('commenter', 'Commenter'), ('viewer', 'Viewer')], max_length=20)),
                ('token_hash', models.CharField(max_length=64, unique=True)),
                ('status', models.CharField(choices=[('pending', 'Pending'), ('accepted', 'Accepted'), ('revoked', 'Revoked'), ('expired', 'Expired')], default='pending', max_length=20)),
                ('expires_at', models.DateTimeField()),
                ('accepted_at', models.DateTimeField(blank=True, null=True)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('accepted_by', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='workspace_invitations_accepted', to=settings.AUTH_USER_MODEL)),
                ('invited_by', models.ForeignKey(null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='workspace_invitations_sent', to=settings.AUTH_USER_MODEL)),
                ('workspace', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='invitations', to='teams.workspace')),
            ],
            options={'ordering': ['-created_at']},
        ),
        migrations.AddIndex(model_name='workspaceinvitation', index=models.Index(fields=['workspace', 'status', 'expires_at'], name='teams_ws_inv_expiry_idx')),
        migrations.CreateModel(
            name='WorkspaceAuditEvent',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('workspace_id_snapshot', models.UUIDField(db_index=True)),
                ('event_type', models.CharField(max_length=40)),
                ('details', models.JSONField(default=dict)),
                ('trace_id', models.UUIDField(default=uuid.uuid4, editable=False, unique=True)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('actor', models.ForeignKey(null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='workspace_audit_events', to=settings.AUTH_USER_MODEL)),
                ('target_user', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='workspace_membership_audit_events', to=settings.AUTH_USER_MODEL)),
                ('workspace', models.ForeignKey(null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='audit_events', to='teams.workspace')),
            ],
            options={'ordering': ['-created_at']},
        ),
        migrations.AddIndex(model_name='workspaceauditevent', index=models.Index(fields=['workspace_id_snapshot', '-created_at'], name='teams_ws_audit_time_idx')),
        migrations.RunPython(create_legacy_and_personal_workspaces, migrations.RunPython.noop),
    ]
