from datetime import datetime, timedelta
from unittest import mock
from zoneinfo import ZoneInfo

from django.contrib.auth.models import User
from django.core.cache import caches
from django.test import TestCase

from . import gate
from .models import PushSubscription, WeatherBroadcast
from .weather import compose, send_due_weather

TPE = ZoneInfo("Asia/Taipei")


def tpe(y, mo, d, h, mi=0):
    return datetime(y, mo, d, h, mi, tzinfo=TPE)


def forecast(probs, temps=None, code=3, start=6):
    n = len(probs)
    return {"hourly": {
        "time": [f"2026-12-22T{start + i:02d}:00" for i in range(n)],
        "temperature_2m": temps or [15 + i * 0.5 for i in range(n)],
        "precipitation_probability": probs,
        "weather_code": [code] * n,
    }}


class ComposeTests(TestCase):
    def test_umbrella_when_any_hour_reaches_40(self):
        title, body = compose(forecast([10, 20, 30, 45, 80, 10], temps=[14.6, 15, 16, 18.4, 17, 16]))
        self.assertEqual(title, "🌦️ 今日天氣：要帶傘 ☂️")
        self.assertIn("現在 15°C ☁️ 陰", body)
        self.assertIn("15～18°C", body)
        self.assertIn("最高降雨機率 80%，9 點起可能下雨", body)

    def test_no_umbrella(self):
        title, body = compose(forecast([0, 10, 30], code=0))
        self.assertEqual(title, "🌦️ 今日天氣：不用帶傘")
        self.assertIn("☀️ 晴", body)
        self.assertIn("最高降雨機率 30%", body)

    def test_raining_now(self):
        title, body = compose(forecast([20, 10], code=63), label="現在位置天氣")
        self.assertEqual(title, "🌦️ 現在位置天氣：要帶傘 ☂️")
        self.assertIn("現在正在下", body)

    def test_empty_raises(self):
        with self.assertRaises(ValueError):
            compose({"hourly": {}})


