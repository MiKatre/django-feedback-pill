from django.core.checks import Error, Warning, register

from .conf import (
    get_setting,
    get_turnstile_secret_key,
    get_turnstile_site_key,
)


@register()
def check_feedback_pill_settings(app_configs, **kwargs):
    errors = []
    explicit_turnstile = get_setting("TURNSTILE_ENABLED")
    site_key = get_turnstile_site_key()
    secret_key = get_turnstile_secret_key()

    if explicit_turnstile is True and (not site_key or not secret_key):
        errors.append(
            Error(
                "FEEDBACK_PILL['TURNSTILE_ENABLED'] is True, but Turnstile site/secret keys are missing.",
                hint="Configure CLOUDFLARE_TURNSTILE_SITE_KEY and CLOUDFLARE_TURNSTILE_SECRET_KEY (or set TURNSTILE_ENABLED=False).",
                id="feedback_pill.E001",
            )
        )
    elif explicit_turnstile is None and bool(site_key) != bool(secret_key):
        errors.append(
            Warning(
                "Only one Cloudflare Turnstile key is configured; Feedback Pill Turnstile auto-detection stays off.",
                hint="Set both site and secret keys to enable Turnstile automatically.",
                id="feedback_pill.W001",
            )
        )

    return errors
