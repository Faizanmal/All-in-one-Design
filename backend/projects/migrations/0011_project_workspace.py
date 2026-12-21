from django.db import migrations, models
import django.db.models.deletion


def attach_explicit_single_team_projects(apps, schema_editor):
    Project = apps.get_model('projects', 'Project')
    TeamProject = apps.get_model('teams', 'TeamProject')
    Workspace = apps.get_model('teams', 'Workspace')
    db = schema_editor.connection.alias
    links = TeamProject.objects.using(db).filter(is_shared=True).values_list('project_id', 'team_id').order_by('project_id')
    associations = {}
    for project_id, team_id in links.iterator():
        associations.setdefault(project_id, []).append(team_id)
    for project_id, team_ids in associations.items():
        # Only convert a project that was explicitly linked to exactly one team.
        # Personal projects without TeamProject rows and ambiguous multi-team
        # projects remain untouched for a deliberate owner migration later.
        if len(team_ids) == 1:
            workspace = Workspace.objects.using(db).filter(legacy_team_id=team_ids[0]).first()
            if workspace:
                Project.objects.using(db).filter(pk=project_id, workspace__isnull=True).update(workspace_id=workspace.pk)


class Migration(migrations.Migration):
    dependencies = [
        ('projects', '0010_project_content_revision_deleted_at'),
        ('teams', '0005_workspace_rbac'),
    ]

    operations = [
        migrations.AddField(
            model_name='project',
            name='workspace',
            field=models.ForeignKey(blank=True, db_index=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='projects', to='teams.workspace'),
        ),
        migrations.RunPython(attach_explicit_single_team_projects, migrations.RunPython.noop),
    ]
