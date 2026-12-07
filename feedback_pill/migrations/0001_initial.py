from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion

import feedback_pill.models


class Migration(migrations.Migration):
    initial = True

    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name="Feedback",
            fields=[
                (
                    "id",
                    models.BigAutoField(
                        auto_created=True,
                        primary_key=True,
                        serialize=False,
                        verbose_name="ID",
                    ),
                ),
                (
                    "category",
                    models.CharField(
                        db_index=True,
                        default="bug",
                        max_length=50,
                        verbose_name="category",
                    ),
                ),
                (
                    "status",
                    models.CharField(
                        choices=[
                            ("new", "New"),
                            ("triaged", "Triaged"),
                            ("in_progress", "In progress"),
                            ("done", "Done"),
                            ("archived", "Archived"),
                        ],
                        db_index=True,
                        default="new",
                        max_length=20,
                        verbose_name="status",
                    ),
                ),
                ("message", models.TextField(verbose_name="message")),
                ("email", models.EmailField(blank=True, max_length=254, verbose_name="email")),
                ("page_url", models.URLField(blank=True, max_length=2000, verbose_name="page URL")),
                ("page_title", models.CharField(blank=True, max_length=300, verbose_name="page title")),
                ("host", models.CharField(blank=True, db_index=True, max_length=255, verbose_name="host")),
                ("language", models.CharField(blank=True, max_length=16, verbose_name="language")),
                ("viewport", models.CharField(blank=True, max_length=32, verbose_name="viewport")),
                ("user_agent", models.CharField(blank=True, max_length=500, verbose_name="user agent")),
                (
                    "screenshot",
                    models.ImageField(
                        blank=True,
                        null=True,
                        storage=feedback_pill.models.get_screenshot_storage,
                        upload_to=feedback_pill.models.feedback_screenshot_upload_to,
                        verbose_name="screenshot",
                    ),
                ),
                ("metadata", models.JSONField(blank=True, default=dict, verbose_name="metadata")),
                ("created_at", models.DateTimeField(auto_now_add=True, db_index=True, verbose_name="created at")),
                ("updated_at", models.DateTimeField(auto_now=True, verbose_name="updated at")),
                (
                    "user",
                    models.ForeignKey(
                        blank=True,
                        null=True,
                        on_delete=django.db.models.deletion.SET_NULL,
                        related_name="feedback_pill_submissions",
                        to=settings.AUTH_USER_MODEL,
                        verbose_name="user",
                    ),
                ),
            ],
            options={
                "verbose_name": "feedback",
                "verbose_name_plural": "feedback",
                "ordering": ("-created_at",),
            },
        ),
    ]
