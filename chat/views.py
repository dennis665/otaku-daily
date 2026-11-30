import json
import urllib.parse
from zoneinfo import ZoneInfo

from django.contrib.auth import get_user_model
from django.contrib.auth.decorators import login_required
from django.db.models import Count, Q
from django.http import JsonResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import reverse
from django.views.decorators.http import require_GET, require_POST

from accounts.names import display_name
from dramas.models import Work
from planner.models import Itinerary
from player import events as events_mod
from player import playlist as playlist_mod

from .assets import get_sticker_map, load_backgrounds, load_sticker_packs
from .models import (
    ChatGroup,
    ChatMember,
    ChatMessage,
    ChatUserSettings,
    HISTORY_PAGE_SIZE,
    INITIAL_PAGE_SIZE,
    MAX_GROUPS_PER_USER,
)

TAIPEI = ZoneInfo("Asia/Taipei")
User = get_user_model()


def _ensure_lobby(user):
    """確保全站有一個預設公開大廳，並讓登入使用者自動加入"""
    lobby = ChatGroup.objects.filter(is_lobby=True).first()
    if not lobby:
        lobby = ChatGroup.objects.create(
            name="宅日常大廳",
            description="全站交流大廳：追劇、音樂、影片、活動與貼圖分享",
            is_lobby=True,
            created_by=None,
        )
    ChatMember.objects.get_or_create(group=lobby, user=user, defaults={"is_owner": False})
    return lobby


def _get_user_settings(user):
    obj, _ = ChatUserSettings.objects.get_or_create(user=user)
    return obj


def _serialize_group(g, user, request=None):
    invite_url = ""
    if request:
        invite_url = request.build_absolute_uri(reverse("chat:join", args=[g.invite_code]))
    last_msg = g.messages.order_by("-id").first()
    preview = ""
    if last_msg:
        if last_msg.kind == ChatMessage.Kind.STICKER:
            preview = "[動態貼圖]"
        elif last_msg.kind == ChatMessage.Kind.CARD:
            labels = {"drama": "追劇", "music": "音樂", "video": "影片", "event": "活動"}
            preview = f"[{labels.get(last_msg.card_type, '分享')}] {last_msg.card_data.get('title', '')}"
        else:
            preview = last_msg.body[:36]
    return {
        "id": g.id,
        "name": g.name,
        "description": g.description,
        "is_lobby": g.is_lobby,
        "is_owner": g.created_by_id == user.id,
        "can_delete": (not g.is_lobby) and (g.created_by_id == user.id or user.is_staff),
        "member_count": getattr(g, "member_count", None) or g.members.count(),
        "invite_code": g.invite_code,
        "invite_url": invite_url,
        "preview": preview,
    }


def _serialize_message(m, user, sticker_map):
    sender_name = display_name(m.sender) if m.sender else "已離線會員"
    local_dt = m.created_at.astimezone(TAIPEI)
    sticker_info = sticker_map.get(m.sticker_id) if m.kind == ChatMessage.Kind.STICKER else None
    return {
        "id": m.id,
        "sender_id": m.sender_id,
        "sender_name": sender_name,
        "sender_initial": (sender_name[:1] or "?").upper(),
        "is_mine": m.sender_id == user.id,
        "kind": m.kind,
        "body": m.body,
        "sticker": sticker_info,
        "card_type": m.card_type,
        "card_data": m.card_data or {},
        "time": local_dt.strftime("%H:%M"),
        "date": local_dt.strftime("%Y/%m/%d"),
    }


def _require_member(group_id, user):
    group = get_object_or_404(ChatGroup, pk=group_id)
    if not ChatMember.objects.filter(group=group, user=user).exists():
        return None
    return group


