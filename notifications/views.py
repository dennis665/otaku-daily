import json

from django.contrib.auth.decorators import login_required
from django.http import JsonResponse
from django.views.decorators.cache import never_cache
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from .models import PushSubscription, WeatherBroadcast
from .push import get_keys, send_to_users
from . import cronwatch, gate
from .reminders import send_due_reminders
from .schedule import send_due_custom
from . import weather as wx
from .weather import send_due_weather


def _body(request):
    try:
        return json.loads(request.body or "{}")
    except ValueError:
        return {}


@login_required
@require_GET
@never_cache
def status(request):
    """推播公開金鑰與我已訂閱的裝置"""
    public, _ = get_keys()
    subs = request.user.push_subscriptions.order_by("-created_at")
    return JsonResponse({
        "public_key": public,
        "devices": [{"endpoint": s.endpoint, "label": s.device_label(), "created": s.created_at.strftime("%Y-%m-%d")} for s in subs],
        "weather": [{"id": b.pk, "name": b.name} for b in request.user.weather_broadcasts.order_by("id")],
        "weather_max": WeatherBroadcast.MAX,
    })


@login_required
@require_POST
def subscribe(request):
    data = _body(request)
    endpoint = data.get("endpoint") or ""
    keys = data.get("keys") or {}
    if not endpoint.startswith("https://") or not keys.get("p256dh") or not keys.get("auth"):
        return JsonResponse({"ok": False, "error": "訂閱資料不完整"}, status=400)
    PushSubscription.objects.update_or_create(endpoint=endpoint, defaults={
        "user": request.user, "p256dh": keys["p256dh"], "auth": keys["auth"],
        "user_agent": request.headers.get("User-Agent", "")[:300],
    })
    return JsonResponse({"ok": True})


@login_required
@require_POST
def unsubscribe(request):
    endpoint = _body(request).get("endpoint") or ""
    request.user.push_subscriptions.filter(endpoint=endpoint).delete()
    return JsonResponse({"ok": True})


@login_required
@require_POST
def test(request):
    """送一則測試通知到自己所有的裝置"""
    ok, failed = send_to_users([request.user], "🔔 Ukiyo 測試通知", "推播通知設定成功！之後行程提醒會這樣通知你。", url="/?tab=plan", tag="test")
    if not ok and not failed:
        return JsonResponse({"ok": False, "error": "這個帳號還沒有開啟通知的裝置"}, status=400)
    return JsonResponse({"ok": ok > 0, "sent": ok, "failed": failed})


# ---------- 🌦️ 每日天氣播報 ----------
@login_required
@require_POST
def weather_on(request):
    """新增播報地點 {name, lat, lng}（目前位置或「📌 我的地點」；最多 WeatherBroadcast.MAX 個），只存小數兩位的約略座標。
    帶 id 時改那一筆的位置。"""
    data = _body(request)
    coord = wx.valid_coord(data.get("lat"), data.get("lng"))
    if not coord:
        return JsonResponse({"ok": False, "error": "沒有拿到位置"}, status=400)
    name = " ".join(str(data.get("name") or "").split())[:20] or "目前位置"
    mine = request.user.weather_broadcasts
    fields = {"name": name, "lat": wx.round_coord(coord[0]), "lng": wx.round_coord(coord[1])}
    if data.get("id"):
        n = mine.filter(pk=data.get("id")).update(**fields)
        if not n:
            return JsonResponse({"ok": False, "error": "找不到這個播報地點"}, status=404)
        from . import gate
        gate.invalidate()   # update() 不會觸發 post_save
        return JsonResponse({"ok": True})
    if mine.count() >= WeatherBroadcast.MAX:
        return JsonResponse({"ok": False, "error": f"天氣播報最多 {WeatherBroadcast.MAX} 個地點"}, status=400)
    if mine.filter(name=name).exists():
        return JsonResponse({"ok": False, "error": f"「{name}」已經在播報了"}, status=400)
    WeatherBroadcast.objects.create(user=request.user, **fields)
    return JsonResponse({"ok": True})


@login_required
@require_POST
def weather_off(request):
    """刪除一個播報地點 {id}（沒給 id＝全部刪除），伺服器上不留位置"""
    data = _body(request)
    mine = request.user.weather_broadcasts.all()
    if data.get("id"):
        mine = mine.filter(pk=data.get("id"))
    for b in mine:
        b.delete()   # 逐筆刪除，觸發 post_delete 清快取
    return JsonResponse({"ok": True})


