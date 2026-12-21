import django.db.models.deletion
import uuid
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ('whitelabel', '0001_initial'),
        ('projects', '0004_projectsnapshot_versioncomment_versiondiff_and_more'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name='ClientApproval',
            fields=[
                ('id', models.UUIDField(default=uuid.uuid4, editable=False, primary_key=True, serialize=False)),
                ('revision_number', models.PositiveIntegerField()),
                ('revision_hash', models.CharField(max_length=64)),
                ('decision', models.CharField(choices=[('approved', 'Approved'), ('changes_requested', 'Changes requested')], max_length=24)),
                ('message', models.TextField(blank=True, max_length=5000)),
                ('reviewer_name', models.CharField(max_length=255)),
                ('reviewer_email', models.EmailField(max_length=254)),
                ('trace_id', models.UUIDField(default=uuid.uuid4, editable=False, unique=True)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('client', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='approvals', to='whitelabel.client')),
                ('project', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='client_approvals', to='projects.project')),
                ('snapshot', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='client_approvals', to='projects.projectsnapshot')),
            ],
            options={'ordering': ['-created_at']},
        ),
        migrations.AddIndex(
            model_name='clientapproval',
            index=models.Index(fields=['client', 'project', '-created_at'], name='whl_appr_client_proj_ct'),
        ),
    ]