@login_required
def chat_home(request):
    lobby = _ensure_lobby(request.user)
    groups_qs = (
        ChatGroup.objects.filter(members__user=request.user)
        .annotate(member_count=Count("members"))
        .order_by("-is_lobby", "-created_at")
    )
    groups = [_serialize_group(g, request.user, request) for g in groups_qs]
    created_count = ChatGroup.objects.filter(created_by=request.user).count()

    active_id = request.GET.get("g")
    try:
        active_id = int(active_id)
    except (TypeError, ValueError):
        active_id = lobby.id
    if not any(g["id"] == active_id for g in groups):
        active_id = groups[0]["id"] if groups else lobby.id

    user_settings = _get_user_settings(request.user).to_dict()
    sticker_packs = load_sticker_packs()
    backgrounds = load_backgrounds()

    return render(
        request,
        "chat/home.html",
        {
            "groups_json": json.dumps(groups, ensure_ascii=False),
            "active_group_id": active_id,
            "created_count": created_count,
            "max_groups": MAX_GROUPS_PER_USER,
            "settings_json": json.dumps(user_settings, ensure_ascii=False),
            "stickers_json": json.dumps(sticker_packs, ensure_ascii=False),
            "backgrounds_json": json.dumps(backgrounds, ensure_ascii=False),
            "initial_page_size": INITIAL_PAGE_SIZE,
            "history_page_size": HISTORY_PAGE_SIZE,
        },
    )


@login_required
def join_by_code(request, invite_code):
    group = get_object_or_404(ChatGroup, invite_code=invite_code)
    ChatMember.objects.get_or_create(group=group, user=request.user, defaults={"is_owner": False})
    return redirect(f"{reverse('chat:home')}?g={group.id}")


@login_required
@require_GET
def api_groups(request):
    _ensure_lobby(request.user)
    groups_qs = (
        ChatGroup.objects.filter(members__user=request.user)
        .annotate(member_count=Count("members"))
        .order_by("-is_lobby", "-created_at")
    )
    created_count = ChatGroup.objects.filter(created_by=request.user).count()
    return JsonResponse({
        "ok": True,
        "groups": [_serialize_group(g, request.user, request) for g in groups_qs],
        "created_count": created_count,
        "max_groups": MAX_GROUPS_PER_USER,
    })


@login_required
@require_POST
def api_group_create(request):
    try:
        payload = json.loads(request.body.decode("utf-8"))
    except ValueError:
        return JsonResponse({"ok": False, "error": "請求格式錯誤"}, status=400)

    name = (payload.get("name") or "").strip()
    desc = (payload.get("description") or "").strip()[:120]
    if not name:
        return JsonResponse({"ok": False, "error": "請輸入群組名稱"}, status=400)
    if len(name) > 40:
        return JsonResponse({"ok": False, "error": "群組名稱最多 40 個字"}, status=400)

    created_count = ChatGroup.objects.filter(created_by=request.user).count()
    if created_count >= MAX_GROUPS_PER_USER:
        return JsonResponse(
            {
                "ok": False,
                "error": f"每人最多只能建立 {MAX_GROUPS_PER_USER} 個群組，請先刪除不再使用的群組。",
                "created_count": created_count,
                "max_groups": MAX_GROUPS_PER_USER,
            },
            status=400,
        )

    group = ChatGroup.objects.create(name=name, description=desc, created_by=request.user)
    ChatMember.objects.create(group=group, user=request.user, is_owner=True)
    return JsonResponse({
        "ok": True,
        "group": _serialize_group(group, request.user, request),
        "created_count": created_count + 1,
        "max_groups": MAX_GROUPS_PER_USER,
    })


@login_required
@require_POST
def api_group_delete(request, group_id):
    group = get_object_or_404(ChatGroup, pk=group_id)
    if group.is_lobby:
        return JsonResponse({"ok": False, "error": "預設大廳無法刪除"}, status=400)
    if group.created_by_id != request.user.id and not request.user.is_staff:
        return JsonResponse({"ok": False, "error": "只有群組建立者或管理者可以刪除群組"}, status=403)
    group.delete()
    created_count = ChatGroup.objects.filter(created_by=request.user).count()
    return JsonResponse({"ok": True, "created_count": created_count, "max_groups": MAX_GROUPS_PER_USER})


