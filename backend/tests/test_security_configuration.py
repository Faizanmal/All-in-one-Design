"""
05-security-configuration — deploy check, headers, secrets, negative authz.
"""
from __future__ import annotations

import io
import logging
import os
import re
from pathlib import Path

from django.conf import settings
from django.contrib.auth.models import User
from django.core.management import call_command
from django.test import Client, SimpleTestCase, TestCase, override_settings
from rest_framework.test import APIClient


REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_ROOT = Path(__file__).resolve().parents[1]


class DeployCheckTests(SimpleTestCase):
    """Prod-like Django system checks (security-focused)."""

    def test_prod_settings_module_imports(self):
        source = (BACKEND_ROOT / 'backend' / 'settings_prod.py').read_text(encoding='utf-8')
        compile(source, 'settings_prod.py', 'exec')
        self.assertIn('FORCE_HTTPS', source)
        self.assertIn('DEBUG = False', source)

    def test_check_deploy_subprocess_passes(self):
        import subprocess
        import sys

        env = os.environ.copy()
        env['DJANGO_SETTINGS_MODULE'] = 'backend.settings_prod'
        env['DEBUG'] = 'False'
        env['FORCE_HTTPS'] = 'True'
        env['SECRET_KEY'] = 'ci-only-prod-check-secret-key-replace-in-real-deploy-32b'
        env['ALLOWED_HOSTS'] = 'localhost,127.0.0.1,testserver,example.com'
        env['CSRF_TRUSTED_ORIGINS'] = 'https://example.com'
        env['CORS_ALLOWED_ORIGINS'] = 'https://example.com'
        env['TESTING'] = 'False'
        # Avoid inheriting pytest settings module confusion
        env.pop('PYTEST_CURRENT_TEST', None)

        proc = subprocess.run(
            [sys.executable, 'manage.py', 'check', '--deploy'],
            cwd=str(BACKEND_ROOT),
            env=env,
            capture_output=True,
            text=True,
            timeout=180,
        )
        if proc.returncode != 0:
            self.fail(
                f'check --deploy failed ({proc.returncode})\n'
                f'stdout:\n{proc.stdout}\nstderr:\n{proc.stderr}'
            )


class SecurityHeaderSmokeTests(TestCase):
    def setUp(self):
        self.client = Client()

    def test_health_response_has_security_headers(self):
        resp = self.client.get('/health/')
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.get('X-Content-Type-Options'), 'nosniff')
        self.assertEqual(resp.get('X-Frame-Options'), 'DENY')
        self.assertIn('Referrer-Policy', resp)
        # CSP from SecurityResponseMiddleware and/or SecurityHeadersMiddleware
        csp = resp.get('Content-Security-Policy', '')
        self.assertTrue(csp, 'CSP header missing')
        self.assertIn("default-src", csp)

    def test_api_json_cache_control_private(self):
        resp = self.client.get('/health/')
        # health may be json
        if 'application/json' in (resp.get('Content-Type') or ''):
            # API paths get no-store; health is not under /api/ — still must not leak secrets
            body = resp.content.decode('utf-8', errors='replace')
            self.assertNotIn('sk-', body)
            self.assertNotIn('gsk_', body)

    def test_repeated_health_requests_stable(self):
        codes = [self.client.get('/health/').status_code for _ in range(5)]
        self.assertEqual(codes, [200] * 5)


