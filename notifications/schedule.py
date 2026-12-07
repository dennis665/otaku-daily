"""
使用者自訂的定時提醒（Reminder）：由 /notify/tick/ 跟行程提醒一起檢查。

外部排程（cron-job.org）只在台灣 07:00～22:59 每分鐘叫醒網站（見 reminders.py），所以：
- 可以設定的時間限制在 EARLIEST～LATEST
- 預定時間前 30 秒（檢查間隔的一半）起就可以發，誤差約 1 分鐘內
- 錯過（例如網站沒叫醒）超過 LATE_LIMIT 就不補發，避免很久以後才收到
"""
import logging
from datetime import datetime, time, timedelta

from django.db.models import Q
from django.utils import timezone

from .models import Reminder
from .push import send_to_users
from .reminders import ACTIVE_START_HOUR, INTERVAL

logger = logging.getLogger(__name__)

EARLIEST = time(ACTIVE_START_HOUR, 0)
LATEST = time(22, 59)
LATE_LIMIT = timedelta(minutes=60)
MAX_PER_USER = 20

HINT = (f"提醒時間可設定 {EARLIEST:%H:%M}～{LATEST:%H:%M}（網站在這段時間每分鐘檢查一次），"
        "誤差約 1 分鐘內；手機省電或離線時會等連上網路才收到。")


def _scheduled(reminder, day):
    return timezone.make_aware(datetime.combine(day, reminder.time), timezone.get_current_timezone())


def send_due_custom(now=None):
    """發送到期的定時提醒；回傳發了幾則"""
    now = now or timezone.now()
    today = timezone.localtime(now).date()
    candidates = (Reminder.objects
                  .filter(enabled=True)
                  .filter(Q(last_sent_for__isnull=True) | Q(last_sent_for__lt=today))
                  .select_related("user"))
    count = 0
    for r in candidates:
        if not r.runs_on(today):
            continue
        at = _scheduled(r, today)
        if not (now - LATE_LIMIT < at <= now + INTERVAL / 2):
            continue
        if at < r.updated_at:   # 設定（或修改）時這一次的時間已經過了，從下一次開始
            continue
        # 先標記再發送，避免同時兩次檢查重複發
        if not Reminder.objects.filter(pk=r.pk).filter(Q(last_sent_for__isnull=True) | Q(last_sent_for__lt=today)).update(last_sent_for=today):
            continue
        ok, failed = send_to_users([r.user], f"⏰ {r.name}", r.body(), url="/notify/reminders/", tag=f"reminder-{r.pk}")
        logger.info("定時提醒 #%s：成功 %s、失敗 %s", r.pk, ok, failed)
        count += 1
    return count