@login_required
@require_POST
def api_group_leave(request, group_id):
    group = get_object_or_404(ChatGroup, pk=group_id)
    if group.is_lobby:
        return JsonResponse({"ok": False, "error": "無法退出預設大廳"}, status=400)
    if group.created_by_id == request.user.id:
        return JsonResponse({"ok": False, "error": "群組建立者請直接刪除群組"}, status=400)
    ChatMember.objects.filter(group=group, user=request.user).delete()
    return JsonResponse({"ok": True})


@login_required
@require_GET
def api_group_members(request, group_id):
    group = _require_member(group_id, request.user)
    if not group:
        return JsonResponse({"ok": False, "error": "你不是此群組成員"}, status=403)
    members = [
        {
            "id": m.user_id,
            "username": m.user.username,
            "name": display_name(m.user),
            "is_owner": m.is_owner,
        }
        for m in group.members.select_related("user").order_by("-is_owner", "joined_at")
    ]
    return JsonResponse({
        "ok": True,
        "members": members,
        "invite_url": request.build_absolute_uri(reverse("chat:join", args=[group.invite_code])),
    })


@login_required
@require_POST
def api_group_invite(request, group_id):
    group = _require_member(group_id, request.user)
    if not group:
        return JsonResponse({"ok": False, "error": "你不是此群組成員"}, status=403)
    try:
        payload = json.loads(request.body.decode("utf-8"))
    except ValueError:
        return JsonResponse({"ok": False, "error": "請求格式錯誤"}, status=400)
    username = (payload.get("username") or "").strip()
    target = User.objects.filter(username=username).first()
    if not target:
        return JsonResponse({"ok": False, "error": "找不到這位會員"}, status=404)
    _, created = ChatMember.objects.get_or_create(group=group, user=target, defaults={"is_owner": False})
    return JsonResponse({
        "ok": True,
        "added": created,
        "name": display_name(target),
        "member_count": group.members.count(),
    })


@login_required
@require_GET
def api_user_search(request):
    q = (request.GET.get("q") or "").strip()
    if not q:
        return JsonResponse({"ok": True, "users": []})
    qs = (
        User.objects.filter(Q(username__icontains=q) | Q(first_name__icontains=q))
        .exclude(pk=request.user.pk)
        .order_by("username")[:12]
    )
    return JsonResponse({
        "ok": True,
        "users": [{"username": u.username, "name": display_name(u)} for u in qs],
    })


@login_required
@require_GET
def api_messages(request, group_id):
    """
    分批載入與智慧輪詢：
    - 初次載入（無 before_id/after_id）：取最新 30 則
    - 往上滑歷史（before_id=<id>）：取 id < before_id 的最新 20 則
    - 輪詢新訊息（after_id=<id>）：取 id > after_id 的所有新訊息（上限 50 則）
    """
    group = _require_member(group_id, request.user)
    if not group:
        return JsonResponse({"ok": False, "error": "你不是此群組成員"}, status=403)

    before_id = request.GET.get("before_id")
    after_id = request.GET.get("after_id")
    sticker_map = get_sticker_map()

    base_qs = group.messages.select_related("sender")

    if after_id:
        try:
            aid = int(after_id)
        except ValueError:
            return JsonResponse({"ok": False, "error": "after_id 錯誤"}, status=400)
        msgs = list(base_qs.filter(id__gt=aid).order_by("id")[:50])
        return JsonResponse({
            "ok": True,
            "messages": [_serialize_message(m, request.user, sticker_map) for m in msgs],
            "has_more": None,
        })

    if before_id:
        try:
            bid = int(before_id)
        except ValueError:
            return JsonResponse({"ok": False, "error": "before_id 錯誤"}, status=400)
        try:
            limit = max(1, min(50, int(request.GET.get("limit", HISTORY_PAGE_SIZE))))
        except ValueError:
            limit = HISTORY_PAGE_SIZE
        rows = list(base_qs.filter(id__lt=bid).order_by("-id")[: limit + 1])
    else:
        try:
            limit = max(1, min(50, int(request.GET.get("limit", INITIAL_PAGE_SIZE))))
        except ValueError:
            limit = INITIAL_PAGE_SIZE
        rows = list(base_qs.order_by("-id")[: limit + 1])

    has_more = len(rows) > limit
    rows = rows[:limit]
    rows.reverse()  # 依時間由舊到新回傳

    return JsonResponse({
        "ok": True,
        "messages": [_serialize_message(m, request.user, sticker_map) for m in rows],
        "has_more": has_more,
    })


