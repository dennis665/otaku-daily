import hashlib
import json
import re
import threading
from collections import OrderedDict
from datetime import datetime, timezone as dt_timezone
from pathlib import Path

from django.conf import settings
from django.contrib.auth.decorators import login_required
from django.http import Http404, HttpResponse, JsonResponse
from django.shortcuts import get_object_or_404, render
from django.template.loader import render_to_string
from django.templatetags.static import static
from django.utils import timezone
from django.views.decorators.cache import cache_control, never_cache
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from accounts.names import display_name
from gacha.avatar import avatar_url
from notifications.reminders import SCHEDULE_HINT

from .events import fetched_at, get_events
from .models import HIDEABLE_TABS, SONG_KINDS, Place, Playlist, SongMissSkip, SongRequest, UserPrefs
from .playlist import alias_map, get_playlist, resolve_song
from .songmeta import annotate
from .works import WORKS


@login_required
def home(request):
    playlist = annotate(get_playlist())   # 補上作品、季度、類別（顯示名稱）與搜尋標籤
    return render(request, "player/home.html", {
        "playlist": playlist,
        "audio_count": sum(1 for s in playlist if s["audio"]),
        "video_count": sum(1 for s in playlist if s["video"]),
        "reminder_hint": SCHEDULE_HINT,
        "hidden_tabs": UserPrefs.hidden_for(request.user),
        "song_aliases": alias_map(),
        "song_owner": is_song_owner(request.user),
        "works": WORKS,
        "avatar": avatar_url(request.user),   # 帳號按鈕旁的大頭貼（gacha/avatar.py）
        "show_intro": _needs_intro(request.user),
        "guide_v": GUIDE_VERSION,
    })


# ---------- 🎬 介紹片：新帳號第一次進首頁自動播（卡面庫 guide/v-intro.mp4，功能介紹頁也能重看） ----------
INTRO_SINCE = datetime(2026, 12, 11, tzinfo=dt_timezone.utc)   # 這天以後註冊的帳號才自動播（舊帳號不打擾）


def _needs_intro(user):
    if not user.date_joined or user.date_joined < INTRO_SINCE:
        return False
    return not UserPrefs.objects.filter(user=user, intro_seen=True).exists()


@login_required
@require_POST
def intro_seen(request):
    """介紹片看完或按略過：記下來，之後不再自動播"""
    p, _ = UserPrefs.objects.get_or_create(user=request.user, defaults={"hidden_tabs": list(HIDEABLE_TABS)})
    if not p.intro_seen:
        p.intro_seen = True
        p.save(update_fields=["intro_seen"])
    return _ok()


class _MediaCache:
    """從卡面庫讀來的圖片影片放在記憶體，總大小有上限（最久沒用的先丟）：
    年曆 12 支影片＋介紹頁影片全部留著會吃掉幾十 MB，Render 免費方案只有 512 MB 給兩個工作程序。
    手機的 service worker 會把這些檔案存起來（ukiyo-media），同一支手機不會一直回來要"""
    LIMIT = 24 * 1024 * 1024

    def __init__(self):
        self._d = OrderedDict()
        self._size = 0
        self._lock = threading.Lock()

    def get(self, key, load):
        with self._lock:
            if key in self._d:
                self._d.move_to_end(key)
                return self._d[key]
        data = load()
        with self._lock:
            if key not in self._d and len(data) <= self.LIMIT // 2:
                self._d[key] = data
                self._size += len(data)
                while self._size > self.LIMIT:
                    _, old = self._d.popitem(last=False)
                    self._size -= len(old)
        return data


_media_cache = _MediaCache()


def _read_media(path):
    from gacha import cards
    try:
        return _media_cache.get(path, lambda: cards.read_file(path))
    except Http404:
        raise
    except Exception:
        raise Http404


