import logging
import mimetypes
import os

from django.core.mail import EmailMessage
from django.template.loader import render_to_string
from django.urls import NoReverseMatch, reverse

from .conf import (
    get_categories,
    get_from_email,
    get_recipient_emails,
    get_setting,
    get_site_name,
)

logger = logging.getLogger(__name__)


def _category_label(slug):
    for key, label in get_categories():
        if key == slug:
            return str(label)
    return slug


def _build_admin_url(request, feedback):
    try:
        path = reverse("admin:feedback_pill_feedback_change", args=[feedback.pk])
    except NoReverseMatch:
        return ""
    if request is not None:
        try:
            return request.build_absolute_uri(path)
        except Exception:
            return path
    return path


def _screenshot_attachment(feedback, uploaded_bytes=None, uploaded_content_type=None, uploaded_ext=None):
    if uploaded_bytes is not None:
        ext = uploaded_ext or ".png"
        content_type = uploaded_content_type or mimetypes.guess_type(f"x{ext}")[0] or "image/png"
        return f"feedback-{feedback.pk}{ext}", uploaded_bytes, content_type

    if not feedback.screenshot:
        return None

    try:
        with feedback.screenshot.open("rb") as fh:
            data = fh.read()
    except Exception:
        logger.warning("Could not read feedback screenshot for email attachment", exc_info=True)
        return None

    ext = os.path.splitext(feedback.screenshot.name or "")[1].lower() or ".png"
    content_type = mimetypes.guess_type(f"x{ext}")[0] or "image/png"
    return f"feedback-{feedback.pk}{ext}", data, content_type


def send_feedback_notification(
    feedback,
    request=None,
    *,
    screenshot_bytes=None,
    screenshot_content_type=None,
    screenshot_ext=None,
):
    """Send structured plain-text notification email with optional screenshot attachment."""
    if not get_setting("SEND_EMAIL"):
        return False

    recipients = get_recipient_emails(request, feedback)
    if not recipients:
        logger.warning(
            "Feedback Pill notification skipped for #%s: no RECIPIENT_EMAILS or ADMINS configured",
            feedback.pk,
        )
        return False

    site_name = get_site_name(request) or feedback.host or "Site"
    is_staff = bool(
        feedback.user_id and getattr(feedback.user, "is_staff", False)
    )
    single_line_preview = " ".join(feedback.message.split())
    if len(single_line_preview) > 72:
        single_line_preview = f"{single_line_preview[:69]}..."

    attachment = _screenshot_attachment(
        feedback,
        uploaded_bytes=screenshot_bytes,
        uploaded_content_type=screenshot_content_type,
        uploaded_ext=screenshot_ext,
    )

    context = {
        "feedback": feedback,
        "site_name": site_name,
        "subject_prefix": get_setting("EMAIL_SUBJECT_PREFIX") or "",
        "category_label": _category_label(feedback.category),
        "category_upper": feedback.category.upper(),
        "preview": single_line_preview,
        "reporter_email": feedback.reporter_email,
        "is_staff": is_staff,
        "admin_url": _build_admin_url(request, feedback),
        "attachment_filename": attachment[0] if attachment else "",
        "screenshot_dimensions": (
            feedback.metadata.get("screenshot_dimensions", "")
            if isinstance(feedback.metadata, dict)
            else ""
        ),
        "capture_mode": (
            feedback.metadata.get("capture_mode", "")
            if isinstance(feedback.metadata, dict)
            else ""
        ),
    }

    subject = " ".join(
        render_to_string(
            "feedback_pill/emails/notification_subject.txt",
            context,
        ).splitlines()
    ).strip()
    body = render_to_string(
        "feedback_pill/emails/notification_body.txt",
        context,
    )

    from_email = get_from_email(request, feedback)
    reply_to = [feedback.reporter_email] if feedback.reporter_email else None

    email = EmailMessage(
        subject=subject,
        body=body,
        from_email=from_email,
        to=recipients,
        reply_to=reply_to,
    )
    if attachment:
        filename, content, content_type = attachment
        email.attach(filename, content, content_type)

    try:
        email.send(fail_silently=False)
    except Exception:
        logger.exception("Failed to send Feedback Pill email for #%s", feedback.pk)
        return False

    return True
