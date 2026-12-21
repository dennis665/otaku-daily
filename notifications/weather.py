"""
🌦️ 每日天氣播報：開啟的人每天 06:00 收到一則推播，說今天要不要帶傘、氣溫與降雨機率。

- 由 /notify/tick/ 跟其他提醒一起檢查（gate.py 記下一次播報時間，還沒到不查資料庫）
- 06:00～07:59 之間第一次檢查時發出（網站 05:55、06:55 由使用者的 Muse 開瀏覽器叫醒；cron-job.org 從 06:00 起每分鐘檢查）；
  過了 08:00 才叫醒就不補發，避免中午才收到「今日天氣」
- 天氣由伺服器向 Open-Meteo 查（免費、不用金鑰），同一個約略位置只查一次。
  Open-Meteo 依來源 IP 限制次數，Render 免費主機的對外 IP 跟很多網站共用，常常被擋（429）：
  失敗時改查挪威氣象局 MET Norway（api.met.no，也免費），它在台灣沒有降雨機率，改用預估雨量判斷
- 每人最多 2 個地點（WeatherBroadcast.MAX），每個地點各發一則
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
MET_API = "https://api.met.no/weatherapi/locationforecast/2.0/complete"
UA = "Ukiyo weather broadcast https://otaku-daily.onrender.com"   # MET Norway 規定要能辨識、聯絡得到
RAIN_MM = 0.1                # 沒有降雨機率時：預估雨量達這個值的小時算「可能下雨」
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


def _get(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as res:
        return json.loads(res.read().decode())


# MET Norway 的天氣圖示代碼 → WMO 代碼（跟 Open-Meteo 一樣，給 compose 與 _wmo 用）
MET_CODES = [
    ("thunder", 95), ("heavysnowshowers", 86), ("snowshowers", 85), ("sleetshowers", 85), ("heavysnow", 75),
    ("snow", 73), ("lightsnow", 71), ("lightsleet", 66), ("lightssleet", 66), ("sleet", 67), ("heavyrainshowers", 82), ("lightrainshowers", 80), ("rainshowers", 81),
    ("heavyrain", 65), ("lightrain", 61), ("rain", 63), ("fog", 45), ("cloudy", 3), ("partlycloudy", 2),
    ("fair", 1), ("clearsky", 0),
]


def _met_code(symbol):
    s = (symbol or "").split("_")[0]
    for key, code in MET_CODES:
        if s.startswith(key) or s == key or (key == "thunder" and "thunder" in s):
            return code
    return None


def fetch_met(lat, lng, hours=HOURS, now=None):
    """MET Norway → 跟 Open-Meteo 一樣的 hourly 格式（台灣時間、從這個小時起），precipitation_probability 是 None"""
    q = urllib.parse.urlencode({"lat": f"{float(lat):.2f}", "lon": f"{float(lng):.2f}"})
    data = _get(f"{MET_API}?{q}")
    start = timezone.localtime(now or timezone.now()).replace(minute=0, second=0, microsecond=0)
    out = {"time": [], "temperature_2m": [], "precipitation_probability": [], "precipitation": [], "weather_code": []}
    for row in data["properties"]["timeseries"]:
        at = timezone.localtime(datetime.fromisoformat(row["time"].replace("Z", "+00:00")))
        nxt = row["data"].get("next_1_hours")
        if at < start or not nxt:
            continue
        out["time"].append(at.strftime("%Y-%m-%dT%H:00"))
        out["temperature_2m"].append(row["data"]["instant"]["details"].get("air_temperature"))
        out["precipitation_probability"].append(nxt.get("details", {}).get("probability_of_precipitation"))
        out["precipitation"].append(nxt.get("details", {}).get("precipitation_amount"))
        out["weather_code"].append(_met_code(nxt.get("summary", {}).get("symbol_code")))
        if len(out["time"]) >= hours:
            break
    return {"hourly": out, "source": "met"}


def fetch(lat, lng, hours=HOURS):
    """先查 Open-Meteo，失敗（多半是共用 IP 被限制次數）就改查 MET Norway"""
    try:
        return fetch_open_meteo(lat, lng, hours)
    except Exception as exc:
        logger.warning("Open-Meteo 查詢失敗，改用 MET Norway：%s", exc)
        return fetch_met(lat, lng, hours)


def fetch_open_meteo(lat, lng, hours=HOURS):
    q = urllib.parse.urlencode({
        "latitude": f"{float(lat):.2f}", "longitude": f"{float(lng):.2f}",
        "hourly": "temperature_2m,precipitation_probability,precipitation,weather_code",
        "timezone": "Asia/Taipei", "forecast_hours": hours,
    })
    return _get(f"{API}?{q}")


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


def clean_hourly(value, limit=48):
    """檢查手機送來的 Open-Meteo 逐時資料，只留需要的欄位；不合格回傳 None"""
    if not isinstance(value, dict) or not isinstance(value.get("time"), list):
        return None
    times = [t for t in value["time"][:limit] if isinstance(t, str) and len(t) >= 13]
    if not times or len(times) != len(value["time"][:limit]):
        return None
    n = len(times)

    def nums(key, cast):
        arr = value.get(key)
        if not isinstance(arr, list):
            return [None] * n
        out = []
        for v in arr[:n]:
            out.append(cast(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None)
        return out + [None] * (n - len(out))

    return {
        "time": [t[:16] for t in times],
        "temperature_2m": nums("temperature_2m", float),
        "precipitation_probability": nums("precipitation_probability", int),
        "precipitation": nums("precipitation", float),
        "weather_code": nums("weather_code", int),
    }


def compose(data, label="今日天氣"):
    """Open-Meteo 的逐時資料 → (標題, 內文)"""
    h = (data or {}).get("hourly") or {}
    times = h.get("time") or []
    if not times:
        raise ValueError("沒有預報資料")
    temps = [t for t in (h.get("temperature_2m") or []) if t is not None]
    raw = h.get("precipitation_probability") or []
    has_prob = any(p is not None for p in raw)
    probs = [p if p is not None else 0 for p in raw]
    amounts = [a if a is not None else 0 for a in (h.get("precipitation") or [])]
    codes = h.get("weather_code") or []
    code = codes[0] if codes else None
    raining = code is not None and ((51 <= code <= 67) or (80 <= code <= 82) or code >= 95)
    if has_prob:
        first = next((i for i, p in enumerate(probs) if p >= RAIN_PROB), None)
    else:
        first = next((i for i, a in enumerate(amounts) if a >= RAIN_MM), None)
    umbrella = raining or first is not None
    title = f"🌦️ {label}：{'要帶傘 ☂️' if umbrella else '不用帶傘'}"
    parts = []
    now_t = (h.get("temperature_2m") or [None])[0]
    if now_t is not None:
        parts.append(f"現在 {round(now_t)}°C {_wmo(code)}".strip())
    if temps:
        parts.append(f"{round(min(temps))}～{round(max(temps))}°C")
    if has_prob:
        rain = f"最高降雨機率 {max(probs)}%"
    else:
        rain = f"預估雨量共 {round(sum(amounts), 1)} 毫米"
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
                cache[key] = fetch(b.lat, b.lng)
            title, body = compose(cache[key], label=f"今日天氣・{b.name}")
        except Exception:
            logger.exception("天氣播報：查詢天氣失敗 user=%s", b.user_id)
            WeatherBroadcast.objects.filter(pk=b.pk).update(last_sent_for=before)   # 下一分鐘再試
            continue
        ok, failed = send_to_users([b.user], title, body, url=URL, tag=f"weather-daily-{b.pk}")
        logger.info("天氣播報 user=%s：成功 %s、失敗 %s", b.user_id, ok, failed)
        count += 1
    return count
