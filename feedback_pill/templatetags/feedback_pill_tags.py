import json

from django import template
from django.templatetags.static import static
from django.urls import NoReverseMatch, reverse
from django.utils.translation import get_language
from django.utils.translation import gettext as _

from ..conf import (
    get_categories,
    get_setting,
    get_turnstile_site_key,
    is_turnstile_required_for_request,
    is_user_allowed,
)

register = template.Library()


@register.inclusion_tag("feedback_pill/widget.html", takes_context=True)
def feedback_pill(
    context,
    position=None,
    label=None,
    context_data=None,
):
    """Render the floating feedback pill widget, CSS, and JS."""
    request = context.get("request")
    if request is None or not is_user_allowed(request):
        return {"enabled": False}

    try:
        submit_url = reverse("feedback_pill:submit")
    except NoReverseMatch:
        return {"enabled": False}

    user = getattr(request, "user", None)
    is_authenticated = bool(user is not None and user.is_authenticated)
    user_email = getattr(user, "email", "") if is_authenticated else ""

    categories = [{"slug": slug, "label": str(text)} for slug, text in get_categories()]
    turnstile_required = is_turnstile_required_for_request(request)
    turnstile_site_key = get_turnstile_site_key() if turnstile_required else ""

    extra_metadata = {}
    if isinstance(context_data, dict):
        extra_metadata = context_data
    elif isinstance(context_data, str) and context_data.strip():
        try:
            parsed = json.loads(context_data)
            if isinstance(parsed, dict):
                extra_metadata = parsed
        except ValueError:
            pass

    config = {
        "submitUrl": submit_url,
        "screenshotLibUrl": static("feedback_pill/vendor/modern-screenshot.min.js"),
        "maxScreenshotBytes": get_setting("MAX_SCREENSHOT_BYTES"),
        "language": get_language() or "",
        "shortcut": get_setting("SHORTCUT") or "",
        "turnstileRequired": bool(turnstile_required and turnstile_site_key),
        "turnstileSiteKey": turnstile_site_key,
        "turnstileAction": get_setting("TURNSTILE_ACTION") or "feedback_pill",
        "extraMetadata": extra_metadata,
        "i18n": {
            "capturing": _("Capturing screenshot..."),
            "captureFailed": _("Could not capture the page automatically. You can paste (Ctrl/Cmd+V) or upload an image instead."),
            "fileTooLarge": _("Image is too large. Please pick a smaller image."),
            "invalidFile": _("Please choose a PNG, JPEG, or WebP image."),
            "emptyMessage": _("Please write a short message first."),
            "networkError": _("Could not send feedback right now. Please try again."),
            "sending": _("Sending..."),
            "send": _("Send feedback"),
            "sentTitle": _("Feedback sent"),
            "sentBody": _("Thanks! We received your note."),
            "turnstilePending": _("Please complete the security check first."),
            "turnstileUnavailable": _("Could not load the security check. Please reload and try again."),
            "turnstileFailed": _("Security check failed. Please try again."),
            "turnstileExpired": _("Security check expired. Please try again."),
            "dragHint": _("Drag to select an area"),
            "areaSelected": _("Selected area"),
            "fullScreen": _("Full screen"),
            "attachedFile": _("Attached image"),
        },
    }

    return {
        "enabled": True,
        "position": position or get_setting("POSITION") or "bottom-right",
        "pill_label": label or _("Feedback"),
        "categories": categories,
        "default_category": categories[0]["slug"] if categories else "bug",
        "is_authenticated": is_authenticated,
        "user_email": user_email,
        "turnstile_required": bool(turnstile_required and turnstile_site_key),
        "config": config,
    }
