from django.conf import settings
from django.db import models

# 可以由使用者自己關閉的分頁（音樂是首頁，固定顯示）
HIDEABLE_TABS = ("video", "works", "events", "map", "plan", "drama", "gacha", "wheel", "weather", "chat", "calendar")


class UserPrefs(models.Model):
    """個人設定：隱藏哪些分頁、是否看過介紹片"""
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="prefs")
    hidden_tabs = models.JSONField("隱藏的分頁", default=list, blank=True)
    intro_seen = models.BooleanField("看過介紹片", default=False)   # 新帳號第一次進首頁會自動播介紹片，看完或略過就記下來

    def __str__(self):
        return f"{self.user} 的設定"

    @classmethod
    def hidden_for(cls, user):
        p = cls.objects.filter(user=user).first()
        if p is None:   # 還沒設定過：預設只顯示音樂，其他分頁用分頁列最後的「＋」打開
            return list(HIDEABLE_TABS)
        return [t for t in p.hidden_tabs if t in HIDEABLE_TABS]


class Playlist(models.Model):
    """個人歌單：songs 存歌曲編號（影音儲存庫的檔名，不含副檔名），依加入順序；kind＝音樂歌單或影片歌單（各自獨立）"""
    KINDS = ("audio", "video")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="playlists")
    kind = models.CharField("類型", max_length=5, default="audio", choices=[("audio", "音樂"), ("video", "影片")])
    name = models.CharField("名稱", max_length=40)
    songs = models.JSONField("歌曲", default=list, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["created_at", "id"]

    def __str__(self):
        return self.name


# 🙋 歌曲投稿：大家可以投稿想加進音樂清單的歌（作品＋類型＋YouTube 連結），管理者有空時批次下載匯入
SONG_KINDS = ("TV片頭曲", "完整片頭曲", "TV片尾曲", "完整ED", "劇中歌", "完整劇中歌", "其他")


class SongRequest(models.Model):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="song_requests")
    work = models.ForeignKey("dramas.Work", null=True, blank=True, on_delete=models.SET_NULL, related_name="song_requests")
    title = models.CharField("作品名稱（不在追劇清單時自己輸入）", max_length=150, blank=True)
    kind = models.CharField("類型", max_length=20)
    tags = models.CharField("自訂標籤", max_length=100, blank=True)
    url = models.URLField("YouTube 連結", max_length=300)
    audio = models.BooleanField("下載音樂", default=True)
    video = models.BooleanField("下載影片", default=True)
    note = models.CharField("備註", max_length=200, blank=True)
    sec = models.PositiveIntegerField("影片長度（秒，0＝不明）", default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at", "-id"]

    def __str__(self):
        return f"{self.work.title if self.work else self.title} {self.kind}"


class SongMissSkip(models.Model):
    """「我的追劇缺歌」按了「已看過不處理」的作品（之後不再列出，可恢復）"""
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="song_miss_skips")
    work = models.ForeignKey("dramas.Work", on_delete=models.CASCADE, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["user", "work"], name="uniq_song_miss_skip")]


class Place(models.Model):
    """📌 我的地點：在地圖記下目前位置或自己點的位置並命名，🌦️ 天氣分頁與每日天氣播報可以選（每人最多 MAX 個）。
    使用者自己存的才會在伺服器上；座標留小數四位（約 10 公尺）。"""
    MAX = 5
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="places")
    name = models.CharField("名稱", max_length=20)
    lat = models.DecimalField("緯度", max_digits=7, decimal_places=4)
    lng = models.DecimalField("經度", max_digits=8, decimal_places=4)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at", "id"]
        verbose_name = verbose_name_plural = "我的地點"

    def as_json(self):
        return {"id": self.pk, "name": self.name, "lat": float(self.lat), "lng": float(self.lng)}
