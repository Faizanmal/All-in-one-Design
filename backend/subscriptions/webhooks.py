"""Verified, idempotent Stripe webhook processing and subscription state updates."""
import hashlib
import logging
from datetime import datetime, timezone as dt_timezone
from decimal import Decimal

import stripe
from django.conf import settings
from django.db import IntegrityError, transaction
from django.http import HttpResponse
from django.utils import timezone
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_POST

from .models import Invoice, Payment, StripeWebhookEvent, Subscription, SubscriptionTier

logger = logging.getLogger('subscriptions')
stripe.api_key = getattr(settings, 'STRIPE_SECRET_KEY', None)
WEBHOOK_SECRET = getattr(settings, 'STRIPE_WEBHOOK_SECRET', None)


class DeferredStripeEvent(Exception):
    """Return a retryable failure when prerequisite Stripe state has not arrived yet."""


def _as_epoch(value, fallback=None):
    if value is None:
        return fallback
    try:
        return int(value)
    except (TypeError, ValueError):
        return fallback


def _as_datetime(value):
    epoch = _as_epoch(value)
    return datetime.fromtimestamp(epoch, tz=dt_timezone.utc) if epoch is not None else None


def _object_id(obj):
    value = obj.get('id', '') if hasattr(obj, 'get') else ''
    return str(value or '')


def _event_is_stale(subscription, created, event_id):
    incoming = (_as_epoch(created, 0), str(event_id or ''))
    current = (subscription.last_subscription_event_created, subscription.last_subscription_event_id)
    return bool(subscription.last_subscription_event_id) and incoming <= current


def _mark_subscription_event(subscription, created, event_id):
    subscription.last_subscription_event_created = _as_epoch(created, 0)
    subscription.last_subscription_event_id = str(event_id or '')


def _tier_for_stripe_subscription(stripe_subscription):
    items = stripe_subscription.get('items') or {}
    item_list = items.get('data') or []
    first = item_list[0] if item_list else {}
    price = first.get('price') or {}
    price_id = price.get('id')
    if not price_id:
        return None, None
    tier = SubscriptionTier.objects.filter(
        stripe_price_id_monthly=price_id,
    ).first() or SubscriptionTier.objects.filter(stripe_price_id_yearly=price_id).first()
    recurring = price.get('recurring') or {}
    period = 'yearly' if recurring.get('interval') == 'year' else 'monthly'
    return tier, period


@csrf_exempt
@require_POST
def stripe_webhook(request):
    """Verify, deduplicate and atomically apply Stripe events."""
    if not getattr(settings, 'BILLING_WEBHOOKS_ENABLED', True):
        # Return a retryable response so Stripe retains delivery while rollout is paused.
        return HttpResponse(status=503)
    payload = request.body
    if not WEBHOOK_SECRET:
        logger.error('Stripe webhook secret not configured')
        return HttpResponse(status=503)
    try:
        event = stripe.Webhook.construct_event(
            payload, request.META.get('HTTP_STRIPE_SIGNATURE'), WEBHOOK_SECRET,
        )
    except ValueError:
        return HttpResponse(status=400)
    except stripe.error.SignatureVerificationError:
        return HttpResponse(status=400)

    # Stripe v14 returns a StripeObject, not a plain dict. Normalize once so
    # the state machine below can use the same mapping contract in tests and prod.
    if hasattr(event, 'to_dict'):
        event = event.to_dict()
    elif not isinstance(event, dict):
        return HttpResponse(status=400)

    event_id = str(event.get('id') or '')
    event_type = str(event.get('type') or '')
    event_created = _as_epoch(event.get('created'), 0)
    data = (event.get('data') or {}).get('object') or {}
    if not event_id or not event_type or not isinstance(data, dict):
        return HttpResponse(status=400)

    try:
        with transaction.atomic():
            try:
                # Savepoint isolates a duplicate-key race without breaking the outer transaction.
                with transaction.atomic():
                    receipt = StripeWebhookEvent.objects.create(
                        event_id=event_id,
                        event_type=event_type,
                        object_id=_object_id(data),
                        stripe_created=event_created,
                        payload_sha256=hashlib.sha256(payload).hexdigest(),
                    )
            except IntegrityError:
                receipt = StripeWebhookEvent.objects.select_for_update().filter(event_id=event_id).first()
                if receipt and receipt.processed_at:
                    return HttpResponse(status=200)
                # A committed but incomplete receipt is exceptional; ask Stripe to retry.
                return HttpResponse(status=503)

            logger.info('Processing Stripe event id=%s type=%s', event_id, event_type)
            handled = _dispatch_event(event_type, data, event_created, event_id)
            if not handled:
                raise DeferredStripeEvent(f'Prerequisite state missing for {event_type}')
            receipt.processed_at = timezone.now()
            receipt.save(update_fields=['processed_at'])
    except DeferredStripeEvent as exc:
        logger.warning('Deferring Stripe event id=%s: %s', event_id, exc)
        return HttpResponse(status=503)
    except Exception:
        logger.exception('Error handling Stripe event id=%s type=%s', event_id, event_type)
        return HttpResponse(status=500)
    return HttpResponse(status=200)