@login_required
@require_POST
def weather_test(request):
    """馬上播報一次（位置不會存下來）。
    手機會先自己向 Open-Meteo 查好，把逐時資料 {hourly} 一起送來（伺服器的共用 IP 常被 Open-Meteo 擋）；
    沒有的話伺服器用 {lat, lng} 自己查（Open-Meteo，失敗改 MET Norway）"""
    data = _body(request)
    name = " ".join(str(data.get("name") or "").split())[:20]
    label = f"天氣・{name}" if name else "現在位置天氣"
    if not request.user.push_subscriptions.exists():
        return JsonResponse({"ok": False, "error": "這個帳號還沒有開啟通知的裝置"}, status=400)
    hourly = wx.clean_hourly(data.get("hourly"))
    try:
        if hourly:
            title, body = wx.compose({"hourly": hourly}, label=label)
        else:
            coord = wx.valid_coord(data.get("lat"), data.get("lng"))
            if not coord:
                return JsonResponse({"ok": False, "error": "沒有拿到位置"}, status=400)
            title, body = wx.compose(wx.fetch(*coord, hours=12), label=label)
    except Exception:
        wx.logger.exception("測試播報查詢天氣失敗")
        return JsonResponse({"ok": False, "error": "兩個天氣來源都查不到，請稍後再試"}, status=502)
    ok, failed = send_to_users([request.user], title, body, url=wx.URL, tag="weather-test")
    return JsonResponse({"ok": ok > 0, "sent": ok, "failed": failed, "title": title, "body": body})


@csrf_exempt
@require_http_methods(["GET", "POST"])
@never_cache
def tick(request):
    """外部排程每分鐘呼叫：發送到期的行程提醒、定時提醒與每日天氣播報。只會發「已經到期、還沒發過」的提醒，重複呼叫不會重複發送，所以不需要密碼。
    還沒有提醒快到時不查資料庫（見 gate.py），回應的 db=false。"""
    cronwatch.note_tick()
    if not gate.should_check():
        return JsonResponse({"ok": True, "db": False})
    sent = {"reminders": send_due_reminders(), "custom": send_due_custom(), "weather": send_due_weather()}
    gate.refresh()
    return JsonResponse({"ok": True, "db": True, **sent})


# ---------- 定時提醒設定頁 ----------
from urllib.parse import urlencode   # noqa: E402

from django.shortcuts import get_object_or_404, redirect, render   # noqa: E402
from django.urls import reverse   # noqa: E402

from .forms import ReminderForm   # noqa: E402
from .models import Reminder   # noqa: E402
from .schedule import HINT, MAX_PER_USER   # noqa: E402

# 操作結果用網址參數帶回（loader.js 背景送出表單後會重新開導向的網址，Django messages 會在第一次讀取時就被用掉）
NOTICES = {
    "added": (True, "已新增「{n}」：{w}"), "updated": (True, "已更新「{n}」：{w}"),
    "enabled": (True, "已啟用「{n}」"), "disabled": (True, "已停用「{n}」"), "deleted": (True, "已刪除「{n}」"),
    "tested": (True, "已傳送測試通知到 {w} 台裝置"),
    "nodevice": (False, "這個帳號還沒有開啟通知的裝置，請先到首頁右上角選單的「🔔 通知設定」開啟"),
    "full": (False, f"每人最多 {MAX_PER_USER} 個提醒"),
}


def _back(code, name="", when=""):
    return redirect(f"{reverse('notifications:reminders')}?{urlencode({'m': code, 'n': name, 'w': when})}")


@login_required
def reminders(request):
    """定時提醒：列出、新增、修改（?edit=<編號>）、啟用／停用、刪除、試發"""
    mine = request.user.reminders.all()
    editing = None
    if request.GET.get("edit"):
        editing = get_object_or_404(Reminder, pk=request.GET["edit"], user=request.user)
    if request.method == "POST":
        op = request.POST.get("op", "save")
        if op != "save":
            r = get_object_or_404(Reminder, pk=request.POST.get("id"), user=request.user)
            if op == "toggle":
                r.enabled = not r.enabled
                r.save(update_fields=["enabled", "updated_at"])
                return _back("enabled" if r.enabled else "disabled", r.name)
            if op == "delete":
                r.delete()
                return _back("deleted", r.name)
            if op == "test":
                ok, _ = send_to_users([request.user], f"⏰ {r.name}", r.body(), url="/notify/reminders/", tag=f"reminder-{r.pk}")
                return _back("tested", r.name, ok) if ok else _back("nodevice")
            return redirect("notifications:reminders")
        if editing is None and mine.count() >= MAX_PER_USER:
            return _back("full")
        form = ReminderForm(request.POST, instance=editing or Reminder(user=request.user))
        if form.is_valid():
            r = form.save()
            return _back("updated" if editing else "added", r.name, r.schedule_text())
    else:
        form = ReminderForm(instance=editing) if editing else ReminderForm(initial={"repeat": Reminder.DAILY, "enabled": True})
    notice = None
    if request.GET.get("m") in NOTICES:
        good, text = NOTICES[request.GET["m"]]
        notice = {"ok": good, "text": text.format(n=request.GET.get("n", "")[:40], w=request.GET.get("w", "")[:40])}
    return render(request, "notifications/reminders.html", {
        "items": mine, "form": form, "editing": editing, "hint": HINT, "notice": notice,
        "has_device": request.user.push_subscriptions.exists(),
        "full": editing is None and mine.count() >= MAX_PER_USER, "max": MAX_PER_USER,
    })
