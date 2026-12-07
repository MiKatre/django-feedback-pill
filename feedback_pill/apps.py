from django.apps import AppConfig
from django.utils.translation import gettext_lazy as _


class FeedbackPillConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "feedback_pill"
    verbose_name = _("Feedback Pill")

    def ready(self):
        from . import checks  # noqa: F401
        from .models import connect_cleanup_signals

        connect_cleanup_signals()
