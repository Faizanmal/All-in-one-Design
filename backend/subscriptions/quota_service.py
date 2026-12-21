"""
AI Cost & Quota Management Service

Provides comprehensive quota tracking, cost estimation, budget alerts,
and dry-run capabilities for AI services.
"""
from __future__ import annotations

from django.db import transaction
from django.contrib.auth.models import User
from django.utils import timezone
from django.core.cache import cache
from django.conf import settings
from decimal import Decimal
from datetime import timedelta
from typing import Dict, Any

# types imported for annotations
from .quota_models import AIUsageQuota, AIUsageRecord, AICreditLedgerEntry
from .abuse_limits import (
    abuse_limits_enabled,
    credits_for,
    PLAN_MONTHLY_CREDITS,
    max_concurrent_ai,
    max_concurrent_export,
    ENDPOINT_LIMITS,
    retry_after_seconds,
)
import logging
import uuid

logger = logging.getLogger('ai_services')

# Cost per 1000 tokens for different AI models
AI_MODEL_COSTS = {
    'gpt-4-turbo': {'input': Decimal('0.01'), 'output': Decimal('0.03')},
    'gpt-4': {'input': Decimal('0.03'), 'output': Decimal('0.06')},
    'gpt-3.5-turbo': {'input': Decimal('0.0005'), 'output': Decimal('0.0015')},
    'dall-e-3': {'per_image': Decimal('0.04')},  # 1024x1024
    'dall-e-3-hd': {'per_image': Decimal('0.08')},  # 1024x1792 or 1792x1024
    'groq-llama-3': {'input': Decimal('0.00027'), 'output': Decimal('0.00027')},
    'groq-mixtral': {'input': Decimal('0.00027'), 'output': Decimal('0.00027')},
}

# Request type to estimated token usage mapping
REQUEST_TOKEN_ESTIMATES = {
    'layout_generation': {'input': 500, 'output': 2000},
    'logo_generation': {'input': 300, 'output': 1500},
    'color_palette': {'input': 100, 'output': 200},
    'font_suggestion': {'input': 100, 'output': 300},
    'design_refinement': {'input': 800, 'output': 2500},
    'image_generation': {'images': 1},
    'design_critique': {'input': 600, 'output': 1000},
    'typography_suggestion': {'input': 200, 'output': 400},
    'layout_optimization': {'input': 500, 'output': 1500},
    'trend_analysis': {'input': 300, 'output': 800},
    'improvement_suggestions': {'input': 700, 'output': 1500},
    'image_to_design': {'input': 500, 'output': 2000},
    'style_transfer': {'input': 400, 'output': 1000},
    'voice_to_design': {'input': 300, 'output': 1500},
}


class QuotaExceededError(Exception):
    """Raised when user exceeds their quota limits."""

    def __init__(self, resource_type: str, limit: int, used: int, reset_at: timezone.datetime):
        self.resource_type = resource_type
        self.limit = limit
        self.used = used
        self.reset_at = reset_at
        super().__init__(
            f"Quota exceeded for {resource_type}. "
            f"Used: {used}/{limit}. Resets at: {reset_at.isoformat()}"
        )


class BudgetExceededError(Exception):
    """Raised when user exceeds their budget limit."""

    def __init__(self, budget_limit: Decimal, current_spend: Decimal, estimated_cost: Decimal):
        self.budget_limit = budget_limit
        self.current_spend = current_spend
        self.estimated_cost = estimated_cost
        super().__init__(
            f"Budget would be exceeded. "
            f"Limit: ${budget_limit}, Current: ${current_spend}, "
            f"Estimated cost: ${estimated_cost}"
        )