# ---------- 📖 功能介紹（第一次使用的人看）：截圖與影片放在不公開的卡面庫 guide/，登入才看得到 ----------
GUIDE_VERSION = 7   # 介紹頁的截圖或影片重新錄製時加 1，讓手機重新下載
_GUIDE_FILE = re.compile(r"^[a-z0-9-]+\.(webp|mp4)$")


@login_required
def city3d(request):
    """🏙️ 3D 城市《夕陽山城》：three.js 即時產生的城市（原始專案是 dennis/city_3D，打包到 static/city3d/）"""
    return render(request, "player/city3d.html")


@login_required
def backstreet(request):
    """🌧️ 3D 場景《雨後巷弄》：three.js 即時產生的雨後日本巷弄（原始專案是 fun/rainy-japanese-backstreet，打包到 static/backstreet/）"""
    return render(request, "player/backstreet.html")


# ---------- 🌸 晴音 3D：看板娘晴音的 VRM 模型（原始專案 fun/Ukiyo看板娘_晴音/Live2D/07_3D，網站版程式在 07_3D/web） ----------
# 模型與動作放在不公開的卡面庫 harune3d/（事先 gzip 過：模型 harune.vrm.gz、動作 m/<名稱>.vrma.gz），
# 由 /ai/harune3d/f/<檔名> 代為讀取、要登入；換檔時把 HARUNE3D_VERSION 加 1，手機才會重新下載
HARUNE3D_VERSION = 4   # 2：換成 Harune_v9；3：v9 小更新（前襟滾邊、拿掉側髮辮）（2026-12-22）；4：Harune_v11，可穿脫外套（2026-12-23）
# 模型檔名跟著版本換、不覆蓋舊檔（舊的 harune.vrm.gz 是 v8）：卡面庫先放新模型，還沒合併的正式站也不會被換掉
HARUNE3D_MODEL = "harune3d/harune-v11.vrm.gz"
# v11 外套的網格（coat.json）與預先算好的脫外套布料軌跡（coat_off.bin），和模型同版、一起換檔名
_HARUNE3D_FILES = {"harune.vrm": HARUNE3D_MODEL, "coat.json": "harune3d/coat-v11.json.gz", "coat_off.bin": "harune3d/coat_off-v11.bin.gz"}
_HARUNE3D_FILE = re.compile(r"^(harune\.vrm|coat\.json|coat_off\.bin|m/[a-z_]+\.vrma)$")


@login_required
def harune3d(request):
    """🌸 晴音 3D：可以換表情、動作、配件的 3D 晴音（獨立全螢幕頁）"""
    return render(request, "player/harune3d.html", {"v": HARUNE3D_VERSION})


@login_required
def harune3d_file(request, name):
    """晴音 3D 的模型與動作：卡面庫存的是 gzip 壓縮檔，直接用 Content-Encoding: gzip 傳給瀏覽器（不在伺服器解壓）"""
    if not _HARUNE3D_FILE.match(name):
        raise Http404
    return _gzip_media(request, _HARUNE3D_FILES.get(name) or f"harune3d/{name}.gz")


def _gzip_media(request, path):
    """卡面庫裡事先 gzip 過的 3D 檔，原樣傳給瀏覽器解壓"""
    data = _read_media(path)
    res = HttpResponse(data, content_type="application/octet-stream")
    res["Content-Encoding"] = "gzip"
    # gzip 最後 4 個位元組＝解壓後大小；three.js 用 X-File-Size 算下載進度（Content-Length 是壓縮後的大小）
    res["X-File-Size"] = str(int.from_bytes(data[-4:], "little"))
    res["Cache-Control"] = _media_cache_control(request)
    return res


# ---------- 🧥 男角 3D：藍外套男角的 VRM 模型（原始專案 07_3D/男角，網站版程式在 07_3D/男角/web，打包到 static/boy3d/） ----------
# 模型放卡面庫 boy3d/，換模型時換新檔名並把 BOY3D_VERSION 加 1；動作檔直接用晴音 3D 的（/ai/harune3d/f/m/）
BOY3D_VERSION = 1
BOY3D_MODEL = "boy3d/boy-v2.vrm.gz"


