# django-feedback-pill

Self-contained, i18n-ready floating feedback pill for Django (3.2+). Captures region/full-screen screenshots (plus paste & upload), saves to the DB + Django Admin, and emails structured notes with screenshots attached.

## Quick start

1. Install:
   ```bash
   pip install "django-feedback-pill @ git+https://github.com/MiKatre/django-feedback-pill.git@v0.2.0"
   ```

2. Enable app & migrate (`django.template.context_processors.request` and static files must be active):
   ```python
   INSTALLED_APPS = [..., "feedback_pill"]
   ```
   ```bash
   python manage.py migrate feedback_pill
   ```

3. Mount URL:
   ```python
   urlpatterns = [..., path("feedback/", include("feedback_pill.urls"))]
   ```

4. Drop the tag before `</body>` in your base template:
   ```django
   {% load feedback_pill_tags %}
   {% feedback_pill %}
   ```

## Automatic defaults (zero config needed on most sites)

- **Turnstile**: auto-enabled when both `CLOUDFLARE_TURNSTILE_SITE_KEY` and `CLOUDFLARE_TURNSTILE_SECRET_KEY` (or `TURNSTYLE` spelling) are set; skipped for logged-in users.
- **Recipients**: uses `ADMINS`, falling back to `CONTACT_EMAIL` / `FAST_TRACK_REVIEW_EMAIL` / `SUPPORT_EMAIL`.
- **Site name & sender**: uses `BRAND_NAME` / `SITE_NAME` / request host and `DEFAULT_FROM_EMAIL`.
- **i18n**: English source strings with compiled `es` and `fr` catalogs included.
- **Privacy**: strips URL query strings & fragments by default, re-encodes screenshots to strip EXIF metadata, and deletes stored files when feedback is removed.

## Optional configuration

Override only what you need in `FEEDBACK_PILL` (or pass `position`, `accent`, `pill_bg`, `label` directly to `{% feedback_pill %}`):

```python
FEEDBACK_PILL = {
    "POSITION": "bottom-left",          # default: "bottom-right"
    "ACCENT_COLOR": "#bb2111",          # or set --fpill-accent in your CSS
    "PILL_BG": "#1c2233",               # or set --fpill-pill-bg in your CSS
    "SITE_NAME": "My App",              # string or callable(request)
    "RECIPIENT_EMAILS": ["me@app.com"], # list or callable(request, feedback)
    "FROM_EMAIL": "App <hi@app.com>",   # string or callable(request, feedback)
    "SCREENSHOT_STORAGE": "app.storage.private_storage",  # recommended on public S3
    "RATE_LIMIT_TRUSTED_PROXY_HOPS": 1, # only when proxy sets/appends peer IP in X-Forwarded-For
    "TURNSTILE_ENABLED": False,         # None = auto, True/False = force
    "ALLOW_ANONYMOUS": True,
    "STAFF_ONLY": False,
}
```

### CSS variables

Override any token in your own stylesheet (`:root` or `body`):
`--fpill-accent`, `--fpill-accent-ink`, `--fpill-pill-bg`, `--fpill-pill-ink`, `--fpill-surface`, `--fpill-surface-subtle`, `--fpill-ink`, `--fpill-muted`, `--fpill-border`, `--fpill-font`, `--fpill-bottom`, `--fpill-side`.

### Notes

- Configure a shared Django `CACHES` backend (Redis/Memcached) and a web-server body limit (e.g. 10 MB) in production.
- Email attachments retain a copy of screenshots in your mailbox; set `SCREENSHOT_STORAGE` to private storage if your default media bucket is public.
- Hook into submissions via `feedback_pill.signals.feedback_submitted` (`feedback`, `request`).

## Development

```bash
pytest
node --test feedback_pill/tests/feedback_pill_test.mjs
```
