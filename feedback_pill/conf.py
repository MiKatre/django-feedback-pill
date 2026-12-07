from django.conf import settings
from django.utils.module_loading import import_string
from django.utils.translation import gettext_lazy as _

DEFAULT_CATEGORIES = (
    ("bug", _("Bug")),
    ("feature", _("Feature request")),
    ("idea", _("Idea")),
    ("support", _("Support")),
)

VALID_NUDGE_TRIGGERS = ("rage_click", "js_error", "htmx_error")

DEFAULTS = {
    "ENABLED": True,
    "RECIPIENT_EMAILS": None,
    "FROM_EMAIL": None,
    "SEND_EMAIL": True,
    "SITE_NAME": None,
    "ACCENT_COLOR": "",
    "PILL_BG": "",
    "ALLOW_ANONYMOUS": True,
    "STAFF_ONLY": False,
    "POSITION": "bottom-right",
    "CATEGORIES": DEFAULT_CATEGORIES,
    "MAX_SCREENSHOT_BYTES": 5 * 1024 * 1024,
    "MAX_SCREENSHOT_PIXELS": 25_000_000,
    "ALLOWED_SCREENSHOT_CONTENT_TYPES": (
        "image/png",
        "image/jpeg",
        "image/webp",
    ),
    "ALLOWED_URL_QUERY_PARAMS": (),
    "SCREENSHOT_UPLOAD_TO": "feedback_pill/screenshots/%Y/%m/",
    "SCREENSHOT_STORAGE": None,
    "RATE_LIMIT_MAX_REQUESTS": 10,
    "RATE_LIMIT_WINDOW_SECONDS": 3600,
    "RATE_LIMIT_TRUSTED_PROXY_HOPS": 0,
    "RATE_LIMIT_SKIP_STAFF": True,
    # None = auto-enable whenever both Turnstile site & secret keys are configured.
    "TURNSTILE_ENABLED": None,
    "TURNSTILE_SKIP_AUTHENTICATED": True,
    "TURNSTILE_SITE_KEY": None,
    "TURNSTILE_SECRET_KEY": None,
    "TURNSTILE_EXPECTED_HOSTNAMES": None,
    "TURNSTILE_ACTION": "feedback_pill",
    "TURNSTILE_TIMEOUT_SECONDS": None,
    "SHORTCUT": "Alt+Shift+F",
    "EMAIL_SUBJECT_PREFIX": "",
    # Opt-in friction nudges: False, True (all triggers), or tuple of VALID_NUDGE_TRIGGERS.
    "NUDGE_TRIGGERS": False,
    "NUDGE_COOLDOWN_DAYS": 7,
    "NUDGE_GRACE_MS": 12000,
    "NUDGE_AUTO_HIDE_MS": 9000,
}


def get_setting(name):
    user_settings = getattr(settings, "FEEDBACK_PILL", None) or {}
    if name in user_settings:
        return user_settings[name]
    return DEFAULTS[name]


def _resolve_callable_or_value(value, *args):
    if isinstance(value, str) and "." in value and "@" not in value and " " not in value:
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


def _first_django_setting(*names, default=""):
    for name in names:
        val = getattr(settings, name, None)
        if val:
            return val
    return default


def get_categories():
    categories = get_setting("CATEGORIES") or DEFAULT_CATEGORIES
    return tuple((str(slug), label) for slug, label in categories)


def get_recipient_emails(request=None, feedback=None):
    raw = get_setting("RECIPIENT_EMAILS")
    if raw is None:
        admins = getattr(settings, "ADMINS", ()) or ()
        admin_emails = []
        for entry in admins:
            if isinstance(entry, str) and entry.strip():
                admin_emails.append(entry.strip())
            elif isinstance(entry, (list, tuple)) and len(entry) >= 2 and entry[1]:
                admin_emails.append(entry[1])
        if admin_emails:
            return admin_emails
        fallback = _first_django_setting(
            "CONTACT_EMAIL",
            "FAST_TRACK_REVIEW_EMAIL",
            "SUPPORT_EMAIL",
        )
        return [fallback] if fallback else []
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
    inferred = _first_django_setting("BRAND_NAME", "SITE_NAME")
    if inferred:
        return str(inferred)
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
    return _first_django_setting(
        "CLOUDFLARE_TURNSTILE_SITE_KEY",
        "CLOUDFLARE_TURNSTYLE_SITE_KEY",
    )


def get_turnstile_secret_key():
    key = get_setting("TURNSTILE_SECRET_KEY")
    if key is not None:
        return key
    return _first_django_setting(
        "CLOUDFLARE_TURNSTILE_SECRET_KEY",
        "CLOUDFLARE_TURNSTYLE_SECRET_KEY",
    )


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


def is_turnstile_enabled():
    explicit = get_setting("TURNSTILE_ENABLED")
    if explicit is not None:
        return bool(explicit)
    return bool(get_turnstile_site_key() and get_turnstile_secret_key())


def is_turnstile_required_for_request(request):
    if not is_turnstile_enabled():
        return False
    user = getattr(request, "user", None)
    if (
        get_setting("TURNSTILE_SKIP_AUTHENTICATED")
        and user is not None
        and user.is_authenticated
    ):
        return False
    return True


def get_nudge_triggers():
    raw = get_setting("NUDGE_TRIGGERS")
    if raw is True:
        return VALID_NUDGE_TRIGGERS
    if not raw or raw is False:
        return ()
    if isinstance(raw, str):
        raw = (raw,)
    elif not isinstance(raw, (list, tuple, set)):
        return ()
    seen = []
    for item in raw:
        name = str(item).strip().lower()
        if name in VALID_NUDGE_TRIGGERS and name not in seen:
            seen.append(name)
    return tuple(seen)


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
