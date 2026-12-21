"""定時提醒（Reminder）：到期判斷、設定頁"""
import json
from datetime import date, datetime, time, timedelta
from unittest import mock
from zoneinfo import ZoneInfo

from django.contrib.auth.models import User
from django.test import TestCase
from django.utils import timezone

from .models import PushSubscription, Reminder
from .schedule import send_due_custom

TPE = ZoneInfo("Asia/Taipei")
LONG_AGO = datetime(2026, 1, 1, tzinfo=TPE)


def tpe(y, mo, d, h, mi=0):
    return datetime(y, mo, d, h, mi, tzinfo=TPE)


class CustomReminderTests(TestCase):
    def setUp(self):
        self.alice = User.objects.create_user("alice", password="pw-alice-123")
        self.bob = User.objects.create_user("bob", password="pw-bob-123")
        PushSubscription.objects.create(user=self.alice, endpoint="https://push.example.com/alice", p256dh="k", auth="a")

    def make(self, **kw):
        data = {"user": self.alice, "name": "吃藥", "time": time(21, 0)} | kw
        r = Reminder.objects.create(**data)
        Reminder.objects.filter(pk=r.pk).update(updated_at=LONG_AGO)   # 很久以前就設定好了
        return r

    # ---------- 到期判斷 ----------
    @mock.patch("notifications.push.webpush")
    def test_daily_sent_once_with_message_or_name(self, webpush):
        self.make(message="記得飯後吃")
        self.make(name="追新番", time=time(21, 0))
        now = tpe(2026, 11, 5, 21, 0)
        self.assertEqual(send_due_custom(now), 2)
        bodies = sorted(json.loads(c.kwargs["data"])["body"] for c in webpush.call_args_list)
        self.assertEqual(bodies, ["記得飯後吃", "追新番"])   # 沒填訊息 → 用項目名稱
        titles = sorted(json.loads(c.kwargs["data"])["title"] for c in webpush.call_args_list)
        self.assertEqual(titles, ["⏰ 吃藥", "⏰ 追新番"])
        # 同一天再檢查不重複發；隔天同時間再發
        self.assertEqual(send_due_custom(tpe(2026, 11, 5, 21, 10)), 0)
        self.assertEqual(send_due_custom(tpe(2026, 11, 6, 21, 0)), 2)

    @mock.patch("notifications.push.webpush")
    def test_window_early_and_late(self, webpush):
        self.make(time=time(10, 0))
        self.assertEqual(send_due_custom(tpe(2026, 11, 5, 9, 59)), 0)   # 還早
        self.assertEqual(send_due_custom(tpe(2026, 11, 5, 9, 59) + timedelta(seconds=30)), 1)   # 提前 30 秒內可以發
        self.make(name="晚了", time=time(8, 0))
        self.assertEqual(send_due_custom(tpe(2026, 11, 5, 9, 59)), 0)   # 錯過超過 60 分鐘不補發

    @mock.patch("notifications.push.webpush")
    def test_weekly_only_on_chosen_days(self, webpush):
        day = tpe(2026, 11, 5, 20, 0)
        wd = day.weekday()
        self.make(repeat=Reminder.WEEKLY, weekdays=1 << ((wd + 1) % 7), time=time(20, 0))   # 只有明天那個星期
        self.assertEqual(send_due_custom(day), 0)
        self.make(name="今天", repeat=Reminder.WEEKLY, weekdays=(1 << wd) | (1 << ((wd + 3) % 7)), time=time(20, 0))
        self.assertEqual(send_due_custom(day), 1)

    @mock.patch("notifications.push.webpush")
    def test_disabled_and_created_after_time_not_sent(self, webpush):
        self.make(enabled=False)
        r = Reminder.objects.create(user=self.alice, name="剛建立", time=time(21, 0))
        Reminder.objects.filter(pk=r.pk).update(updated_at=tpe(2026, 11, 5, 21, 20))   # 21:20 才建立 21:00 的提醒
        self.assertEqual(send_due_custom(tpe(2026, 11, 5, 21, 30)), 0)
        webpush.assert_not_called()
        self.assertEqual(send_due_custom(tpe(2026, 11, 6, 21, 0)), 1)   # 隔天開始照常

    @mock.patch("notifications.push.webpush")
    def test_once_only_on_that_date(self, webpush):
        r = self.make(name="漫博開賣", repeat=Reminder.ONCE, date=date(2026, 11, 6), time=time(10, 0))
        self.assertEqual(send_due_custom(tpe(2026, 11, 5, 10, 0)), 0)   # 前一天不發
        self.assertEqual(send_due_custom(tpe(2026, 11, 6, 10, 0)), 1)
        r.refresh_from_db()
        self.assertTrue(r.is_done)
        self.assertEqual(send_due_custom(tpe(2026, 11, 7, 10, 0)), 0)   # 之後不再發
        self.assertEqual(r.schedule_text(), "2026/11/6（五）10:00・一次")

    @mock.patch("notifications.push.webpush")
    def test_tick_skips_database_until_something_is_due(self, webpush):
        def tick(at):
            with mock.patch("django.utils.timezone.now", return_value=at):
                return self.client.post("/notify/tick/", secure=True).json()

        self.make(time=time(21, 0))   # 建立時清掉快取
        self.assertEqual(tick(tpe(2026, 11, 5, 20, 0)), {"ok": True, "db": False})   # 第一次算出下一個是 21:00
        with self.assertNumQueries(0):
            self.assertEqual(tick(tpe(2026, 11, 5, 20, 58)), {"ok": True, "db": False})   # 之後不查資料庫
        res = tick(tpe(2026, 11, 5, 21, 0))
        self.assertEqual((res["db"], res["custom"]), (True, 1))
        self.assertEqual(webpush.call_count, 1)
        self.assertEqual(tick(tpe(2026, 11, 5, 21, 1))["db"], False)   # 發完重新算成隔天 21:00
        # 新增一個馬上要到的提醒 → 快取被清掉，下一次檢查就會發
        r = Reminder.objects.create(user=self.alice, name="臨時", time=time(21, 10))
        Reminder.objects.filter(pk=r.pk).update(updated_at=LONG_AGO)
        Reminder.objects.get(pk=r.pk).save(update_fields=["name"])   # 一般存檔會觸發清快取（update() 不會）
        Reminder.objects.filter(pk=r.pk).update(updated_at=LONG_AGO)
        res = tick(tpe(2026, 11, 5, 21, 10))
        self.assertEqual((res["db"], res["custom"]), (True, 1))

    def test_schedule_text(self):
        self.assertEqual(Reminder(time=time(8, 5)).schedule_text(), "每天 08:05")
        self.assertEqual(Reminder(repeat=Reminder.WEEKLY, weekdays=0b0010101, time=time(21, 0)).schedule_text(), "每週一、三、五 21:00")
        self.assertEqual(Reminder(repeat=Reminder.WEEKLY, weekdays=0b0011111, time=time(9, 0)).schedule_text(), "每個平日 09:00")

    # ---------- 設定頁 ----------
    def post(self, data, url="/notify/reminders/"):
        return self.client.post(url, data, secure=True)

    def test_page_requires_login(self):
        res = self.client.get("/notify/reminders/", secure=True)
        self.assertEqual(res.status_code, 302)

    def test_create_edit_toggle_delete(self):
        self.client.force_login(self.alice)
        self.assertEqual(self.client.get("/notify/reminders/", secure=True).status_code, 200)
        res = self.post({"op": "save", "name": "倒垃圾", "repeat": "weekly", "days": ["1", "3"], "time": "20:30", "message": "", "enabled": "on"})
        self.assertEqual(res.status_code, 302)
        self.assertContains(self.client.get(res["Location"], secure=True), "已新增「倒垃圾」：每週二、四 20:30")
        r = Reminder.objects.get(user=self.alice)
        self.assertEqual((r.repeat, r.weekday_list(), r.time, r.enabled), ("weekly", [1, 3], time(20, 30), True))
        # 修改成每天：星期清空
        self.post({"op": "save", "name": "倒垃圾", "repeat": "daily", "days": ["1"], "time": "19:00", "message": "垃圾車要來了", "enabled": "on"}, f"/notify/reminders/?edit={r.pk}")
        r.refresh_from_db()
        self.assertEqual((r.repeat, r.weekdays, r.time, r.message), ("daily", 0, time(19, 0), "垃圾車要來了"))
        self.assertEqual(Reminder.objects.count(), 1)
        # 停用、再啟用
        self.post({"op": "toggle", "id": r.pk})
        r.refresh_from_db()
        self.assertFalse(r.enabled)
        self.post({"op": "toggle", "id": r.pk})
        r.refresh_from_db()
        self.assertTrue(r.enabled)
        # 刪除
        self.post({"op": "delete", "id": r.pk})
        self.assertFalse(Reminder.objects.exists())

    def test_create_once_and_validation(self):
        self.client.force_login(self.alice)
        tomorrow = timezone.localdate() + timedelta(days=1)
        res = self.post({"op": "save", "name": "看展", "repeat": "once", "date": f"{tomorrow:%Y-%m-%d}", "time": "10:00", "enabled": "on"})
        self.assertEqual(res.status_code, 302)
        r = Reminder.objects.get(user=self.alice)
        self.assertEqual((r.repeat, r.date, r.weekdays), ("once", tomorrow, 0))
        # 沒選日期、日期已過
        res = self.post({"op": "save", "name": "x", "repeat": "once", "time": "10:00"})
        self.assertContains(res, "一次性提醒要選日期")
        yesterday = timezone.localdate() - timedelta(days=1)
        res = self.post({"op": "save", "name": "x", "repeat": "once", "date": f"{yesterday:%Y-%m-%d}", "time": "10:00"})
        self.assertContains(res, "這個時間已經過了")
        # 改成每天：日期清掉
        self.post({"op": "save", "name": "看展", "repeat": "daily", "date": f"{tomorrow:%Y-%m-%d}", "time": "10:00", "enabled": "on"}, f"/notify/reminders/?edit={r.pk}")
        r.refresh_from_db()
        self.assertIsNone(r.date)
        self.assertEqual(Reminder.objects.count(), 1)

    def test_validation(self):
        self.client.force_login(self.alice)
        res = self.post({"op": "save", "name": "", "repeat": "weekly", "time": "05:30"})
        self.assertEqual(res.status_code, 200)
        self.assertContains(res, "請輸入項目名稱")
        self.assertContains(res, "每週提醒至少要選一天")
        self.assertContains(res, "時間要在 06:00～22:59 之間")
        self.assertFalse(Reminder.objects.exists())

    def test_cannot_touch_others(self):
        r = self.make(user=self.bob)
        self.client.force_login(self.alice)
        self.assertEqual(self.post({"op": "delete", "id": r.pk}).status_code, 404)
        self.assertEqual(self.client.get(f"/notify/reminders/?edit={r.pk}", secure=True).status_code, 404)
        self.assertEqual(self.post({"op": "save", "name": "x", "repeat": "daily", "time": "10:00"}, f"/notify/reminders/?edit={r.pk}").status_code, 404)
        self.assertTrue(Reminder.objects.filter(pk=r.pk).exists())

    @mock.patch("notifications.push.webpush")
    def test_test_send(self, webpush):
        r = self.make(message="測試內容")
        self.client.force_login(self.alice)
        self.post({"op": "test", "id": r.pk})
        self.assertEqual(json.loads(webpush.call_args.kwargs["data"])["body"], "測試內容")