def _dispatch_event(event_type, data, created, event_id):
    handlers = {
        'checkout.session.completed': lambda: handle_checkout_completed(data, created, event_id),
        'customer.subscription.updated': lambda: handle_subscription_updated(data, created, event_id),
        'customer.subscription.deleted': lambda: handle_subscription_deleted(data, created, event_id),
        'invoice.payment_succeeded': lambda: handle_payment_succeeded(data, created),
        'invoice.payment_failed': lambda: handle_payment_failed(data, created),
    }
    handler = handlers.get(event_type)
    return True if handler is None else handler()


def handle_checkout_completed(session, event_created=0, event_id=''):
    """Apply a completed checkout only after retrieving its provider subscription."""
    customer_id = session.get('customer')
    subscription_id = session.get('subscription')
    metadata = session.get('metadata') or {}
    user_id = metadata.get('user_id')
    tier_slug = metadata.get('tier_slug')
    if not user_id or not tier_slug or not subscription_id:
        logger.error('Checkout event is missing user, tier or subscription metadata')
        return False

    from django.contrib.auth import get_user_model
    user = get_user_model().objects.filter(pk=user_id, is_active=True).first()
    tier = SubscriptionTier.objects.filter(slug=tier_slug, is_active=True).first()
    if not user or not tier:
        return False

    existing = Subscription.objects.select_for_update().filter(user=user).first()
    if existing and _event_is_stale(existing, event_created, event_id):
        return True
    if existing and existing.stripe_subscription_id and existing.stripe_subscription_id != subscription_id:
        # Do not silently replace another active Stripe subscription/customer.
        if existing.is_active():
            logger.error('Refusing checkout that would replace active subscription for user=%s', user.pk)
            return False

    stripe_sub = stripe.Subscription.retrieve(subscription_id)
    stripe_data = stripe_sub.to_dict() if hasattr(stripe_sub, 'to_dict') else dict(stripe_sub)
    provider_tier, billing_period = _tier_for_stripe_subscription(stripe_data)
    tier = provider_tier or tier
    subscription, _ = Subscription.objects.update_or_create(
        user=user,
        defaults={
            'tier': tier,
            'status': 'active',
            'stripe_customer_id': customer_id or '',
            'stripe_subscription_id': subscription_id,
            'start_date': _as_datetime(stripe_data.get('start_date')) or timezone.now(),
            'next_billing_date': _as_datetime(stripe_data.get('current_period_end')),
            'end_date': _as_datetime(stripe_data.get('cancel_at')) if stripe_data.get('cancel_at_period_end') else None,
            'auto_renew': not bool(stripe_data.get('cancel_at_period_end')),
            'billing_period': billing_period or metadata.get('billing_period', 'monthly'),
            'last_subscription_event_created': _as_epoch(event_created, 0),
            'last_subscription_event_id': str(event_id or ''),
        },
    )
    return bool(subscription.pk)


