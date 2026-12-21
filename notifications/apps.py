from django.apps import AppConfig


class NotificationsConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "notifications"
    verbose_name = "推播通知"

    def ready(self):
        # 行程、定時提醒或天氣播報有變動時，清掉「下一個提醒時間」快取（見 gate.py）
        from django.db.models.signals import post_delete, post_save

        from planner.models import Itinerary

        from . import gate
        from .models import Reminder, WeatherBroadcast

        for model in (Itinerary, Reminder, WeatherBroadcast):
            post_save.connect(gate.invalidate, sender=model, dispatch_uid=f"notify_gate_save_{model.__name__}", weak=False)
            post_delete.connect(gate.invalidate, sender=model, dispatch_uid=f"notify_gate_delete_{model.__name__}", weak=False)