@login_required
def boy3d(request):
    """🧥 男角 3D：可以換表情、動作、拿傘的 3D 男角（獨立全螢幕頁）"""
    return render(request, "player/boy3d.html", {"v": BOY3D_VERSION, "motion_v": HARUNE3D_VERSION})


@login_required
def boy3d_file(request):
    """男角 3D 的模型（gzip 原樣傳出，和晴音 3D 同一種做法）"""
    return _gzip_media(request, BOY3D_MODEL)


# ---------- 🌌 星夜 3D：看板郎星夜的 VRM 模型（原始專案 07_3D/星夜，網站版程式在 07_3D/星夜/web，打包到 static/seiya3d/） ----------
# 模型放卡面庫 seiya3d/，換模型時換新檔名並把 SEIYA3D_VERSION 加 1；表情名稱與動作檔都和晴音 3D 共用
SEIYA3D_VERSION = 1
SEIYA3D_MODEL = "seiya3d/seiya-v1.vrm.gz"


@login_required
def seiya3d(request):
    """🌌 星夜 3D：可以換表情、動作、配件的 3D 星夜（獨立全螢幕頁）"""
    return render(request, "player/seiya3d.html", {"v": SEIYA3D_VERSION, "motion_v": HARUNE3D_VERSION})


@login_required
def seiya3d_file(request):
    """星夜 3D 的模型（gzip 原樣傳出，和晴音 3D 同一種做法）"""
    return _gzip_media(request, SEIYA3D_MODEL)


@login_required
def tactics(request):
    """⚔️ 晴音 Tactics：預告戰術的玩法原型（static/tactics/，原始專案在 fun/Ukiyo看板娘_晴音/Live2D/像素版/prototype/）
    只在測試站開放；正式站一律 404（就算 staging 合併到 main 也不會出現在正式站）"""
    if settings.APP_ENV != "staging":
        raise Http404
    return render(request, "player/tactics.html")


@login_required
def video_tool(request):
    """🎬 影片剪輯：剪片段、排順序、合併輸出，全部在手機瀏覽器裡處理（static/js/videotool.js），伺服器不收影片"""
    return render(request, "player/video_tool.html")


# ---------- 📅 青春之箱 2027 年曆：圖片有版權，放在不公開的卡面庫 calendar2027/，登入才看得到 ----------
# 原始網頁在 fun/青春之箱/2027日曆網頁（static/calendar2027/ 的四支檔案從那裡複製）
# 檔名：bg／cover／rXX（不含月曆的大圖，月曆面板由 panel.js 依年份畫）／tXX（縮圖）.webp，aXX.mp4（每月動態影片，720p 無聲）
# 舊的 mXX（含 2027 月曆的大圖）／pXX（月曆面板透明圖）已不使用
CALENDAR_VERSION = 3   # 卡面庫 calendar2027/ 的檔案換掉時加 1，讓手機重新下載
_CAL_FILE = re.compile(r"^(bg|cover|[rt](0[1-9]|1[0-2]))\.webp$|^a(0[1-9]|1[0-2])\.mp4$")


@login_required
def calendar2027(request):
    return render(request, "player/calendar2027.html", {"v": CALENDAR_VERSION})


@login_required
def calendar2027_img(request, name):
    if not _CAL_FILE.match(name):
        raise Http404
    data = _read_media(f"calendar2027/{name}")
    ctype = "video/mp4" if name.endswith(".mp4") else "image/webp"
    res = _range_response(request, data, ctype)
    res["Cache-Control"] = _media_cache_control(request)
    return res


def _media_cache_control(request):
    """網址帶 ?v=版本 的圖片影片內容不會變（換檔時版本加 1），手機可以一直留著用；沒帶版本的保守一點"""
    return "private, max-age=31536000, immutable" if request.GET.get("v") else "private, max-age=604800"


