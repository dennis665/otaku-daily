from django.contrib import admin

from .models import PushSubscription, Reminder


@admin.register(PushSubscription)
class PushSubscriptionAdmin(admin.ModelAdmin):
    list_display = ("user", "device_label", "created_at", "last_success_at")


@admin.register(Reminder)
class ReminderAdmin(admin.ModelAdmin):
    list_display = ("user", "name", "schedule_text", "enabled", "last_sent_for")
    list_filter = ("enabled", "repeat")
