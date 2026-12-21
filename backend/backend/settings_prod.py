"""
Production-like Django settings for deploy checks and CI.

Usage:
  DJANGO_SETTINGS_MODULE=backend.settings_prod python manage.py check --deploy

Forces DEBUG=False, FORCE_HTTPS=True, and a non-default SECRET_KEY when unset
(CI only — real deploys must inject SECRET_KEY via the environment).
"""
import os

# Prod-like defaults before importing base settings
os.environ.setdefault('DEBUG', 'False')
os.environ.setdefault('FORCE_HTTPS', 'True')
os.environ.setdefault('SECURITY_HEADERS_ENFORCE', 'True')
os.environ.setdefault('ENABLE_API_DOCS', 'False')
os.environ.setdefault('ENVIRONMENT', 'production')
# Avoid import-time email configuration warning during CI deploy checks
os.environ.setdefault('RESEND_API_KEY', 'ci-console-only')
os.environ.setdefault(
    'ALLOWED_HOSTS',
    os.getenv('ALLOWED_HOSTS', 'localhost,127.0.0.1,testserver,example.com'),
)
os.environ.setdefault(
    'CSRF_TRUSTED_ORIGINS',
    os.getenv(
        'CSRF_TRUSTED_ORIGINS',
        'https://example.com,https://localhost,https://127.0.0.1',
    ),
)
os.environ.setdefault(
    'CORS_ALLOWED_ORIGINS',
    os.getenv('CORS_ALLOWED_ORIGINS', 'https://example.com'),
)

# Never fall through to the insecure default when loading prod settings
if not os.getenv('SECRET_KEY') or os.getenv('SECRET_KEY') == 'django-insecure-dev-only-key-change-in-production':
    os.environ['SECRET_KEY'] = os.getenv(
        'PROD_CHECK_SECRET_KEY',
        'ci-only-prod-check-secret-key-replace-in-real-deploy-32b',
    )

from backend.settings import *  # noqa: E402, F403

DEBUG = False
FORCE_HTTPS = True
SECURE_SSL_REDIRECT = True
SECURE_HSTS_SECONDS = 31536000
SECURE_HSTS_INCLUDE_SUBDOMAINS = True
SECURE_HSTS_PRELOAD = True
SESSION_COOKIE_SECURE = True
CSRF_COOKIE_SECURE = True
CSRF_COOKIE_HTTPONLY = True
SECURE_CONTENT_TYPE_NOSNIFF = True
X_FRAME_OPTIONS = 'DENY'
SECURE_REFERRER_POLICY = 'strict-origin-when-cross-origin'
SECURITY_HEADERS_ENFORCE = True

# Email may be unset in CI — console backend (RESEND_API_KEY is a CI placeholder only)
EMAIL_BACKEND = 'django.core.mail.backends.console.EmailBackend'
