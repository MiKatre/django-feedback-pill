from django.conf import settings
from django.utils.module_loading import import_string
from django.utils.translation import gettext_lazy as _

DEFAULT_CATEGORIES = (
    ("bug", _("Bug")),
    ("feature", _("Feature request")),
    ("idea", _("Idea")),
    ("support", _("Support")),
)

DEFAULTS = {
    "ENABLED": True,
    "RECIPIENT_EMAILS": None,
    "FROM_EMAIL": None,
    "SEND_EMAIL": True,
    "SITE_NAME": "",
    "ALLOW_ANONYMOUS": True,
    "STAFF_ONLY": False,
    "POSITION": "bottom-right",
    "CATEGORIES": DEFAULT_CATEGORIES,
    "MAX_SCREENSHOT_BYTES": 5 * 1024 * 1024,
    "ALLOWED_SCREENSHOT_CONTENT_TYPES": (
        "image/png",
        "image/jpeg",
        "image/webp",
    ),
    "SCREENSHOT_UPLOAD_TO": "feedback_pill/screenshots/%Y/%m/",
    "SCREENSHOT_STORAGE": None,
    "RATE_LIMIT_MAX_REQUESTS": 10,
    "RATE_LIMIT_WINDOW_SECONDS": 3600,
    "RATE_LIMIT_TRUSTED_PROXY_HOPS": 0,
    "RATE_LIMIT_SKIP_STAFF": True,
    "TURNSTILE_ENABLED": False,
    "TURNSTILE_SKIP_AUTHENTICATED": True,
    "TURNSTILE_SITE_KEY": None,
    "TURNSTILE_SECRET_KEY": None,
    "TURNSTILE_EXPECTED_HOSTNAMES": None,
    "TURNSTILE_ACTION": "feedback_pill",
    "TURNSTILE_TIMEOUT_SECONDS": None,
    "SHORTCUT": "Alt+Shift+F",
    "EMAIL_SUBJECT_PREFIX": "",
}


def get_setting(name):
    user_settings = getattr(settings, "FEEDBACK_PILL", None) or {}
    if name in user_settings:
        return user_settings[name]
    return DEFAULTS[name]


def _resolve_callable_or_value(value, *args):
    if isinstance(value, str) and "." in value and not "@" in value and " " not in value:
        try:
            imported = import_string(value)
        except ImportError:
            return value
        if callable(imported):
            return imported(*args)
        return imported
    if callable(value):
        return value(*args)
    return value


def get_categories():
    categories = get_setting("CATEGORIES") or DEFAULT_CATEGORIES
    return tuple((str(slug), label) for slug, label in categories)


def get_recipient_emails(request=None, feedback=None):
    raw = get_setting("RECIPIENT_EMAILS")
    if raw is None:
        admins = getattr(settings, "ADMINS", ()) or ()
        return [email for _, email in admins if email]
    resolved = _resolve_callable_or_value(raw, request, feedback)
    if isinstance(resolved, str):
        return [resolved] if resolved.strip() else []
    return [addr for addr in (resolved or ()) if addr]


def get_from_email(request=None, feedback=None):
    raw = get_setting("FROM_EMAIL")
    if raw is None:
        return getattr(settings, "DEFAULT_FROM_EMAIL", "webmaster@localhost")
    resolved = _resolve_callable_or_value(raw, request, feedback)
    return resolved or getattr(settings, "DEFAULT_FROM_EMAIL", "webmaster@localhost")


def get_site_name(request=None):
    raw = get_setting("SITE_NAME")
    if raw:
        resolved = _resolve_callable_or_value(raw, request)
        if resolved:
            return str(resolved)
    if request is not None:
        try:
            return request.get_host().partition(":")[0]
        except Exception:
            return ""
    return ""


def get_turnstile_site_key():
    key = get_setting("TURNSTILE_SITE_KEY")
    if key is not None:
        return key
    return getattr(settings, "CLOUDFLARE_TURNSTILE_SITE_KEY", "")


def get_turnstile_secret_key():
    key = get_setting("TURNSTILE_SECRET_KEY")
    if key is not None:
        return key
    return getattr(settings, "CLOUDFLARE_TURNSTILE_SECRET_KEY", "")


def get_turnstile_expected_hostnames():
    hostnames = get_setting("TURNSTILE_EXPECTED_HOSTNAMES")
    if hostnames is None:
        hostnames = getattr(settings, "CLOUDFLARE_TURNSTILE_EXPECTED_HOSTNAMES", ())
    if not hostnames:
        return ()
    if isinstance(hostnames, str):
        return (hostnames,)
    return tuple(hostnames)


def get_turnstile_timeout_seconds():
    timeout = get_setting("TURNSTILE_TIMEOUT_SECONDS")
    if timeout is not None:
        return timeout
    return getattr(settings, "CLOUDFLARE_TURNSTILE_TIMEOUT_SECONDS", 5)


def is_turnstile_required_for_request(request):
    if not get_setting("TURNSTILE_ENABLED"):
        return False
    user = getattr(request, "user", None)
    if (
        get_setting("TURNSTILE_SKIP_AUTHENTICATED")
        and user is not None
        and user.is_authenticated
    ):
        return False
    return True


def is_user_allowed(request):
    if not get_setting("ENABLED"):
        return False
    user = getattr(request, "user", None)
    is_authenticated = bool(user is not None and user.is_authenticated)
    if get_setting("STAFF_ONLY"):
        return is_authenticated and bool(getattr(user, "is_staff", False))
    if not get_setting("ALLOW_ANONYMOUS") and not is_authenticated:
        return False
    return True
