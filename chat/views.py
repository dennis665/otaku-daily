import json
import re
from datetime import datetime
from datetime import timezone as dt_timezone
from zoneinfo import ZoneInfo

from django.contrib.auth import get_user_model
from django.contrib.auth.decorators import login_required
from django.db.models import Count, Q
from django.http import JsonResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import reverse
from django.utils import timezone
from django.views.decorators.http import require_GET, require_POST

from accounts.names import display_name
from gacha.avatar import avatar_map
from dramas.models import Work
from planner.models import Itinerary
from player import events as events_mod
from player import playlist as playlist_mod

from . import live
from .assets import get_sticker_map, load_backgrounds, load_sticker_packs
from .models import (
    ChatGroup,
    ChatInvitation,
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
    _join(lobby, user)
    return lobby


def _join(group, user, is_owner=False):
    """加入群組：之前的訊息都算已讀（不會一進來就一大堆未讀），有邀請的話一併清掉"""
    member, created = ChatMember.objects.get_or_create(
        group=group, user=user, defaults={"is_owner": is_owner, "last_read_id": live.latest_id(group.id)}
    )
    if created:
        ChatInvitation.objects.filter(group=group, invitee=user).delete()
    return member


def _get_user_settings(user):
    obj, _ = ChatUserSettings.objects.get_or_create(user=user)
    return obj


UNREAD_CAP = 99


def _unread_count(group_id, user, last_read_id):
    """別人傳的、還沒讀的訊息數（收回的不算），最多算到 99"""
    return (
        ChatMessage.objects.filter(group_id=group_id, id__gt=last_read_id, recalled_at__isnull=True)
        .exclude(sender=user)
        .values("id")[: UNREAD_CAP + 1]
        .count()
    )


def _mark_read(group, user, message_id):
    if message_id and ChatMember.objects.filter(group=group, user=user, last_read_id__lt=message_id).update(last_read_id=message_id):
        live.note_read(group.id)   # 別人畫面上的「已讀 N」要更新


def _reads(group, user):
    """其他成員的已讀位置（前端用來算自己每則訊息有幾人已讀）"""
    return sorted(ChatMember.objects.filter(group=group).exclude(user=user).values_list("last_read_id", flat=True))


def _serialize_group(g, user, request=None, last_read_id=None):
    invite_url = ""
    if request:
        invite_url = request.build_absolute_uri(reverse("chat:join", args=[g.invite_code]))
    if last_read_id is None:
        last_read_id = ChatMember.objects.filter(group=g, user=user).values_list("last_read_id", flat=True).first() or 0
    last_msg = g.messages.order_by("-id").first()
    preview = ""
    if last_msg:
        if last_msg.recalled_at:
            preview = "訊息已收回"
        elif last_msg.kind == ChatMessage.Kind.STICKER:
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
        "latest_id": last_msg.id if last_msg else 0,
        "unread": _unread_count(g.id, user, last_read_id),
    }


def _my_groups(user):
    """自己加入的群組（含已讀位置），依大廳、建立時間排序"""
    # 人數要先算再篩選「有自己」的群組，順序反過來會只算到自己那一筆（每個群組都顯示 1 人）
    return (
        ChatGroup.objects.annotate(member_count=Count("members", distinct=True))
        .filter(members__user=user)
        .order_by("-is_lobby", "-created_at")
    )


def _serialize_groups(user, request):
    reads = dict(ChatMember.objects.filter(user=user).values_list("group_id", "last_read_id"))
    return [_serialize_group(g, user, request, reads.get(g.id, 0)) for g in _my_groups(user)]


def _serialize_invitations(user):
    return [
        {
            "id": inv.id,
            "group_id": inv.group_id,
            "group_name": inv.group.name,
            "inviter": display_name(inv.inviter) if inv.inviter else "",
        }
        for inv in ChatInvitation.objects.filter(invitee=user).select_related("group", "inviter").order_by("-id")
    ]


def _clean_card_data(d):
    """舊訊息的卡片內容是前端送來的，輸出前再把網址與縮圖過濾一次"""
    d = dict(d or {})
    for k in ("url", "thumb"):
        if k in d:
            d[k] = _safe_url(d[k])
    # 早期的行程卡片連到 /plan/<編號>/（不在行程群組的人打不開），改成行程的分享連結
    m = re.fullmatch(r"/plan/(\d+)/", d.get("url", ""))
    if m:
        token = Itinerary.objects.filter(pk=int(m.group(1))).values_list("share_token", flat=True).first()
        d["url"] = reverse("planner:share", args=[token]) if token else ""
    return d