class QuotaService:
    """Service for managing AI usage quotas and cost tracking."""

    def __init__(self, user: User):
        self.user = user
        self._cache_key_prefix = f"quota:{user.id}"

    def get_current_quota(self) -> AIUsageQuota:
        """Get or create the current month's quota record."""
        from .models import Subscription
        from .quota_models import AIUsageQuota

        today = timezone.now().date()
        month_start = today.replace(day=1)

        # Try to get from cache first
        cache_key = f"{self._cache_key_prefix}:current"
        quota = cache.get(cache_key)

        if quota is None:
            try:
                subscription = Subscription.objects.select_related('tier').get(user=self.user)
            except Subscription.DoesNotExist:
                # Create default free tier limits
                subscription = None

            defaults = self._get_default_quota_limits(subscription)
            next_month = month_start.replace(day=28) + timedelta(days=4)
            defaults['period_end'] = next_month - timedelta(days=next_month.day)
            quota, created = AIUsageQuota.objects.get_or_create(
                user=self.user,
                period_start=month_start,
                defaults=defaults,
            )

            # Cache for 5 minutes
            cache.set(cache_key, quota, 300)

        return quota

    def _plan_slug(self, subscription) -> str:
        if not subscription or not getattr(subscription, 'tier', None):
            return 'free'
        name = (getattr(subscription.tier, 'name', '') or 'free').lower()
        for key in PLAN_MONTHLY_CREDITS:
            if key in name:
                return key
        return 'free'

    def _get_default_quota_limits(self, subscription) -> Dict[str, Any]:
        """Get default quota limits based on subscription tier."""
        plan = self._plan_slug(subscription)
        credits = PLAN_MONTHLY_CREDITS.get(plan, 100)
        if subscription and subscription.tier:
            tier = subscription.tier
            credits = getattr(tier, 'max_ai_credits_per_month', None) or credits
            return {
                'ai_requests_limit': tier.max_ai_requests_per_month,
                'ai_tokens_limit': getattr(tier, 'max_ai_tokens_per_month', 100000),
                'image_generations_limit': getattr(tier, 'max_image_generations', 10),
                'budget_limit': getattr(tier, 'ai_budget_limit', Decimal('10.00')),
                'credits_limit': credits,
                'credits_used': 0,
                'credits_reserved': 0,
            }

        # Free tier defaults
        return {
            'ai_requests_limit': 10,
            'ai_tokens_limit': 10000,
            'image_generations_limit': 3,
            'budget_limit': Decimal('1.00'),
            'credits_limit': PLAN_MONTHLY_CREDITS['free'],
            'credits_used': 0,
            'credits_reserved': 0,
        }

    def _locked_quota(self) -> AIUsageQuota:
        """Load current-period quota under row lock (no stale cache)."""
        from .models import Subscription

        today = timezone.now().date()
        month_start = today.replace(day=1)
        next_month = month_start.replace(day=28) + timedelta(days=4)
        period_end = next_month - timedelta(days=next_month.day)
        try:
            subscription = Subscription.objects.select_related('tier').get(user=self.user)
        except Subscription.DoesNotExist:
            subscription = None
        defaults = self._get_default_quota_limits(subscription)
        defaults['period_end'] = period_end
        cache.delete(f"{self._cache_key_prefix}:current")
        quota, _ = (
            AIUsageQuota.objects.select_for_update()
            .get_or_create(
                user=self.user,
                period_start=month_start,
                defaults=defaults,
            )
        )
        return quota

    def _public_credit_view(self, quota: AIUsageQuota, request_type: str = '') -> Dict[str, Any]:
        """Client-safe credit snapshot — never exposes USD / provider pricing."""
        needed = credits_for(request_type) if request_type else 0
        remaining = quota.credits_remaining
        return {
            'credits_remaining': remaining,
            'credits_limit': quota.credits_limit,
            'credits_this_request': needed,
            'period_end': quota.period_end.isoformat() if quota.period_end else None,
        }

    def acquire_concurrency_slot(self, scope: str = 'ai') -> bool:
        """Limit in-flight AI/export jobs per user via cache counter."""
        max_n = max_concurrent_ai() if scope == 'ai' else max_concurrent_export()
        key = f"{self._cache_key_prefix}:inflight:{scope}"
        current = int(cache.get(key) or 0)
        if current >= max_n:
            return False
        cache.set(key, current + 1, timeout=300)
        return True

    def release_concurrency_slot(self, scope: str = 'ai') -> None:
        key = f"{self._cache_key_prefix}:inflight:{scope}"
        current = cache.get(key) or 0
        cache.set(key, max(0, current - 1), timeout=300)

    def check_endpoint_rate(self, scope: str = 'ai') -> Dict[str, Any]:
        """Sliding window endpoint rate limit by authenticated identity."""
        limits = ENDPOINT_LIMITS.get(scope, ENDPOINT_LIMITS['default'])
        window = int(limits['window'])
        max_req = int(limits['requests'])
        key = f"{self._cache_key_prefix}:ep:{scope}"
        count = cache.get(key) or 0
        if count >= max_req:
            return {
                'allowed': False,
                'error': 'rate_limited',
                'retry_after': window,
                'message': 'Too many requests. Try again shortly.',
            }
        if count == 0:
            cache.set(key, 1, timeout=window)
        else:
            try:
                cache.incr(key)
            except ValueError:
                cache.set(key, count + 1, timeout=window)
        return {'allowed': True, 'retry_after': 0}

    def check_quota(
        self,
        request_type: str,
        dry_run: bool = False
    ) -> Dict[str, Any]:
        """
        Check if user has available quota for an AI request.

        Args:
            request_type: Type of AI request (e.g., 'layout_generation')
            dry_run: If True, only estimate cost without checking limits

        Returns:
            Dict with quota status and cost estimate
        """
        quota = self.get_current_quota()
        estimates = REQUEST_TOKEN_ESTIMATES.get(request_type, {'input': 500, 'output': 1000})

        # Calculate estimated cost (internal only)
        model = self._get_model_for_request(request_type)
        estimated_cost = self._calculate_cost(model, estimates)
        needed = credits_for(request_type)

        result = {
            'allowed': True,
            'dry_run': dry_run,
            'request_type': request_type,
            'estimated_tokens': estimates.get('input', 0) + estimates.get('output', 0),
            # Public opaque credits (no USD)
            'credits': self._public_credit_view(quota, request_type),
            'retry_after': 0,
            # Legacy/internal fields kept for ops; strip before client responses
            '_internal_estimated_cost': float(estimated_cost),
            'current_usage': {
                'requests': quota.ai_requests_used,
                'tokens': quota.ai_tokens_used,
                'images': quota.image_generations_used,
                'credits_used': quota.credits_used,
                'credits_reserved': quota.credits_reserved,
            },
            'limits': {
                'requests': quota.ai_requests_limit,
                'tokens': quota.ai_tokens_limit,
                'images': quota.image_generations_limit,
                'credits': quota.credits_limit,
            },
            'remaining': {
                'requests': max(0, quota.ai_requests_limit - quota.ai_requests_used) if quota.ai_requests_limit > 0 else -1,
                'tokens': max(0, quota.ai_tokens_limit - quota.ai_tokens_used) if quota.ai_tokens_limit > 0 else -1,
                'images': max(0, quota.image_generations_limit - quota.image_generations_used) if quota.image_generations_limit > 0 else -1,
                'credits': quota.credits_remaining,
            },
            'reset_at': quota.period_end.isoformat(),
        }

        if dry_run:
            return result

        # Check request limit
        if quota.ai_requests_limit > 0 and quota.ai_requests_used >= quota.ai_requests_limit:
            result['allowed'] = False
            result['error'] = 'request_limit_exceeded'
            result['retry_after'] = retry_after_seconds('ai')
            result['message'] = f"AI request limit reached ({quota.ai_requests_limit}/month)"
            return result

        # Opaque credit budget
        if quota.credits_limit > 0 and (quota.credits_used + quota.credits_reserved + needed) > quota.credits_limit:
            result['allowed'] = False
            result['error'] = 'quota_exceeded'
            result['retry_after'] = retry_after_seconds('ai')
            result['message'] = 'AI credit limit reached for this period'
            return result
        
        # Check token limit
        estimated_tokens = estimates.get('input', 0) + estimates.get('output', 0)
        if quota.ai_tokens_limit > 0 and (quota.ai_tokens_used + estimated_tokens) > quota.ai_tokens_limit:
            result['allowed'] = False
            result['error'] = 'token_limit_exceeded'
            result['retry_after'] = retry_after_seconds('ai')
            result['message'] = "Estimated tokens would exceed limit"
            return result

        # Check image generation limit
        if 'images' in estimates and quota.image_generations_limit > 0:
            if (quota.image_generations_used + estimates['images']) > quota.image_generations_limit:
                result['allowed'] = False
                result['error'] = 'image_limit_exceeded'
                result['retry_after'] = retry_after_seconds('ai')
                result['message'] = f"Image generation limit reached ({quota.image_generations_limit}/month)"
                return result

        # Budget (internal gate; message stays opaque)
        if quota.budget_limit > 0 and (quota.total_cost + estimated_cost) > quota.budget_limit:
            result['allowed'] = False
            result['error'] = 'quota_exceeded'
            result['retry_after'] = retry_after_seconds('ai')
            result['message'] = 'AI usage budget for this period is exhausted'
            return result

        return result

    def reserve_credits(
        self,
        request_type: str,
        idempotency_key: str | None = None,
    ) -> Dict[str, Any]:
        """
        Atomically reserve credits before an AI/export job.

        Idempotent: repeating the same (user, idempotency_key) returns the
        existing ledger entry without double-debit.
        """
        key = (idempotency_key or '').strip() or f"auto-{uuid.uuid4().hex}"
        if len(key) > 64:
            key = key[:64]
        needed = credits_for(request_type)
        model = self._get_model_for_request(request_type)
        estimates = REQUEST_TOKEN_ESTIMATES.get(request_type, {'input': 500, 'output': 1000})
        estimated_cost = self._calculate_cost(model, estimates)

        with transaction.atomic():
            existing = (
                AICreditLedgerEntry.objects.select_for_update()
                .filter(user=self.user, idempotency_key=key)
                .first()
            )
            if existing:
                quota = existing.quota or self._locked_quota()
                return {
                    'ok': True,
                    'idempotent_replay': True,
                    'entry': existing,
                    'credits': self._public_credit_view(quota, request_type),
                    'status': existing.status,
                }

            quota = self._locked_quota()
            if quota.credits_limit > 0:
                available = quota.credits_limit - quota.credits_used - quota.credits_reserved
                if needed > available:
                    return {
                        'ok': False,
                        'error': 'quota_exceeded',
                        'message': 'AI credit limit reached for this period',
                        'retry_after': retry_after_seconds('ai'),
                        'credits': self._public_credit_view(quota, request_type),
                    }

            quota.credits_reserved += needed
            quota.save(update_fields=['credits_reserved', 'updated_at'])
            entry = AICreditLedgerEntry.objects.create(
                user=self.user,
                quota=quota,
                idempotency_key=key,
                request_type=request_type,
                status='reserved',
                credits_reserved=needed,
                estimated_cost_internal=estimated_cost,
            )
            cache.delete(f"{self._cache_key_prefix}:current")
            return {
                'ok': True,
                'idempotent_replay': False,
                'entry': entry,
                'credits': self._public_credit_view(quota, request_type),
                'status': 'reserved',
            }

    def settle_credits(
        self,
        idempotency_key: str,
        *,
        input_tokens: int = 0,
        output_tokens: int = 0,
        images_generated: int = 0,
        success: bool = True,
        actual_credits: int | None = None,
    ) -> AICreditLedgerEntry | None:
        """Move reserved → settled; create usage record once."""
        key = (idempotency_key or '').strip()
        if not key:
            return None
        with transaction.atomic():
            entry = (
                AICreditLedgerEntry.objects.select_for_update()
                .filter(user=self.user, idempotency_key=key)
                .first()
            )
            if entry is None:
                return None
            if entry.status == 'settled':
                return entry  # idempotent
            if entry.status in ('refunded', 'cancelled'):
                return entry

            quota = self._locked_quota()
            settle_amt = actual_credits if actual_credits is not None else entry.credits_reserved
            reserved = entry.credits_reserved
            quota.credits_reserved = max(0, quota.credits_reserved - reserved)
            quota.credits_used += settle_amt
            quota.ai_requests_used += 1
            quota.ai_tokens_used += input_tokens + output_tokens
            quota.image_generations_used += images_generated
            model = self._get_model_for_request(entry.request_type)
            actual_cost = self._calculate_cost(model, {
                'input': input_tokens,
                'output': output_tokens,
                'images': images_generated,
            })
            quota.total_cost += actual_cost
            if success:
                quota.successful_requests += 1
            else:
                quota.failed_requests += 1
            quota.save()

            record = AIUsageRecord.objects.create(
                user=self.user,
                quota=quota,
                request_type=entry.request_type,
                model=model,
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                images_generated=images_generated,
                cost=actual_cost,
                success=success,
            )
            entry.status = 'settled'
            entry.credits_settled = settle_amt
            entry.settled_cost_internal = actual_cost
            entry.usage_record = record
            entry.save()
            cache.delete(f"{self._cache_key_prefix}:current")
            self._check_usage_alerts(quota)
            return entry

    def refund_credits(
        self,
        idempotency_key: str,
        *,
        reason: str = '',
        cancel: bool = False,
    ) -> AICreditLedgerEntry | None:
        """Release reservation without charging (failure / cancel / timeout)."""
        key = (idempotency_key or '').strip()
        if not key:
            return None
        with transaction.atomic():
            entry = (
                AICreditLedgerEntry.objects.select_for_update()
                .filter(user=self.user, idempotency_key=key)
                .first()
            )
            if entry is None:
                return None
            if entry.status in ('refunded', 'cancelled'):
                return entry
            if entry.status == 'settled':
                # Already charged — do not invent a second refund path here
                return entry

            quota = self._locked_quota()
            reserved = entry.credits_reserved
            quota.credits_reserved = max(0, quota.credits_reserved - reserved)
            quota.failed_requests += 1
            quota.save(update_fields=['credits_reserved', 'failed_requests', 'updated_at'])
            entry.status = 'cancelled' if cancel else 'refunded'
            entry.error_message = (reason or '')[:500]
            entry.save()
            cache.delete(f"{self._cache_key_prefix}:current")
            return entry

    def record_usage(
        self,
        request_type: str,
        input_tokens: int = 0,
        output_tokens: int = 0,
        images_generated: int = 0,
        model: str = None,
        success: bool = True
    ) -> AIUsageRecord:
        """
        Record AI usage and update quota.

        Args:
            request_type: Type of AI request
            input_tokens: Number of input tokens used
            output_tokens: Number of output tokens used
            images_generated: Number of images generated
            model: AI model used
            success: Whether the request was successful

        Returns:
            AIUsageRecord instance
        """
        from .quota_models import AIUsageRecord

        if model is None:
            model = self._get_model_for_request(request_type)

        # Calculate actual cost
        actual_cost = self._calculate_cost(model, {
            'input': input_tokens,
            'output': output_tokens,
            'images': images_generated
        })

        with transaction.atomic():
            quota = self._locked_quota()
            needed = credits_for(request_type)

            # Update quota counters (legacy path — prefer reserve/settle)
            quota.ai_requests_used += 1
            quota.ai_tokens_used += input_tokens + output_tokens
            quota.image_generations_used += images_generated
            quota.total_cost += actual_cost
            if quota.credits_limit != 0:
                quota.credits_used += needed

            if success:
                quota.successful_requests += 1
            else:
                quota.failed_requests += 1

            quota.save()

            # Create usage record
            record = AIUsageRecord.objects.create(
                user=self.user,
                quota=quota,
                request_type=request_type,
                model=model,
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                images_generated=images_generated,
                cost=actual_cost,
                success=success,
            )

            # Invalidate cache
            cache.delete(f"{self._cache_key_prefix}:current")

            # Check for alerts
            self._check_usage_alerts(quota)

            return record

    def get_usage_summary(self, period: str = 'month') -> Dict[str, Any]:
        """
        Get usage summary for a given period.

        Args:
            period: 'day', 'week', 'month', 'year'

        Returns:
            Dict with usage statistics
        """
        from .quota_models import AIUsageRecord

        now = timezone.now()

        if period == 'day':
            start_date = now - timedelta(days=1)
        elif period == 'week':
            start_date = now - timedelta(weeks=1)
        elif period == 'month':
            start_date = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        else:  # year
            start_date = now.replace(month=1, day=1, hour=0, minute=0, second=0, microsecond=0)

        records = AIUsageRecord.objects.filter(
            user=self.user,
            created_at__gte=start_date
        )

        # Aggregate by request type
        by_type = {}
        for record in records:
            if record.request_type not in by_type:
                by_type[record.request_type] = {
                    'count': 0,
                    'tokens': 0,
                    'images': 0,
                    'cost': Decimal('0'),
                    'success_rate': 0,
                }

            by_type[record.request_type]['count'] += 1
            by_type[record.request_type]['tokens'] += record.input_tokens + record.output_tokens
            by_type[record.request_type]['images'] += record.images_generated
            by_type[record.request_type]['cost'] += record.cost

        # Calculate success rates
        for request_type in by_type:
            type_records = records.filter(request_type=request_type)
            successful = type_records.filter(success=True).count()
            total = type_records.count()
            by_type[request_type]['success_rate'] = (successful / total * 100) if total > 0 else 0

        # Calculate totals
        total_cost = sum(r.cost for r in records)
        total_tokens = sum(r.input_tokens + r.output_tokens for r in records)
        total_images = sum(r.images_generated for r in records)

        quota = self.get_current_quota()

        return {
            'period': period,
            'start_date': start_date.isoformat(),
            'end_date': now.isoformat(),
            'totals': {
                'requests': records.count(),
                'tokens': total_tokens,
                'images': total_images,
                'cost': float(total_cost),
            },
            'by_type': {k: {**v, 'cost': float(v['cost'])} for k, v in by_type.items()},
            'quota_usage': {
                'requests_percent': (quota.ai_requests_used / quota.ai_requests_limit * 100) if quota.ai_requests_limit > 0 else 0,
                'tokens_percent': (quota.ai_tokens_used / quota.ai_tokens_limit * 100) if quota.ai_tokens_limit > 0 else 0,
                'budget_percent': (float(quota.total_cost) / float(quota.budget_limit) * 100) if quota.budget_limit > 0 else 0,
            },
        }

    def _get_model_for_request(self, request_type: str) -> str:
        """Get the default model for a request type."""
        image_types = ['image_generation', 'image_to_design']
        if request_type in image_types:
            return 'dall-e-3'

        # Use Groq for faster responses if configured
        if settings.GROQ_API_KEY:
            return 'groq-llama-3'

        return 'gpt-4-turbo'

    def _calculate_cost(self, model: str, usage: Dict[str, int]) -> Decimal:
        """Calculate cost based on model and usage."""
        model_costs = AI_MODEL_COSTS.get(model, AI_MODEL_COSTS['gpt-4-turbo'])

        cost = Decimal('0')

        if 'per_image' in model_costs:
            cost += model_costs['per_image'] * usage.get('images', 0)
        else:
            input_tokens = usage.get('input', 0)
            output_tokens = usage.get('output', 0)

            cost += (Decimal(input_tokens) / 1000) * model_costs.get('input', Decimal('0'))
            cost += (Decimal(output_tokens) / 1000) * model_costs.get('output', Decimal('0'))

        return cost.quantize(Decimal('0.0001'))

    def _check_usage_alerts(self, quota: AIUsageQuota):
        """Check if any usage alerts should be triggered."""
        try:
            from notifications.tasks import send_notification_email as send_notification_task
        except ImportError:
            logger.debug("Notification tasks not available, skipping alerts")
            return

        thresholds = [50, 75, 90, 100]

        for threshold in thresholds:
            # Check request usage
            if quota.ai_requests_limit > 0:
                usage_percent = (quota.ai_requests_used / quota.ai_requests_limit) * 100
                alert_key = f"{self._cache_key_prefix}:alert:requests:{threshold}"

                if usage_percent >= threshold and not cache.get(alert_key):
                    cache.set(alert_key, True, 86400)  # Don't repeat for 24 hours

                    if threshold == 100:
                        message = "You've reached your AI request limit for this month."
                    else:
                        message = f"You've used {threshold}% of your AI requests this month."

                    try:
                        send_notification_task.delay(
                            user_id=self.user.id,
                            notification_type='quota_alert',
                            title='AI Usage Alert',
                            message=message,
                        )
                    except Exception as e:
                        logger.warning(f"Failed to send quota alert: {e}")

            # Check budget usage
            if quota.budget_limit > 0:
                budget_percent = (float(quota.total_cost) / float(quota.budget_limit)) * 100
                alert_key = f"{self._cache_key_prefix}:alert:budget:{threshold}"

                if budget_percent >= threshold and not cache.get(alert_key):
                    cache.set(alert_key, True, 86400)

                    if threshold == 100:
                        message = f"You've reached your AI budget limit (${quota.budget_limit})."
                    else:
                        message = f"You've used {threshold}% of your AI budget this month."

                    try:
                        send_notification_task.delay(
                            user_id=self.user.id,
                            notification_type='budget_alert',
                            title='AI Budget Alert',
                            message=message,
                        )
                    except Exception as e:
                        logger.warning(f"Failed to send budget alert: {e}")


