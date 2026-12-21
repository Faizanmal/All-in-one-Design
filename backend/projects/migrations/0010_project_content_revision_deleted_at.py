from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('projects', '0009_alter_userpreference_user'),
    ]

    operations = [
        migrations.AddField(
            model_name='project',
            name='content_revision',
            field=models.PositiveIntegerField(
                default=0,
                help_text='Monotonic revision for save_design conflict detection',
            ),
        ),
        migrations.AddField(
            model_name='project',
            name='deleted_at',
            field=models.DateTimeField(blank=True, db_index=True, null=True),
        ),
    ]
