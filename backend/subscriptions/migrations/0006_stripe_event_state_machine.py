from django.db import migrations, models
from django.utils import timezone


def deduplicate_existing_stripe_invoices(apps, schema_editor):
    """Preserve one historic row per provider invoice before adding uniqueness."""
    Payment = apps.get_model('subscriptions', 'Payment')
    Invoice = apps.get_model('subscriptions', 'Invoice')
    database = schema_editor.connection.alias

    # Keep the earliest invoice record. Older webhook code could create one row
    # per delivery, and Invoice.payment is a one-to-one relation.
    invoice_ids = (Invoice.objects.using(database).exclude(stripe_invoice_id='')
                   .values_list('stripe_invoice_id', flat=True).distinct())
    for stripe_invoice_id in invoice_ids.iterator():
        invoice_pks = list(Invoice.objects.using(database)
                           .filter(stripe_invoice_id=stripe_invoice_id)
                           .order_by('pk').values_list('pk', flat=True))
        if len(invoice_pks) > 1:
            Invoice.objects.using(database).filter(pk__in=invoice_pks[1:]).delete()

    payment_ids = (Payment.objects.using(database).exclude(stripe_invoice_id='')
                   .values_list('stripe_invoice_id', flat=True).distinct())
    for stripe_invoice_id in payment_ids.iterator():
        payment_pks = list(Payment.objects.using(database)
                           .filter(stripe_invoice_id=stripe_invoice_id)
                           .order_by('pk').values_list('pk', flat=True))
        if len(payment_pks) > 1:
            canonical_pk = payment_pks[0]
            Invoice.objects.using(database).filter(
                stripe_invoice_id=stripe_invoice_id,
                payment_id__in=payment_pks[1:],
            ).update(payment_id=canonical_pk)
            Payment.objects.using(database).filter(pk__in=payment_pks[1:]).delete()


class Migration(migrations.Migration):
    dependencies = [('subscriptions', '0005_aicreditledger_and_credits')]

    operations = [
        migrations.AddField(
            model_name='subscription', name='last_subscription_event_created',
            field=models.PositiveBigIntegerField(default=0),
        ),
        migrations.AddField(
            model_name='subscription', name='last_subscription_event_id',
            field=models.CharField(blank=True, max_length=255),
        ),
        migrations.AddField(
            model_name='payment', name='stripe_event_created',
            field=models.PositiveBigIntegerField(default=0),
        ),
        migrations.RunPython(deduplicate_existing_stripe_invoices, migrations.RunPython.noop),
        migrations.AddConstraint(
            model_name='payment',
            constraint=models.UniqueConstraint(
                condition=~models.Q(stripe_invoice_id=''), fields=('stripe_invoice_id',),
                name='uniq_payment_stripe_invoice_nonempty',
            ),
        ),
        migrations.AddConstraint(
            model_name='invoice',
            constraint=models.UniqueConstraint(
                condition=~models.Q(stripe_invoice_id=''), fields=('stripe_invoice_id',),
                name='uniq_invoice_stripe_invoice_nonempty',
            ),
        ),
        migrations.CreateModel(
            name='StripeWebhookEvent',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('event_id', models.CharField(max_length=255, unique=True)),
                ('event_type', models.CharField(max_length=100)),
                ('object_id', models.CharField(blank=True, max_length=255)),
                ('stripe_created', models.PositiveBigIntegerField(default=0)),
                ('payload_sha256', models.CharField(max_length=64)),
                ('received_at', models.DateTimeField(default=timezone.now)),
                ('processed_at', models.DateTimeField(blank=True, null=True)),
            ],
            options={'ordering': ['-received_at']},
        ),
        migrations.AddIndex(
            model_name='stripewebhookevent',
            index=models.Index(fields=['event_type', 'object_id', 'stripe_created'], name='subs_stripe_event_idx'),
        ),
    ]
