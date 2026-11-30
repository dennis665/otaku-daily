from django.contrib import admin

from .models import ChatGroup, ChatMember, ChatMessage, ChatUserSettings


@admin.register(ChatGroup)
class ChatGroupAdmin(admin.ModelAdmin):
    list_display = ("id", "name", "created_by", "is_lobby", "invite_code", "created_at")
    search_fields = ("name", "invite_code")


@admin.register(ChatMember)
class ChatMemberAdmin(admin.ModelAdmin):
    list_display = ("group", "user", "is_owner", "joined_at")
    list_filter = ("is_owner",)


@admin.register(ChatMessage)
class ChatMessageAdmin(admin.ModelAdmin):
    list_display = ("id", "group", "sender", "kind", "card_type", "created_at")
    list_filter = ("kind", "card_type")


@admin.register(ChatUserSettings)
class ChatUserSettingsAdmin(admin.ModelAdmin):
    list_display = ("user", "font_size", "bg_mode", "bg_id", "bg_opacity", "updated_at")
