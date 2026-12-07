import hashlib

from django.core.cache import cache

from .conf import get_setting
from .turnstile import get_client_ip


def check_and_increment_rate_limit(request):
    """Atomically increment per-user/per-IP window counter; return False when exceeded."""
    max_requests = get_setting("RATE_LIMIT_MAX_REQUESTS") or 0
    window_seconds = get_setting("RATE_LIMIT_WINDOW_SECONDS") or 3600
    if max_requests <= 0:
        return True

    user = getattr(request, "user", None)
    if (
        get_setting("RATE_LIMIT_SKIP_STAFF")
        and user is not None
        and user.is_authenticated
        and getattr(user, "is_staff", False)
    ):
        return True

    if user is not None and user.is_authenticated:
        identity = f"user:{user.pk}"
    else:
        ip = get_client_ip(
            request,
            trusted_proxy_hops=get_setting("RATE_LIMIT_TRUSTED_PROXY_HOPS") or 0,
        ) or "unknown"
        identity = f"ip:{ip}"

    digest = hashlib.sha256(identity.encode("utf-8")).hexdigest()[:24]
    cache_key = f"feedback_pill:rl:{digest}"

    if cache.add(cache_key, 1, timeout=window_seconds):
        return True

    try:
        new_val = cache.incr(cache_key)
    except ValueError:
        # Key expired between add() and incr() or backend is DummyCache.
        cache.add(cache_key, 1, timeout=window_seconds)
        return True

    return new_val <= max_requests