def _quota_denied_response(payload: Dict[str, Any], retry_after: int = 60):
    from rest_framework.response import Response
    from rest_framework import status as http_status

    body = {
        'error': payload.get('error') or 'quota_exceeded',
        'code': payload.get('error') or 'quota_exceeded',
        'message': payload.get('message') or 'Usage limit reached',
        'retry_after': retry_after,
        'credits': payload.get('credits') or {},
        'trace_id': str(uuid.uuid4()),
        'retryable': True,
    }
    response = Response(body, status=http_status.HTTP_429_TOO_MANY_REQUESTS)
    response['Retry-After'] = str(max(1, int(retry_after)))
    return response


def check_ai_quota(request_type: str):
    """
    Decorator: endpoint rate + concurrency + atomic credit reserve.

    Settles on 2xx responses; refunds reservation on 4xx/5xx or exceptions.
    Feature flag ABUSE_LIMITS_ENFORCE=False soft-allows (logs only).
    """
    from functools import wraps
    from rest_framework.response import Response

    def decorator(view_func):
        @wraps(view_func)
        def wrapper(request, *args, **kwargs):
            if not request.user.is_authenticated:
                return view_func(request, *args, **kwargs)

            service = QuotaService(request.user)
            enforce = abuse_limits_enabled()
            idem = (
                request.headers.get('Idempotency-Key')
                or request.META.get('HTTP_IDEMPOTENCY_KEY')
                or ''
            ).strip()
            if not idem:
                idem = f"req-{uuid.uuid4().hex}"

            request.quota_idempotency_key = idem
            request.credit_ledger = None
            slot_held = False

            try:
                rate = service.check_endpoint_rate('ai')
                if not rate.get('allowed'):
                    if enforce:
                        return _quota_denied_response(rate, rate.get('retry_after') or 60)
                    logger.warning('Endpoint rate exceeded (soft): %s', rate)

                if not service.acquire_concurrency_slot('ai'):
                    if enforce:
                        return _quota_denied_response(
                            {
                                'error': 'concurrency_exceeded',
                                'message': 'Too many in-flight AI jobs for this account',
                                'credits': service._public_credit_view(
                                    service.get_current_quota(), request_type
                                ),
                            },
                            retry_after_seconds('ai'),
                        )
                    logger.warning('Concurrency exceeded (soft) for %s', request.user)
                else:
                    slot_held = True

                check_result = service.check_quota(request_type)
                request.quota_check = {
                    k: v for k, v in check_result.items()
                    if not str(k).startswith('_')
                }
                # Never leak internal USD estimates on the request object clients might echo
                request.quota_check.pop('estimated_cost', None)

                if not check_result.get('allowed'):
                    if enforce:
                        if slot_held:
                            service.release_concurrency_slot('ai')
                            slot_held = False
                        return _quota_denied_response(
                            check_result,
                            check_result.get('retry_after') or retry_after_seconds('ai'),
                        )
                    logger.warning(
                        'Quota exceeded for %s: %s (soft-allow)',
                        request.user,
                        check_result.get('message'),
                    )

                reservation = service.reserve_credits(request_type, idempotency_key=idem)
                if not reservation.get('ok'):
                    if enforce:
                        if slot_held:
                            service.release_concurrency_slot('ai')
                            slot_held = False
                        return _quota_denied_response(
                            reservation,
                            reservation.get('retry_after') or retry_after_seconds('ai'),
                        )
                    logger.warning('Reserve failed (soft): %s', reservation)
                else:
                    request.credit_ledger = reservation.get('entry')
                    request.quota_check = request.quota_check or {}
                    request.quota_check['credits'] = reservation.get('credits')
                    if reservation.get('idempotent_replay') and reservation.get('status') == 'settled':
                        # Repeated charge attempt — return prior success marker, skip re-work
                        if slot_held:
                            service.release_concurrency_slot('ai')
                            slot_held = False
                        body = {
                            'error': 'duplicate_request',
                            'code': 'duplicate_request',
                            'message': 'This request was already completed',
                            'credits': reservation.get('credits'),
                            'idempotency_key': idem,
                            'trace_id': str(uuid.uuid4()),
                        }
                        return Response(body, status=409)

            except Exception as e:
                logger.error('Quota check failed: %s', e, exc_info=True)
                if enforce:
                    if slot_held:
                        service.release_concurrency_slot('ai')
                    return _quota_denied_response(
                        {
                            'error': 'quota_check_failed',
                            'message': 'Unable to verify usage limits. Try again.',
                        },
                        30,
                    )
                request.quota_check = {'allowed': True}

            try:
                response = view_func(request, *args, **kwargs)
            except Exception:
                if request.credit_ledger is not None:
                    service.refund_credits(idem, reason='view_exception')
                raise
            finally:
                if slot_held:
                    service.release_concurrency_slot('ai')

            try:
                status_code = getattr(response, 'status_code', 200)
                if request.credit_ledger is not None:
                    if 200 <= int(status_code) < 300:
                        service.settle_credits(idem, success=True)
                    elif int(status_code) in (408, 499, 504) or int(status_code) >= 500:
                        service.refund_credits(idem, reason=f'http_{status_code}')
                    elif int(status_code) == 503:
                        service.refund_credits(idem, reason='provider_unavailable')
                    else:
                        # Client errors (validation etc.) — release hold
                        service.refund_credits(idem, reason=f'http_{status_code}', cancel=True)

                    # Attach transparent credit usage (no prices)
                    if hasattr(response, 'data') and isinstance(response.data, dict):
                        data = dict(response.data)
                        data['credits'] = service._public_credit_view(
                            service.get_current_quota(), request_type
                        )
                        response.data = data
            except Exception as e:
                logger.error('Credit settle/refund failed: %s', e, exc_info=True)

            return response

        return wrapper
    return decorator