@login_required
@require_POST
def api_send(request, group_id):
    group = _require_member(group_id, request.user)
    if not group:
        return JsonResponse({"ok": False, "error": "你不是此群組成員"}, status=403)

    try:
        payload = json.loads(request.body.decode("utf-8"))
    except ValueError:
        return JsonResponse({"ok": False, "error": "請求格式錯誤"}, status=400)

    kind = payload.get("kind", ChatMessage.Kind.TEXT)
    sticker_map = get_sticker_map()

    if kind == ChatMessage.Kind.TEXT:
        body = (payload.get("body") or "").strip()
        if not body:
            return JsonResponse({"ok": False, "error": "訊息不能是空的"}, status=400)
        msg = ChatMessage.objects.create(
            group=group,
            sender=request.user,
            kind=ChatMessage.Kind.TEXT,
            body=body[:1000],
        )
    elif kind == ChatMessage.Kind.STICKER:
        sid = (payload.get("sticker_id") or "").strip()
        if sid not in sticker_map:
            return JsonResponse({"ok": False, "error": "找不到這張貼圖"}, status=400)
        msg = ChatMessage.objects.create(
            group=group,
            sender=request.user,
            kind=ChatMessage.Kind.STICKER,
            sticker_id=sid,
        )
    elif kind == ChatMessage.Kind.CARD:
        ctype = (payload.get("card_type") or "").strip()
        if ctype not in ("drama", "music", "video", "event"):
            return JsonResponse({"ok": False, "error": "不支援的分享卡片類型"}, status=400)
        raw_card = payload.get("card_data") or {}
        if not isinstance(raw_card, dict) or not raw_card.get("title"):
            return JsonResponse({"ok": False, "error": "分享卡片缺少標題"}, status=400)
        clean_card = {
            "id": str(raw_card.get("id", ""))[:120],
            "title": str(raw_card.get("title", ""))[:140],
            "subtitle": str(raw_card.get("subtitle", ""))[:140],
            "thumb": str(raw_card.get("thumb", ""))[:400],
            "url": str(raw_card.get("url", ""))[:400],
            "badge": str(raw_card.get("badge", ""))[:40],
        }
        caption = (payload.get("body") or "").strip()[:300]
        msg = ChatMessage.objects.create(
            group=group,
            sender=request.user,
            kind=ChatMessage.Kind.CARD,
            body=caption,
            card_type=ctype,
            card_data=clean_card,
        )
    else:
        return JsonResponse({"ok": False, "error": "不支援的訊息類型"}, status=400)

    return JsonResponse({"ok": True, "message": _serialize_message(msg, request.user, sticker_map)})