class BroadcastTests(TestCase):
    def setUp(self):
        caches["chat"].clear()
        self.alice = User.objects.create_user("alice", password="pw-alice-123")
        self.bob = User.objects.create_user("bob", password="pw-bob-123")
        PushSubscription.objects.create(user=self.alice, endpoint="https://push.example.com/a", p256dh="k", auth="a")

    def post(self, url, data=None):
        return self.client.post(url, data or {}, content_type="application/json")

    def test_on_stores_rounded_location_up_to_two_and_off_deletes(self):
        self.client.force_login(self.alice)
        self.assertEqual(self.post("/notify/api/weather/on/", {"lat": "x"}).status_code, 400)
        self.assertTrue(self.post("/notify/api/weather/on/", {"lat": 25.047812, "lng": 121.517054}).json()["ok"])
        b = WeatherBroadcast.objects.get(user=self.alice)
        self.assertEqual((str(b.lat), str(b.lng), b.name), ("25.05", "121.52", "目前位置"))   # 只留約 1 公里
        self.assertEqual(self.post("/notify/api/weather/on/", {"lat": 24.1, "lng": 120.68}).status_code, 400)   # 同名
        self.assertTrue(self.post("/notify/api/weather/on/", {"name": "公司", "lat": 24.1, "lng": 120.68}).json()["ok"])
        r = self.post("/notify/api/weather/on/", {"name": "老家", "lat": 23, "lng": 120.2})
        self.assertEqual(r.status_code, 400)   # 最多 2 個
        self.assertIn("最多 2 個", r.json()["error"])
        st = self.client.get("/notify/api/status/").json()
        self.assertEqual([w["name"] for w in st["weather"]], ["目前位置", "公司"])
        self.post("/notify/api/weather/on/", {"id": b.pk, "name": "家", "lat": 25.1, "lng": 121.6})   # 改位置
        b.refresh_from_db()
        self.assertEqual((b.name, str(b.lat)), ("家", "25.10"))
        self.post("/notify/api/weather/off/", {"id": b.pk})
        self.assertEqual(list(WeatherBroadcast.objects.values_list("name", flat=True)), ["公司"])
        self.client.force_login(self.bob)
        self.post("/notify/api/weather/off/", {"id": WeatherBroadcast.objects.get().pk})   # 不能刪別人的
        self.assertEqual(WeatherBroadcast.objects.count(), 1)

    def test_requires_login(self):
        self.assertEqual(self.post("/notify/api/weather/on/", {"lat": 25, "lng": 121}).status_code, 302)
        self.assertFalse(WeatherBroadcast.objects.exists())

    @mock.patch("notifications.push.webpush")
    @mock.patch("notifications.weather.fetch", return_value=forecast([50] * 12))
    def test_test_sends_now_without_saving(self, fetch, webpush):
        self.client.force_login(self.alice)
        r = self.post("/notify/api/weather/test/", {"lat": 25.04, "lng": 121.51}).json()
        self.assertTrue(r["ok"])
        self.assertIn("現在位置天氣", r["title"])
        self.assertEqual(webpush.call_count, 1)
        self.assertFalse(WeatherBroadcast.objects.exists())
        self.client.force_login(self.bob)   # 沒有裝置
        self.assertEqual(self.post("/notify/api/weather/test/", {"lat": 25.04, "lng": 121.51}).status_code, 400)

    @mock.patch("notifications.push.webpush")
    @mock.patch("notifications.weather.fetch")
    def test_test_uses_phone_data_without_server_fetch(self, fetch, webpush):
        self.client.force_login(self.alice)
        hourly = forecast([10, 60, 20])["hourly"]
        r = self.post("/notify/api/weather/test/", {"name": "公司", "hourly": hourly}).json()
        self.assertTrue(r["ok"])
        self.assertEqual(r["title"], "🌦️ 天氣・公司：要帶傘 ☂️")
        fetch.assert_not_called()
        bad = {"time": ["x"], "temperature_2m": ["hot"]}
        self.assertEqual(self.post("/notify/api/weather/test/", {"hourly": bad}).status_code, 400)   # 資料不對又沒位置

    @mock.patch("notifications.weather.fetch_met", return_value=forecast([None] * 3) | {"source": "met"})
    @mock.patch("notifications.weather.fetch_open_meteo", side_effect=OSError("HTTP Error 429"))
    def test_fetch_falls_back_to_met_norway(self, om, met):
        from .weather import fetch
        data = fetch(25.05, 121.52)
        self.assertEqual(data["source"], "met")
        om.assert_called_once()

    def test_compose_with_rain_amount_only(self):
        d = forecast([None, None, None], code=3)
        d["hourly"]["precipitation"] = [0, 0.4, 1.2]
        title, body = compose(d)
        self.assertIn("要帶傘", title)
        self.assertIn("預估雨量共 1.6 毫米，7 點起可能下雨", body)
        d["hourly"]["precipitation"] = [0, 0, 0]
        self.assertIn("不用帶傘", compose(d)[0])

    def test_met_symbol_codes(self):
        from .weather import _met_code
        self.assertEqual(_met_code("heavyrainshowersandthunder_day"), 95)
        self.assertEqual(_met_code("lightrainshowers_night"), 80)
        self.assertEqual(_met_code("partlycloudy_day"), 2)
        self.assertEqual(_met_code("cloudy"), 3)
        self.assertEqual(_met_code("lightrain"), 61)

    @mock.patch("notifications.push.webpush")
    @mock.patch("notifications.weather.fetch", return_value=forecast([0] * 16))
    def test_two_places_two_notifications(self, fetch, webpush):
        WeatherBroadcast.objects.create(user=self.alice, name="家", lat="25.05", lng="121.52")
        WeatherBroadcast.objects.create(user=self.alice, name="公司", lat="24.15", lng="120.68")
        self.assertEqual(send_due_weather(tpe(2026, 12, 22, 6, 0)), 2)
        self.assertEqual(fetch.call_count, 2)
        titles = [__import__("json").loads(c.kwargs["data"])["title"] for c in webpush.call_args_list]
        self.assertEqual(sorted(titles), ["🌦️ 今日天氣・公司：不用帶傘", "🌦️ 今日天氣・家：不用帶傘"])

    @mock.patch("notifications.push.webpush")
    @mock.patch("notifications.weather.fetch", return_value=forecast([0] * 16))
    def test_daily_send_window_and_once(self, fetch, webpush):
        WeatherBroadcast.objects.create(user=self.alice, lat="25.05", lng="121.52")
        WeatherBroadcast.objects.create(user=self.bob, lat="25.05", lng="121.52")   # 同一位置只查一次
        self.assertEqual(send_due_weather(tpe(2026, 12, 22, 5, 50)), 0)   # 還沒到
        self.assertEqual(send_due_weather(tpe(2026, 12, 22, 6, 0)), 2)
        self.assertEqual(fetch.call_count, 1)
        self.assertEqual(webpush.call_count, 1)   # bob 沒有裝置
        self.assertEqual(send_due_weather(tpe(2026, 12, 22, 6, 1)), 0)    # 同一天不重複
        self.assertEqual(send_due_weather(tpe(2026, 12, 23, 8, 5)), 0)    # 08:00 以後才醒就不補發
        self.assertEqual(send_due_weather(tpe(2026, 12, 24, 6, 55)), 2)   # 06:00 沒醒、06:55 醒來仍會發

    @mock.patch("notifications.push.webpush")
    @mock.patch("notifications.weather.fetch", side_effect=OSError("down"))
    def test_fetch_failure_retries_next_tick(self, fetch, webpush):
        WeatherBroadcast.objects.create(user=self.alice, lat="25.05", lng="121.52")
        self.assertEqual(send_due_weather(tpe(2026, 12, 22, 6, 0)), 0)
        self.assertIsNone(WeatherBroadcast.objects.get().last_sent_for)
        fetch.side_effect = None
        fetch.return_value = forecast([0] * 16)
        self.assertEqual(send_due_weather(tpe(2026, 12, 22, 6, 1)), 1)

    def test_gate_wakes_db_at_six(self):
        self.assertFalse(gate.should_check(tpe(2026, 12, 22, 5, 59)))
        WeatherBroadcast.objects.create(user=self.alice, lat="25.05", lng="121.52")   # 存檔清掉快取
        self.assertFalse(gate.should_check(tpe(2026, 12, 22, 5, 58)))
        self.assertTrue(gate.should_check(tpe(2026, 12, 22, 6, 0)))
        WeatherBroadcast.objects.update(last_sent_for=tpe(2026, 12, 22, 6).date())
        gate.refresh(tpe(2026, 12, 22, 6, 1))
        self.assertFalse(gate.should_check(tpe(2026, 12, 22, 6, 1)))
        self.assertTrue(gate.should_check(tpe(2026, 12, 23, 6, 0) - timedelta(seconds=20)))


