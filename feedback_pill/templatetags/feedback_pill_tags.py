import json
import logging
import re

from django import template
from django.templatetags.static import static
from django.urls import NoReverseMatch, reverse
from django.utils.translation import get_language
from django.utils.translation import gettext as _

from ..conf import (
    get_categories,
    get_nudge_triggers,
    get_setting,
    get_turnstile_site_key,
    is_turnstile_required_for_request,
    is_user_allowed,
)

logger = logging.getLogger(__name__)
register = template.Library()

_SAFE_CSS_COLOR = re.compile(r"^[#a-zA-Z0-9(),.%\s/+_-]{1,64}$")


def _clean_css_color(value):
    text = (str(value) if value else "").strip()
    if text and _SAFE_CSS_COLOR.match(text):
        return text
    return ""


@register.inclusion_tag("feedback_pill/widget.html", takes_context=True)
def feedback_pill(
    context,
    position=None,
    label=None,
    accent=None,
    pill_bg=None,
    context_data=None,
    nudge_message=None,
    nudge_category=None,
):
    """Render the floating feedback pill widget, CSS, and JS."""
    request = context.get("request")
    if request is None:
        logger.warning(
            "feedback_pill tag skipped: 'request' missing from template context "
            "(enable django.template.context_processors.request)."
        )
        return {"enabled": False}

    if not is_user_allowed(request):
        return {"enabled": False}

    try:
        submit_url = reverse("feedback_pill:submit")
    except NoReverseMatch:
        logger.warning(
            "feedback_pill tag skipped: URL 'feedback_pill:submit' not mounted "
            "(add path('feedback/', include('feedback_pill.urls')))."
        )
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

    inline_style_parts = []
    accent_color = _clean_css_color(accent or get_setting("ACCENT_COLOR"))
    pill_bg_color = _clean_css_color(pill_bg or get_setting("PILL_BG"))
    if accent_color:
        inline_style_parts.append(f"--fpill-accent: {accent_color}")
    if pill_bg_color:
        inline_style_parts.append(f"--fpill-pill-bg: {pill_bg_color}")

    config = {
        "submitUrl": submit_url,
        "screenshotLibUrl": static("feedback_pill/vendor/html2canvas-pro.min.js"),
        "maxScreenshotBytes": get_setting("MAX_SCREENSHOT_BYTES"),
        "language": get_language() or "",
        "shortcut": get_setting("SHORTCUT") or "",
        "turnstileRequired": bool(turnstile_required and turnstile_site_key),
        "turnstileSiteKey": turnstile_site_key,
        "turnstileAction": get_setting("TURNSTILE_ACTION") or "feedback_pill",
        "allowedUrlQueryParams": list(get_setting("ALLOWED_URL_QUERY_PARAMS") or ()),
        "extraMetadata": extra_metadata,
        "nudge": {
            "triggers": list(get_nudge_triggers()),
            "cooldownDays": max(0, int(get_setting("NUDGE_COOLDOWN_DAYS") or 0)),
            "graceMs": max(0, int(get_setting("NUDGE_GRACE_MS") or 0)),
            "autoHideMs": max(0, int(get_setting("NUDGE_AUTO_HIDE_MS") or 0)),
            "pageMessage": str(nudge_message).strip() if nudge_message else "",
            "pageCategory": str(nudge_category).strip() if nudge_category else "",
        },
        "i18n": {
            "capturing": _("Capturing screenshot..."),
            "captureFailed": _("Could not capture the page automatically. You can paste (Ctrl/Cmd+V) or upload an image instead."),
            "fileTooLarge": _("Image is too large. Please pick a smaller image."),
            "invalidFile": _("Please choose a PNG, JPEG, or WebP image."),
            "emptyMessage": _("Please write a short message first."),
            "networkError": _("Could not send feedback right now. Please try again."),
            "sending": _("Sending..."),
            "send": _("Send feedback"),
            "turnstilePending": _("Please complete the security check first."),
            "turnstileUnavailable": _("Could not load the security check. Please reload and try again."),
            "turnstileFailed": _("Security check failed. Please try again."),
            "turnstileExpired": _("Security check expired. Please try again."),
            "areaSelected": _("Selected area"),
            "fullScreen": _("Full screen"),
            "attachedFile": _("Attached image"),
            "nudgeRageClick": _("Something not working?"),
            "nudgeError": _("Hit a snag? Send a quick note"),
            "nudgeEmpty": _("Didn't find what you needed?"),
        },
    }

    return {
        "enabled": True,
        "position": position or get_setting("POSITION") or "bottom-right",
        "pill_label": label or _("Feedback"),
        "inline_style": "; ".join(inline_style_parts),
        "categories": categories,
        "default_category": categories[0]["slug"] if categories else "bug",
        "is_authenticated": is_authenticated,
        "user_email": user_email,
        "turnstile_required": bool(turnstile_required and turnstile_site_key),
        "config": config,
    }