def _range_response(request, data, ctype):
    """影片支援分段讀取（iPhone 播放影片一定要）；圖片或沒有 Range 時回整個檔案"""
    size = len(data)
    m = re.match(r"bytes=(\d*)-(\d*)$", request.headers.get("Range", ""))
    if m and ctype == "video/mp4" and (m.group(1) or m.group(2)):
        if m.group(1):
            start = int(m.group(1))
            end = min(int(m.group(2)) if m.group(2) else size - 1, size - 1)
        else:   # bytes=-N：最後 N 個位元組
            start, end = max(0, size - int(m.group(2))), size - 1
        if start > end:
            res = HttpResponse(status=416)
            res["Content-Range"] = f"bytes */{size}"
            return res
        res = HttpResponse(data[start:end + 1], status=206, content_type=ctype)
        res["Content-Range"] = f"bytes {start}-{end}/{size}"
    else:
        res = HttpResponse(data, content_type=ctype)
    res["Accept-Ranges"] = "bytes"
    return res


@login_required
def guide(request):
    return render(request, "player/guide.html", {"v": GUIDE_VERSION})


@login_required
def guide_media(request, name):
    """介紹頁的截圖與影片；影片支援分段讀取（iPhone 播放影片一定要）"""
    if not _GUIDE_FILE.match(name):
        raise Http404
    data = _read_media(f"guide/{name}")
    ctype = "video/mp4" if name.endswith(".mp4") else "image/webp"
    res = _range_response(request, data, ctype)
    res["Cache-Control"] = _media_cache_control(request)
    return res


# ---------- 個人設定與自訂歌單 ----------
MAX_PLAYLISTS = 50
MAX_SONGS = 1000


def _body(request):
    try:
        data = json.loads(request.body or "{}")
    except ValueError:
        data = None
    return data if isinstance(data, dict) else {}


def _err(message, status=400):
    return JsonResponse({"ok": False, "error": message}, status=status, json_dumps_params={"ensure_ascii": False})


def _ok(**data):
    return JsonResponse({"ok": True, **data}, json_dumps_params={"ensure_ascii": False})


@login_required
@require_http_methods(["GET", "POST"])
def prefs(request):
    """GET 讀取、POST {hidden_tabs: [...]} 儲存要隱藏的分頁"""
    if request.method == "POST":
        tabs = _body(request).get("hidden_tabs")
        if not isinstance(tabs, list):
            return _err("資料格式錯誤")
        hidden = [t for t in HIDEABLE_TABS if t in tabs]
        UserPrefs.objects.update_or_create(user=request.user, defaults={"hidden_tabs": hidden})
    return _ok(hidden_tabs=UserPrefs.hidden_for(request.user), hideable=list(HIDEABLE_TABS))


def _pl_json(p):
    # 已刪掉的重複歌曲換成保留的那首（同一首不重複出現）
    return {"id": p.id, "kind": p.kind, "name": p.name, "songs": list(dict.fromkeys(resolve_song(s) for s in p.songs))}


def _clean_songs(value):
    return [s for s in dict.fromkeys(value if isinstance(value, list) else []) if isinstance(s, str) and s][:MAX_SONGS]


def _clean_name(value):
    name = " ".join(str(value or "").split())[:40]
    if not name:
        raise ValueError("請輸入歌單名稱")
    return name


@login_required
@require_http_methods(["GET", "POST"])
def playlists(request):
    """GET 我的歌單（音樂與影片）；POST {name, kind?, songs?} 新增歌單（kind 預設 audio）"""
    mine = Playlist.objects.filter(user=request.user)
    if request.method == "POST":
        data = _body(request)
        kind = data.get("kind") or "audio"
        if kind not in Playlist.KINDS:
            return _err("歌單類型錯誤")
        mine = mine.filter(kind=kind)   # 音樂歌單與影片歌單各自計算數量、名稱可以相同
        if mine.count() >= MAX_PLAYLISTS:
            return _err(f"歌單最多 {MAX_PLAYLISTS} 個")
        try:
            name = _clean_name(data.get("name"))
        except ValueError as exc:
            return _err(str(exc))
        if mine.filter(name=name).exists():
            return _err("已經有同名的歌單")
        p = Playlist.objects.create(user=request.user, kind=kind, name=name, songs=_clean_songs(data.get("songs")))
        return _ok(playlist=_pl_json(p))
    return _ok(playlists=[_pl_json(p) for p in mine])


