import io
import json
from unittest.mock import Mock, patch

import pytest
import requests
from django.contrib.auth import get_user_model
from django.core import mail
from django.core.cache import cache
from django.core.checks import run_checks
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client, override_settings
from django.urls import reverse
from django.utils import translation
from PIL import Image

from feedback_pill.models import Feedback
from feedback_pill.signals import feedback_submitted
from feedback_pill.turnstile import TURNSTILE_ALWAYS_PASS_TEST_SECRET

User = get_user_model()


def make_image_file(fmt="PNG", size=(120, 80), name="capture.png", content_type="image/png"):
    buf = io.BytesIO()
    Image.new("RGB", size, color=(31, 79, 184)).save(buf, format=fmt)
    return SimpleUploadedFile(name, buf.getvalue(), content_type=content_type)


@pytest.fixture(autouse=True)
def clear_cache_and_mail():
    cache.clear()
    mail.outbox.clear()
    yield
    cache.clear()
    mail.outbox.clear()


@pytest.mark.django_db
class TestFeedbackSubmission:
    def test_anonymous_submission_sanitizes_url_saves_record_and_sends_plain_text_email(self, client):
        screenshot = make_image_file(fmt="PNG", size=(320, 180))
        received_signals = []

        def on_submitted(sender, feedback, request, **kwargs):
            received_signals.append(feedback.pk)

        feedback_submitted.connect(on_submitted)
        try:
            response = client.post(
                reverse("feedback_pill:submit"),
                {
                    "category": "bug",
                    "message": "A & B overlap <button> on mobile.",
                    "email": "visitor@example.com",
                    "page_url": "https://example.com/pricing/?token=secret#frag",
                    "page_title": "Pricing",
                    "viewport": "390x844",
                    "language": "es",
                    "capture_mode": "area",
                    "metadata": json.dumps({"brand": "staging"}),
                    "screenshot": screenshot,
                },
            )
        finally:
            feedback_submitted.disconnect(on_submitted)

        assert response.status_code == 201
        payload = response.json()
        assert payload["ok"] is True

        fb = Feedback.objects.get(pk=payload["id"])
        assert fb.category == "bug"
        assert fb.status == Feedback.Status.NEW
        assert fb.email == "visitor@example.com"
        assert fb.page_url == "https://example.com/pricing/"
        assert "secret" not in fb.page_url
        assert fb.viewport == "390x844"
        assert fb.language == "es"
        assert fb.metadata["capture_mode"] == "area"
        assert fb.metadata["screenshot_dimensions"] == "320x180"
        assert fb.metadata["brand"] == "staging"
        assert fb.screenshot.name.endswith(".png")
        assert received_signals == [fb.pk]

        assert len(mail.outbox) == 1
        sent = mail.outbox[0]
        assert sent.to == ["owner@example.com"]
        assert sent.reply_to == ["visitor@example.com"]
        assert f"[BUG] #{fb.pk}:" in sent.subject
        assert "—" not in sent.subject
        assert "A & B overlap <button> on mobile." in sent.body
        assert "&amp;" not in sent.body
        assert "https://example.com/pricing/" in sent.body
        assert "secret" not in sent.body
        assert "390x844" in sent.body
        assert "320x180" in sent.body
        assert len(sent.attachments) == 1
        att_name, att_bytes, att_mime = sent.attachments[0]
        assert att_name == f"feedback-{fb.pk}.png"
        assert att_mime == "image/png"
        assert len(att_bytes) > 0

        # Updating non-screenshot fields via update_fields must never delete the stored file.
        original_name = fb.screenshot.name
        fb.status = Feedback.Status.TRIAGED
        fb.screenshot = ""
        fb.save(update_fields=["status"])
        assert fb.screenshot.storage.exists(original_name)

        # Email UTC timestamp must stay in UTC even when another timezone is active.
        from datetime import timezone as dt_timezone
        from django.utils import timezone as dj_timezone

        mail.outbox.clear()
        with dj_timezone.override("Europe/Madrid"):
            fb.refresh_from_db()
            from feedback_pill.emails import send_feedback_notification

            send_feedback_notification(fb)
        expected_utc = fb.created_at.astimezone(dt_timezone.utc).strftime("%Y-%m-%d %H:%M")
        assert f"Created: {expected_utc} UTC" in mail.outbox[0].body

    def test_staff_submission_tags_owner_and_ignores_spoofed_email(self, client):
        staff_user = User.objects.create_user(
            username="mica",
            email="mica@example.com",
            password="pass",
            is_staff=True,
        )
        client.force_login(staff_user)

        with override_settings(BRAND_NAME="Staging Virtual"):
            response = client.post(
                reverse("feedback_pill:submit"),
                {
                    "category": "feature",
                    "message": "Add keyboard shortcut to toggle before/after.",
                    "email": "spoofed@evil.invalid",
                    "page_url": "https://stagingvirtual.es/app/",
                },
            )

        assert response.status_code == 201
        fb = Feedback.objects.get()
        assert fb.user == staff_user
        assert fb.email == "mica@example.com"
        assert fb.metadata["is_staff"] is True

        assert len(mail.outbox) == 1
        sent = mail.outbox[0]
        assert sent.subject.startswith(f"[Staging Virtual][FEATURE][OWNER] #{fb.pk}:")
        assert sent.reply_to == ["mica@example.com"]
        assert "staff" in sent.body

    def test_auto_detects_contact_email_when_admins_empty(self, client):
        with override_settings(ADMINS=[], CONTACT_EMAIL="contact@site.example"):
            response = client.post(
                reverse("feedback_pill:submit"),
                {"category": "idea", "message": "Auto recipient works"},
            )
        assert response.status_code == 201
        assert len(mail.outbox) == 1
        assert mail.outbox[0].to == ["contact@site.example"]

    def test_honeypot_silently_discards_bot_submission(self, client):
        response = client.post(
            reverse("feedback_pill:submit"),
            {
                "category": "idea",
                "message": "Buy cheap backlinks",
                "website": "https://spam.invalid",
            },
        )
        assert response.status_code == 200
        assert response.json() == {"ok": True, "id": None}
        assert Feedback.objects.count() == 0
        assert len(mail.outbox) == 0

    def test_rejects_invalid_category_and_empty_message(self, client):
        resp_cat = client.post(
            reverse("feedback_pill:submit"),
            {"category": "nonexistent", "message": "Hello"},
        )
        assert resp_cat.status_code == 400
        assert resp_cat.json()["ok"] is False

        resp_msg = client.post(
            reverse("feedback_pill:submit"),
            {"category": "bug", "message": "   "},
        )
        assert resp_msg.status_code == 400
        assert resp_msg.json()["ok"] is False
        assert Feedback.objects.count() == 0

    def test_rejects_non_image_oversized_or_high_pixel_screenshot(self, client):
        bad_file = SimpleUploadedFile("fake.png", b"not-an-image", content_type="image/png")
        resp = client.post(
            reverse("feedback_pill:submit"),
            {"category": "bug", "message": "Broken", "screenshot": bad_file},
        )
        assert resp.status_code == 400
        assert Feedback.objects.count() == 0

        big_file = make_image_file(fmt="PNG", size=(200, 200))
        with override_settings(FEEDBACK_PILL={"MAX_SCREENSHOT_BYTES": 10}):
            resp_big = client.post(
                reverse("feedback_pill:submit"),
                {"category": "bug", "message": "Too big", "screenshot": big_file},
            )
        assert resp_big.status_code == 400

        pixel_file = make_image_file(fmt="PNG", size=(100, 100))
        with override_settings(FEEDBACK_PILL={"MAX_SCREENSHOT_PIXELS": 5000}):
            resp_px = client.post(
                reverse("feedback_pill:submit"),
                {"category": "bug", "message": "Too many pixels", "screenshot": pixel_file},
            )
        assert resp_px.status_code == 400
        assert Feedback.objects.count() == 0

    def test_rate_limiting_blocks_excess_and_skips_staff(self, client):
        with override_settings(
            FEEDBACK_PILL={"RATE_LIMIT_MAX_REQUESTS": 2, "RATE_LIMIT_WINDOW_SECONDS": 60}
        ):
            for idx in range(2):
                r = client.post(
                    reverse("feedback_pill:submit"),
                    {"category": "idea", "message": f"Note {idx}"},
                )
                assert r.status_code == 201

            r_blocked = client.post(
                reverse("feedback_pill:submit"),
                {"category": "idea", "message": "Note 3"},
            )
            assert r_blocked.status_code == 429

            staff_user = User.objects.create_user(
                username="owner", email="owner@example.com", password="pass", is_staff=True
            )
            client.force_login(staff_user)
            for idx in range(4):
                r_staff = client.post(
                    reverse("feedback_pill:submit"),
                    {"category": "bug", "message": f"Staff note {idx}"},
                )
                assert r_staff.status_code == 201

    def test_allow_anonymous_false_and_staff_only_enforced(self, client):
        with override_settings(FEEDBACK_PILL={"ALLOW_ANONYMOUS": False}):
            resp = client.post(
                reverse("feedback_pill:submit"),
                {"category": "bug", "message": "Anon"},
            )
            assert resp.status_code == 403

        regular_user = User.objects.create_user(
            username="alice", email="alice@example.com", password="pass"
        )
        client.force_login(regular_user)
        with override_settings(FEEDBACK_PILL={"STAFF_ONLY": True}):
            resp = client.post(
                reverse("feedback_pill:submit"),
                {"category": "bug", "message": "Regular user"},
            )
            assert resp.status_code == 403

    def test_failing_signal_receiver_and_email_error_still_return_201(self, client):
        def broken_receiver(**kwargs):
            raise RuntimeError("Webhook down")

        feedback_submitted.connect(broken_receiver)
        try:
            response = client.post(
                reverse("feedback_pill:submit"),
                {"category": "support", "message": "Still delivers email"},
            )
        finally:
            feedback_submitted.disconnect(broken_receiver)

        assert response.status_code == 201
        assert Feedback.objects.count() == 1
        feedback_emails = [m for m in mail.outbox if "Still delivers email" in m.subject]
        assert len(feedback_emails) == 1

        with patch("feedback_pill.emails.EmailMessage.send", side_effect=RuntimeError("SMTP down")):
            resp2 = client.post(
                reverse("feedback_pill:submit"),
                {"category": "support", "message": "Need help with invoice"},
            )
        assert resp2.status_code == 201
        assert Feedback.objects.count() == 2

    def test_csrf_protection_enforced_and_demo_emits_token(self):
        csrf_client = Client(enforce_csrf_checks=True)
        get_resp = csrf_client.get(reverse("demo"))
        assert get_resp.status_code == 200
        assert b"csrfmiddlewaretoken" in get_resp.content
        assert "csrftoken" in get_resp.cookies

        blocked = csrf_client.post(
            reverse("feedback_pill:submit"),
            {"category": "bug", "message": "Missing CSRF"},
        )
        assert blocked.status_code == 403

        token = get_resp.cookies["csrftoken"].value
        allowed = csrf_client.post(
            reverse("feedback_pill:submit"),
            {"category": "bug", "message": "Valid CSRF"},
            HTTP_X_CSRFTOKEN=token,
        )
        assert allowed.status_code == 201


