"""追劇小幫手 API"""
import hashlib
import hmac
import json
import time
import urllib.parse
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.contrib.auth.decorators import login_required
from django.core.paginator import Paginator
from django.db.models import Count, Q
from django.http import Http404, JsonResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET, require_POST

from player.songmeta import songs_by_source

from .models import Airing, Follow, SyncLog, Work, normalize
from .sync import upsert_works

User = get_user_model()
PAGE_SIZE = 20
NEW_DAYS = 14

_dup_cache = {"at": 0.0, "titles": set()}


def _duplicate_titles():
    """名稱相同但其實是不同作品（例如重製版）的名稱清單，顯示時加上年份區分；快取 10 分鐘"""
    if time.time() - _dup_cache["at"] > 600:
        _dup_cache["titles"] = set(Work.objects.values("title").annotate(n=Count("id")).filter(n__gt=1).values_list("title", flat=True))
        _dup_cache["at"] = time.time()
    return _dup_cache["titles"]


def _airing_sort(a):
    # 有日期的依時間排，動畫化決定／製作決定放最前面（代表最早的消息）
    return "000000" if a.sort_key == "999999" else a.sort_key


def _current_audio(links):
    """舊資料存的是 .mp3 網址；音樂改成 .m4a 後，依檔名換成影音儲存庫裡目前的檔案"""
    from player.playlist import audio_urls
    urls = audio_urls()
    out = []
    for link in links or []:
        name = urllib.parse.unquote((link.get("url") or "").rsplit("/", 1)[-1]).rsplit(".", 1)[0]
        out.append({**link, "url": urls.get(name, link.get("url"))})
    return out


def _song_links(w):
    """主題曲／影片連結：作品本身記錄的連結＋歌曲設定檔手動對應到這部的歌（投稿匯入的歌只記在 song_meta.json）"""
    from player.playlist import RAW_BASE, resolve_song, song_urls
    urls = song_urls()
    mp3 = _current_audio(w.mp3_links)
    # 影音庫的影片連結依檔名換成目前的檔案（改過名的照改名紀錄）；影片已經移除（只留音樂）的不顯示，免得點了打不開
    mp4 = []
    for x in w.mp4_links or []:
        url = str(x.get("url") or "")
        if url.startswith(RAW_BASE):
            name = resolve_song(urllib.parse.unquote(url.rsplit("/", 1)[-1]).rsplit(".", 1)[0])
            url = urls.get(name, ("", ""))[1]
            if not url:
                continue
        if url not in [y["url"] for y in mp4]:
            mp4.append({**x, "url": url})
    names = songs_by_source().get(w.source_id) if w.source_id else None
    if names:
        for name in names:
            audio, video = urls.get(name, ("", ""))
            if audio and audio not in [x.get("url") for x in mp3]:
                mp3.append({"title": name, "url": audio})
            if video and video not in [x.get("url") for x in mp4]:
                mp4.append({"title": name, "url": video})
    return {"mp3": mp3, "mp4": mp4}


def serialize(w, followed_ids):
    airings = sorted(w.airings.all(), key=_airing_sort)
    title = w.title
    if title in _duplicate_titles():
        years = [a.year for a in airings if a.year]
        if years:
            title = f"{title}（{min(years)}）"
    return {
        "id": w.id,
        "title": title,
        "alt_titles": w.alt_titles,
        "media": w.get_media_type_display(),
        "franchise": w.franchise.name if w.franchise else "",
        "images": w.images[:6],
        "info_url": w.info_url,
        "airings": [a.label for a in airings],
        "latest": airings[-1].label if airings else "",   # 有實際播出就是最新那季；只有動畫化決定才顯示它
        **_song_links(w),
        "followers": getattr(w, "n_followers", None),
        "followed": w.id in followed_ids,
        "is_new": bool(w.first_seen and w.first_seen >= timezone.localdate() - timedelta(days=NEW_DAYS)),
    }


def _works_qs():
    return Work.objects.select_related("franchise").prefetch_related("airings").annotate(n_followers=Count("follows", distinct=True))


def _my_ids(user):
    return set(Follow.objects.filter(user=user).values_list("work_id", flat=True))


SIZES = (5, 10, 20, 50)


def _page_size(request):
    try:
        size = int(request.GET.get("size") or PAGE_SIZE)
    except ValueError:
        size = PAGE_SIZE
    return size if size in SIZES else PAGE_SIZE