@login_required
@require_POST
def playlist_update(request, pk):
    """POST {name} 改名、{add: 歌曲編號} 加歌、{remove: 歌曲編號} 移除歌曲、{songs: [...]} 整份換掉（從音樂歌單重新複製）"""
    p = get_object_or_404(Playlist, pk=pk, user=request.user)
    data = _body(request)
    if "name" in data:
        try:
            name = _clean_name(data.get("name"))
        except ValueError as exc:
            return _err(str(exc))
        if Playlist.objects.filter(user=request.user, kind=p.kind, name=name).exclude(pk=p.pk).exists():
            return _err("已經有同名的歌單")
        p.name = name
    if "songs" in data:
        p.songs = _clean_songs(data.get("songs"))
    add, remove = data.get("add"), data.get("remove")
    if isinstance(add, str) and add and add not in p.songs:
        if len(p.songs) >= MAX_SONGS:
            return _err(f"一個歌單最多 {MAX_SONGS} 首")
        p.songs = p.songs + [add]
    if isinstance(remove, str):
        p.songs = [s for s in p.songs if s != remove]
    p.save()
    return _ok(playlist=_pl_json(p))


@login_required
@require_POST
def playlist_delete(request, pk):
    get_object_or_404(Playlist, pk=pk, user=request.user).delete()
    return _ok()


@login_required
def events_api(request):
    """北部動漫活動（資料來自 Google 試算表，每天 08:30、13:00、20:00 後各更新一次）"""
    events, fresh = get_events(force=request.GET.get("refresh") == "1")
    checked = max((e["checked"] for e in events if e["checked"]), default="")
    return JsonResponse({"events": events, "updated": checked, "fresh": fresh, "fetched_at": fetched_at()},
                        json_dumps_params={"ensure_ascii": False})


@login_required
def movies_api(request):
    """🎬 動畫電影場次（秀泰公開資料，每天 06:00、週一～週四 21:30 後各重讀一次，見 player/movies.py）"""
    from .movies import get_movies
    data, fresh = get_movies()
    if not data:
        return JsonResponse({"error": "場次資料暫時讀不到，請稍後再試"}, status=503, json_dumps_params={"ensure_ascii": False})
    body = {k: v for k, v in data.items() if not k.startswith("_")}
    return JsonResponse(body | {"fresh": fresh}, json_dumps_params={"ensure_ascii": False})


@never_cache
def version(request):
    """目前部署的版本，App 切回前景時用來檢查有沒有新版本"""
    return JsonResponse({"version": settings.APP_VERSION, "built": settings.APP_BUILT})


@login_required
def loudness_test(request):
    """音量統一試聽（只在測試站開放）：範例音檔放在影音儲存庫 video/_loudness_test/"""
    if settings.APP_ENV != "staging":
        raise Http404
    return render(request, "player/loudness_test.html")


def wake(request):
    """主機喚醒等待畫面（service worker 會事先存起來，主機休眠時直接顯示）；?preview=1 為預覽模式"""
    return render(request, "player/wake.html")


@cache_control(no_cache=True)
def service_worker(request):
    """service worker 必須從網站根目錄提供，作用範圍才能涵蓋整個網站"""
    # 等待畫面內容的指紋：頁面有改才讓手機重新存一份
    # 瀏覽器每次換頁都會檢查 sw.js 有沒有更新；內容只跟這次部署的檔案有關，算一次就留在記憶體
    if "sw" not in _sw_cache:
        wake_hash = hashlib.md5(render_to_string("player/wake.html", request=request).encode()).hexdigest()[:10]
        _sw_cache["sw"] = render(request, "player/sw.js", {"wake_hash": wake_hash}).content
    return HttpResponse(_sw_cache["sw"], content_type="application/javascript")


