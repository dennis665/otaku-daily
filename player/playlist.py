"""
從 GitHub 公開儲存庫 (dennis665/fenglan-media-assets) 的 video 資料夾讀取影音清單。
同名的音樂檔（.m4a，舊的 .mp3）與 .mp4 視為同一首歌；同時有 .m4a 與 .mp3 時用 .m4a；結果快取 10 分鐘。

GitHub API 未登入時每個 IP 每小時只能呼叫 60 次，雲端免費主機的對外 IP 由多人共用，
額度常被別人用完，因此：
- 有設定環境變數 GITHUB_TOKEN 時帶上金鑰，額度提高到每小時 5000 次
- 讀取失敗時改用專案內的檔名快照 (player/data/media_files.json)，清單不會變空白
  影音儲存庫新增檔案後，執行 `python manage.py update_media_snapshot` 更新快照
"""
import json
import logging
import os
import time
import urllib.parse
import urllib.request
from pathlib import Path

logger = logging.getLogger(__name__)

REPO = "dennis665/fenglan-media-assets"
FOLDER = "video"
API_URL = f"https://api.github.com/repos/{REPO}/contents/{FOLDER}"
RAW_BASE = f"https://raw.githubusercontent.com/{REPO}/main/{FOLDER}/"
SNAPSHOT_PATH = Path(__file__).resolve().parent / "data" / "media_files.json"
CACHE_SECONDS = 600

_cache = {"data": None, "timestamp": 0.0}

# 🎶 全站背景音樂：影音庫裡的一首歌（也會出現在音樂清單），進入 App 就循環播放（static/js/bgm.js）
BGM_SONG = "Ukiyo - 窗邊的早晨"


def _raw_url(filename):
    return RAW_BASE + urllib.parse.quote(filename)


def bgm_url():
    return _raw_url(BGM_SONG + ".m4a")


def fetch_file_names():
    """向 GitHub API 取得 video 資料夾的檔名清單，失敗時丟出例外"""
    headers = {"User-Agent": "otaku-daily", "Accept": "application/vnd.github+json"}
    token = os.environ.get("GITHUB_TOKEN")
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(API_URL, headers=headers)
    with urllib.request.urlopen(req, timeout=8) as resp:
        files = json.loads(resp.read().decode("utf-8"))
    return [f["name"] for f in files if f.get("type") == "file"]


def load_snapshot():
    try:
        return json.loads(SNAPSHOT_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        logger.exception("讀取影音檔名快照失敗")
        return []


def build_playlist(names):
    """把檔名清單整理成 [{id, title, audio, video}]；audio / video 沒有對應檔案時為 None"""
    songs = {}
    for name in names:
        base, dot, ext = name.rpartition(".")
        ext = ext.lower() if dot else ""
        if ext not in ("m4a", "mp3", "mp4"):
            continue
        song = songs.setdefault(base, {"id": base, "title": base, "audio": None, "video": None})
        if ext == "mp4":
            song["video"] = _raw_url(name)
        elif ext == "m4a" or not (song["audio"] or "").endswith(".m4a"):   # 同時有 .m4a 與 .mp3 時用 .m4a
            song["audio"] = _raw_url(name)
    return sorted(songs.values(), key=lambda s: s["title"])


def get_playlist():
    now = time.time()
    if _cache["data"] is not None and now - _cache["timestamp"] < CACHE_SECONDS:
        return _cache["data"]

    try:
        playlist = build_playlist(fetch_file_names())
    except Exception as exc:
        # 有舊快取就沿用，否則改用專案內的快照；同樣快取 10 分鐘後再重試 GitHub
        logger.warning("讀取 GitHub 影音清單失敗，改用備援清單：%s", exc)
        playlist = _cache["data"] or build_playlist(load_snapshot())

    _cache["data"] = playlist
    _cache["timestamp"] = now
    return playlist


# 已刪掉的重複歌曲或改過名的歌：舊名稱 → 目前的名稱（追劇連結、個人歌單、存到手機的歌會自動換成目前那首）
SONG_ALIASES = {
    # 2026-11-10 依命名規則改名（動畫作品中文名＋OP／ED／主題曲）
    "催眠麥克風 Division Battle Anthem+": "催眠麥克風 Rhyme Anima + OP",
    "とた - オリーブ": "致遙不可及彼方的你 主題曲",
    "幻想魔傳 最遊記": "幻想魔傳 最遊記 OP",
    "幸運星": "幸運☆星 OP",
    "Dr.STONE 新石紀 SCIENCE FUTURE2": "Dr.STONE 新石紀 SCIENCE FUTURE 第二季",
    "新石紀 第三季": "Dr.STONE 新石紀 SCIENCE FUTURE3",
    "SAKAMOTO DAYS 坂本日常2": "SAKAMOTO DAYS 坂本日常 第二季",
    "膽大黨2": "膽大黨 第二季",
}


def resolve_song(name):
    return SONG_ALIASES.get(name, name)


def alias_map():
    """給頁面用：舊歌名 → 目前歌名、舊音樂網址 → 目前網址（手機裡用舊網址存的歌改用新網址，不用重新下載）"""
    current = {s["id"]: s["audio"] for s in get_playlist() if s["audio"]}
    ids, urls = {}, {}
    for old, new in SONG_ALIASES.items():
        if new in current:
            ids[old] = new
            urls[_raw_url(f"{old}.m4a")] = current[new]
    return {"ids": ids, "urls": urls}


def song_urls():
    """歌名（檔名，不含副檔名）→ (音樂網址, 影片網址)；沒有的是空字串"""
    return {s["id"]: (s["audio"] or "", s["video"] or "") for s in get_playlist()}


def audio_urls():
    """歌名（檔名，不含副檔名）→ 目前的音樂網址；追劇卡片的「主題曲」連結用它換成最新檔案"""
    urls = {s["id"]: s["audio"] for s in get_playlist() if s["audio"]}
    for old, new in SONG_ALIASES.items():
        if old not in urls and new in urls:
            urls[old] = urls[new]
    return urls
