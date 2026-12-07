import logging
import os
import posixpath
import uuid
from datetime import datetime, timezone

from django.conf import settings
from django.core.files.storage import Storage, default_storage
from django.db import models, transaction
from django.db.models.signals import post_delete, post_save, pre_save
from django.utils.module_loading import import_string
from django.utils.translation import gettext_lazy as _

from .conf import get_setting

logger = logging.getLogger(__name__)


def get_screenshot_storage():
    """Resolve optional FEEDBACK_PILL['SCREENSHOT_STORAGE'] without baking it into migrations."""
    configured = get_setting("SCREENSHOT_STORAGE")
    if not configured:
        return default_storage
    if isinstance(configured, Storage):
        return configured
    if isinstance(configured, str):
        imported = import_string(configured)
        return imported() if callable(imported) else imported
    if callable(configured):
        return configured()
    return default_storage


def feedback_screenshot_upload_to(instance, filename):
    ext = os.path.splitext(filename or "")[1].lower()
    if ext not in (".png", ".jpg", ".jpeg", ".webp"):
        ext = ".png"
    configured = get_setting("SCREENSHOT_UPLOAD_TO")
    if callable(configured):
        return configured(instance, f"{uuid.uuid4().hex}{ext}")
    now = datetime.now(timezone.utc)
    prefix = now.strftime(str(configured or "feedback_pill/screenshots/%Y/%m/")).strip("/")
    return posixpath.join(prefix, f"{uuid.uuid4().hex}{ext}")


class Feedback(models.Model):
    class Status(models.TextChoices):
        NEW = "new", _("New")
        TRIAGED = "triaged", _("Triaged")
        IN_PROGRESS = "in_progress", _("In progress")
        DONE = "done", _("Done")
        ARCHIVED = "archived", _("Archived")

    category = models.CharField(
        _("category"),
        max_length=50,
        default="bug",
        db_index=True,
    )
    status = models.CharField(
        _("status"),
        max_length=20,
        choices=Status.choices,
        default=Status.NEW,
        db_index=True,
    )
    message = models.TextField(_("message"))
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        verbose_name=_("user"),
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="feedback_pill_submissions",
    )
    email = models.EmailField(_("email"), blank=True)
    page_url = models.URLField(_("page URL"), max_length=2000, blank=True)
    page_title = models.CharField(_("page title"), max_length=300, blank=True)
    host = models.CharField(_("host"), max_length=255, blank=True, db_index=True)
    language = models.CharField(_("language"), max_length=16, blank=True)
    viewport = models.CharField(_("viewport"), max_length=32, blank=True)
    user_agent = models.CharField(_("user agent"), max_length=500, blank=True)
    screenshot = models.ImageField(
        _("screenshot"),
        upload_to=feedback_screenshot_upload_to,
        storage=get_screenshot_storage,
        blank=True,
        null=True,
    )
    metadata = models.JSONField(_("metadata"), default=dict, blank=True)
    created_at = models.DateTimeField(_("created at"), auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(_("updated at"), auto_now=True)

    class Meta:
        ordering = ("-created_at",)
        verbose_name = _("feedback")
        verbose_name_plural = _("feedback")

    def __str__(self):
        preview = " ".join(self.message.split())
        if len(preview) > 60:
            preview = f"{preview[:57]}..."
        return f"#{self.pk} [{self.category}] {preview}"

    @property
    def reporter_email(self):
        if self.email:
            return self.email
        if self.user_id and getattr(self.user, "email", ""):
            return self.user.email
        return ""


def _delete_storage_file(storage, name):
    if not name:
        return
    try:
        storage.delete(name)
    except Exception:
        logger.warning("Failed to delete feedback screenshot %s", name, exc_info=True)


def _cleanup_deleted_screenshot(sender, instance, using=None, **kwargs):
    if instance.screenshot and instance.screenshot.name:
        storage = instance.screenshot.storage
        name = instance.screenshot.name
        transaction.on_commit(lambda: _delete_storage_file(storage, name), using=using)


def _track_replaced_screenshot(sender, instance, update_fields=None, using=None, **kwargs):
    instance._fpill_old_screenshot = None
    if not instance.pk:
        return
    if update_fields is not None and "screenshot" not in update_fields:
        return
    qs = Feedback.objects.using(using) if using else Feedback.objects
    old = qs.filter(pk=instance.pk).only("screenshot").first()
    if old and old.screenshot and old.screenshot.name:
        new_name = instance.screenshot.name if instance.screenshot else ""
        if old.screenshot.name != new_name:
            instance._fpill_old_screenshot = (old.screenshot.storage, old.screenshot.name)


def _cleanup_replaced_screenshot(sender, instance, using=None, **kwargs):
    old_file = getattr(instance, "_fpill_old_screenshot", None)
    instance._fpill_old_screenshot = None
    if old_file:
        storage, old_name = old_file
        transaction.on_commit(
            lambda: _delete_storage_file(storage, old_name),
            using=using,
        )


def connect_cleanup_signals():
    post_delete.connect(
        _cleanup_deleted_screenshot,
        sender=Feedback,
        dispatch_uid="feedback_pill_cleanup_deleted_screenshot",
    )
    pre_save.connect(
        _track_replaced_screenshot,
        sender=Feedback,
        dispatch_uid="feedback_pill_track_replaced_screenshot",
    )
    post_save.connect(
        _cleanup_replaced_screenshot,
        sender=Feedback,
        dispatch_uid="feedback_pill_cleanup_replaced_screenshot",
    )