_sw_cache = {}


def manifest(request):
    return JsonResponse({
        "name": "Ukiyo",
        "short_name": "Ukiyo",
        "description": "追番、音樂、活動的個人娛樂基地",
        "start_url": "/",
        "scope": "/",
        "display": "standalone",
        "orientation": "portrait",   # 加入主畫面的 App 固定直式（Android 支援；iPhone 不支援，靠 CSS 避免橫放變形）
        "background_color": "#14122b",
        "theme_color": "#14122b",
        "lang": "zh-Hant",
        "icons": [
            {"src": static("icons/icon-192.png"), "sizes": "192x192", "type": "image/png"},
            {"src": static("icons/icon-512.png"), "sizes": "512x512", "type": "image/png"},
            {"src": static("icons/icon-maskable-512.png"), "sizes": "512x512", "type": "image/png", "purpose": "maskable"},
        ],
    }, content_type="application/manifest+json", json_dumps_params={"ensure_ascii": False})


# ---------- 🙋 歌曲投稿 ----------
_YT = re.compile(r"^https?://(www\.|m\.|music\.)?(youtube\.com/(watch\?|shorts/|live/)|youtu\.be/)[\w\-?=&%./]+$")
MAX_PENDING = 30
MAX_VIDEO_SEC = 600   # 投稿影片最長 10 分鐘（單首歌；避免整集、合輯、一小時循環）


def youtube_seconds(url):
    """讀 YouTube 影片長度（秒）；影片不存在或私人回傳 -1；讀不到（例如被擋）回傳 0（前端已用嵌入播放器檢查過，這裡是補檢查）"""
    m = re.search(r"(?:youtu\.be/|[?&]v=|/shorts/|/live/)([\w-]{11})", url)
    if not m:
        return 0
    import urllib.request
    try:
        req = urllib.request.Request(f"https://www.youtube.com/watch?v={m.group(1)}&hl=zh-TW",
                                     headers={"User-Agent": "Mozilla/5.0", "Accept-Language": "zh-TW,zh;q=0.9"})
        html = urllib.request.urlopen(req, timeout=6).read(1_500_000).decode("utf-8", "ignore")
    except Exception:
        return 0
    status = re.search(r'"playabilityStatus":\{"status":"(\w+)"', html)
    if status and status.group(1) in ("ERROR", "LOGIN_REQUIRED"):
        return -1
    hit = re.search(r'"lengthSeconds":"(\d+)"', html)
    return int(hit.group(1)) if hit else 0


def _req_status():
    """處理結果記在 player/data/song_meta.json 的 requests：{投稿編號: {"status": "done"/"skip", "song": 歌名, "note": 說明}}"""
    from .songmeta import _meta
    return {str(k): v for k, v in (_meta().get("requests") or {}).items() if isinstance(v, dict)}


def _req_json(r, status, me):
    st = status.get(str(r.id)) or {}
    return {"id": r.id, "work_id": r.work_id, "source_id": r.work.source_id if r.work else None, "work": r.work.title if r.work else "", "title": r.title, "kind": r.kind, "tags": r.tags,
            "url": r.url, "audio": r.audio, "video": r.video, "note": r.note, "sec": r.sec, "user": display_name(r.user), "mine": r.user_id == me.id,
            "created": timezone.localtime(r.created_at).strftime("%Y/%m/%d %H:%M"),
            "status": st.get("status") or "pending", "song": st.get("song", ""), "result": st.get("note", "")}


