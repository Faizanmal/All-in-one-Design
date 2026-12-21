"""
04-rate-limits-and-cost-abuse — behavior tests.

Covers: concurrent overspend, idempotent ledger, 429/Retry-After,
refund on failure, timeout-style refund, negative permission, spoofed IP trust.
"""
from concurrent.futures import ThreadPoolExecutor, as_completed

from django.contrib.auth.models import User
from django.core.cache import cache
from django.test import TestCase, RequestFactory, override_settings, TransactionTestCase
from rest_framework.test import APIClient
from rest_framework.response import Response


@override_settings(ABUSE_LIMITS_ENFORCE=True)
class CreditLedgerAtomicTests(TransactionTestCase):
    """DB-backed concurrent reserve must not overspend."""

    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user('abuse_u', 'abuse@ex.com', 'pass')
        from subscriptions.quota_service import QuotaService
        qs = QuotaService(self.user)
        quota = qs.get_current_quota()
        quota.credits_limit = 25
        quota.credits_used = 0
        quota.credits_reserved = 0
        quota.ai_requests_limit = 100
        quota.ai_tokens_limit = 1_000_000
        quota.budget_limit = 0  # disable USD gate
        quota.save()

    def test_concurrent_reserves_cannot_overspend(self):
        from django.db import connection
        from subscriptions.quota_service import QuotaService
        from subscriptions.quota_models import AICreditLedgerEntry, AIUsageQuota
        from subscriptions.abuse_limits import credits_for

        needed = credits_for('layout_generation')  # 10
        # 25 credits → at most 2 successful reserves of 10
        assert needed == 10

        def attempt(i):
            service = QuotaService(self.user)
            return service.reserve_credits(
                'layout_generation',
                idempotency_key=f'concurrent-{i}',
            )

        results = []
        if connection.vendor == 'sqlite':
            # SQLite has limited writer concurrency; still prove budget math
            for i in range(8):
                results.append(attempt(i))
        else:
            with ThreadPoolExecutor(max_workers=8) as pool:
                futures = [pool.submit(attempt, i) for i in range(8)]
                for f in as_completed(futures):
                    results.append(f.result())

        ok = [r for r in results if r.get('ok')]
        denied = [r for r in results if not r.get('ok')]
        self.assertLessEqual(len(ok), 2)
        self.assertGreaterEqual(len(denied), 6)

        quota = AIUsageQuota.objects.get(user=self.user)
        self.assertLessEqual(quota.credits_reserved + quota.credits_used, quota.credits_limit)
        self.assertEqual(
            AICreditLedgerEntry.objects.filter(user=self.user, status='reserved').count(),
            len(ok),
        )

    def test_idempotent_reserve_and_settle_no_double_debit(self):
        from subscriptions.quota_service import QuotaService
        from subscriptions.quota_models import AICreditLedgerEntry, AIUsageQuota

        service = QuotaService(self.user)
        key = 'idem-settle-1'
        r1 = service.reserve_credits('color_palette', idempotency_key=key)
        r2 = service.reserve_credits('color_palette', idempotency_key=key)
        self.assertTrue(r1['ok'])
        self.assertTrue(r2['ok'])
        self.assertTrue(r2['idempotent_replay'])
        self.assertEqual(
            AICreditLedgerEntry.objects.filter(user=self.user, idempotency_key=key).count(),
            1,
        )

        service.settle_credits(key, success=True)
        service.settle_credits(key, success=True)  # replay

        entry = AICreditLedgerEntry.objects.get(user=self.user, idempotency_key=key)
        self.assertEqual(entry.status, 'settled')
        quota = AIUsageQuota.objects.get(user=self.user)
        self.assertEqual(quota.credits_used, entry.credits_settled)
        self.assertEqual(quota.credits_reserved, 0)

    def test_refund_releases_reservation(self):
        from subscriptions.quota_service import QuotaService
        from subscriptions.quota_models import AIUsageQuota

        service = QuotaService(self.user)
        key = 'refund-1'
        service.reserve_credits('layout_generation', idempotency_key=key)
        service.refund_credits(key, reason='timeout')
        quota = AIUsageQuota.objects.get(user=self.user)
        self.assertEqual(quota.credits_reserved, 0)
        self.assertEqual(quota.credits_used, 0)

    def test_cancel_path_distinct_from_settle(self):
        from subscriptions.quota_service import QuotaService
        from subscriptions.quota_models import AICreditLedgerEntry

        service = QuotaService(self.user)
        key = 'cancel-1'
        service.reserve_credits('font_suggestion', idempotency_key=key)
        service.refund_credits(key, reason='client_error', cancel=True)
        entry = AICreditLedgerEntry.objects.get(idempotency_key=key)
        self.assertEqual(entry.status, 'cancelled')


