"""
🎬 動畫電影場次：讀秀泰影城公開的場次資料（capi.showtimes.com.tw，官網自己用的 JSON），只留動畫電影，給 🗺️ 地圖分頁的電影模式用。

- 影城：雙北＋基隆的秀泰（座標用秀泰資料裡的影廳經緯度）
- 威秀：官網（Akamai）會擋程式讀取，**不要繞過**；改讀開眼電影網（atmovies.com.tw）的戲院頁，只有今天、明天兩天，
  有語言與 4DX／IMAX 等版本（`filmVersion`）。開眼沒有影片分類，所以只收片名對得上「秀泰標成動畫的片」或活動表電影的；
  畫面上註明「威秀場次來源：開眼電影網」並連回去。某家讀不到就那家只標位置（`hasTimes` false）
- 只收動畫電影：秀泰分類有 animation 的片，或片名對得上「北部動漫活動」試算表裡類型「電影」的活動（標 `event`）
- 同一部片的特別場（例如「神隱少女 尋名之旅場」「首日首場特別場」）是另一筆節目，依英文片名合併成同一部，場次標 `tag`
- 更新頻率：場次大約在週一～週三晚上一次放出接下來幾天（新片週三、週四上映，週五換檔），開眼每天約 10:00 更新，
  所以每天 10:30、週一～週四另外 21:30 之後第一次有人看才重新讀；其他時間用 `caches["chat"]` 的共用快取（各工作程序共用，不重複抓）
- 讀取失敗時沿用舊資料，10 分鐘內不再重試
"""
import html
import json
import logging
import re
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from django.core.cache import caches

logger = logging.getLogger(__name__)

TAIPEI = ZoneInfo("Asia/Taipei")
API = "https://capi.showtimes.com.tw"
UA = "ukiyo-otaku-daily/1.0 (anime showtimes on map; once or twice a day)"
CACHE_KEY = "movies:v2"   # 資料格式改了就加 1，避免讀到舊格式的快取
LOCK_KEY = "movies:lock"
LOCK_SECONDS = 120
CACHE_SECONDS = 3 * 86400        # 快取最多留 3 天（讀不到新資料時還能顯示舊的）
RETRY_SECONDS = 600
DAYS = 7                         # 只留今天起 7 天的場次
DAILY = (10, 30)                 # 每天 10:30 後重讀（開眼約 10:00 更新）
EVENING = (21, 30)               # 週一～週四 21:30 後再讀一次（新場次通常在這幾天晚上放出）
EVENING_WEEKDAYS = (0, 1, 2, 3)