class PlaceApiTests(TestCase):
    def setUp(self):
        self.alice = User.objects.create_user("alice", password="pw-alice-123")
        self.bob = User.objects.create_user("bob", password="pw-bob-123")

    def post(self, url, data=None):
        return self.client.post(url, data or {}, content_type="application/json")

    def test_add_list_limit_delete(self):
        from player.models import Place
        self.client.force_login(self.alice)
        self.assertEqual(self.post("/api/places/", {"name": "", "lat": 25, "lng": 121}).status_code, 400)
        self.assertEqual(self.post("/api/places/", {"name": "家", "lat": 99, "lng": 121}).status_code, 400)
        r = self.post("/api/places/", {"name": " 家 ", "lat": 25.0478123, "lng": 121.5170456}).json()
        self.assertEqual((r["place"]["name"], r["place"]["lat"], r["place"]["lng"]), ("家", 25.0478, 121.517))
        self.assertEqual(self.post("/api/places/", {"name": "家", "lat": 25, "lng": 121}).status_code, 400)   # 同名
        for i in range(4):
            self.assertEqual(self.post("/api/places/", {"name": f"地點{i}", "lat": 24, "lng": 120}).status_code, 200)
        r = self.post("/api/places/", {"name": "第六個", "lat": 24, "lng": 120})
        self.assertEqual(r.status_code, 400)
        self.assertIn("最多記 5 個", r.json()["error"])
        data = self.client.get("/api/places/").json()
        self.assertEqual((len(data["places"]), data["max"]), (5, 5))
        pk = data["places"][0]["id"]
        self.client.force_login(self.bob)
        self.assertEqual(self.client.get("/api/places/").json()["places"], [])
        self.assertEqual(self.post(f"/api/places/{pk}/delete/").status_code, 404)   # 不能刪別人的
        self.client.force_login(self.alice)
        self.assertTrue(self.post(f"/api/places/{pk}/delete/").json()["ok"])
        self.assertEqual(Place.objects.filter(user=self.alice).count(), 4)

    def test_requires_login(self):
        self.assertEqual(self.client.get("/api/places/").status_code, 302)