class SecretLeakageTests(SimpleTestCase):
    FORBIDDEN_IN_EXAMPLES = [
        re.compile(r'sk-proj-[A-Za-z0-9]{20,}'),
        re.compile(r'sk_live_[A-Za-z0-9]{20,}'),
        re.compile(r'gsk_[A-Za-z0-9]{20,}'),
        re.compile(r'AKIA[0-9A-Z]{16}'),
        re.compile(r'-----BEGIN (RSA |OPENSSH )?PRIVATE KEY-----'),
    ]
    PLACEHOLDER_OK = (
        'change-me',
        'your-',
        'example',
        'placeholder',
        'xxx',
        'empty',
    )

    def test_env_example_has_no_live_secrets(self):
        path = REPO_ROOT / '.env.example'
        self.assertTrue(path.is_file())
        text = path.read_text(encoding='utf-8', errors='replace')
        for pat in self.FORBIDDEN_IN_EXAMPLES:
            self.assertIsNone(pat.search(text), f'Live secret pattern in .env.example: {pat.pattern}')

    def test_compose_examples_use_env_interpolation(self):
        for name in ('docker-compose.dev.yml', 'docker-compose.full.yml'):
            path = REPO_ROOT / name
            if not path.is_file():
                continue
            text = path.read_text(encoding='utf-8', errors='replace')
            for pat in self.FORBIDDEN_IN_EXAMPLES:
                self.assertIsNone(pat.search(text), f'{name} contains live secret: {pat.pattern}')

    def test_frontend_src_has_no_hardcoded_provider_keys(self):
        frontend_src = REPO_ROOT / 'frontend' / 'src'
        if not frontend_src.is_dir():
            self.skipTest('frontend/src missing')
        offenders = []
        for path in frontend_src.rglob('*'):
            if path.suffix not in {'.ts', '.tsx', '.js', '.jsx', '.mjs'}:
                continue
            text = path.read_text(encoding='utf-8', errors='replace')
            for pat in self.FORBIDDEN_IN_EXAMPLES:
                if pat.search(text):
                    offenders.append(str(path.relative_to(REPO_ROOT)))
        self.assertEqual(offenders, [], f'Hardcoded secrets in frontend: {offenders}')

    def test_next_public_env_names_are_non_secret(self):
        """NEXT_PUBLIC_* must not be used for server secrets."""
        frontend_src = REPO_ROOT / 'frontend' / 'src'
        if not frontend_src.is_dir():
            self.skipTest('frontend/src missing')
        banned = re.compile(
            r'NEXT_PUBLIC_(SECRET|API_KEY|PRIVATE|STRIPE_SECRET|OPENAI|GROQ|DATABASE|PASSWORD)',
            re.I,
        )
        hits = []
        for path in frontend_src.rglob('*'):
            if path.suffix not in {'.ts', '.tsx', '.js', '.jsx'}:
                continue
            text = path.read_text(encoding='utf-8', errors='replace')
            if banned.search(text):
                hits.append(str(path.relative_to(REPO_ROOT)))
        self.assertEqual(hits, [], f'Suspicious NEXT_PUBLIC secret names: {hits}')


class SecretRedactionFilterTests(SimpleTestCase):
    def test_redacts_openai_and_jwt_patterns(self):
        from backend.secret_filters import SecretRedactionFilter

        filt = SecretRedactionFilter()
        record = logging.LogRecord(
            name='test',
            level=logging.INFO,
            pathname=__file__,
            lineno=1,
            msg='api_key=sk-abcdefghijklmnopqrstuvwxyz1234 token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
            args=(),
            exc_info=None,
        )
        self.assertTrue(filt.filter(record))
        msg = record.getMessage()
        self.assertIn('[REDACTED]', msg)
        self.assertNotIn('sk-abcdefghijklmnopqrstuvwxyz1234', msg)


class NegativePermissionSecurityTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user('sec_owner', 'owner@ex.com', 'pass')
        self.other = User.objects.create_user('sec_other', 'other@ex.com', 'pass')
        self.client = APIClient()

    def test_other_account_cannot_list_owner_projects(self):
        from projects.models import Project

        Project.objects.create(
            user=self.owner,
            name='Private Sec Project',
            project_type='graphic',
            design_data={'version': 1, 'objects': []},
            canvas_width=800,
            canvas_height=600,
        )
        self.client.force_authenticate(user=self.other)
        resp = self.client.get('/api/v1/projects/')
        self.assertEqual(resp.status_code, 200)
        payload = resp.json()
        rows = payload.get('results', payload) if isinstance(payload, dict) else payload
        names = [r.get('name') for r in rows if isinstance(r, dict)]
        self.assertNotIn('Private Sec Project', names)

    def test_unauthenticated_projects_denied(self):
        resp = self.client.get('/api/v1/projects/')
        self.assertIn(resp.status_code, (401, 403))


class CorruptedInputSecurityTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user('sec_bad', 'bad@ex.com', 'pass')
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_corrupt_design_data_rejected(self):
        resp = self.client.post(
            '/api/v1/projects/',
            {'name': 'Bad', 'design_data': 'not-json-object', 'canvas_width': 100, 'canvas_height': 100},
            format='json',
        )
        self.assertIn(resp.status_code, (400, 422))


@override_settings(SECURITY_HEADERS_ENFORCE=False)
class SecurityHeadersFlagTests(TestCase):
    def test_flag_disables_security_response_middleware_csp_path(self):
        # Middleware still may set headers from SecurityHeadersMiddleware —
        # flag specifically gates SecurityResponseMiddleware early return.
        from backend.security_middleware import SecurityResponseMiddleware
        from django.http import HttpResponse
        from django.test import RequestFactory

        mw = SecurityResponseMiddleware(lambda r: HttpResponse('ok'))
        req = RequestFactory().get('/health/')
        resp = mw.process_response(req, HttpResponse('ok'))
        self.assertNotIn('Content-Security-Policy', resp)
