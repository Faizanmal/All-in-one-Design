# Generated manually for 04-rate-limits-and-cost-abuse

from decimal import Decimal

from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):

    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
        ('subscriptions', '0004_alter_creatorprofile_user_and_more'),
    ]

    operations = [
        migrations.AddField(
            model_name='aiusagequota',
            name='credits_limit',
            field=models.IntegerField(
                default=100,
                help_text='Monthly credit budget; -1 unlimited',
            ),
        ),
        migrations.AddField(
            model_name='aiusagequota',
            name='credits_used',
            field=models.IntegerField(default=0),
        ),
        migrations.AddField(
            model_name='aiusagequota',
            name='credits_reserved',
            field=models.IntegerField(
                default=0,
                help_text='Credits held by in-flight reservations',
            ),
        ),
        migrations.CreateModel(
            name='AICreditLedgerEntry',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('idempotency_key', models.CharField(max_length=64)),
                ('request_type', models.CharField(max_length=50)),
                ('status', models.CharField(
                    choices=[
                        ('reserved', 'Reserved'),
                        ('settled', 'Settled'),
                        ('refunded', 'Refunded'),
                        ('cancelled', 'Cancelled'),
                    ],
                    default='reserved',
                    max_length=20,
                )),
                ('credits_reserved', models.IntegerField(default=0)),
                ('credits_settled', models.IntegerField(default=0)),
                ('estimated_cost_internal', models.DecimalField(
                    decimal_places=4, default=Decimal('0'), max_digits=10,
                )),
                ('settled_cost_internal', models.DecimalField(
                    decimal_places=4, default=Decimal('0'), max_digits=10,
                )),
                ('error_message', models.CharField(blank=True, max_length=500)),
                ('metadata', models.JSONField(blank=True, default=dict)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('quota', models.ForeignKey(
                    blank=True,
                    null=True,
                    on_delete=django.db.models.deletion.CASCADE,
                    related_name='ledger_entries',
                    to='subscriptions.aiusagequota',
                )),
                ('usage_record', models.ForeignKey(
                    blank=True,
                    null=True,
                    on_delete=django.db.models.deletion.SET_NULL,
                    related_name='ledger_entries',
                    to='subscriptions.aiusagerecord',
                )),
                ('user', models.ForeignKey(
                    on_delete=django.db.models.deletion.CASCADE,
                    related_name='ai_credit_ledger',
                    to=settings.AUTH_USER_MODEL,
                )),
            ],
            options={
                'ordering': ['-created_at'],
            },
        ),
        migrations.AddIndex(
            model_name='aicreditledgerentry',
            index=models.Index(
                fields=['user', 'status', '-created_at'],
                name='subscriptio_user_id_ledg_idx',
            ),
        ),
        migrations.AddIndex(
            model_name='aicreditledgerentry',
            index=models.Index(
                fields=['idempotency_key'],
                name='subscriptio_idemp_idx',
            ),
        ),
        migrations.AddConstraint(
            model_name='aicreditledgerentry',
            constraint=models.UniqueConstraint(
                fields=('user', 'idempotency_key'),
                name='uniq_user_idempotency_key',
            ),
        ),
    ]
