from django.apps import AppConfig


class ChatConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "chat"
    verbose_name = "群組聊天室"

    def ready(self):
        # 訊息新增／刪除時更新「最新訊息編號」快取（含後台新增的訊息），見 chat/live.py
        from django.db.models.signals import post_delete, post_save

        from . import live
        from .models import ChatMessage

        def saved(sender, instance, created, **kwargs):
            if created:
                live.note_new_message(instance.group_id, instance.id)

        def deleted(sender, instance, **kwargs):
            live.forget(instance.group_id)

        post_save.connect(saved, sender=ChatMessage, dispatch_uid="chat_live_saved", weak=False)
        post_delete.connect(deleted, sender=ChatMessage, dispatch_uid="chat_live_deleted", weak=False)