# 影城：id 用「連鎖代碼-編號」；秀泰的 sid＝秀泰 corporation id；威秀的 code＝官網場次查詢的影城代碼
THEATERS = [
    {"id": "st-91", "chain": "秀泰", "sid": 91, "name": "大巨蛋秀泰影城", "lat": 25.0432, "lng": 121.5585},
    {"id": "st-2", "chain": "秀泰", "sid": 2, "name": "台北欣欣秀泰影城", "lat": 25.0542, "lng": 121.52546},
    {"id": "st-55", "chain": "秀泰", "sid": 55, "name": "土城秀泰影城", "lat": 24.97908, "lng": 121.44494},
    {"id": "st-54", "chain": "秀泰", "sid": 54, "name": "樹林秀泰影城", "lat": 24.99545, "lng": 121.42845},
    {"id": "st-5", "chain": "秀泰", "sid": 5, "name": "基隆秀泰影城", "lat": 25.13093, "lng": 121.74498},
    {"id": "vs-TP", "chain": "威秀", "code": "TP", "at": "t02a01", "name": "台北信義威秀影城", "lat": 25.03534, "lng": 121.56665},
    {"id": "vs-MU", "chain": "威秀", "code": "MU", "at": "t02a11", "name": "MUVIE CINEMAS 台北松仁", "lat": 25.03697, "lng": 121.56791},
    {"id": "vs-NL", "chain": "威秀", "code": "NL", "at": "t02a12", "name": "台北南港 LaLaport 威秀影城", "lat": 25.05933, "lng": 121.61795},
    {"id": "vs-QS", "chain": "威秀", "code": "QS", "at": "t02b14", "name": "台北京站威秀影城", "lat": 25.04923, "lng": 121.51753},
    {"id": "vs-TX", "chain": "威秀", "code": "TX", "at": "t02b08", "name": "台北西門威秀影城", "lat": 25.04378, "lng": 121.50717},
    {"id": "vs-BQ", "chain": "威秀", "code": "BQ", "at": "t02e07", "name": "板橋大遠百威秀影城", "lat": 25.01373, "lng": 121.46687},
    {"id": "vs-GM", "chain": "威秀", "code": "GM", "at": "t02e20", "name": "中和環球威秀影城", "lat": 25.00721, "lng": 121.47482},
    {"id": "vs-HU", "chain": "威秀", "code": "HU", "at": "t02e21", "name": "新店裕隆城威秀影城", "lat": 24.97811, "lng": 121.54678},
    {"id": "vs-LK", "chain": "威秀", "code": "LK", "at": "t02e12", "name": "林口 MITSUI OUTLET PARK 威秀影城", "lat": 25.07158, "lng": 121.36629},
]
SHOWTIMES_PAGE = "https://www.showtimes.com.tw/programs/{pid}"
VIESHOW_PAGE = "https://www.vscinemas.com.tw/ShowTimes/"
ATMOVIES = "https://www.atmovies.com.tw"
AT_PAGE = ATMOVIES + "/showtime/{code}/a02/"          # 今天；明天在後面加 YYYYMMDD/
AT_BLOCK = re.compile(r'<ul id="theaterShowtimeTable">(.*?)</ul>\s*</li>\s*</ul>', re.S)
AT_TITLE = re.compile(r'class="filmTitle">.*?<a href="(/movie/[^"]+)">([^<]+)</a>', re.S)
AT_VERSION = re.compile(r'class="filmVersion">([^<]+)<')
AT_TIME = re.compile(r"<li>\s*(\d{1,2})[：:](\d{2})\s*</li>")
AT_FORMAT = re.compile(r"IMAX|4DX|3D|TITAN|GOLD|GC|MUCROWN|SCREENX|DOLBY|杜比|巨幕", re.I)

# 特別場：節目名稱後面的這些字拿掉當作場次標籤
SPECIAL = re.compile(r"\s+(\S{0,6}特別場|\S{0,6}應援場|連映場|夜貓場|跨年場|尋名之旅場)$")
_retry_at = 0.0


def _get_html(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=30) as res:
        return res.read().decode("utf-8", "replace")


def split_version(text):
    """開眼的版本字樣 →（版本, 語言, 標籤）：「日語版」＝語言、「4DX版」＝版本、「十週年重映」＝標籤"""
    v = (text or "").strip()
    if not v:
        return "一般", "", ""
    if v.endswith("語版"):
        return "一般", v[:-1], ""
    if AT_FORMAT.search(v):
        return v.removesuffix("版").strip(), "", ""
    return "一般", "", v


def parse_atmovies(page, day):
    """開眼戲院頁 → [(片名, 片頁網址, 版本字樣, "YYYY-MM-DDTHH:MM")]；凌晨 0～5 點的場次算在隔天"""
    out = []
    for block in AT_BLOCK.findall(page):
        m = AT_TITLE.search(block)
        if not m:
            continue
        name = html.unescape(m.group(2)).strip()
        ver = AT_VERSION.search(block)
        ver = html.unescape(ver.group(1)).strip() if ver else ""
        for h, mi in AT_TIME.findall(block):
            h = int(h)
            d = day + timedelta(days=1) if h < 5 else day
            out.append((name, ATMOVIES + m.group(1), ver, f"{d:%Y-%m-%d}T{h % 24:02d}:{mi}"))
    return out