@login_required
@require_http_methods(["GET", "POST"])
def song_requests(request):
    """GET：投稿清單（scope=all 列出所有人的，給管理者讀取處理）；POST：新增投稿"""
    status = _req_status()
    if request.method == "GET":
        qs = SongRequest.objects.select_related("work", "user")
        # 全站的投稿（含別人的暱稱、備註）只給管理者與處理投稿的帳號看
        everyone = request.GET.get("scope") == "all" and (request.user.is_staff or request.user.username == settings.SONG_OWNER)
        if not everyone:
            qs = qs.filter(user=request.user)
        if request.GET.get("pending"):
            qs = qs.exclude(id__in=[int(k) for k in status if k.isdigit()])
        return _ok(items=[_req_json(r, status, request.user) for r in qs[:300]], kinds=list(SONG_KINDS))
    data = _body(request)
    url = (data.get("url") or "").strip()
    kind = (data.get("kind") or "").strip()
    tags = (data.get("tags") or "").strip()[:100]
    title = (data.get("title") or "").strip()[:150]
    work = None
    if data.get("work_id"):
        from dramas.models import Work
        work = Work.objects.filter(pk=data.get("work_id")).first() if str(data.get("work_id")).isdigit() else None
        if not work:
            return _err("找不到這部作品，請重新選擇")
    if not work and not title:
        return _err("請從追劇清單選一部作品，或自己輸入名稱")
    if kind not in SONG_KINDS:
        return _err("請選擇歌曲類型")
    if kind == "其他" and not tags:
        return _err("類型選「其他」時，請在標籤寫是什麼歌（例如：角色歌、Live 版）")
    if not _YT.match(url):
        return _err("請貼上 YouTube 影片連結（youtube.com/watch?v=… 或 youtu.be/…）")
    if not (data.get("audio") or data.get("video")):
        return _err("音樂和影片至少要勾一個")
    # 先做不用連網的檢查（還有幾首待處理、同一個連結投過了），最後才去 YouTube 查長度（最多要等好幾秒）
    pending = SongRequest.objects.filter(user=request.user).exclude(id__in=[int(k) for k in status if k.isdigit()])
    if pending.count() >= MAX_PENDING:
        return _err(f"你還有 {MAX_PENDING} 首投稿等待處理，處理完再投稿")
    if pending.filter(url=url).exists():
        return _err("這個連結你已經投稿過了，等待處理中")
    try:
        sec = max(0, int(data.get("sec") or 0))
    except (TypeError, ValueError):
        sec = 0
    if not sec:
        sec = youtube_seconds(url)
        if sec < 0:
            return _err("這部影片不存在或是私人影片，請換一個連結")
    if sec > MAX_VIDEO_SEC:
        return _err(f"影片長度 {sec // 60} 分 {sec % 60} 秒，超過 10 分鐘，請找單首歌的影片")
    r = SongRequest.objects.create(user=request.user, work=work, title="" if work else title, kind=kind, tags=tags, url=url,
                                   audio=bool(data.get("audio")), video=bool(data.get("video")), note=(data.get("note") or "").strip()[:200],
                                   sec=sec)
    return _ok(item=_req_json(r, status, request.user))


@login_required
@require_POST
def song_request_delete(request, pk):
    """收回自己還沒處理的投稿"""
    r = get_object_or_404(SongRequest, pk=pk, user=request.user)
    if str(r.id) in _req_status():
        return _err("已經處理過的投稿不能刪除")
    r.delete()
    return _ok()


_cand_cache = {"data": None}


def _candidates():
    """「我的追劇缺歌」的 YouTube 候選（player/data/song_candidates.json，依作品 source_id）"""
    if _cand_cache["data"] is None:
        try:
            path = Path(__file__).resolve().parent / "data" / "song_candidates.json"
            _cand_cache["data"] = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            _cand_cache["data"] = {}
    return _cand_cache["data"]


def is_song_owner(user):
    return user.is_authenticated and user.username == settings.SONG_OWNER


