from django.urls import path

from . import views

app_name = "feedback_pill"

urlpatterns = [
    path("submit/", views.submit_feedback, name="submit"),
]