def handle_subscription_updated(stripe_subscription, event_created=0, event_id=''):
    """Apply only the newest subscription-state event for this Stripe subscription."""
    subscription_id = stripe_subscription.get('id')
    subscription = Subscription.objects.select_for_update().filter(stripe_subscription_id=subscription_id).first()
    if not subscription:
        logger.warning('Subscription not found: %s', subscription_id)
        return False
    if _event_is_stale(subscription, event_created, event_id):
        logger.info('Ignoring out-of-order subscription event id=%s', event_id)
        return True

    status_map = {
        'active': 'active', 'past_due': 'past_due', 'unpaid': 'past_due',
        'incomplete': 'past_due', 'incomplete_expired': 'expired',
        'canceled': 'cancelled', 'trialing': 'trial', 'paused': 'paused',
    }
    provider_status = stripe_subscription.get('status')
    if provider_status not in status_map:
        logger.warning('Unknown Stripe subscription status=%s id=%s', provider_status, subscription_id)
        return False

    provider_tier, billing_period = _tier_for_stripe_subscription(stripe_subscription)
    if provider_tier:
        subscription.tier = provider_tier
    if billing_period:
        subscription.billing_period = billing_period
    subscription.status = status_map[provider_status]
    subscription.stripe_customer_id = stripe_subscription.get('customer') or subscription.stripe_customer_id
    subscription.auto_renew = not bool(stripe_subscription.get('cancel_at_period_end'))
    subscription.next_billing_date = _as_datetime(stripe_subscription.get('current_period_end')) or subscription.next_billing_date
    cancel_at = _as_datetime(stripe_subscription.get('cancel_at'))
    subscription.end_date = (
        cancel_at or subscription.next_billing_date
        if subscription.status == 'active' and not subscription.auto_renew else None
    )
    if subscription.status == 'cancelled':
        subscription.cancelled_at = _as_datetime(stripe_subscription.get('canceled_at')) or timezone.now()
        subscription.end_date = _as_datetime(stripe_subscription.get('ended_at')) or timezone.now()
    elif subscription.auto_renew:
        subscription.cancelled_at = None
        subscription.end_date = None
    trial_end = _as_datetime(stripe_subscription.get('trial_end'))
    if trial_end:
        subscription.trial_end_date = trial_end
    _mark_subscription_event(subscription, event_created, event_id)
    subscription.save()
    return True


def handle_subscription_deleted(stripe_subscription, event_created=0, event_id=''):
    subscription_id = stripe_subscription.get('id')
    subscription = Subscription.objects.select_for_update().filter(stripe_subscription_id=subscription_id).first()
    if not subscription:
        return False
    if _event_is_stale(subscription, event_created, event_id):
        return True
    subscription.status = 'cancelled'
    subscription.auto_renew = False
    subscription.cancelled_at = _as_datetime(stripe_subscription.get('canceled_at')) or timezone.now()
    subscription.end_date = _as_datetime(stripe_subscription.get('ended_at')) or timezone.now()
    _mark_subscription_event(subscription, event_created, event_id)
    subscription.save()
    return True