@login_required
@require_GET
def api_share_search(request):
    """搜尋站內追劇／音樂／影片／活動資料，提供聊天室一鍵分享卡片"""
    ctype = (request.GET.get("type") or "drama").strip()
    q = (request.GET.get("q") or "").strip().lower()
    items = []

    if ctype == "drama":
        qs = Work.objects.all()
        if q:
            qs = qs.filter(Q(title__icontains=q) | Q(search_text__icontains=q))
        for w in qs.order_by("-sort_key", "title")[:20]:
            thumb = w.images[0] if w.images else ""
            items.append({
                "id": str(w.source_id or w.id),
                "title": w.title,
                "subtitle": f"{w.get_media_type_display()}" + (f"・{w.sort_key[:4]}/{w.sort_key[4:6]}" if len(w.sort_key) >= 6 else ""),
                "thumb": thumb,
                "url": f"/?tab=drama&dq={urllib.parse.quote(w.title)}",
                "badge": "📺 追劇",
            })
    elif ctype in ("music", "video"):
        songs = playlist_mod.get_playlist()
        key = "audio" if ctype == "music" else "video"
        badge = "🎵 音樂" if ctype == "music" else "🎬 影片"
        for s in songs:
            if not s.get(key):
                continue
            title = s.get("title") or s.get("id", "")
            if q and q not in title.lower() and q not in s.get("id", "").lower():
                continue
            items.append({
                "id": s["id"],
                "title": title,
                "subtitle": "點擊直接播放" if ctype == "music" else "點擊觀看影片",
                "thumb": "",
                "url": s[key],
                "badge": badge,
            })
            if len(items) >= 24:
                break
    elif ctype == "event":
        # 1) 北部動漫活動
        ev_list, _ = events_mod.get_events()
        for ev in ev_list:
            name = ev.get("name", "")
            ip = ev.get("ip", "")
            place = ev.get("place", "")
            if q and q not in f"{name} {ip} {place}".lower():
                continue
            date_str = ev.get("start", "")
            if ev.get("end") and ev.get("end") != date_str:
                date_str = f"{date_str} ~ {ev.get('end')}"
            items.append({
                "id": f"ev:{name[:40]}",
                "title": name,
                "subtitle": "・".join(x for x in [date_str, place] if x),
                "thumb": "",
                "url": ev.get("url") or "/?tab=events",
                "badge": f"🎪 {ev.get('type') or '動漫活動'}",
            })
            if len(items) >= 16:
                break
        # 2) 使用者參與的行程小幫手活動
        it_qs = Itinerary.objects.filter(
            Q(creator=request.user) | Q(groups__members__user=request.user)
        ).distinct()
        if q:
            it_qs = it_qs.filter(Q(title__icontains=q) | Q(location__icontains=q))
        for it in it_qs.order_by("-id")[:8]:
            dt_text = it.date_time.astimezone(TAIPEI).strftime("%Y/%m/%d %H:%M") if it.date_time else "時間未定"
            items.append({
                "id": f"plan:{it.id}",
                "title": it.title,
                "subtitle": "・".join(x for x in [dt_text, it.location] if x),
                "thumb": "",
                "url": f"/plan/{it.id}/",
                "badge": it.get_activity_type_display(),
            })

    return JsonResponse({"ok": True, "type": ctype, "items": items})


@login_required
def api_settings(request):
    obj = _get_user_settings(request.user)
    if request.method == "GET":
        return JsonResponse({"ok": True, "settings": obj.to_dict()})
    if request.method != "POST":
        return JsonResponse({"ok": False, "error": "Method not allowed"}, status=405)

    try:
        payload = json.loads(request.body.decode("utf-8"))
    except ValueError:
        return JsonResponse({"ok": False, "error": "請求格式錯誤"}, status=400)

    if "font_size" in payload:
        try:
            obj.font_size = max(12, min(22, int(payload["font_size"])))
        except (TypeError, ValueError):
            pass
    if payload.get("bg_mode") in ("none", "static", "dynamic"):
        obj.bg_mode = payload["bg_mode"]
    if "bg_id" in payload:
        obj.bg_id = str(payload["bg_id"])[:60]
    if "bg_opacity" in payload:
        try:
            obj.bg_opacity = max(10, min(80, int(payload["bg_opacity"])))
        except (TypeError, ValueError):
            pass
    obj.save()
    return JsonResponse({"ok": True, "settings": obj.to_dict()})
