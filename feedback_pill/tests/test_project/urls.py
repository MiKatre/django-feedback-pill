from django.contrib import admin
from django.http import HttpResponse
from django.template import RequestContext, Template
from django.urls import include, path


def demo_page(request):
    tpl = Template("{% load feedback_pill_tags %}<html><body><h1>Demo</h1>{% feedback_pill %}</body></html>")
    return HttpResponse(tpl.render(RequestContext(request)))


urlpatterns = [
    path("admin/", admin.site.urls),
    path("feedback/", include("feedback_pill.urls")),
    path("demo/", demo_page, name="demo"),
]
