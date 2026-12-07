import logging

from django.http import JsonResponse
from django.utils.translation import get_language
from django.utils.translation import gettext as _
from django.views.decorators.http import require_POST

from .conf import is_turnstile_required_for_request, is_user_allowed
from .emails import send_feedback_notification
from .forms import FeedbackForm
from .models import Feedback
from .ratelimit import check_and_increment_rate_limit
from .signals import feedback_submitted
from .turnstile import verify_turnstile_token

logger = logging.getLogger(__name__)


@require_POST
def submit_feedback(request):
    """Accept a feedback submission (with optional screenshot) and notify by email."""
    if not is_user_allowed(request):
        return JsonResponse(
            {"ok": False, "error": _("You do not have permission to submit feedback.")},
            status=403,
        )

    # Honeypot trap: silently accept so automated bots do not adapt.
    if (request.POST.get("website") or "").strip():
        logger.info("Feedback Pill honeypot triggered; discarding submission")
        return JsonResponse({"ok": True, "id": None})

    if not check_and_increment_rate_limit(request):
        return JsonResponse(
            {
                "ok": False,
                "error": _("Too many feedback submissions. Please try again later."),
            },
            status=429,
        )

    if is_turnstile_required_for_request(request):
        if not verify_turnstile_token(request):
            return JsonResponse(
                {
                    "ok": False,
                    "error": _("Security verification failed. Please try again."),
                    "turnstile_reset": True,
                },
                status=400,
            )

    form = FeedbackForm(request.POST, request.FILES)
    if not form.is_valid():
        first_error = next(iter(form.errors.values()))[0]
        return JsonResponse(
            {
                "ok": False,
                "error": str(first_error),
                "errors": {field: [str(msg) for msg in msgs] for field, msgs in form.errors.items()},
                "turnstile_reset": is_turnstile_required_for_request(request),
            },
            status=400,
        )

    data = form.cleaned_data
    user = request.user if getattr(request, "user", None) and request.user.is_authenticated else None
    email = data.get("email") or (getattr(user, "email", "") if user else "")
    host = ""
    try:
        host = request.get_host().partition(":")[0].lower()
    except Exception:
        host = ""

    metadata = dict(data.get("metadata") or {})
    capture_mode = (data.get("capture_mode") or "").strip()
    if capture_mode:
        metadata["capture_mode"] = capture_mode
    if form.screenshot_payload:
        metadata["screenshot_dimensions"] = form.screenshot_payload["dimensions"]
    if user is not None:
        metadata["is_staff"] = bool(getattr(user, "is_staff", False))

    feedback = Feedback.objects.create(
        category=data["category"],
        message=data["message"],
        user=user,
        email=email,
        page_url=data.get("page_url") or request.META.get("HTTP_REFERER", "")[:2000],
        page_title=(data.get("page_title") or "")[:300],
        host=host[:255],
        language=(data.get("language") or get_language() or "")[:16],
        viewport=(data.get("viewport") or "")[:32],
        user_agent=(request.META.get("HTTP_USER_AGENT", "") or "")[:500],
        screenshot=data.get("screenshot"),
        metadata=metadata,
    )

    feedback_submitted.send(sender=Feedback, feedback=feedback, request=request)

    screenshot_payload = form.screenshot_payload or {}
    send_feedback_notification(
        feedback,
        request=request,
        screenshot_bytes=screenshot_payload.get("bytes"),
        screenshot_content_type=screenshot_payload.get("content_type"),
        screenshot_ext=screenshot_payload.get("ext"),
    )

    return JsonResponse(
        {
            "ok": True,
            "id": feedback.pk,
            "message": _("Thanks! Your feedback has been sent."),
        },
        status=201,
    )