def _serialize_message(m, user, sticker_map, avatars=None):
    sender_name = display_name(m.sender) if m.sender else "已離線會員"
    local_dt = m.created_at.astimezone(TAIPEI)
    sticker_info = sticker_map.get(m.sticker_id) if m.kind == ChatMessage.Kind.STICKER else None
    if m.recalled_at:
        return {
            "id": m.id,
            "sender_id": m.sender_id,
            "sender_name": sender_name,
            "sender_initial": (sender_name[:1] or "?").upper(),
        "sender_avatar": (avatars or {}).get(m.sender_id, ""),
            "is_mine": m.sender_id == user.id,
            "kind": "recalled",
            "recalled": True,
            "time": local_dt.strftime("%H:%M"),
            "date": local_dt.strftime("%Y/%m/%d"),
        }
    return {
        "id": m.id,
        "sender_id": m.sender_id,
        "sender_name": sender_name,
        "sender_initial": (sender_name[:1] or "?").upper(),
        "sender_avatar": (avatars or {}).get(m.sender_id, ""),
        "is_mine": m.sender_id == user.id,
        "kind": m.kind,
        "body": m.body,
        "sticker": sticker_info,
        "card_type": m.card_type,
        "card_data": _clean_card_data(m.card_data),
        "time": local_dt.strftime("%H:%M"),
        "date": local_dt.strftime("%Y/%m/%d"),
    }


def _require_member(group_id, user):
    group = get_object_or_404(ChatGroup, pk=group_id)
    if not ChatMember.objects.filter(group=group, user=user).exists():
        return None
    return group


def _js(obj):
    """放進 <script> 的 JSON：把 < > & 轉成 Unicode 跳脫字元，群組名稱等使用者輸入的文字不能提早結束 </script>"""
    return json.dumps(obj, ensure_ascii=False).replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")


def _ping_token(user):
    return live.make_token(user.id, list(ChatMember.objects.filter(user=user).values_list("group_id", flat=True)))


@login_required
def chat_home(request):
    lobby = _ensure_lobby(request.user)
    groups = _serialize_groups(request.user, request)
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
            "groups_json": _js(groups),
            "invitations_json": _js(_serialize_invitations(request.user)),
            "active_group_id": active_id,
            "created_count": created_count,
            "max_groups": MAX_GROUPS_PER_USER,
            "settings_json": _js(user_settings),
            "stickers_json": _js(sticker_packs),
            "backgrounds_json": _js(backgrounds),
            "initial_page_size": INITIAL_PAGE_SIZE,
            "history_page_size": HISTORY_PAGE_SIZE,
        },
    )


@login_required
def join_by_code(request, invite_code):
    """邀請連結：自己點連結加入（本人同意）"""
    group = get_object_or_404(ChatGroup, invite_code=invite_code)
    _join(group, request.user)
    return redirect(f"{reverse('chat:home')}?g={group.id}")


@login_required
@require_GET
def api_groups(request):
    _ensure_lobby(request.user)
    created_count = ChatGroup.objects.filter(created_by=request.user).count()
    return JsonResponse({
        "ok": True,
        "groups": _serialize_groups(request.user, request),
        "invitations": _serialize_invitations(request.user),
        "created_count": created_count,
        "max_groups": MAX_GROUPS_PER_USER,
        "ping_token": _ping_token(request.user),
    })


