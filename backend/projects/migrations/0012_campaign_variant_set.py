import uuid

import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
        ('projects', '0011_project_workspace'),
    ]

    operations = [
        migrations.CreateModel(
            name='CampaignVariantSet',
            fields=[
                ('id', models.UUIDField(default=uuid.uuid4, editable=False, primary_key=True, serialize=False)),
                ('shared_copy_map', models.JSONField(default=dict)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('owner', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='campaign_variant_sets', to=settings.AUTH_USER_MODEL)),
                ('source_project', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='campaign_variant_sets', to='projects.project')),
            ],
            options={'ordering': ['-created_at']},
        ),
        migrations.CreateModel(
            name='CampaignVariant',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('format', models.CharField(max_length=64)),
                ('is_source', models.BooleanField(default=False)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('campaign', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='variants', to='projects.campaignvariantset')),
                ('project', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='campaign_variant_links', to='projects.project')),
            ],
        ),
        migrations.AddConstraint(
            model_name='campaignvariant',
            constraint=models.UniqueConstraint(fields=('campaign', 'project'), name='unique_campaign_variant_project'),
        ),
    ]
