import logging

import requests

from .conf import (
    get_setting,
    get_turnstile_expected_hostnames,
    get_turnstile_secret_key,
    get_turnstile_timeout_seconds,
)

logger = logging.getLogger(__name__)

SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
TURNSTILE_ALWAYS_PASS_TEST_SECRET = "1x0000000000000000000000000000000AA"


def get_client_ip(request, trusted_proxy_hops=0):
    """Return client IP using trusted proxy hops when configured, else REMOTE_ADDR."""
    if trusted_proxy_hops and trusted_proxy_hops > 0:
        xff = request.META.get("HTTP_X_FORWARDED_FOR", "")
        if xff:
            parts = [part.strip() for part in xff.split(",") if part.strip()]
            if parts:
                idx = max(0, len(parts) - trusted_proxy_hops)
                return parts[idx]
    return request.META.get("REMOTE_ADDR", "")


def verify_turnstile_token(request):
    """Validate a Cloudflare Turnstile token against Siteverify (fails closed)."""
    token = (request.POST.get("cf-turnstile-response") or "").strip()
    if not token:
        return False

    secret_key = get_turnstile_secret_key()
    if not secret_key:
        logger.error("Feedback Pill Turnstile enabled without a configured secret key")
        return False

    expected_action = get_setting("TURNSTILE_ACTION") or ""
    expected_hostnames = get_turnstile_expected_hostnames()
    timeout = get_turnstile_timeout_seconds()

    data = {
        "secret": secret_key,
        "response": token,
    }
    remote_ip = get_client_ip(
        request,
        trusted_proxy_hops=get_setting("RATE_LIMIT_TRUSTED_PROXY_HOPS") or 0,
    )
    if remote_ip:
        data["remoteip"] = remote_ip

    try:
        response = requests.post(SITEVERIFY_URL, data=data, timeout=timeout)
        response.raise_for_status()
        payload = response.json()
    except (requests.RequestException, ValueError):
        logger.warning("Feedback Pill Turnstile Siteverify request failed", exc_info=True)
        return False

    if not payload.get("success", False):
        logger.info(
            "Feedback Pill Turnstile rejected token: %s",
            payload.get("error-codes", ()),
        )
        return False

    is_official_test_response = (
        secret_key == TURNSTILE_ALWAYS_PASS_TEST_SECRET
        and payload.get("metadata", {}).get("result_with_testing_key") is True
    )

    if (
        expected_action
        and payload.get("action") != expected_action
        and not is_official_test_response
    ):
        logger.warning("Feedback Pill Turnstile action mismatch")
        return False

    if (
        expected_hostnames
        and payload.get("hostname") not in expected_hostnames
        and not is_official_test_response
    ):
        logger.warning("Feedback Pill Turnstile hostname was not allowed")
        return False

    return True