class CronWatchTests(TestCase):
    """網站醒來時，cron-job.org 的提醒檢查被自動停用就重新啟用"""

    def setUp(self):
        from django.core.cache import caches
        caches["chat"].clear()

    def test_only_checks_when_ticks_stopped(self):
        from . import cronwatch
        day = tpe(2026, 12, 21, 8, 0)
        with mock.patch.dict("os.environ", {"CRONJOB_API_KEY": ""}):
            self.assertFalse(cronwatch.should_check(day))   # 沒有金鑰（測試站、本機）什麼都不做
        with mock.patch.dict("os.environ", {"CRONJOB_API_KEY": "k"}):
            cronwatch.note_tick(day - timedelta(minutes=1))
            self.assertFalse(cronwatch.should_check(day))   # 排程正常在呼叫
            self.assertFalse(cronwatch.should_check(tpe(2026, 12, 21, 23, 30)))   # 夜間本來就不檢查
            self.assertFalse(cronwatch.should_check(tpe(2026, 12, 21, 6, 2)))     # 06:00 剛開始先等排程
            later = day + timedelta(minutes=10)
            self.assertTrue(cronwatch.should_check(later))    # 10 分鐘沒有 tick → 檢查
            self.assertFalse(cronwatch.should_check(later))   # 15 分鐘內不重複檢查

    def test_ensure_enabled(self):
        from . import cronwatch
        calls = []

        def fake(method, data=None):
            calls.append((method, data))
            return {"jobDetails": {"enabled": False}} if method == "GET" else {}

        with mock.patch.object(cronwatch, "_request", side_effect=fake):
            self.assertTrue(cronwatch.ensure_enabled())
        self.assertEqual(calls, [("GET", None), ("PATCH", {"job": {"enabled": True}})])
        with mock.patch.object(cronwatch, "_request", return_value={"jobDetails": {"enabled": True}}) as req:
            self.assertFalse(cronwatch.ensure_enabled())
            self.assertEqual(req.call_count, 1)
        with mock.patch.object(cronwatch, "_request", side_effect=OSError("network")):
            self.assertFalse(cronwatch.ensure_enabled())   # 網路錯誤不影響網站

    def test_tick_records_time_and_middleware_starts_check(self):
        from . import cronwatch
        self.client.post("/notify/tick/", secure=True)
        self.assertIsNotNone(caches_get())
        with mock.patch.object(cronwatch, "should_check", return_value=True), \
             mock.patch.object(cronwatch, "ensure_enabled") as ensure:
            self.client.get("/version.json", secure=True)
            for t in __import__("threading").enumerate():
                if t.name != "MainThread" and t.daemon:
                    t.join(2)
            ensure.assert_called_once()


def caches_get():
    from django.core.cache import caches
    from .cronwatch import LAST_TICK
    return caches["chat"].get(LAST_TICK)