def handle_payment_succeeded(invoice, event_created=0):
    """Upsert one payment/invoice pair and never regress a newer invoice state."""
    subscription_id = invoice.get('subscription')
    invoice_id = invoice.get('id')
    if not subscription_id or not invoice_id:
        return False
    subscription = Subscription.objects.select_for_update().filter(stripe_subscription_id=subscription_id).select_related('user').first()
    if not subscription:
        return False
    amount = (Decimal(str(invoice.get('amount_paid', 0))) / Decimal('100')).quantize(Decimal('0.01'))
    currency = str(invoice.get('currency') or 'usd').upper()[:3]
    payment, created = Payment.objects.get_or_create(
        stripe_invoice_id=str(invoice_id),
        defaults={
            'user': subscription.user, 'subscription': subscription, 'amount': amount,
            'currency': currency, 'status': 'completed',
            'stripe_payment_intent_id': str(invoice.get('payment_intent') or ''),
            'stripe_event_created': _as_epoch(event_created, 0),
            'completed_at': timezone.now(),
        },
    )
    previous_status = payment.status
    if not created and _as_epoch(event_created, 0) >= payment.stripe_event_created:
        payment.user = subscription.user
        payment.subscription = subscription
        payment.amount = amount
        payment.currency = currency
        payment.status = 'completed'
        payment.stripe_payment_intent_id = str(invoice.get('payment_intent') or '')
        payment.stripe_event_created = _as_epoch(event_created, 0)
        payment.completed_at = payment.completed_at or timezone.now()
        payment.save()

    Invoice.objects.update_or_create(
        stripe_invoice_id=str(invoice_id),
        defaults={
            'user': subscription.user, 'subscription': subscription, 'payment': payment,
            'invoice_number': f'INV-{subscription.user_id}-{invoice_id}'[:100],
            'amount': amount, 'total_amount': amount,
            'currency': currency, 'is_paid': True,
            'invoice_pdf_url': invoice.get('invoice_pdf') or '',
            'issue_date': timezone.now().date(), 'due_date': timezone.now().date(),
            'paid_date': timezone.now().date(),
        },
    )

    if not event_created or event_created > subscription.last_subscription_event_created:
        subscription.status = 'active'
        if not subscription.end_date or subscription.end_date > timezone.now():
            subscription.end_date = None
        subscription.save(update_fields=['status', 'end_date', 'updated_at'])
    if created or previous_status != 'completed':
        from notifications.email_service import send_payment_succeeded_email
        transaction.on_commit(lambda: send_payment_succeeded_email.delay(subscription.pk, float(amount)))
    return True


def handle_payment_failed(invoice, event_created=0):
    """Record/update failed invoice state; an older retry cannot overwrite success."""
    subscription_id = invoice.get('subscription')
    invoice_id = invoice.get('id')
    if not subscription_id or not invoice_id:
        return False
    subscription = Subscription.objects.select_for_update().filter(stripe_subscription_id=subscription_id).select_related('user').first()
    if not subscription:
        return False
    amount = (Decimal(str(invoice.get('amount_due', 0))) / Decimal('100')).quantize(Decimal('0.01'))
    payment, created = Payment.objects.get_or_create(
        stripe_invoice_id=str(invoice_id),
        defaults={
            'user': subscription.user, 'subscription': subscription, 'amount': amount,
            'currency': str(invoice.get('currency') or 'usd').upper()[:3],
            'status': 'failed', 'stripe_payment_intent_id': str(invoice.get('payment_intent') or ''),
            'stripe_event_created': _as_epoch(event_created, 0),
        },
    )
    if not created and _as_epoch(event_created, 0) >= payment.stripe_event_created:
        payment.status = 'failed'
        payment.amount = amount
        payment.stripe_event_created = _as_epoch(event_created, 0)
        payment.stripe_payment_intent_id = str(invoice.get('payment_intent') or '')
        payment.save(update_fields=['status', 'amount', 'stripe_event_created', 'stripe_payment_intent_id'])
    if event_created and event_created < payment.stripe_event_created:
        return True
    if not event_created or event_created > subscription.last_subscription_event_created:
        subscription.status = 'past_due'
        subscription.save(update_fields=['status', 'updated_at'])
    from notifications.email_service import send_payment_failed_email
    transaction.on_commit(lambda: send_payment_failed_email.delay(subscription.pk))
    return True
