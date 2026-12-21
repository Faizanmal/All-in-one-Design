from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('projects', '0012_campaign_variant_set')]

    operations = [
        migrations.AddField(
            model_name='campaignvariantset',
            name='idempotency_key',
            field=models.UUIDField(blank=True, null=True),
        ),
        migrations.AddConstraint(
            model_name='campaignvariantset',
            constraint=models.UniqueConstraint(fields=('owner', 'source_project', 'idempotency_key'), name='unique_campaign_create_request'),
        ),
    ]
