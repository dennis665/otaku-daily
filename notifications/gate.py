"""
/notify/tick/ 每分鐘被呼叫一次，但大部分時候沒有提醒要發。為了不要每分鐘都叫醒資料庫（Neon 免費方案
依運算時間計費，閒置約 5 分鐘才會休眠），把「下一個要發的行程提醒／定時提醒／天氣播報是什麼時候」記在
檔案快取（gunicorn 多個工作程序共用，見 settings 的 caches["chat"]）：

- 快取裡的時間還沒到 → 直接回應，不查資料庫
- 快到了（或快取不見、過期）→ 照常檢查發送，再重新算下一個時間
- 行程、定時提醒或天氣播報新增／修改／刪除時（post_save／post_delete）清掉快取，下次檢查重新算

快取最多保留 CACHE_SECONDS，就算漏掉清快取，最晚也會在這段時間後重新查一次資料庫。
"""
from datetime import datetime, timedelta

from django.core.cache import caches
from django.utils import timezone

KEY = "notify:next-due"
CACHE_SECONDS = 3 * 60 * 60
LOOKAHEAD_DAYS = 8   # 每週提醒最多 7 天後才輪到


def _cache():
    return caches["chat"]


def invalidate(*args, **kwargs):
    _cache().delete(KEY)


def _next_itinerary(now):
    from planner.models import Itinerary

    from .reminders import GRACE

    rows = (Itinerary.objects
            .filter(is_notified=False, date_time__isnull=False, date_time__gt=now - GRACE)
            .values_list("date_time", "notify_minutes_before"))
    return min((dt - timedelta(minutes=m) for dt, m in rows), default=None)


def _next_custom(now):
    from .models import Reminder
    from .schedule import LATE_LIMIT

    tz = timezone.get_current_timezone()
    today = timezone.localtime(now).date()
    best = None
    for r in Reminder.objects.filter(enabled=True).only("repeat", "weekdays", "date", "time", "last_sent_for", "updated_at"):
        for i in range(LOOKAHEAD_DAYS):
            day = today + timedelta(days=i)
            if r.last_sent_for and day <= r.last_sent_for:
                continue
            if not r.runs_on(day):
                continue
            at = timezone.make_aware(datetime.combine(day, r.time), tz)
            if at <= now - LATE_LIMIT or at < r.updated_at:
                continue
            if best is None or at < best:
                best = at
            break
    return best


def _next_weather(now):
    from .weather import next_due

    return next_due(now)


def refresh(now=None):
    """重新從資料庫算出下一個提醒時間並存進快取"""
    now = now or timezone.now()
    data = {"it": _next_itinerary(now), "rm": _next_custom(now), "wx": _next_weather(now)}
    _cache().set(KEY, data, CACHE_SECONDS)
    return data


def should_check(now=None):
    """這次檢查需不需要查資料庫（快取不在就先算一次）"""
    from .reminders import INTERVAL, send_until

    now = now or timezone.now()
    data = _cache().get(KEY)
    if data is None:
        data = refresh(now)
    it, rm, wx = data.get("it"), data.get("rm"), data.get("wx")
    return bool((it and it <= send_until(now)) or (rm and rm <= now + INTERVAL / 2) or (wx and wx <= now + INTERVAL / 2))