@override_settings(ABUSE_LIMITS_ENFORCE=True)
class CheckAiQuotaDecoratorTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user('dec_u', 'dec@ex.com', 'pass')
        from subscriptions.quota_service import QuotaService
        qs = QuotaService(self.user)
        quota = qs.get_current_quota()
        quota.credits_limit = 5  # layout needs 10 → deny
        quota.budget_limit = 0
        quota.ai_requests_limit = 100
        quota.ai_tokens_limit = 1_000_000
        quota.save()
        self.factory = RequestFactory()

    def test_decorator_returns_429_with_retry_after(self):
        from subscriptions.quota_service import check_ai_quota

        @check_ai_quota('layout_generation')
        def fake_view(request):
            return Response({'ok': True})

        request = self.factory.post('/api/ai/generate-layout/')
        request.user = self.user
        response = fake_view(request)
        self.assertEqual(response.status_code, 429)
        self.assertIn('Retry-After', response)
        self.assertEqual(response.data.get('code'), 'quota_exceeded')
        self.assertIn('credits', response.data)
        # No USD leak
        self.assertNotIn('estimated_cost', response.data)
        body = str(response.data)
        self.assertNotIn('$', body)

    def test_decorator_settles_on_success_refunds_on_503(self):
        from subscriptions.quota_service import QuotaService, check_ai_quota
        from subscriptions.quota_models import AICreditLedgerEntry, AIUsageQuota

        qs = QuotaService(self.user)
        quota = qs.get_current_quota()
        quota.credits_limit = 100
        quota.save()

        @check_ai_quota('color_palette')
        def ok_view(request):
            return Response({'ok': True}, status=200)

        @check_ai_quota('color_palette')
        def fail_view(request):
            return Response({'error': 'down'}, status=503)

        req1 = self.factory.post('/x')
        req1.user = self.user
        req1.META['HTTP_IDEMPOTENCY_KEY'] = 'ok-key'
        self.assertEqual(ok_view(req1).status_code, 200)
        entry = AICreditLedgerEntry.objects.get(idempotency_key='ok-key')
        self.assertEqual(entry.status, 'settled')

        req2 = self.factory.post('/x')
        req2.user = self.user
        req2.META['HTTP_IDEMPOTENCY_KEY'] = 'fail-key'
        self.assertEqual(fail_view(req2).status_code, 503)
        entry2 = AICreditLedgerEntry.objects.get(idempotency_key='fail-key')
        self.assertEqual(entry2.status, 'refunded')
        quota = AIUsageQuota.objects.get(user=self.user)
        self.assertEqual(quota.credits_reserved, 0)

    def test_duplicate_settled_idempotency_returns_409(self):
        from subscriptions.quota_service import check_ai_quota

        @check_ai_quota('color_palette')
        def ok_view(request):
            return Response({'ok': True})

        for _ in range(2):
            req = self.factory.post('/x')
            req.user = self.user
            req.META['HTTP_IDEMPOTENCY_KEY'] = 'dup-key'
            # bump credits for first pass
            from subscriptions.quota_service import QuotaService
            q = QuotaService(self.user).get_current_quota()
            q.credits_limit = 100
            q.save()

        req_a = self.factory.post('/x')
        req_a.user = self.user
        req_a.META['HTTP_IDEMPOTENCY_KEY'] = 'dup-key'
        self.assertEqual(ok_view(req_a).status_code, 200)

        req_b = self.factory.post('/x')
        req_b.user = self.user
        req_b.META['HTTP_IDEMPOTENCY_KEY'] = 'dup-key'
        resp = ok_view(req_b)
        self.assertEqual(resp.status_code, 409)
        self.assertEqual(resp.data.get('code'), 'duplicate_request')


