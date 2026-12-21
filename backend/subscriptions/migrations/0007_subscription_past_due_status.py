from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('subscriptions', '0006_stripe_event_state_machine')]

    operations = [
        migrations.AlterField(
            model_name='subscription',
            name='status',
            field=models.CharField(
                choices=[
                    ('active', 'Active'),
                    ('past_due', 'Past due'),
                    ('cancelled', 'Cancelled'),
                    ('expired', 'Expired'),
                    ('trial', 'Trial'),
                    ('paused', 'Paused'),
                ],
                default='trial',
                max_length=20,
            ),
        ),
    ]
