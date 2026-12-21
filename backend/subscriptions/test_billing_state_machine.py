"""Behavior tests for Stripe webhook idempotency, ordering and account entitlements."""
import json
import time
from datetime import timedelta
from decimal import Decimal
from unittest.mock import patch

import pytest
import stripe
from django.contrib.auth.models import User
from django.test import Client, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from subscriptions.models import (
    Invoice, Payment, StripeWebhookEvent, Subscription, SubscriptionTier,
)


@pytest.fixture
def billing_accounts(db):
    owner = User.objects.create_user('billing_owner', 'bill@example.test', 'secret')
    other = User.objects.create_user('billing_other', 'other@example.test', 'secret')
    free = SubscriptionTier.objects.create(
        name='Free test', slug='free-test', description='free',
        price_monthly=Decimal('0'), price_yearly=Decimal('0'), max_projects=3,
        max_ai_requests_per_month=10, max_storage_mb=100,
        stripe_price_id_monthly='price_free', features={'advanced_ai': False},
    )
    pro = SubscriptionTier.objects.create(
        name='Pro test', slug='pro-test', description='pro',
        price_monthly=Decimal('20'), price_yearly=Decimal('200'), max_projects=50,
        max_ai_requests_per_month=500, max_storage_mb=5000,
        stripe_price_id_monthly='price_pro', stripe_price_id_yearly='price_pro_year',
        features={'advanced_ai': True},
    )
    sub = Subscription.objects.create(
        user=owner, tier=free, status='active', stripe_customer_id='cus_test',
        stripe_subscription_id='sub_test', next_billing_date=timezone.now() + timedelta(days=10),
    )
    api = APIClient()
    api.force_authenticate(owner)
    outsider = APIClient()
    outsider.force_authenticate(other)
    return owner, other, free, pro, sub, api, outsider


def signed_event(event, secret='whsec_unit_test'):
    payload = json.dumps(event, separators=(',', ':')).encode()
    timestamp = int(time.time())
    signature = stripe.WebhookSignature.generate_signature_header(payload.decode(), secret, timestamp)
    response = Client().post(
        '/api/v1/subscriptions/webhook/', payload, content_type='application/json',
        HTTP_STRIPE_SIGNATURE=signature,
    )
    return response


def stripe_event(event_id, event_type, created, data):
    return {'id': event_id, 'object': 'event', 'type': event_type, 'created': created, 'data': {'object': data}}


