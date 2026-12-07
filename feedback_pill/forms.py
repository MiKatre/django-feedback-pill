import io
import json
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from django import forms
from django.core.exceptions import ValidationError
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils.translation import gettext_lazy as _
from PIL import Image, UnidentifiedImageError

from .conf import get_categories, get_setting

FORMAT_TO_MIME = {
    "PNG": ("image/png", ".png"),
    "JPEG": ("image/jpeg", ".jpg"),
    "WEBP": ("image/webp", ".webp"),
}


def sanitize_page_url(raw_url):
    """Keep scheme, host, and path; strip fragments and non-allowlisted query params."""
    value = (raw_url or "").strip()
    if not value:
        return ""
    try:
        parts = urlsplit(value)
    except ValueError:
        return ""
    if parts.scheme not in ("http", "https") or not parts.netloc:
        return ""

    allowed_params = set(get_setting("ALLOWED_URL_QUERY_PARAMS") or ())
    clean_query = ""
    if allowed_params and parts.query:
        kept = [
            (k, v)
            for k, v in parse_qsl(parts.query, keep_blank_values=True)
            if k in allowed_params
        ]
        clean_query = urlencode(kept)

    return urlunsplit((parts.scheme, parts.netloc, parts.path or "/", clean_query, ""))[:2000]


class FeedbackForm(forms.Form):
    category = forms.CharField(max_length=50)
    message = forms.CharField(max_length=5000, strip=True)
    email = forms.EmailField(required=False, max_length=254)
    page_url = forms.CharField(required=False, max_length=2000)
    page_title = forms.CharField(required=False, max_length=300)
    viewport = forms.CharField(required=False, max_length=32)
    language = forms.CharField(required=False, max_length=16)
    capture_mode = forms.CharField(required=False, max_length=32)
    metadata = forms.CharField(required=False, max_length=4000)
    screenshot = forms.FileField(required=False)
    website = forms.CharField(required=False, max_length=200)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.screenshot_payload = None

    def clean_category(self):
        value = (self.cleaned_data.get("category") or "").strip()
        allowed = {slug for slug, _label in get_categories()}
        if value not in allowed:
            raise ValidationError(_("Please choose a valid feedback category."))
        return value

    def clean_message(self):
        value = (self.cleaned_data.get("message") or "").strip()
        if not value:
            raise ValidationError(_("Please enter a message before sending."))
        return value

    def clean_page_url(self):
        return sanitize_page_url(self.cleaned_data.get("page_url"))

    def clean_metadata(self):
        raw = (self.cleaned_data.get("metadata") or "").strip()
        if not raw:
            return {}
        try:
            parsed = json.loads(raw)
        except ValueError:
            return {}
        if not isinstance(parsed, dict):
            return {}
        return parsed

    def clean_screenshot(self):
        uploaded = self.cleaned_data.get("screenshot")
        if not uploaded:
            return None

        max_bytes = get_setting("MAX_SCREENSHOT_BYTES") or (5 * 1024 * 1024)
        max_pixels = get_setting("MAX_SCREENSHOT_PIXELS") or 25_000_000
        if uploaded.size and uploaded.size > max_bytes:
            max_mb = max(1, round(max_bytes / (1024 * 1024)))
            raise ValidationError(
                _("Screenshot is too large (maximum %(max_mb)s MB).") % {"max_mb": max_mb}
            )

        raw_bytes = uploaded.read()
        if len(raw_bytes) > max_bytes:
            max_mb = max(1, round(max_bytes / (1024 * 1024)))
            raise ValidationError(
                _("Screenshot is too large (maximum %(max_mb)s MB).") % {"max_mb": max_mb}
            )

        try:
            with Image.open(io.BytesIO(raw_bytes)) as img:
                img_format = (img.format or "").upper()
                width, height = img.size
                if width <= 0 or height <= 0 or (width * height) > max_pixels:
                    raise ValidationError(_("Screenshot dimensions are too large."))

                mime_ext = FORMAT_TO_MIME.get(img_format)
                allowed_mimes = set(get_setting("ALLOWED_SCREENSHOT_CONTENT_TYPES") or ())
                if not mime_ext or (allowed_mimes and mime_ext[0] not in allowed_mimes):
                    raise ValidationError(
                        _("Unsupported screenshot format. Use PNG, JPEG, or WebP.")
                    )

                img.load()
                target_mode = (
                    "RGB"
                    if img_format == "JPEG"
                    else ("RGBA" if "A" in img.getbands() else "RGB")
                )
                normalized = img.convert(target_mode)
                # Copy pixels into a fresh Image so EXIF/text/XMP chunks cannot survive on any Pillow version.
                clean_img = Image.new(target_mode, normalized.size)
                clean_img.paste(normalized)
                clean_buf = io.BytesIO()
                if img_format == "JPEG":
                    clean_img.save(clean_buf, format="JPEG", quality=88, optimize=True)
                elif img_format == "WEBP":
                    clean_img.save(clean_buf, format="WEBP", quality=88)
                else:
                    clean_img.save(clean_buf, format="PNG", optimize=True)
                clean_bytes = clean_buf.getvalue()
        except ValidationError:
            raise
        except (Image.DecompressionBombError, UnidentifiedImageError, OSError, ValueError):
            raise ValidationError(_("Please attach a valid PNG, JPEG, or WebP image."))

        if len(clean_bytes) > max_bytes:
            max_mb = max(1, round(max_bytes / (1024 * 1024)))
            raise ValidationError(
                _("Screenshot is too large (maximum %(max_mb)s MB).") % {"max_mb": max_mb}
            )

        content_type, ext = mime_ext
        self.screenshot_payload = {
            "bytes": clean_bytes,
            "content_type": content_type,
            "ext": ext,
            "dimensions": f"{width}x{height}",
        }
        return SimpleUploadedFile(
            f"screenshot{ext}",
            clean_bytes,
            content_type=content_type,
        )
