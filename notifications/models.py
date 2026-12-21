from django.conf import settings
from django.db import models


class VapidKey(models.Model):
    """推播用的 VAPID 金鑰（整站一組）。第一次使用時自動產生，不用到主機後台手動設定。"""
    public_key = models.CharField(max_length=200)     # base64url，給瀏覽器訂閱用
    private_pem = models.TextField()                  # 私鑰，只在伺服器上用來簽章
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name = verbose_name_plural = "推播金鑰"


class PushSubscription(models.Model):
    """一個使用者的一台裝置（瀏覽器 / 主畫面 App）的推播訂閱"""
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="push_subscriptions")
    endpoint = models.URLField(max_length=1000, unique=True)
    p256dh = models.CharField(max_length=200)
    auth = models.CharField(max_length=100)
    user_agent = models.CharField(max_length=300, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    last_success_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        verbose_name = verbose_name_plural = "推播訂閱"

    def device_label(self):
        ua = self.user_agent
        for key, label in (("iPhone", "iPhone"), ("iPad", "iPad"), ("Android", "Android"), ("Windows", "Windows"), ("Mac", "Mac")):
            if key in ua:
                return label
        return "裝置"


class Reminder(models.Model):
    """使用者自訂的定時提醒：每天、每週幾或指定某一天（一次性）的固定時間推播（發送見 notifications/schedule.py）"""
    DAILY, WEEKLY, ONCE = "daily", "weekly", "once"
    REPEAT_CHOICES = [(DAILY, "每天"), (WEEKLY, "每週"), (ONCE, "一次")]
    WEEKDAY_NAMES = "一二三四五六日"   # 第 0 位＝星期一，跟 date.weekday() 一致

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="reminders")
    name = models.CharField("項目名稱", max_length=30)
    message = models.CharField("通知訊息", max_length=200, blank=True)   # 沒填就用項目名稱
    repeat = models.CharField("重複", max_length=10, choices=REPEAT_CHOICES, default=DAILY)
    weekdays = models.PositiveSmallIntegerField("星期", default=0)      # 每週：位元 0＝星期一 … 位元 6＝星期日
    date = models.DateField("日期", null=True, blank=True)               # 一次性提醒的日期
    time = models.TimeField("時間")                                      # 台灣時間
    enabled = models.BooleanField("啟用", default=True)
    last_sent_for = models.DateField(null=True, blank=True)             # 已經發過哪一天的提醒（避免重複發）
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)                    # 設定之前的時間不補發

    class Meta:
        ordering = ["time", "id"]
        verbose_name = verbose_name_plural = "定時提醒"

    def __str__(self):
        return f"{self.name}（{self.schedule_text()}）"

    def weekday_list(self):
        return [i for i in range(7) if self.weekdays & (1 << i)]

    def runs_on(self, day):
        if self.repeat == self.ONCE:
            return day == self.date
        return self.repeat == self.DAILY or bool(self.weekdays & (1 << day.weekday()))

    @property
    def is_done(self):
        """一次性提醒已經發過了"""
        return self.repeat == self.ONCE and self.last_sent_for is not None and self.date is not None and self.last_sent_for >= self.date

    def schedule_text(self):
        when = f"{self.time:%H:%M}"
        if self.repeat == self.DAILY:
            return f"每天 {when}"
        if self.repeat == self.ONCE:
            d = self.date
            return f"{d.year}/{d.month}/{d.day}（{self.WEEKDAY_NAMES[d.weekday()]}）{when}・一次" if d else f"一次 {when}"
        days = self.weekday_list()
        if days == [0, 1, 2, 3, 4]:
            label = "個平日"
        elif days == [5, 6]:
            label = "個週末"
        else:
            label = "週" + "、".join(self.WEEKDAY_NAMES[i] for i in days)
        return f"每{label} {when}"

    def body(self):
        return self.message.strip() or self.name


class WeatherBroadcast(models.Model):
    """🌦️ 每日天氣播報：每天 06:00 推播今天的天氣（發送見 notifications/weather.py）。每人最多 MAX 個地點。
    位置只存約略座標（小數兩位，約 1 公里），可以是開啟時的目前位置或「📌 我的地點」；刪除播報時整筆刪除，不留位置。"""
    MAX = 2
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="weather_broadcasts")
    name = models.CharField("地點名稱", max_length=20, default="目前位置")
    lat = models.DecimalField("緯度", max_digits=5, decimal_places=2)
    lng = models.DecimalField("經度", max_digits=6, decimal_places=2)
    last_sent_for = models.DateField(null=True, blank=True)   # 已經播報過哪一天（避免重複發）
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = verbose_name_plural = "每日天氣播報"
