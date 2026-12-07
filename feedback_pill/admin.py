from django.contrib import admin
from django.utils.html import format_html
from django.utils.translation import gettext_lazy as _

from .models import Feedback


@admin.register(Feedback)
class FeedbackAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "category",
        "status",
        "short_message",
        "reporter",
        "host",
        "has_screenshot",
        "created_at",
    )
    list_filter = ("status", "category", "host", "language", "created_at")
    search_fields = ("message", "email", "page_url", "page_title", "host")
    readonly_fields = (
        "screenshot_preview",
        "created_at",
        "updated_at",
        "user",
        "host",
        "language",
        "viewport",
        "user_agent",
        "metadata",
    )
    date_hierarchy = "created_at"
    actions = ("mark_triaged", "mark_done", "mark_archived")

    fieldsets = (
        (
            None,
            {
                "fields": ("status", "category", "message", "screenshot", "screenshot_preview"),
            },
        ),
        (
            _("Reporter"),
            {
                "fields": ("user", "email"),
            },
        ),
        (
            _("Page context"),
            {
                "fields": ("page_url", "page_title", "host", "language", "viewport", "user_agent", "metadata"),
            },
        ),
        (
            _("Timestamps"),
            {
                "fields": ("created_at", "updated_at"),
            },
        ),
    )

    @admin.display(description=_("Message"))
    def short_message(self, obj):
        text = " ".join(obj.message.split())
        return f"{text[:77]}..." if len(text) > 80 else text

    @admin.display(description=_("Reporter"))
    def reporter(self, obj):
        return obj.reporter_email or _("Anonymous")

    @admin.display(boolean=True, description=_("Screenshot"))
    def has_screenshot(self, obj):
        return bool(obj.screenshot)

    @admin.display(description=_("Screenshot preview"))
    def screenshot_preview(self, obj):
        if not obj.screenshot:
            return "-"
        try:
            url = obj.screenshot.url
        except Exception:
            return "-"
        return format_html(
            '<a href="{0}" target="_blank" rel="noopener noreferrer">'
            '<img src="{0}" alt="Feedback screenshot" style="max-width: 640px; max-height: 420px; border: 1px solid #d1d5db; border-radius: 6px;" />'
            "</a>",
            url,
        )

    @admin.action(description=_("Mark selected feedback as triaged"))
    def mark_triaged(self, request, queryset):
        queryset.update(status=Feedback.Status.TRIAGED)

    @admin.action(description=_("Mark selected feedback as done"))
    def mark_done(self, request, queryset):
        queryset.update(status=Feedback.Status.DONE)

    @admin.action(description=_("Mark selected feedback as archived"))
    def mark_archived(self, request, queryset):
        queryset.update(status=Feedback.Status.ARCHIVED)
