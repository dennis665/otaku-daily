"""
群組聊天室（類 LINE 對話介面）
- 每位使用者（含管理者）最多建立 MAX_GROUPS_PER_USER (5) 個群組，刪除後可釋出名額
- 支援文字、自製動態貼圖（Animated WebP）、分享卡片（追劇／音樂／影片／活動）
- 支援每人各自設定：字體大小、背景模式（關閉／靜態／動態）、背景素材與透明度
"""
import secrets

from django.conf import settings
from django.db import models

MAX_GROUPS_PER_USER = 5
INITIAL_PAGE_SIZE = 30
HISTORY_PAGE_SIZE = 20


def new_invite_code():
    return secrets.token_urlsafe(9)


class ChatGroup(models.Model):
    name = models.CharField("群組名稱", max_length=40)
    description = models.CharField("群組簡介", max_length=120, blank=True)
    invite_code = models.CharField("邀請碼", max_length=24, unique=True, default=new_invite_code)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_chat_groups",
    )
    is_lobby = models.BooleanField("預設公開大廳", default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name = verbose_name_plural = "聊天群組"
        ordering = ["-is_lobby", "-created_at"]

    def __str__(self):
        return self.name


class ChatMember(models.Model):
    group = models.ForeignKey(ChatGroup, on_delete=models.CASCADE, related_name="members")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="chat_memberships")
    is_owner = models.BooleanField("群組建立者", default=False)
    joined_at = models.DateTimeField(auto_now_add=True)
    # 已讀到哪一則（未讀數＝之後別人傳的訊息數）；打開群組看到最新訊息時更新
    last_read_id = models.BigIntegerField("已讀到的訊息編號", default=0)

    class Meta:
        verbose_name = verbose_name_plural = "聊天群組成員"
        constraints = [
            models.UniqueConstraint(fields=["group", "user"], name="unique_chat_member"),
        ]

    def __str__(self):
        return f"{self.group.name} - {self.user}"


class ChatInvitation(models.Model):
    """邀請會員加入群組：對方在聊天室按「加入」才會成為成員（不能直接把人拉進群組）"""
    group = models.ForeignKey(ChatGroup, on_delete=models.CASCADE, related_name="invitations")
    invitee = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="chat_invitations")
    inviter = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name = verbose_name_plural = "聊天群組邀請"
        constraints = [models.UniqueConstraint(fields=["group", "invitee"], name="unique_chat_invitation")]


class ChatMessage(models.Model):
    class Kind(models.TextChoices):
        TEXT = "text", "文字"
        STICKER = "sticker", "貼圖"
        CARD = "card", "分享卡片"

    class CardType(models.TextChoices):
        NONE = "", "無"
        DRAMA = "drama", "追劇"
        MUSIC = "music", "音樂"
        VIDEO = "video", "影片"
        EVENT = "event", "活動"

    group = models.ForeignKey(ChatGroup, on_delete=models.CASCADE, related_name="messages")
    sender = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        related_name="chat_messages",
    )
    kind = models.CharField("訊息類型", max_length=12, choices=Kind.choices, default=Kind.TEXT)
    body = models.TextField("訊息文字", max_length=1000, blank=True)
    sticker_id = models.CharField("貼圖編號", max_length=80, blank=True)
    card_type = models.CharField("卡片類型", max_length=12, choices=CardType.choices, blank=True, default="")
    card_data = models.JSONField("卡片內容", default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    # 收回：內容清空，只留「訊息已收回」（每人可在外觀設定選擇不顯示）
    recalled_at = models.DateTimeField("收回時間", null=True, blank=True)

    class Meta:
        verbose_name = verbose_name_plural = "聊天訊息"
        indexes = [
            models.Index(fields=["group", "-id"], name="chat_msg_group_id_idx"),
        ]
        ordering = ["id"]

    def __str__(self):
        return f"[{self.group_id}] {self.kind}: {self.body[:20]}"


class ChatUserSettings(models.Model):
    class BgMode(models.TextChoices):
        NONE = "none", "關閉背景"
        STATIC = "static", "靜態背景"
        DYNAMIC = "dynamic", "動態背景"

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="chat_settings",
    )
    font_size = models.PositiveSmallIntegerField("字體大小(px)", default=15)
    bg_mode = models.CharField("背景模式", max_length=10, choices=BgMode.choices, default=BgMode.DYNAMIC)
    bg_id = models.CharField("背景素材編號", max_length=60, default="sakura_particles")
    bg_opacity = models.PositiveSmallIntegerField("背景不透明度(%)", default=40)
    hide_recalled = models.BooleanField("不顯示「訊息已收回」", default=False)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = verbose_name_plural = "聊天個人設定"

    def to_dict(self):
        return {
            "font_size": max(12, min(22, int(self.font_size or 15))),
            "bg_mode": self.bg_mode if self.bg_mode in ("none", "static", "dynamic") else "dynamic",
            "bg_id": self.bg_id or "sakura_particles",
            "bg_opacity": max(10, min(80, int(self.bg_opacity or 40))),
            "hide_recalled": bool(self.hide_recalled),
        }