@login_required
@require_GET
def song_request_missing(request):
    """（只開放給 SONG_OWNER）我追的所有作品中，還沒有歌、也還沒投稿的；附 YouTube 候選"""
    if not is_song_owner(request.user):
        raise Http404
    from dramas.models import Follow, Work

    from .songmeta import song_works
    have = {w.id for w in song_works().values()}
    asked = set(SongRequest.objects.exclude(work=None).values_list("work_id", flat=True))
    skipped = set(SongMissSkip.objects.filter(user=request.user).values_list("work_id", flat=True))
    cands = _candidates()
    today = timezone.localdate()
    now_key = today.year * 100 + today.month
    out = []
    ids = Follow.objects.filter(user=request.user).values_list("work_id", flat=True)
    for w in Work.objects.filter(id__in=ids).prefetch_related("airings"):
        if w.mp3_links or w.mp4_links or w.id in have or w.id in asked:
            continue
        keys = []
        for a in w.airings.all():
            if a.year:
                keys.append((a.year * 100 + (a.month or 1), a.label))
        aired = [k for k in keys if k[0] <= now_key and "決定" not in k[1]]
        latest = max(aired) if aired else (max(keys) if keys else (0, "動畫化決定"))
        out.append({"id": w.id, "source_id": w.source_id, "title": w.title, "media": w.get_media_type_display(),
                    "label": latest[1], "key": latest[0], "aired": bool(aired),
                    "jp": next((x for x in (w.alt_titles or []) if re.search(r"[ぁ-ヿ]", x)), ""),
                    "kind": "TV片頭曲" if w.media_type == Work.Media.TV else "完整劇中歌",
                    "skipped": w.id in skipped,   # 按過「已看過不處理」：前端預設不顯示
                    "candidates": cands.get(str(w.source_id)) or []})
    out.sort(key=lambda x: (not x["aired"], -x["key"]))   # 已播出的在前，新的在前
    return _ok(items=out)


@login_required
@require_POST
def song_request_skip(request):
    """（只開放給 SONG_OWNER）「我的追劇缺歌」標記已看過不處理：{work_id, undo?}"""
    if not is_song_owner(request.user):
        raise Http404
    from dramas.models import Work
    data = _body(request)
    work = Work.objects.filter(pk=data.get("work_id")).first()
    if not work:
        return _err("找不到這部作品")
    if data.get("undo"):
        SongMissSkip.objects.filter(user=request.user, work=work).delete()
    else:
        SongMissSkip.objects.get_or_create(user=request.user, work=work)
    return _ok(skipped=not data.get("undo"))


# ---------- 📌 我的地點（地圖記錄，天氣分頁與每日天氣播報可以選） ----------
def _coord(data):
    try:
        lat, lng = float(data.get("lat")), float(data.get("lng"))
    except (TypeError, ValueError):
        return None
    if not (-90 <= lat <= 90 and -180 <= lng <= 180):
        return None
    return round(lat, 4), round(lng, 4)


@login_required
@require_http_methods(["GET", "POST"])
@never_cache
def places(request):
    """GET 我的地點；POST {name, lat, lng} 新增（最多 Place.MAX 個，名稱不能重複）"""
    mine = request.user.places.all()
    if request.method == "POST":
        data = _body(request)
        name = " ".join(str(data.get("name") or "").split())[:20]
        coord = _coord(data)
        if not name:
            return _err("請輸入地點名稱")
        if not coord:
            return _err("位置不正確")
        if mine.count() >= Place.MAX:
            return _err(f"地點最多記 {Place.MAX} 個，先刪掉一個再新增")
        if mine.filter(name=name).exists():
            return _err("已經有同名的地點")
        p = Place.objects.create(user=request.user, name=name, lat=coord[0], lng=coord[1])
        return _ok(place=p.as_json(), max=Place.MAX)
    return _ok(places=[p.as_json() for p in mine], max=Place.MAX)


@login_required
@require_POST
def place_delete(request, pk):
    get_object_or_404(Place, pk=pk, user=request.user).delete()
    return _ok()