def _filtered(request, qs):
    label = request.GET.get("label", "")
    q = normalize(request.GET.get("q", ""))
    media = request.GET.get("media", "")
    # 指定單一作品（聊天室分享卡片「到追劇分頁看」）：只看這一部，其他條件不套用
    work = request.GET.get("work", "")
    if work.isdigit():
        return qs.filter(source_id=int(work)).order_by("pk")
    if work.startswith("w") and work[1:].isdigit():
        return qs.filter(pk=int(work[1:])).order_by("pk")
    if label:
        qs = qs.filter(airings__label=label)
    if q:
        qs = qs.filter(search_text__contains=q)
    if media in Work.Media.values:
        qs = qs.filter(media_type=media)
    if request.GET.get("only") == "new":
        qs = qs.filter(first_seen__gte=timezone.localdate() - timedelta(days=NEW_DAYS))
    if label:   # 只有依播出季度篩選會 join 出重複的作品；不篩選時不做 DISTINCT（5000 多部作品比對全部欄位很慢）
        qs = qs.distinct()
    return qs.order_by("-sort_key", "title")


def _page_json(request, qs, ids, extra=None):
    """只回傳目前這一頁（伺服器分頁，省流量也省手機記憶體）"""
    page = Paginator(qs, _page_size(request)).get_page(request.GET.get("page") or 1)
    return JsonResponse({
        "items": [serialize(w, ids) for w in page.object_list],
        "page": page.number, "pages": page.paginator.num_pages, "count": page.paginator.count,
        **(extra or {}),
    })


@login_required
@require_GET
def mine(request):
    """我的追劇：依最新播出排序，可搜尋、依分類篩選、分頁"""
    ids = _my_ids(request.user)
    return _page_json(request, _filtered(request, _works_qs().filter(id__in=ids)), ids, {"total": len(ids)})


@login_required
@require_GET
def works(request):
    """探索劇庫：依播出季度／上映年份篩選、搜尋、分頁"""
    ids = _my_ids(request.user)
    return _page_json(request, _filtered(request, _works_qs()), ids)


_filter_cache = {"at": 0.0, "data": None}


