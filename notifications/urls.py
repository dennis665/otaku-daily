from django.urls import path

from . import views

app_name = "notifications"

urlpatterns = [
    path("api/status/", views.status, name="status"),
    path("api/subscribe/", views.subscribe, name="subscribe"),
    path("api/unsubscribe/", views.unsubscribe, name="unsubscribe"),
    path("api/test/", views.test, name="test"),
    path("api/weather/on/", views.weather_on, name="weather_on"),
    path("api/weather/off/", views.weather_off, name="weather_off"),
    path("api/weather/test/", views.weather_test, name="weather_test"),
    path("tick/", views.tick, name="tick"),
    path("reminders/", views.reminders, name="reminders"),
]
