import logging

from django.http import JsonResponse
from django.utils.translation import get_language
from django.utils.translation import gettext as _
from django.views.decorators.csrf import csrf_protect
from django.views.decorators.http import require_POST

try:
    from django.contrib.auth.decorators import login_not_required
except ImportError:  # Django < 5.1
    def login_not_required(view_func):
        return view_func

from .conf import is_turnstile_required_for_request, is_user_allowed
from .emails import send_feedback_notification
from .forms import FeedbackForm, sanitize_page_url
from .models import Feedback
from .ratelimit import check_and_increment_rate_limit
from .signals import feedback_submitted
from .turnstile import verify_turnstile_token

logger = logging.getLogger(__name__)


def _dispatch_post_submit(feedback, request, screenshot_payload):
    responses = feedback_submitted.send_robust(
        sender=Feedback,
        feedback=feedback,
        request=request,
    )
    for receiver, response in responses:
        if isinstance(response, Exception):
            logger.error(
                "feedback_submitted receiver %r failed for #%s",
                receiver,
                feedback.pk,
                exc_info=(type(response), response, response.__traceback__),
            )

    send_feedback_notification(
        feedback,
        request=request,
        screenshot_bytes=screenshot_payload.get("bytes"),
        screenshot_content_type=screenshot_payload.get("content_type"),
        screenshot_ext=screenshot_payload.get("ext"),
    )


@login_not_required
@require_POST
@csrf_protect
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

    turnstile_required = is_turnstile_required_for_request(request)
    if turnstile_required:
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
                "turnstile_reset": turnstile_required,
            },
            status=400,
        )

    data = form.cleaned_data
    user = request.user if getattr(request, "user", None) and request.user.is_authenticated else None
    account_email = (getattr(user, "email", "") or "").strip() if user else ""
    email = account_email or data.get("email") or ""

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

    page_url = data.get("page_url") or sanitize_page_url(request.META.get("HTTP_REFERER", ""))

    feedback = Feedback.objects.create(
        category=data["category"],
        message=data["message"],
        user=user,
        email=email,
        page_url=page_url,
        page_title=(data.get("page_title") or "")[:300],
        host=host[:255],
        language=(data.get("language") or get_language() or "")[:16],
        viewport=(data.get("viewport") or "")[:32],
        user_agent=(request.META.get("HTTP_USER_AGENT", "") or "")[:500],
        screenshot=data.get("screenshot"),
        metadata=metadata,
    )

    screenshot_payload = dict(form.screenshot_payload or {})
    _dispatch_post_submit(feedback, request, screenshot_payload)

    return JsonResponse(
        {
            "ok": True,
            "id": feedback.pk,
            "message": _("Thanks! Your feedback has been received."),
        },
        status=201,
    )
