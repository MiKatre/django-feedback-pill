from django.dispatch import Signal

# Sent right after a Feedback record is saved (before/regardless of email delivery).
# Kwargs: feedback (Feedback instance), request (HttpRequest)
feedback_submitted = Signal()