def _build_nav(rows, total):
    """分類導覽：季番（十年 → 年 → 季度）、動畫電影（十年 → 年 → 日版／台版），加上動畫化／製作決定"""
    def tree(items, sub_key):
        decades = {}
        for r in items:
            d = decades.setdefault(r["year"] // 10 * 10, {"decade": r["year"] // 10 * 10, "n": 0, "years": {}})
            y = d["years"].setdefault(r["year"], {"year": r["year"], "n": 0, "items": []})
            y["items"].append({"label": r["label"], "n": r["n"]})
            y["n"] += r["n"]
            d["n"] += r["n"]
        out = []
        for d in sorted(decades.values(), key=lambda x: -x["decade"]):
            years = sorted(d["years"].values(), key=lambda x: -x["year"])
            for y in years:
                y["items"].sort(key=sub_key)
            out.append({"decade": d["decade"], "n": d["n"], "years": years})
        return out

    pick = lambda kinds: [r for r in rows if r["kind"] in kinds and r["year"]]
    single = lambda kind: next(({"label": r["label"], "n": r["n"]} for r in rows if r["kind"] == kind), None)
    today = timezone.localdate()   # 台灣日期（伺服器是 UTC，date.today() 在台灣 00:00～08:00 會差一天）
    month_of = {r["label"]: r["month"] or 0 for r in rows}
    return {
        "current": f"{today.year}年{((today.month - 1) // 3) * 3 + 1}月新番",
        "total": total,
        "announced": single(Airing.Kind.ANNOUNCED),
        "movie_announced": single(Airing.Kind.MOVIE_ANNOUNCED),
        "tv": tree(pick({Airing.Kind.SEASON}), lambda i: -month_of.get(i["label"], 0)),
        "movie": tree(pick({Airing.Kind.JP_MOVIE, Airing.Kind.TW_MOVIE}), lambda i: i["label"]),
    }


def _nav_rows(work_ids=None):
    qs = Airing.objects.all()
    if work_ids is not None:
        qs = qs.filter(work_id__in=work_ids)
    return list(qs.values("label", "kind", "year", "month").annotate(n=Count("work", distinct=True)))


@login_required
@require_GET
def filters(request):
    """分類導覽的資料；scope=mine 時只算我的追劇（全部劇庫的版本快取 10 分鐘）"""
    if request.GET.get("scope") == "mine":
        ids = _my_ids(request.user)
        return JsonResponse(_build_nav(_nav_rows(ids), len(ids)), json_dumps_params={"ensure_ascii": False})
    if _filter_cache["data"] is None or time.time() - _filter_cache["at"] > 600:
        _filter_cache["data"] = _build_nav(_nav_rows(), Work.objects.count())
        log = SyncLog.objects.first()
        _filter_cache["data"]["last_sync"] = {
            "at": f"{timezone.localtime(log.created_at):%m/%d %H:%M}",
            "created": log.stats.get("created", 0),
        } if log else None
        _filter_cache["at"] = time.time()
    return JsonResponse(_filter_cache["data"], json_dumps_params={"ensure_ascii": False})


@login_required
@require_POST
def follow(request, pk):
    """加入／移出我的追劇"""
    w = get_object_or_404(Work, pk=pk)
    obj, created = Follow.objects.get_or_create(user=request.user, work=w)
    if not created:
        obj.delete()
    return JsonResponse({"ok": True, "followed": created})


# ---------- 每日抓新番：GitHub 排程把抓到的清單送到這裡（.github/workflows/drama-sync.yml） ----------
# 程式裡只放密碼的指紋；密碼本身設定在 GitHub 的 Secrets（DRAMA_SYNC_TOKEN）
SYNC_TOKEN_SHA256 = "0aa648ee0836cc021f5bd9553b572a8a7b62dfc061d50a1a8ec4e9119d126237"


@csrf_exempt
@require_POST
def sync(request):
    token = request.headers.get("X-Sync-Token", "")
    if not hmac.compare_digest(hashlib.sha256(token.encode()).hexdigest(), SYNC_TOKEN_SHA256):
        raise Http404
    try:
        data = json.loads(request.body)
    except ValueError:
        return JsonResponse({"ok": False, "error": "資料格式錯誤"}, status=400)
    works = [w for w in data.get("works", []) if isinstance(w, dict) and w.get("source_id") and w.get("title")]
    stats = upsert_works(works, mode="crawl")
    missing = len(stats.pop("need_images"))
    summary = {**stats, "received": len(works), "missing_cover": missing,
               "pages": data.get("pages"), "errors": (data.get("errors") or [])[:20]}
    SyncLog.objects.create(stats=summary)
    _dup_cache["at"] = _filter_cache["at"] = 0   # 分類與同名判斷重新計算
    return JsonResponse({"ok": True, **summary}, json_dumps_params={"ensure_ascii": False})


# 新下載的主題曲連到追劇作品（管理員用；批次補歌後由管理員登入的瀏覽器呼叫）
# body：{"links": [{"work_id": 作品 id, "mp3": {"title", "url"}?, "mp4": {"title", "url"}?}]}，已經有的同一網址不重複加
_MEDIA_URL = "https://raw.githubusercontent.com/dennis665/fenglan-media-assets/main/video/"


@login_required
@require_POST
def link_songs(request):
    if not request.user.is_staff:
        return JsonResponse({"error": "只有管理員可以使用"}, status=403)
    try:
        links = json.loads(request.body or "{}").get("links") or []
    except ValueError:
        return JsonResponse({"error": "格式錯誤"}, status=400)
    done, missing = [], []
    for item in links[:200]:
        w = Work.objects.filter(pk=item.get("work_id")).first()
        if not w:
            missing.append(item.get("work_id"))
            continue
        changed = False
        for field, key in (("mp3_links", "mp3"), ("mp4_links", "mp4")):
            link = item.get(key)
            if not link or not str(link.get("url", "")).startswith(_MEDIA_URL):
                continue
            current = list(getattr(w, field) or [])
            if link["url"] not in [x.get("url") for x in current]:
                current.append({"title": str(link.get("title") or "")[:200], "url": link["url"]})
                setattr(w, field, current)
                changed = True
        if changed:
            w.save(update_fields=["mp3_links", "mp4_links"])
            done.append(w.id)
    if done:
        from player import songmeta
        songmeta._cache["works"] = None   # 音樂清單的作品對應立刻重算
    return JsonResponse({"ok": True, "linked": done, "missing": missing})