@override_settings(ABUSE_LIMITS_ENFORCE=True)
class AbusePermissionAndIpTests(TestCase):
    def setUp(self):
        cache.clear()
        self.owner = User.objects.create_user('own', 'o@ex.com', 'pass')
        self.other = User.objects.create_user('oth', 't@ex.com', 'pass')
        self.client = APIClient()

    def test_quota_dashboard_negative_permission(self):
        """Other account cannot read owner's quota via auth of other user (isolation)."""
        from subscriptions.quota_service import QuotaService
        from subscriptions.quota_models import AIUsageQuota

        QuotaService(self.owner).get_current_quota()
        owner_quota_id = AIUsageQuota.objects.get(user=self.owner).id

        self.client.force_authenticate(user=self.other)
        resp = self.client.get('/api/v1/subscriptions/quotas/')
        self.assertEqual(resp.status_code, 200)
        payload = resp.json() if hasattr(resp, 'json') else resp.data
        if isinstance(payload, dict):
            rows = payload.get('results') or []
        else:
            rows = payload if isinstance(payload, list) else []
        ids = [row.get('id') for row in rows if isinstance(row, dict)]
        self.assertNotIn(owner_quota_id, ids)

        # Direct retrieve of owner quota as other → 404 (queryset scoped to self)
        r2 = self.client.get(f'/api/v1/subscriptions/quotas/{owner_quota_id}/')
        self.assertIn(r2.status_code, (403, 404))

    def test_spoofed_xff_ignored_when_remote_untrusted(self):
        from subscriptions.abuse_limits import get_client_ip

        factory = RequestFactory()
        req = factory.get('/', REMOTE_ADDR='8.8.8.8', HTTP_X_FORWARDED_FOR='1.2.3.4')
        self.assertEqual(get_client_ip(req), '8.8.8.8')

    def test_trusted_proxy_honors_xff(self):
        from subscriptions.abuse_limits import get_client_ip

        factory = RequestFactory()
        req = factory.get('/', REMOTE_ADDR='127.0.0.1', HTTP_X_FORWARDED_FOR='203.0.113.9')
        self.assertEqual(get_client_ip(req), '203.0.113.9')


@override_settings(ABUSE_LIMITS_ENFORCE=True, ABUSE_MAX_CONCURRENT_AI=1)
class ConcurrencyLimitTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user('conc', 'c@ex.com', 'pass')

    def test_concurrency_slot_blocks_second(self):
        from subscriptions.quota_service import QuotaService

        qs = QuotaService(self.user)
        self.assertTrue(qs.acquire_concurrency_slot('ai'))
        self.assertFalse(qs.acquire_concurrency_slot('ai'))
        qs.release_concurrency_slot('ai')
        self.assertTrue(qs.acquire_concurrency_slot('ai'))


@override_settings(ABUSE_LIMITS_ENFORCE=False)
class SoftAllowFlagTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user('soft', 's@ex.com', 'pass')
        from subscriptions.quota_service import QuotaService
        q = QuotaService(self.user).get_current_quota()
        q.credits_limit = 1
        q.budget_limit = 0
        q.save()

    def test_flag_soft_allows_exhausted_quota(self):
        from subscriptions.quota_service import check_ai_quota

        @check_ai_quota('layout_generation')
        def fake_view(request):
            return Response({'ok': True})

        req = RequestFactory().post('/x')
        req.user = self.user
        resp = fake_view(req)
        self.assertEqual(resp.status_code, 200)
