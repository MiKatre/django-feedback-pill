# django-feedback-pill

A self-contained, i18n-ready floating feedback pill for Django projects.

Built for both customers (bug reports, feature requests, ideas, support) and site owners browsing their own product who want to send screenshots and notes straight to their database and inbox for morning triage.

## Features

- Floating pill + modal panel with zero CSS/JS framework dependencies (works with Tailwind, daisyUI, Bootstrap, or custom CSS)
- Themeable via CSS custom properties (`--fpill-*`)
- Built-in instant DOM screenshot capture (vendored `html2canvas-pro`, lazy-loaded on demand):
  - **Select area** (click-and-drag region crop with live dimensions)
  - **Full screen** (current viewport capture)
  - **Clipboard paste (`Ctrl/Cmd+V`) & file upload** fallback
- Stores submissions in a `Feedback` Django model with a rich Admin view (thumbnails, filters, status actions)
- Sends structured plain-text emails with the screenshot attached and `Reply-To` set to the reporter
- Emits a `feedback_submitted` Django signal for custom hooks (Huey, Celery, Telegram, Linear, etc.)
- Optional custom `SCREENSHOT_STORAGE` callable/dotted path (keeps screenshots private on S3 buckets with public default storage)
- Built-in i18n (`en`, `es`, `fr` catalogs included)
- Spam protection: honeypot field, cache-backed rate limiting (staff bypass), and optional Cloudflare Turnstile (lazy-loaded on modal open, optional authenticated bypass)

## Installation

1. Install the package:
   ```bash
   pip install "django-feedback-pill @ git+https://github.com/MiKatre/django-feedback-pill.git@v0.1.0"
   ```

2. Add `"feedback_pill"` to `INSTALLED_APPS`:
   ```python
   INSTALLED_APPS = [
       # ...
       "feedback_pill",
   ]
   ```

3. Run migrations:
   ```bash
   python manage.py migrate feedback_pill
   ```

4. Mount the submission URL in `urls.py`:
   ```python
   urlpatterns = [
       # ...
       path("feedback/", include("feedback_pill.urls")),
   ]
   ```

5. Render the pill in your base template (before `</body>`):
   ```django
   {% load feedback_pill_tags %}
   {% feedback_pill %}
   ```

## Configuration

All settings are optional and live under `FEEDBACK_PILL` in `settings.py`:

```python
FEEDBACK_PILL = {
    "SITE_NAME": "My App",  # or dotted callable: "myapp.utils.feedback_site_name"
    "RECIPIENT_EMAILS": ["team@example.com"],  # defaults to settings.ADMINS
    "FROM_EMAIL": "My App <noreply@example.com>",  # defaults to DEFAULT_FROM_EMAIL
    "SEND_EMAIL": True,
    "ALLOW_ANONYMOUS": True,
    "STAFF_ONLY": False,
    "POSITION": "bottom-right",  # or "bottom-left"
    "SCREENSHOT_STORAGE": None,  # e.g. "staging.storage.staging_private_storage"
    "MAX_SCREENSHOT_BYTES": 5 * 1024 * 1024,
    "RATE_LIMIT_MAX_REQUESTS": 10,
    "RATE_LIMIT_WINDOW_SECONDS": 3600,
    "RATE_LIMIT_TRUSTED_PROXY_HOPS": 0,
    "RATE_LIMIT_SKIP_STAFF": True,
    "TURNSTILE_ENABLED": False,  # reads CLOUDFLARE_TURNSTILE_* keys automatically
    "TURNSTILE_SKIP_AUTHENTICATED": True,
    "TURNSTILE_ACTION": "feedback_pill",
    "SHORTCUT": "Alt+Shift+F",
}
```

### Theming

Override any CSS variable in your site's stylesheet:

```css
:root {
  --fpill-pill-bg: #1c2233;
  --fpill-accent: #1f4fb8;
  --fpill-surface-subtle: #f6f5f1;
}
```

## Development

```bash
python -m venv .venv && source .venv/bin/activate
pip install -e ".[test]"
pytest
node --test feedback_pill/tests/feedback_pill_test.mjs
```

## License

MIT