@login_required
@require_GET
def api_unread(request):
    """首頁「💬 聊天」上的數字：全部群組的未讀數＋待回覆的邀請數"""
    total = 0
    for gid, last_read in ChatMember.objects.filter(user=request.user).values_list("group_id", "last_read_id"):
        total += _unread_count(gid, request.user, last_read)
    invites = ChatInvitation.objects.filter(invitee=request.user).count()
    return JsonResponse({"ok": True, "unread": min(total, UNREAD_CAP), "invitations": invites})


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
    _join(group, request.user, is_owner=True)
    return JsonResponse({
        "ok": True,
        "group": _serialize_group(group, request.user, request),
        "created_count": created_count + 1,
        "max_groups": MAX_GROUPS_PER_USER,
        "ping_token": _ping_token(request.user),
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
    rows = list(group.members.select_related("user").order_by("-is_owner", "joined_at"))
    avs = avatar_map(m.user_id for m in rows)
    members = [
        {
            "id": m.user_id,
            "username": m.user.username,
            "name": display_name(m.user),
            "is_owner": m.is_owner,
            "avatar": avs.get(m.user_id, ""),
        }
        for m in rows
    ]
    pending = [
        display_name(inv.invitee)
        for inv in group.invitations.select_related("invitee").order_by("id")
    ]
    return JsonResponse({
        "ok": True,
        "members": members,
        "pending": pending,
        "invite_url": request.build_absolute_uri(reverse("chat:join", args=[group.invite_code])),
    })


@login_required
@require_POST
def api_group_invite(request, group_id):
    """邀請會員：只送出邀請，對方在聊天室按「加入」才會成為成員"""
    group = _require_member(group_id, request.user)
    if not group:
        return JsonResponse({"ok": False, "error": "你不是此群組成員"}, status=403)
    if group.is_lobby:
        return JsonResponse({"ok": False, "error": "大廳是全站共用的，不用邀請"}, status=400)
    try:
        payload = json.loads(request.body.decode("utf-8"))
    except ValueError:
        return JsonResponse({"ok": False, "error": "請求格式錯誤"}, status=400)
    username = (payload.get("username") or "").strip()
    target = User.objects.filter(username=username, is_active=True).first()
    if not target:
        return JsonResponse({"ok": False, "error": "找不到這位會員"}, status=404)
    if ChatMember.objects.filter(group=group, user=target).exists():
        return JsonResponse({"ok": False, "error": f"{display_name(target)} 已經在群組裡了"}, status=400)
    _, created = ChatInvitation.objects.get_or_create(group=group, invitee=target, defaults={"inviter": request.user})
    return JsonResponse({"ok": True, "invited": created, "name": display_name(target)})


@login_required
@require_POST
def api_invitation_reply(request, inv_id, action):
    """回覆邀請：accept 加入群組、decline 婉拒"""
    if action not in ("accept", "decline"):
        return JsonResponse({"ok": False, "error": "不支援的操作"}, status=404)
    inv = get_object_or_404(ChatInvitation, pk=inv_id, invitee=request.user)
    group = inv.group
    if action == "accept":
        _join(group, request.user)
        inv.delete()
        return JsonResponse({
            "ok": True,
            "group": _serialize_group(group, request.user, request),
            "ping_token": _ping_token(request.user),
        })
    inv.delete()
    return JsonResponse({"ok": True})


def _friend_ids(user):
    """「認識的人」：跟自己在同一個聊天群組（大廳不算）或同一個行程群組的會員"""
    from planner.models import GroupMember

    chat_groups = ChatMember.objects.filter(user=user, group__is_lobby=False).values("group_id")
    plan_groups = GroupMember.objects.filter(user=user).values("group_id")
    ids = set(ChatMember.objects.filter(group_id__in=chat_groups).values_list("user_id", flat=True))
    ids |= set(GroupMember.objects.filter(group_id__in=plan_groups).values_list("user_id", flat=True))
    ids.discard(user.id)
    return ids


@login_required
@require_GET
def api_user_search(request):
    """邀請用的搜尋會員：認識的人（見 _friend_ids）可以打部分名字搜尋；
    其他會員要輸入完整的帳號或暱稱才找得到，避免用搜尋把全站帳號列出來"""
    q = (request.GET.get("q") or "").strip()
    if not q:
        return JsonResponse({"ok": True, "users": []})
    match_part = Q(username__icontains=q) | Q(first_name__icontains=q)
    match_exact = Q(username__iexact=q) | Q(first_name__iexact=q)
    qs = (
        User.objects.filter(is_active=True)
        .filter((match_part & Q(pk__in=_friend_ids(request.user))) | match_exact)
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
    - recalled_since=<時間戳>：另外回傳這段時間後被收回的訊息編號（畫面上已經顯示的要改成「已收回」）
    讀到最新訊息時順便更新已讀位置（未讀提醒）
    """
    group = _require_member(group_id, request.user)
    if not group:
        return JsonResponse({"ok": False, "error": "你不是此群組成員"}, status=403)

    before_id = request.GET.get("before_id")
    after_id = request.GET.get("after_id")
    sticker_map = get_sticker_map()

    base_qs = group.messages.select_related("sender")
    extra = {"ping_token": _ping_token(request.user), "rev": live.recall_rev(group.id),
             "rr": live.read_rev(group.id), "reads": _reads(group, request.user)}

    since = request.GET.get("recalled_since")
    if since:
        try:
            since_dt = datetime.fromtimestamp(float(since), tz=dt_timezone.utc)
        except (ValueError, OverflowError, OSError):
            since_dt = None
        if since_dt:
            extra["recalled"] = list(group.messages.filter(recalled_at__gt=since_dt).values_list("id", flat=True))

    if after_id:
        try:
            aid = int(after_id)
        except ValueError:
            return JsonResponse({"ok": False, "error": "after_id 錯誤"}, status=400)
        msgs = list(base_qs.filter(id__gt=aid).order_by("id")[:50])
        avs = avatar_map(m.sender_id for m in msgs)
        if msgs:
            _mark_read(group, request.user, msgs[-1].id)
        return JsonResponse({
            "ok": True,
            "messages": [_serialize_message(m, request.user, sticker_map, avs) for m in msgs],
            "has_more": None,
            **extra,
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
        if rows:
            _mark_read(group, request.user, rows[0].id)

    has_more = len(rows) > limit
    rows = rows[:limit]
    rows.reverse()  # 依時間由舊到新回傳
    avs = avatar_map(m.sender_id for m in rows)

    return JsonResponse({
        "ok": True,
        "messages": [_serialize_message(m, request.user, sticker_map, avs) for m in rows],
        "has_more": has_more,
        **extra,
    })


@require_GET
def api_ping(request):
    """輕量檢查有沒有新訊息／收回：只驗證通行證、讀快取，閒置時不碰資料庫（見 chat/live.py）
    故意不加 login_required：讀登入 session 本身就要查資料庫；通行證由其他 API 在確認成員資格後發給
    回傳自己每個群組的最新訊息編號（其他群組有新訊息時群組按鈕亮紅點）、收回版本與已讀版本"""
    gids = live.read_token(request.GET.get("t"))
    if gids is None:
        return JsonResponse({"ok": False, "expired": True}, status=403)
    return JsonResponse({
        "ok": True,
        "latest": {str(g): live.latest_id(g) for g in gids},
        "rev": {str(g): live.recall_rev(g) for g in gids},
        "rr": {str(g): live.read_rev(g) for g in gids},
    })


@login_required
@require_POST
def api_recall(request, msg_id):
    """收回訊息：本人可以收回自己的訊息；管理者可以收回任何訊息（大廳管理）"""
    msg = get_object_or_404(ChatMessage, pk=msg_id)
    if msg.sender_id != request.user.id and not request.user.is_staff:
        return JsonResponse({"ok": False, "error": "只能收回自己的訊息"}, status=403)
    if not msg.recalled_at:
        msg.recalled_at = timezone.now()
        msg.body = ""
        msg.sticker_id = ""
        msg.card_type = ""
        msg.card_data = {}
        msg.save(update_fields=["recalled_at", "body", "sticker_id", "card_type", "card_data"])
        live.note_recall(msg.group_id, msg.recalled_at.timestamp())
    return JsonResponse({"ok": True, "message": _serialize_message(msg, request.user, {})})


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
        cid = raw_card.get("id", "") if isinstance(raw_card, dict) else ""
        # 只取前端送來的編號，內容由伺服器自己查（見 _resolve_card）
        clean_card = _resolve_card(ctype, cid, request.user)
        if not clean_card:
            return JsonResponse({"ok": False, "error": "找不到要分享的項目"}, status=400)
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

    _mark_read(group, request.user, msg.id)
    return JsonResponse({"ok": True, "message": _serialize_message(msg, request.user, sticker_map)})


# ---------- 分享卡片：一律由伺服器依「類型＋編號」查出內容組成 ----------
# 不採用前端送來的網址、縮圖、標題，否則有人可以直接呼叫 API 塞 javascript: 連結給全大廳的人點

def _safe_url(u):
    """只允許站內路徑（/ 開頭）或 http(s) 網址，其他（javascript:、data: 等）一律清掉"""
    u = str(u or "").strip()
    if u.startswith("/") and not u.startswith("//"):
        return u
    if u.lower().startswith(("https://", "http://")):
        return u
    return ""


def _drama_item(w):
    cid = str(w.source_id) if w.source_id else f"w{w.id}"
    return {
        "id": cid,
        "title": w.title,
        "subtitle": f"{w.get_media_type_display()}" + (f"・{w.sort_key[:4]}/{w.sort_key[4:6]}" if len(w.sort_key) >= 6 else ""),
        "thumb": _safe_url(w.images[0]) if w.images else "",
        "url": f"/?tab=drama&work={cid}",
        "badge": "📺 追劇",
    }


def _find_work(cid):
    cid = str(cid or "")
    if cid.isdigit():
        return Work.objects.filter(source_id=int(cid)).first()
    if cid.startswith("w") and cid[1:].isdigit():
        return Work.objects.filter(pk=int(cid[1:])).first()
    return None


def _song_item(s, ctype):
    key = "audio" if ctype == "music" else "video"
    return {
        "id": s["id"],
        "title": s.get("title") or s.get("id", ""),
        "subtitle": "點擊直接播放" if ctype == "music" else "點擊觀看影片",
        "thumb": "",
        "url": _safe_url(s[key]),
        "badge": "🎵 音樂" if ctype == "music" else "🎬 影片",
    }


def _event_item(ev):
    name = ev.get("name", "")
    date_str = ev.get("start", "")
    if ev.get("end") and ev.get("end") != date_str:
        date_str = f"{date_str} ~ {ev.get('end')}"
    return {
        "id": f"ev:{name[:40]}",
        "title": name,
        "subtitle": "・".join(x for x in [date_str, ev.get("place", "")] if x),
        "thumb": "",
        "url": _safe_url(ev.get("url")) or "/?tab=events",
        "badge": f"🎪 {ev.get('type') or '動漫活動'}",
    }


def _plan_item(it):
    dt_text = it.date_time.astimezone(TAIPEI).strftime("%Y/%m/%d %H:%M") if it.date_time else "時間未定"
    return {
        "id": f"plan:{it.id}",
        "title": it.title,
        "subtitle": "・".join(x for x in [dt_text, it.location] if x),
        "thumb": "",
        # 用行程的分享連結：不在行程群組的人點了也能看，按「加入這個行程」就會收到提醒
        "url": reverse("planner:share", args=[it.share_token]),
        "badge": it.get_activity_type_display(),
    }


def _my_itineraries(user):
    return Itinerary.objects.filter(Q(creator=user) | Q(groups__members__user=user)).distinct()


def _resolve_card(ctype, cid, user):
    """依類型與編號查出要分享的卡片內容；查不到（或沒有權限）回傳 None"""
    cid = str(cid or "")
    if ctype == "drama":
        w = _find_work(cid)
        return _drama_item(w) if w else None
    if ctype in ("music", "video"):
        key = "audio" if ctype == "music" else "video"
        s = next((s for s in playlist_mod.get_playlist() if s.get("id") == cid and s.get(key)), None)
        return _song_item(s, ctype) if s else None
    if ctype == "event":
        if cid.startswith("plan:") and cid[5:].isdigit():
            it = _my_itineraries(user).filter(pk=int(cid[5:])).first()
            return _plan_item(it) if it else None
        if cid.startswith("ev:"):
            ev_list, _ = events_mod.get_events()
            ev = next((e for e in ev_list if f"ev:{e.get('name', '')[:40]}" == cid), None)
            return _event_item(ev) if ev else None
    return None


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
        items = [_drama_item(w) for w in qs.order_by("-sort_key", "title")[:20]]
    elif ctype in ("music", "video"):
        key = "audio" if ctype == "music" else "video"
        for s in playlist_mod.get_playlist():
            if not s.get(key):
                continue
            title = s.get("title") or s.get("id", "")
            if q and q not in title.lower() and q not in s.get("id", "").lower():
                continue
            items.append(_song_item(s, ctype))
            if len(items) >= 24:
                break
    elif ctype == "event":
        # 1) 北部動漫活動
        ev_list, _ = events_mod.get_events()
        for ev in ev_list:
            if q and q not in f"{ev.get('name', '')} {ev.get('ip', '')} {ev.get('place', '')}".lower():
                continue
            items.append(_event_item(ev))
            if len(items) >= 16:
                break
        # 2) 使用者參與的行程小幫手活動
        it_qs = _my_itineraries(request.user)
        if q:
            it_qs = it_qs.filter(Q(title__icontains=q) | Q(location__icontains=q))
        items += [_plan_item(it) for it in it_qs.order_by("-id")[:8]]

    return JsonResponse({"ok": True, "type": ctype, "items": items})


@login_required
@require_GET
def api_drama_card(request, cid):
    """聊天室裡點追劇卡片：直接在聊天室顯示這部作品（不用離開聊天室），可直接加入追劇"""
    from dramas.views import _my_ids, _works_qs, serialize

    w = _find_work(cid)
    if not w:
        return JsonResponse({"ok": False, "error": "劇庫裡找不到這部作品"}, status=404)
    w = _works_qs().get(pk=w.pk)
    data = serialize(w, _my_ids(request.user))
    data["drama_url"] = _drama_item(w)["url"]
    return JsonResponse({"ok": True, "work": data})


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
    if "hide_recalled" in payload:
        obj.hide_recalled = bool(payload["hide_recalled"])
    if "bg_id" in payload:
        obj.bg_id = str(payload["bg_id"])[:60]
    if "bg_opacity" in payload:
        try:
            obj.bg_opacity = max(10, min(80, int(payload["bg_opacity"])))
        except (TypeError, ValueError):
            pass
    obj.save()
    return JsonResponse({"ok": True, "settings": obj.to_dict()})
