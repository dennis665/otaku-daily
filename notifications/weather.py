"""
🌦️ 每日天氣播報：開啟的人每天 06:00 收到一則推播，說今天要不要帶傘、氣溫與降雨機率。

- 由 /notify/tick/ 跟其他提醒一起檢查（gate.py 記下一次播報時間，還沒到不查資料庫）
- 06:00～07:59 之間第一次檢查時發出（網站 05:55、06:55 由使用者的 Muse 開瀏覽器叫醒；cron-job.org 從 06:00 起每分鐘檢查）；
  過了 08:00 才叫醒就不補發，避免中午才收到「今日天氣」
- 天氣由伺服器向 Open-Meteo 查（免費、不用金鑰），同一個約略位置只查一次
- 帶傘規則和天氣分頁一樣：現在在下雨、雷雨，或今天接下來任一小時降雨機率 ≥ 40%
"""
import json
import logging
import urllib.parse
import urllib.request
from datetime import datetime, time, timedelta
from decimal import Decimal, ROUND_HALF_UP

from django.db.models import Q
from django.utils import timezone

from .models import WeatherBroadcast
from .push import send_to_users

logger = logging.getLogger(__name__)

SEND_AT = time(6, 0)
SEND_UNTIL = time(8, 0)      # 08:00 以後才叫醒就不補發
HOURS = 16                   # 06:00 起看到 21:00
RAIN_PROB = 40
API = "https://api.open-meteo.com/v1/forecast"
UA = "Ukiyo weather broadcast"
URL = "/?tab=weather"


def round_coord(value):
    """座標只留小數兩位（約 1 公里）"""
    return Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def valid_coord(lat, lng):
    try:
        lat, lng = float(lat), float(lng)
    except (TypeError, ValueError):
        return None
    if not (-90 <= lat <= 90 and -180 <= lng <= 180):
        return None
    return lat, lng


def fetch(lat, lng, hours=HOURS):
    q = urllib.parse.urlencode({
        "latitude": f"{float(lat):.2f}", "longitude": f"{float(lng):.2f}",
        "hourly": "temperature_2m,precipitation_probability,weather_code",
        "timezone": "Asia/Taipei", "forecast_hours": hours,
    })
    req = urllib.request.Request(f"{API}?{q}", headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as res:
        return json.loads(res.read().decode())


def _wmo(code):
    if code is None:
        return ""
    if code == 0:
        return "☀️ 晴"
    if code <= 2:
        return "🌤️ 晴時多雲"
    if code == 3:
        return "☁️ 陰"
    if code <= 48:
        return "🌫️ 有霧"
    if code <= 57:
        return "🌦️ 毛毛雨"
    if code <= 67:
        return "🌧️ 下雨"
    if code <= 77:
        return "🌨️ 下雪"
    if code <= 82:
        return "🌦️ 陣雨"
    if code <= 86:
        return "🌨️ 陣雪"
    return "⛈️ 雷雨"


def compose(data, label="今日天氣"):
    """Open-Meteo 的逐時資料 → (標題, 內文)"""
    h = (data or {}).get("hourly") or {}
    times = h.get("time") or []
    if not times:
        raise ValueError("沒有預報資料")
    temps = [t for t in (h.get("temperature_2m") or []) if t is not None]
    probs = [p if p is not None else 0 for p in (h.get("precipitation_probability") or [])]
    codes = h.get("weather_code") or []
    code = codes[0] if codes else None
    raining = code is not None and ((51 <= code <= 67) or (80 <= code <= 82) or code >= 95)
    first = next((i for i, p in enumerate(probs) if p >= RAIN_PROB), None)
    umbrella = raining or first is not None
    title = f"🌦️ {label}：{'要帶傘 ☂️' if umbrella else '不用帶傘'}"
    parts = []
    now_t = (h.get("temperature_2m") or [None])[0]
    if now_t is not None:
        parts.append(f"現在 {round(now_t)}°C {_wmo(code)}".strip())
    if temps:
        parts.append(f"{round(min(temps))}～{round(max(temps))}°C")
    top = max(probs) if probs else 0
    rain = f"最高降雨機率 {top}%"
    if raining:
        rain += "，現在正在下"
    elif first is not None:
        rain += f"，{int(times[first][11:13])} 點起可能下雨"
    parts.append(rain)
    return title, "・".join(parts)


def next_due(now):
    """下一次要播報的時間（沒有人開啟＝None），給 gate.py 用"""
    today = timezone.localtime(now).date()
    pending = WeatherBroadcast.objects.filter(Q(last_sent_for__isnull=True) | Q(last_sent_for__lt=today))
    tz = timezone.get_current_timezone()
    if pending.exists() and timezone.localtime(now).time() < SEND_UNTIL:
        return timezone.make_aware(datetime.combine(today, SEND_AT), tz)
    if WeatherBroadcast.objects.exists():
        return timezone.make_aware(datetime.combine(today + timedelta(days=1), SEND_AT), tz)
    return None


def send_due_weather(now=None):
    """06:00～07:59 發送今天還沒播報的天氣；回傳發了幾個人"""
    now = now or timezone.now()
    local = timezone.localtime(now)
    if not ((datetime.combine(local.date(), SEND_AT) - timedelta(seconds=30)).time() <= local.time() < SEND_UNTIL):
        return 0
    today = local.date()
    rows = list(WeatherBroadcast.objects
                .filter(Q(last_sent_for__isnull=True) | Q(last_sent_for__lt=today))
                .select_related("user"))
    cache = {}
    count = 0
    for b in rows:
        before = b.last_sent_for
        # 先標記再發送，避免同時兩次檢查重複發
        if not WeatherBroadcast.objects.filter(pk=b.pk).filter(Q(last_sent_for__isnull=True) | Q(last_sent_for__lt=today)).update(last_sent_for=today):
            continue
        key = (b.lat, b.lng)
        try:
            if key not in cache:
                cache[key] = compose(fetch(b.lat, b.lng))
            title, body = cache[key]
        except Exception:
            logger.exception("天氣播報：查詢天氣失敗 user=%s", b.user_id)
            WeatherBroadcast.objects.filter(pk=b.pk).update(last_sent_for=before)   # 下一分鐘再試
            continue
        ok, failed = send_to_users([b.user], title, body, url=URL, tag="weather-daily")
        logger.info("天氣播報 user=%s：成功 %s、失敗 %s", b.user_id, ok, failed)
        count += 1
    return count