@pytest.mark.django_db
class TestStripeEventStateMachine:
    @override_settings(BILLING_WEBHOOKS_ENABLED=False)
    def test_rollout_pause_returns_retryable_response(self):
        response = Client().post('/api/v1/subscriptions/webhook/', b'{}', content_type='application/json')
        assert response.status_code == 503

    def test_duplicate_and_distinct_paid_events_do_not_duplicate_payment_invoice_or_credits(self, billing_accounts):
        owner, _, _, _, sub, _, _ = billing_accounts
        from subscriptions.quota_models import AIUsageQuota
        period_start = timezone.now().date().replace(day=1)
        next_month = period_start.replace(day=28) + timedelta(days=4)
        quota = AIUsageQuota.objects.create(
            user=owner, period_start=period_start, period_end=next_month - timedelta(days=next_month.day),
            ai_requests_limit=100, ai_tokens_limit=10000, credits_limit=100,
            credits_used=8, credits_reserved=2,
        )
        invoice = {
            'id': 'in_month_01', 'subscription': sub.stripe_subscription_id,
            'amount_paid': 2000, 'amount_due': 2000, 'currency': 'usd',
            'payment_intent': 'pi_month_01', 'invoice_pdf': 'https://stripe.example/invoice.pdf',
        }
        event = stripe_event('evt_paid_1', 'invoice.payment_succeeded', 200, invoice)
        with patch('subscriptions.webhooks.WEBHOOK_SECRET', 'whsec_unit_test'), \
             patch('notifications.email_service.send_payment_succeeded_email.delay'):
            assert signed_event(event).status_code == 200
            assert signed_event(event).status_code == 200
            # A second delivery object for the same invoice cannot create a second charge record.
            assert signed_event(stripe_event('evt_paid_replay', 'invoice.payment_succeeded', 201, invoice)).status_code == 200

        assert StripeWebhookEvent.objects.filter(event_type='invoice.payment_succeeded').count() == 2
        assert Payment.objects.filter(stripe_invoice_id='in_month_01').count() == 1
        assert Invoice.objects.filter(stripe_invoice_id='in_month_01').count() == 1
        quota.refresh_from_db()
        assert (quota.credits_used, quota.credits_reserved) == (8, 2)

    def test_out_of_order_subscription_and_invoice_events_cannot_revert_newer_state(self, billing_accounts):
        _, _, free, pro, sub, _, _ = billing_accounts
        def provider_subscription(status, price_id):
            return {
                'id': sub.stripe_subscription_id, 'customer': sub.stripe_customer_id,
                'status': status, 'current_period_end': int((timezone.now() + timedelta(days=10)).timestamp()),
                'items': {'data': [{'price': {'id': price_id, 'recurring': {'interval': 'month'}}}]},
            }

        paid_invoice = {
            'id': 'in_ordered', 'subscription': sub.stripe_subscription_id,
            'amount_paid': 2000, 'amount_due': 2000, 'currency': 'usd', 'payment_intent': 'pi_ordered',
        }
        with patch('subscriptions.webhooks.WEBHOOK_SECRET', 'whsec_unit_test'), \
             patch('notifications.email_service.send_payment_succeeded_email.delay'), \
             patch('notifications.email_service.send_payment_failed_email.delay'):
            assert signed_event(stripe_event('evt_sub_new', 'customer.subscription.updated', 300, provider_subscription('active', 'price_pro'))).status_code == 200
            assert signed_event(stripe_event('evt_invoice_failed_new', 'invoice.payment_failed', 400, paid_invoice)).status_code == 200
            assert signed_event(stripe_event('evt_invoice_paid_new', 'invoice.payment_succeeded', 500, paid_invoice)).status_code == 200
            # Older provider deliveries are acknowledged but must not revert state.
            assert signed_event(stripe_event('evt_sub_old', 'customer.subscription.updated', 200, provider_subscription('past_due', 'price_free'))).status_code == 200
            assert signed_event(stripe_event('evt_invoice_failed_old', 'invoice.payment_failed', 450, paid_invoice)).status_code == 200

        sub.refresh_from_db()
        payment = Payment.objects.get(stripe_invoice_id='in_ordered')
        assert sub.tier_id == pro.id
        assert sub.status == 'active'
        assert payment.status == 'completed'
        assert payment.stripe_event_created == 500
        assert free.id != pro.id

    def test_upgrade_confirmation_and_period_end_cancel_preserve_entitlements_until_expiry(self, billing_accounts):
        owner, _, free, pro, sub, api, _ = billing_accounts
        update_path = '/api/v1/subscriptions/subscriptions/update_subscription/'
        with patch('subscriptions.views.StripeService.change_subscription_price', return_value=True):
            requested = api.patch(
                update_path, {'tier': pro.slug, 'billing_period': 'monthly'}, format='json',
                HTTP_IDEMPOTENCY_KEY='upgrade-attempt-0001',
            )
        assert requested.status_code == 202
        sub.refresh_from_db()
        assert sub.tier_id == free.id  # Wait for signed customer.subscription.updated.

        with patch('subscriptions.webhooks.WEBHOOK_SECRET', 'whsec_unit_test'):
            changed = {
                'id': sub.stripe_subscription_id, 'customer': sub.stripe_customer_id,
                'status': 'active', 'current_period_end': int((timezone.now() + timedelta(days=10)).timestamp()),
                'items': {'data': [{'price': {'id': 'price_pro', 'recurring': {'interval': 'month'}}}]},
            }
            assert signed_event(stripe_event('evt_upgrade_confirmed', 'customer.subscription.updated', 600, changed)).status_code == 200
        sub.refresh_from_db()
        assert sub.tier_id == pro.id and sub.is_active()

        cancel_path = '/api/v1/subscriptions/subscriptions/cancel/'
        with patch('subscriptions.views.StripeService.cancel_subscription', return_value=True):
            response = api.post(cancel_path, {'immediate': False}, format='json')
        assert response.status_code == 200
        sub.refresh_from_db()
        assert not sub.auto_renew and sub.end_date == sub.next_billing_date
        assert sub.is_active()  # Paid access remains until the already-paid period ends.
        sub.end_date = timezone.now() - timedelta(seconds=1)
        sub.save(update_fields=['end_date'])
        assert not sub.is_active()

    def test_other_account_cannot_read_or_change_subscription_and_bad_input_is_rejected(self, billing_accounts):
        _, _, _, pro, sub, api, outsider = billing_accounts
        assert outsider.get('/api/v1/subscriptions/subscriptions/current/').status_code == 404
        assert outsider.patch(
            f'/api/v1/subscriptions/subscriptions/{sub.pk}/', {'status': 'active'}, format='json',
        ).status_code in (405, 404)
        assert api.patch(
            '/api/v1/subscriptions/subscriptions/update_subscription/',
            {'tier': pro.slug, 'billing_period': 'weekly'}, format='json',
            HTTP_IDEMPOTENCY_KEY='bad-period-0001',
        ).status_code == 400
        with patch('subscriptions.views.StripeService.change_subscription_price', return_value=False):
            provider_timeout = api.patch(
                '/api/v1/subscriptions/subscriptions/update_subscription/',
                {'tier': pro.slug, 'billing_period': 'monthly'}, format='json',
                HTTP_IDEMPOTENCY_KEY='provider-failure-001',
            )
        assert provider_timeout.status_code == 502
        sub.refresh_from_db()
        assert sub.tier.slug == 'free-test'  # No local entitlement mutation on provider failure.
        with patch('subscriptions.webhooks.WEBHOOK_SECRET', 'whsec_unit_test'):
            invalid_signature = Client().post(
                '/api/v1/subscriptions/webhook/', b'{broken', content_type='application/json',
                HTTP_STRIPE_SIGNATURE='t=0,v1=invalid',
            )
        assert invalid_signature.status_code == 400
