"""SQLite test settings for local Windows provider integration tests.

Use the normal CI/test settings for migration and PostgreSQL coverage. This
profile only avoids Daphne initialization and external database requirements.
"""
from backend.settings_test import *  # noqa: F403

INSTALLED_APPS = [app for app in INSTALLED_APPS if app != 'daphne']  # noqa: F405
DATABASES = {'default': {'ENGINE': 'django.db.backends.sqlite3', 'NAME': ':memory:'}}

# Keep the core tenant/data migrations executable in local CI while allowing
# the many optional feature apps to use Django's syncdb path. This avoids
# rendering the entire product's historical migration graph for every local
# test database, but leaves the projects/teams migration regression tests real.
from django.apps.config import AppConfig

MIGRATION_MODULES = {}
_MIGRATION_TEST_APPS = {'auth', 'contenttypes', 'assets', 'projects', 'teams'}
for _app_path in INSTALLED_APPS:
    _app_config = AppConfig.create(_app_path)
    if _app_config.label not in _MIGRATION_TEST_APPS:
        MIGRATION_MODULES[_app_config.label] = None