@pytest.mark.django_db
class TestTurnstileIntegration:
    @override_settings(
        CLOUDFLARE_TURNSTYLE_SITE_KEY="site-key-y",
        CLOUDFLARE_TURNSTYLE_SECRET_KEY="secret-key-y",
        CLOUDFLARE_TURNSTILE_EXPECTED_HOSTNAMES=("testserver",),
    )
    def test_turnstile_auto_detects_keys_and_fails_closed(self, client):
        # Auto-enabled without setting FEEDBACK_PILL["TURNSTILE_ENABLED"]
        r_missing = client.post(
            reverse("feedback_pill:submit"),
            {"category": "bug", "message": "No token"},
        )
        assert r_missing.status_code == 400
        assert r_missing.json()["turnstile_reset"] is True

        # Network error fails closed
        with patch("feedback_pill.turnstile.requests.post", side_effect=requests.Timeout):
            r_net = client.post(
                reverse("feedback_pill:submit"),
                {
                    "category": "bug",
                    "message": "Timeout",
                    "cf-turnstile-response": "tok",
                },
            )
        assert r_net.status_code == 400

        # Wrong action rejected
        bad_action_resp = Mock()
        bad_action_resp.json.return_value = {
            "success": True,
            "action": "wrong_action",
            "hostname": "testserver",
        }
        with patch("feedback_pill.turnstile.requests.post", return_value=bad_action_resp):
            r_action = client.post(
                reverse("feedback_pill:submit"),
                {
                    "category": "bug",
                    "message": "Bad action",
                    "cf-turnstile-response": "tok",
                },
            )
        assert r_action.status_code == 400

        # Valid token succeeds
        ok_resp = Mock()
        ok_resp.json.return_value = {
            "success": True,
            "action": "feedback_pill",
            "hostname": "testserver",
        }
        with patch("feedback_pill.turnstile.requests.post", return_value=ok_resp):
            r_ok = client.post(
                reverse("feedback_pill:submit"),
                {
                    "category": "bug",
                    "message": "Valid token",
                    "cf-turnstile-response": "tok-ok",
                },
            )
        assert r_ok.status_code == 201
        assert Feedback.objects.count() == 1

    @override_settings(
        CLOUDFLARE_TURNSTILE_SITE_KEY="site-key",
        CLOUDFLARE_TURNSTILE_SECRET_KEY=TURNSTILE_ALWAYS_PASS_TEST_SECRET,
    )
    def test_turnstile_skips_authenticated_user_and_accepts_official_test_key(self, client):
        test_resp = Mock()
        test_resp.json.return_value = {
            "success": True,
            "hostname": "example.com",
            "metadata": {"result_with_testing_key": True},
        }
        with patch("feedback_pill.turnstile.requests.post", return_value=test_resp):
            r_anon = client.post(
                reverse("feedback_pill:submit"),
                {
                    "category": "idea",
                    "message": "Test key",
                    "cf-turnstile-response": "XXXX.DUMMY.TOKEN",
                },
            )
        assert r_anon.status_code == 201

        user = User.objects.create_user(username="bob", email="bob@example.com", password="pass")
        client.force_login(user)
        r_auth = client.post(
            reverse("feedback_pill:submit"),
            {"category": "idea", "message": "Auth user skips Turnstile"},
        )
        assert r_auth.status_code == 201

    def test_system_check_flags_forced_turnstile_without_keys(self):
        with override_settings(FEEDBACK_PILL={"TURNSTILE_ENABLED": True}):
            ids = {msg.id for msg in run_checks()}
        assert "feedback_pill.E001" in ids


