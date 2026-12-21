from django.apps import AppConfig


class AnalyticsConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'analytics'
    
    def ready(self):
        """Import signals when app is ready"""
        try:
            import analytics.signals  # noqa
            import analytics.privacy  # noqa
        except ImportError:
            pass
