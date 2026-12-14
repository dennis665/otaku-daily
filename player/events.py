"""
北部動漫活動：讀取 Google 試算表「每日資訊追蹤：AI 與北部動漫活動」的「北部動漫活動」工作表。
試算表由雲端排程每天更新，這裡只負責讀取與整理。

- 試算表設為「知道連結的人可檢視」，用 CSV 匯出網址讀取，不需要 Google 金鑰
- 試算表的雲端排程在台灣時間每天 08:00（完整更新）、12:30、19:30（動漫快訊）執行，
  網站在 08:30、13:00、20:00 之後第一次有人看活動時重新讀取，其他時間都用快取
- 讀取失敗時沿用舊快取（5 分鐘後再重試），再不行就用專案內的備份
  (player/data/events_snapshot.json，執行 `python manage.py update_events_snapshot` 更新)
"""
import csv
import io
import json
import logging
import re
import time
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

logger = logging.getLogger(__name__)

SHEET_ID = "1kaToO3iPO3tsZF2blWupU98TUtPNBXzwZdRH0PrxH7A"
SHEET_GID = "1"
CSV_URL = f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/export?format=csv&gid={SHEET_GID}"
SNAPSHOT_PATH = Path(__file__).resolve().parent / "data" / "events_snapshot.json"
TAIPEI = ZoneInfo("Asia/Taipei")
REFRESH_POINTS = ((8, 30), (13, 0), (20, 0))   # 台灣時間：排程 08:00／12:30／19:30 執行完後再讀
RETRY_SECONDS = 300
FORCE_MIN_SECONDS = 60   # 手動「重新整理」：距離上次讀取至少 60 秒才真的再讀一次試算表（避免連按）

# 試算表欄位名稱 → 程式用的欄位
COLUMNS = {
    "類型": "type",
    "活動名稱": "name",
    "作品/IP": "ip",
    "地點": "place",
    "開始日": "start",
    "結束日": "end",
    "摘要": "summary",
    "來源連結": "url",
    "首次收錄": "added",
    "最後確認": "checked",
    "座標": "coord",   # 「緯度, 經度」，給 🗺️ 地圖分頁標記用；空白＝不標（全台戲院、地點未定）
}
UNVERIFIED = re.compile(r"[（(]\s*未開頁核實\s*[)）]")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
COORD = re.compile(r"^\s*(-?\d+(?:\.\d+)?)\s*[,，、\s]\s*(-?\d+(?:\.\d+)?)\s*$")
# 座標合理範圍（台灣本島與周邊），超出就當作填錯、不標在地圖上
LAT_RANGE = (21.8, 25.4)
LNG_RANGE = (119.3, 122.1)

_cache = {"data": None, "timestamp": 0.0, "retry_at": 0.0}


def fetch_csv():
    req = urllib.request.Request(CSV_URL, headers={"User-Agent": "ukiyo-app"})
    with urllib.request.urlopen(req, timeout=10) as resp:
        return resp.read().decode("utf-8-sig")


def parse_events(text):
    """把 CSV 整理成活動清單；日期格式不對的欄位當作「未提供」"""
    rows = csv.DictReader(io.StringIO(text))
    events = []
    for row in rows:
        item = {key: (row.get(col) or "").strip() for col, key in COLUMNS.items()}
        if not item["name"]:
            continue
        for key in ("start", "end", "added", "checked"):
            if not DATE.match(item[key]):
                item[key] = ""
        # 摘要裡的「（未開頁核實）」改成獨立標記，畫面上顯示成小標籤
        item["unverified"] = bool(UNVERIFIED.search(item["summary"]))
        item["summary"] = UNVERIFIED.sub("", item["summary"]).strip()
        if not item["url"].startswith(("http://", "https://")):
            item["url"] = ""
        item["lat"], item["lng"] = parse_coord(item.pop("coord"))
        events.append(item)
    return events


def parse_coord(text):
    """「25.0446, 121.5292」→ (25.0446, 121.5292)；空白、格式不對或超出台灣範圍回傳 (None, None)"""
    m = COORD.match(text or "")
    if not m:
        return None, None
    lat, lng = float(m.group(1)), float(m.group(2))
    if not (LAT_RANGE[0] <= lat <= LAT_RANGE[1] and LNG_RANGE[0] <= lng <= LNG_RANGE[1]):
        return None, None
    return round(lat, 5), round(lng, 5)


def load_snapshot():
    try:
        return json.loads(SNAPSHOT_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        logger.exception("讀取活動備份失敗")
        return []


def last_refresh_point(now=None):
    """最近一次的更新時間點（台灣時間 08:30／13:00／20:00），回傳 Unix 時間"""
    now = now or datetime.now(TAIPEI)
    points = [now.replace(hour=h, minute=m, second=0, microsecond=0) for h, m in REFRESH_POINTS]
    past = [p for p in points if p <= now]
    return (max(past) if past else max(points) - timedelta(days=1)).timestamp()


def fetched_at():
    """上次成功讀取試算表的時間（台灣時間 HH:MM），沒讀過回傳空字串"""
    ts = _cache["timestamp"]
    return datetime.fromtimestamp(ts, TAIPEI).strftime("%H:%M") if ts else ""


def get_events(force=False):
    """回傳 (活動清單, 是否為最新資料)；force＝使用者按「重新整理」，略過快取直接讀試算表"""
    now = time.time()
    fresh_cache = _cache["data"] is not None and _cache["timestamp"] >= last_refresh_point()
    if force and now - _cache["timestamp"] >= FORCE_MIN_SECONDS:
        fresh_cache = False
        _cache["retry_at"] = 0.0
    if fresh_cache or now < _cache["retry_at"]:
        return _cache["data"] or load_snapshot(), fresh_cache

    try:
        events = parse_events(fetch_csv())
    except Exception as exc:
        logger.warning("讀取試算表活動失敗，改用備援資料：%s", exc)
        _cache["retry_at"] = now + RETRY_SECONDS
        return _cache["data"] or load_snapshot(), False

    _cache.update(data=events, timestamp=now, retry_at=0.0)
    return events, True