def _get(path):
    req = urllib.request.Request(API + path, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as res:
        return json.loads(res.read())["payload"]


def norm_title(text):
    """比對片名用：去掉書名號、空白、標點、劇場版／電影等字樣"""
    t = (text or "").lower().replace("臺", "台").replace("祕", "秘")
    t = re.sub(r"[（(][^）)]*[)）]", "", t)
    t = re.sub(r"劇場版|電影版|電影|新劇場版|中文配音版|國語版|重映版?|\d+\s*[週周]年|重返大銀幕", "", t)
    return re.sub(r"[\s《》「」『』〈〉【】:：!！?？・·.,，、~～\-－—_'\"“”]", "", t)


def split_format(text):
    """秀泰的 format「ULTRA 4DX 3D IV 英語」→（版本「ULTRA 4DX 3D IV」, 語言「英語」）；「數位」＝一般"""
    parts = (text or "").split()
    lang = parts.pop() if parts and parts[-1].endswith("語") else ""
    fmt = " ".join(parts) or "數位"
    return ("一般" if fmt == "數位" else fmt.replace("數位", "").strip() or "一般"), lang


def last_refresh_point(now=None):
    now = now or datetime.now(TAIPEI)
    points = []
    for back in range(0, 8):
        day = now - timedelta(days=back)
        points.append(day.replace(hour=DAILY[0], minute=DAILY[1], second=0, microsecond=0))
        if day.weekday() in EVENING_WEEKDAYS:
            points.append(day.replace(hour=EVENING[0], minute=EVENING[1], second=0, microsecond=0))
    return max(p for p in points if p <= now).timestamp()


def _anime_event_titles():
    """北部動漫活動試算表裡類型「電影」的活動：{比對用片名: 活動名稱}"""
    from .events import get_events
    try:
        events, _ = get_events()
    except Exception:   # 活動表讀不到不影響電影
        return {}
    return {norm_title(e["name"]): e["name"] for e in events if "電影" in (e.get("type") or "") and e.get("name")}


def _match_event(name, alt, titles):
    keys = [k for k in (norm_title(name), norm_title(alt)) if k]
    for t, event_name in titles.items():
        if not t:
            continue
        for k in keys:
            if len(min(k, t, key=len)) >= 2 and (t in k or k in t):
                return event_name
    return ""


def build(now=None):
    """從秀泰讀取並整理：{theaters, films, fetched}；films 依活動表有列的優先、再依場次數排序"""
    now = now or datetime.now(TAIPEI)
    start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    end = start + timedelta(days=DAYS)
    titles = _anime_event_titles()
    films = {}
    st = [th for th in THEATERS if th["chain"] == "秀泰"]
    with ThreadPoolExecutor(max_workers=5) as pool:   # 5 家同時讀（每家約 2 MB）
        datas = list(pool.map(lambda th: _get(f"/1/events/listForCorporation/{th['sid']}"), st))
    for th, data in zip(st, datas):
        programs = {p["id"]: p for p in data.get("programs", [])}
        for ev in data.get("events", []):
            if ev.get("status") != "active":
                continue
            at = datetime.fromisoformat(ev["startedAt"].replace("Z", "+00:00")).astimezone(TAIPEI)
            if not (now - timedelta(minutes=10) <= at < end):
                continue
            prog = programs.get(ev.get("programId"))
            if not prog:
                continue
            name = (prog.get("name") or "").strip()
            alt = (prog.get("nameAlternative") or "").strip()
            event_name = _match_event(name, alt, titles)
            if "animation" not in (prog.get("genres") or []) and not event_name:
                continue
            tag_m = SPECIAL.search(name)
            tag = tag_m.group(1) if tag_m else ""
            base = SPECIAL.sub("", name).strip() if tag else name
            key = norm_title(alt) or norm_title(base)
            film = films.setdefault(key, {
                "key": key, "name": base, "alt": alt, "event": event_name, "rating": prog.get("rating") or "",
                "minutes": round((prog.get("duration") or 0) / 60), "url": SHOWTIMES_PAGE.format(pid=prog["id"]),
                "sessions": [],
            })
            if not tag and film["name"] != base:   # 一般場的片名比特別場的乾淨，用它
                film["name"] = base
            film["event"] = film["event"] or event_name
            fmt, lang = split_format((ev.get("meta") or {}).get("format"))
            film["sessions"].append({"th": th["id"], "at": at.strftime("%Y-%m-%dT%H:%M"), "fmt": fmt, "lang": lang, "tag": tag})
    vs_ok = _vieshow(now, films, titles)
    out = []
    for f in films.values():
        f["sessions"].sort(key=lambda s: (s["at"], s["th"]))
        out.append(f)
    out.sort(key=lambda f: (not f["event"], -len(f["sessions"]), f["name"]))
    theaters = [{k: v for k, v in th.items() if k not in ("sid", "code", "at")} | ({
        "url": VIESHOW_PAGE, "hasTimes": th["id"] in vs_ok, "src": AT_PAGE.format(code=th["at"]),
    } if th["chain"] == "威秀" else {"url": "https://www.showtimes.com.tw/", "hasTimes": True}) for th in THEATERS]
    return {"theaters": theaters, "films": out, "fetched": now.strftime("%m/%d %H:%M"), "days": DAYS}


def _vieshow(now, films, titles):
    """威秀：讀開眼的戲院頁（今天、明天），片名對得上已知動畫電影或活動表電影的才收；回傳讀成功的影城 id"""
    today = now.date()
    jobs = [(th, d) for th in THEATERS if th["chain"] == "威秀" for d in (today, today + timedelta(days=1))]

    def fetch(job):
        th, d = job
        url = AT_PAGE.format(code=th["at"]) + ("" if d == today else f"{d:%Y%m%d}/")
        try:
            return th, d, _get_html(url)
        except Exception as exc:
            logger.warning("讀取開眼 %s 失敗：%s", th["name"], exc)
            return th, d, None
    with ThreadPoolExecutor(max_workers=3) as pool:   # 18 頁，最多同時 3 個連線
        pages = list(pool.map(fetch, jobs))
    known = {norm_title(f["name"]): f for f in films.values()}
    ok = set()
    for th, d, page in pages:
        if page is None:
            continue
        ok.add(th["id"])
        for name, url, ver, at in parse_atmovies(page, d):
            if datetime.fromisoformat(at).replace(tzinfo=TAIPEI) < now - timedelta(minutes=10):
                continue
            k = norm_title(name)
            film = known.get(k) or next((f for kk, f in known.items() if len(min(k, kk, key=len)) >= 2 and (kk in k or k in kk)), None)
            if not film:
                event_name = _match_event(name, "", titles)
                if not event_name:
                    continue
                film = films.setdefault("at:" + k, {"key": "at:" + k, "name": name, "alt": "", "event": event_name, "rating": "",
                                                    "minutes": 0, "url": url, "sessions": []})
                known[k] = film
            fmt, lang, tag = split_version(ver)
            film["sessions"].append({"th": th["id"], "at": at, "fmt": fmt, "lang": lang, "tag": tag})
    return ok


def _refresh():
    """重讀一次並存進共用快取；用 caches["chat"] 的 movies:lock 讓同時間只有一個工作程序在讀"""
    global _retry_at
    cache = caches["chat"]
    if not cache.add(LOCK_KEY, 1, LOCK_SECONDS):
        return None
    try:
        data = build()
        data["_ts"] = time.time()
        cache.set(CACHE_KEY, data, CACHE_SECONDS)
        return data
    except Exception as exc:
        logger.warning("讀取電影場次失敗：%s", exc)
        _retry_at = time.time() + RETRY_SECONDS
        return None
    finally:
        cache.delete(LOCK_KEY)


def get_movies():
    """回傳 (資料, 是否最新)。到了更新時間點：有舊資料就先回舊的、在背景重讀（讀一次要十幾秒）；完全沒資料才等它讀完"""
    cache = caches["chat"]
    cached = cache.get(CACHE_KEY)
    fresh = cached is not None and cached.get("_ts", 0) >= last_refresh_point()
    if fresh or time.time() < _retry_at:
        return cached, fresh
    if cached is not None:
        threading.Thread(target=_refresh, daemon=True).start()
        return cached, False
    data = _refresh()
    if data:
        return data, True
    # 別的請求（或別的工作程序）正在讀：等它讀完，最多 30 秒
    deadline = time.time() + 30
    while cache.get(LOCK_KEY) and time.time() < deadline:
        time.sleep(0.5)
    data = cache.get(CACHE_KEY)
    return data, data is not None