@pytest.mark.django_db
class TestTemplateTagAndI18n:
    def test_renders_in_english_spanish_french_and_applies_accent_setting(self, client):
        with override_settings(FEEDBACK_PILL={"ACCENT_COLOR": "#bb2111"}):
            with translation.override("en"):
                resp_en = client.get(reverse("demo"))
        assert resp_en.status_code == 200
        html_en = resp_en.content.decode()
        assert "Send feedback" in html_en
        assert "Select area" in html_en
        assert "--fpill-accent: #bb2111" in html_en
        assert 'type="radio"' not in html_en
        assert "required" not in html_en

        with translation.override("es"):
            resp_es = client.get(reverse("demo"), HTTP_ACCEPT_LANGUAGE="es")
        html_es = resp_es.content.decode()
        assert "Enviar comentarios" in html_es
        assert "Seleccionar zona" in html_es
        assert "Pantalla completa" in html_es

        with translation.override("fr"):
            resp_fr = client.get(reverse("demo"), HTTP_ACCEPT_LANGUAGE="fr")
        html_fr = resp_fr.content.decode()
        assert "Envoyer un retour" in html_fr
        assert "Sélectionner une zone" in html_fr

    def test_disabled_or_staff_only_hides_widget(self, client):
        with override_settings(FEEDBACK_PILL={"ENABLED": False}):
            resp = client.get(reverse("demo"))
            assert "data-fpill-root" not in resp.content.decode()

        with override_settings(FEEDBACK_PILL={"STAFF_ONLY": True}):
            resp = client.get(reverse("demo"))
            assert "data-fpill-root" not in resp.content.decode()

            staff_user = User.objects.create_user(
                username="admin", email="admin@example.com", password="pass", is_staff=True
            )
            client.force_login(staff_user)
            resp_staff = client.get(reverse("demo"))
            assert "data-fpill-root" in resp_staff.content.decode()

    def test_nudge_config_and_email_trigger_metadata(self, client):
        import json
        import re

        with override_settings(
            FEEDBACK_PILL={
                "NUDGE_TRIGGERS": ["rage_click", "htmx_error", "unknown_trigger"],
                "NUDGE_COOLDOWN_DAYS": 14,
                "NUDGE_GRACE_MS": 15000,
            }
        ):
            with translation.override("es"):
                resp = client.get(reverse("demo"), HTTP_ACCEPT_LANGUAGE="es")
        html = resp.content.decode()
        assert "data-fpill-nudge-box" in html
        match = re.search(
            r'<script id="fpill-config" type="application/json">(.*?)</script>',
            html,
            re.S,
        )
        assert match
        cfg = json.loads(match.group(1))
        assert cfg["nudge"]["triggers"] == ["rage_click", "htmx_error"]
        assert cfg["nudge"]["cooldownDays"] == 14
        assert cfg["nudge"]["graceMs"] == 15000
        assert cfg["i18n"]["nudgeRageClick"] == "¿Algo no funciona bien?"

        # True enables all built-in friction triggers.
        with override_settings(FEEDBACK_PILL={"NUDGE_TRIGGERS": True}):
            resp_all = client.get(reverse("demo"))
        cfg_all = json.loads(
            re.search(
                r'<script id="fpill-config" type="application/json">(.*?)</script>',
                resp_all.content.decode(),
                re.S,
            ).group(1)
        )
        assert cfg_all["nudge"]["triggers"] == ["rage_click", "js_error", "htmx_error"]

        # Nudge metadata flows cleanly into the notification email.
        mail.outbox.clear()
        post_resp = client.post(
            reverse("feedback_pill:submit"),
            {
                "category": "bug",
                "message": "Checkout button returned 500.",
                "metadata": json.dumps(
                    {"nudge_trigger": "htmx_error", "nudge_error": "HTTP 500"}
                ),
            },
        )
        assert post_resp.status_code == 201
        assert "Trigger: htmx_error (HTTP 500)" in mail.outbox[0].body
