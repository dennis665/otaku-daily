import json
import re

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings

from .models import Playlist, UserPrefs

User = get_user_model()


class PrefsAndPlaylistTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("amy", password="pw-123456")
        self.other = User.objects.create_user("bob", password="pw-123456")
        self.client.force_login(self.user)

    def post(self, url, data):
        return self.client.post(url, json.dumps(data), content_type="application/json")

    def test_hide_tabs(self):
        res = self.post("/api/prefs/", {"hidden_tabs": ["video", "music", "bogus"]})
        self.assertEqual(res.json()["hidden_tabs"], ["video"])   # 音樂固定顯示、未知的忽略
        self.assertEqual(UserPrefs.hidden_for(self.user), ["video"])
        html = self.client.get("/").content.decode()
        self.assertIn('data-tab="video" role="tab" hidden', html)
        self.assertNotIn('data-tab="events" role="tab" hidden', html)
        self.post("/api/prefs/", {"hidden_tabs": []})
        self.assertEqual(UserPrefs.hidden_for(self.user), [])

    def test_playlist_crud(self):
        res = self.post("/api/playlists/", {"name": "  通勤  必聽 ", "songs": ["a", "a", "b"]})
        p = res.json()["playlist"]
        self.assertEqual((p["name"], p["songs"]), ("通勤 必聽", ["a", "b"]))
        self.assertEqual(self.post("/api/playlists/", {"name": "通勤 必聽"}).status_code, 400)   # 同名
        self.assertEqual(self.post("/api/playlists/", {"name": " "}).status_code, 400)
        url = f"/api/playlists/{p['id']}/"
        self.assertEqual(self.post(url, {"add": "c"}).json()["playlist"]["songs"], ["a", "b", "c"])
        self.assertEqual(self.post(url, {"add": "a"}).json()["playlist"]["songs"], ["a", "b", "c"])   # 不重複
        self.assertEqual(self.post(url, {"remove": "b"}).json()["playlist"]["songs"], ["a", "c"])
        self.assertEqual(self.post(url, {"name": "睡前"}).json()["playlist"]["name"], "睡前")
        self.assertEqual(len(self.client.get("/api/playlists/").json()["playlists"]), 1)
        self.post(f"{url}delete/", {})
        self.assertFalse(Playlist.objects.exists())

    def test_video_playlist(self):
        a = self.post("/api/playlists/", {"name": "通勤", "songs": ["a", "b"]}).json()["playlist"]
        self.assertEqual(a["kind"], "audio")
        # 影片歌單和音樂歌單各自獨立，名稱可以相同（一鍵複製時沿用音樂歌單的名稱）
        v = self.post("/api/playlists/", {"name": "通勤", "kind": "video", "songs": ["b"]}).json()["playlist"]
        self.assertEqual((v["kind"], v["songs"]), ("video", ["b"]))
        self.assertEqual(self.post("/api/playlists/", {"name": "通勤", "kind": "video"}).status_code, 400)
        self.assertEqual(self.post("/api/playlists/", {"name": "x", "kind": "bogus"}).status_code, 400)
        # 重新複製：整份換掉
        res = self.post(f"/api/playlists/{v['id']}/", {"songs": ["a", "b", "a"]}).json()["playlist"]
        self.assertEqual(res["songs"], ["a", "b"])
        self.assertEqual(sorted(p["kind"] for p in self.client.get("/api/playlists/").json()["playlists"]), ["audio", "video"])

    def test_cannot_touch_others_playlist(self):
        p = Playlist.objects.create(user=self.other, name="bob 的歌")
        self.assertEqual(self.post(f"/api/playlists/{p.id}/", {"add": "x"}).status_code, 404)
        self.assertEqual(self.post(f"/api/playlists/{p.id}/delete/", {}).status_code, 404)
        self.assertEqual(self.client.get("/api/playlists/").json()["playlists"], [])


class EventsRefreshTests(TestCase):
    def test_force_refresh_rereads_sheet_but_not_too_often(self):
        from unittest import mock

        from player import events as ev
        ev._cache.update(data=None, timestamp=0.0, retry_at=0.0)
        with mock.patch.object(ev, "fetch_csv", return_value="") as fetch, \
                mock.patch.object(ev, "parse_events", side_effect=[[{"n": 1}], [{"n": 2}], [{"n": 3}]]):
            self.assertEqual(ev.get_events()[0], [{"n": 1}])
            self.assertEqual(ev.get_events()[0], [{"n": 1}])            # 一般讀取用快取
            self.assertEqual(ev.get_events(force=True)[0], [{"n": 1}])  # 剛讀過不到 60 秒，不重讀
            ev._cache["timestamp"] -= 61
            self.assertEqual(ev.get_events(force=True)[0], [{"n": 2}])  # 超過 60 秒，手動重新整理會重讀
            self.assertEqual(fetch.call_count, 2)
            self.assertTrue(ev.fetched_at())


class EventsMapTests(TestCase):
    """🗺️ 活動地圖：試算表「座標」欄轉成 lat／lng，地圖分頁可在分頁設定開關"""

    CSV = (
        "類型,活動名稱,作品/IP,地點,開始日,結束日,摘要,來源連結,首次收錄,最後確認,座標\n"
        '展覽,華山展,X,台北市 華山1914,2026-12-01,2027-01-01,,https://a.tw,,,"25.0446, 121.5292"\n'
        "快閃店,全形逗號,X,台北,2026-12-01,,,,,,25.0421，121.5082\n"
        "電影,全台電影,X,全台戲院,2026-12-01,,,,,,\n"
        "其他,填錯欄位,X,台北,2026-12-01,,,,,,台北市\n"
        'X,超出台灣,X,東京,2026-12-01,,,,,,"35.68, 139.76"\n'
        'X,經緯度顛倒,X,台北,2026-12-01,,,,,,"121.5292, 25.0446"\n'
    )

    def test_parse_coordinates(self):
        from player.events import parse_events
        ev = {e["name"]: e for e in parse_events(self.CSV)}
        self.assertEqual((ev["華山展"]["lat"], ev["華山展"]["lng"]), (25.0446, 121.5292))
        self.assertEqual((ev["全形逗號"]["lat"], ev["全形逗號"]["lng"]), (25.0421, 121.5082))
        for name in ("全台電影", "填錯欄位", "超出台灣", "經緯度顛倒"):
            self.assertIsNone(ev[name]["lat"], name)
            self.assertIsNone(ev[name]["lng"], name)
        self.assertNotIn("coord", ev["華山展"])

    def test_old_sheet_without_coordinate_column(self):
        from player.events import parse_events
        old = "類型,活動名稱,地點\n展覽,舊表格,台北\n"
        e = parse_events(old)[0]
        self.assertIsNone(e["lat"])

    def test_api_returns_coordinates(self):
        from unittest import mock

        from player import events as ev
        user = User.objects.create_user("map", password="pw-123456")
        self.client.force_login(user)
        ev._cache.update(data=None, timestamp=0.0, retry_at=0.0)
        with mock.patch.object(ev, "fetch_csv", return_value=self.CSV):
            data = self.client.get("/api/events/").json()
        ev._cache.update(data=None, timestamp=0.0, retry_at=0.0)
        hua = next(e for e in data["events"] if e["name"] == "華山展")
        self.assertEqual((hua["lat"], hua["lng"]), (25.0446, 121.5292))

    def test_map_tab_toggle(self):
        from .models import HIDEABLE_TABS
        self.assertIn("map", HIDEABLE_TABS)
        user = User.objects.create_user("map2", password="pw-123456")
        self.client.force_login(user)
        html = self.client.get("/").content.decode()
        self.assertIn('data-tab="map" role="tab" hidden', html)        # 新帳號預設只開音樂
        self.assertIn('id="panel-map"', html)
        self.assertRegex(html, r'data-leaflet-js="/static/vendor/leaflet/leaflet[.\w]*\.js"')
        self.assertRegex(html, r'src="/static/js/map[.\w]*\.js"')
        for el_id in ("mp-full", "mp-full-close", "mp-full-btn", "mp-search-btn", "mp-q", "mp-mode", "mp-days", "mp-chain", "mp-ctrl"):   # ⛶ 全畫面與 🔍 搜尋
            self.assertIn(f'id="{el_id}"', html)
        res = self.client.post("/api/prefs/", json.dumps({"hidden_tabs": []}), content_type="application/json")
        self.assertNotIn("map", res.json()["hidden_tabs"])
        self.assertNotIn('data-tab="map" role="tab" hidden', self.client.get("/").content.decode())

    def test_snapshot_has_coordinates(self):
        from player.events import load_snapshot
        snap = load_snapshot()
        self.assertTrue(snap)
        self.assertTrue(all("lat" in e and "lng" in e for e in snap))
        self.assertTrue(any(e["lat"] for e in snap))


class PlaylistFormatTests(TestCase):
    def test_m4a_preferred_over_mp3_and_video_kept(self):
        from player.playlist import build_playlist
        songs = build_playlist(["A.mp3", "A.m4a", "A.mp4", "B.mp3", "B.mp4", "C.m4a", "D.txt"])
        by = {s["id"]: s for s in songs}
        self.assertTrue(by["A"]["audio"].endswith("A.m4a"))
        self.assertTrue(by["A"]["video"].endswith("A.mp4"))
        self.assertTrue(by["B"]["audio"].endswith("B.mp3"))
        self.assertTrue(by["C"]["audio"].endswith("C.m4a"))
        self.assertIsNone(by["C"]["video"])
        self.assertNotIn("D", by)
        # 順序反過來也一樣用 .m4a
        self.assertTrue(build_playlist(["A.m4a", "A.mp3"])[0]["audio"].endswith("A.m4a"))


class SongAliasTests(TestCase):
    def test_removed_duplicate_resolves_to_kept_song(self):
        from player.playlist import resolve_song
        from player.views import _pl_json
        self.assertEqual(resolve_song("膽大黨2"), "膽大黨 第二季")
        self.assertEqual(resolve_song("葬送的芙莉蓮"), "葬送的芙莉蓮")
        user = User.objects.create_user("cat", password="pw-123456")
        p = Playlist.objects.create(user=user, name="x", songs=["膽大黨2", "膽大黨 第二季", "A"])
        self.assertEqual(_pl_json(p)["songs"], ["膽大黨 第二季", "A"])


class RenamedSongTests(TestCase):
    def test_renamed_song_maps_old_name_and_url(self):
        from unittest import mock

        from player import playlist as pl
        with mock.patch.object(pl, "get_playlist", return_value=[{"id": "幸運☆星 OP", "audio": pl._raw_url("幸運☆星 OP.m4a")}]):
            m = pl.alias_map()
            self.assertEqual(m["ids"]["幸運星"], "幸運☆星 OP")
            self.assertEqual(m["urls"][pl._raw_url("幸運星.m4a")], pl._raw_url("幸運☆星 OP.m4a"))
            self.assertEqual(pl.audio_urls()["幸運星"], pl._raw_url("幸運☆星 OP.m4a"))
        self.assertEqual(pl.resolve_song("幸運星"), "幸運☆星 OP")


class GuideTests(TestCase):
    """📖 功能介紹頁：要登入；截圖與影片從卡面庫讀，影片支援分段讀取（iPhone 播影片需要）"""
    def setUp(self):
        from . import views
        views._media_cache = views._MediaCache()
        self.user = get_user_model().objects.create_user("guide", password="pw-123456")

    def test_login_required(self):
        self.assertEqual(self.client.get("/guide/").status_code, 302)
        self.assertEqual(self.client.get("/guide/media/s-music.webp").status_code, 302)

    def test_page_and_media(self):
        from unittest import mock
        self.client.force_login(self.user)
        self.assertContains(self.client.get("/guide/"), "功能介紹")
        data = bytes(range(256)) * 4   # 1024 bytes
        with mock.patch("gacha.cards.read_file", return_value=data) as rf:
            r = self.client.get("/guide/media/v-music.mp4", HTTP_RANGE="bytes=10-19")
            self.assertEqual(r.status_code, 206)
            self.assertEqual(r["Content-Range"], "bytes 10-19/1024")
            self.assertEqual(r.content, data[10:20])
            r = self.client.get("/guide/media/v-music.mp4", HTTP_RANGE="bytes=-4")
            self.assertEqual(r.content, data[-4:])
            r = self.client.get("/guide/media/v-music.mp4")
            self.assertEqual((r.status_code, len(r.content), r["Accept-Ranges"]), (200, 1024, "bytes"))
            self.assertEqual(self.client.get("/guide/media/s-music.webp")["Content-Type"], "image/webp")
            rf.assert_any_call("guide/v-music.mp4")
        self.assertEqual(self.client.get("/guide/media/..%2Fsecret.webp").status_code, 404)
        self.assertEqual(self.client.get("/guide/media/x.exe").status_code, 404)


class SongMetaTests(TestCase):
    """音樂／影片清單的作品、季度、類別：看劇庫主題曲連結對應作品，類別看歌名與長度"""
    def test_annotate(self):
        from unittest import mock

        from dramas.models import Airing, Franchise, Work
        from player import songmeta
        songmeta._cache["works"] = None
        fr = Franchise.objects.create(name="測試系列")
        url = "https://raw.githubusercontent.com/x/y/main/video/"
        w = Work.objects.create(source_id=901, title="測試動畫 第二季", franchise=fr,
                                mp3_links=[{"title": "a", "url": url + "測試動畫2.mp3"}, {"title": "b", "url": url + "測試動畫1.mp3"}])
        Airing.objects.create(work=w, kind="SEASON", label="2025年7月新番", year=2025, month=7)
        Work.objects.create(source_id=902, title="另一部", mp3_links=[{"title": "c", "url": url + "另一部%20ED.mp3"}])
        meta = {"sec": {"測試動畫1": 90, "測試動畫2": 89, "另一部 ED": 240}, "work": {}, "kind": {}}
        songs = [{"id": n, "title": n, "audio": "x", "video": None} for n in ["另一部 ED", "測試動畫1", "測試動畫2", "米津玄師 - Lemon"]]
        with mock.patch.object(songmeta, "_meta", return_value=meta):
            rows = {r["id"]: r for r in songmeta.annotate(songs)}
        self.assertEqual(rows["測試動畫1"]["name"], "測試動畫 第二季 TV片頭曲 ①")   # 編號照檔名結尾數字
        self.assertEqual(rows["測試動畫2"]["label"], "TV片頭曲 ②")
        self.assertEqual(rows["測試動畫1"]["sub"], "測試系列・2025年7月新番")
        self.assertIn("2025年7月新番", rows["測試動畫1"]["tags"])
        self.assertEqual(rows["另一部 ED"]["label"], "完整ED")   # 240 秒＝完整版
        self.assertEqual(rows["米津玄師 - Lemon"]["name"], "米津玄師 - Lemon")
        self.assertNotIn("label", rows["米津玄師 - Lemon"])
        self.assertEqual(songs[1]["title"], "測試動畫1")   # 原清單不被改動
        songmeta._cache["works"] = None


class SongRequestTests(TestCase):
    """🙋 歌曲投稿：檢查欄位、只能收回自己未處理的、處理狀態看 song_meta.json、缺歌清單只在測試站"""
    def setUp(self):
        from unittest import mock
        self.user = get_user_model().objects.create_user("req", password="pw-123456")
        self.client.force_login(self.user)
        patcher = mock.patch("player.views.youtube_seconds", return_value=0)   # 測試不連 YouTube
        self.yt = patcher.start()
        self.addCleanup(patcher.stop)

    def test_video_length_limit(self):
        r = self.post(sec=601)
        self.assertEqual(r.status_code, 400)
        self.assertIn("超過 10 分鐘", r.json()["error"])
        self.assertEqual(self.post(sec=90).json()["item"]["sec"], 90)
        self.yt.return_value = 3600   # 前端讀不到長度時，伺服器自己讀
        self.assertEqual(self.post(url="https://youtu.be/zzzzzzzzzzz").status_code, 400)
        self.yt.return_value = -1     # 不存在或私人影片
        self.assertIn("不存在", self.post(url="https://youtu.be/yyyyyyyyyyy").json()["error"])

    def post(self, **kw):
        body = {"kind": "TV片頭曲", "url": "https://youtu.be/abcDEF12345", "audio": True, "video": True, "title": "自己的歌", **kw}
        return self.client.post("/api/song-requests/", json.dumps(body), content_type="application/json")

    def test_validate_and_list(self):
        from dramas.models import Work
        self.assertEqual(self.post(url="https://example.com/x").status_code, 400)
        self.assertEqual(self.post(title="").status_code, 400)
        self.assertEqual(self.post(kind="其他").status_code, 400)          # 其他要寫標籤
        self.assertEqual(self.post(audio=False, video=False).status_code, 400)
        w = Work.objects.create(source_id=991, title="測試動畫")
        r = self.post(work_id=w.id, title="")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["item"]["work"], "測試動畫")
        self.assertEqual(self.post(work_id=w.id).status_code, 400)        # 同一個連結不重複投稿
        self.assertEqual(self.post(kind="其他", tags="角色歌", url="https://www.youtube.com/watch?v=xyz98765432").status_code, 200)
        items = self.client.get("/api/song-requests/").json()["items"]
        self.assertEqual([x["status"] for x in items], ["pending", "pending"])

    def test_status_and_delete(self):
        from unittest import mock

        from player import songmeta
        rid = self.post().json()["item"]["id"]
        other = get_user_model().objects.create_user("other", password="pw-123456")
        self.client.force_login(other)
        self.assertEqual(self.client.post(f"/api/song-requests/{rid}/delete/").status_code, 404)   # 不能刪別人的
        # 全站投稿清單（含別人的暱稱、備註）只給管理者或處理投稿的帳號；一般帳號帶 scope=all 也只看到自己的
        self.assertEqual(len(self.client.get("/api/song-requests/?scope=all").json()["items"]), 0)
        with override_settings(SONG_OWNER="other"):
            self.assertEqual(len(self.client.get("/api/song-requests/?scope=all").json()["items"]), 1)
        self.client.force_login(self.user)
        meta = {"requests": {str(rid): {"status": "done", "song": "自己的歌"}}}
        with mock.patch.object(songmeta, "_meta", return_value=meta):
            item = self.client.get("/api/song-requests/").json()["items"][0]
            self.assertEqual((item["status"], item["song"]), ("done", "自己的歌"))
            self.assertEqual(self.client.post(f"/api/song-requests/{rid}/delete/").status_code, 400)   # 處理過不能刪
            self.assertEqual(self.client.get("/api/song-requests/?scope=all&pending=1").json()["items"], [])

    def test_missing_only_for_owner(self):
        from django.test import override_settings

        from dramas.models import Follow, Work
        w = Work.objects.create(source_id=991, title="缺歌動畫")
        Follow.objects.create(user=self.user, work=w)
        self.assertEqual(self.client.get("/api/song-requests/missing/").status_code, 404)   # 不是管理者帳號
        with override_settings(SONG_OWNER="req"):
            items = self.client.get("/api/song-requests/missing/").json()["items"]
            self.assertEqual([x["title"] for x in items], ["缺歌動畫"])
            self.assertIn("我的追劇缺歌", self.client.get("/").content.decode())
            self.post(work_id=w.id, title="")   # 儲存（投稿）後就不再列出
            self.assertEqual(self.client.get("/api/song-requests/missing/").json()["items"], [])

    def test_missing_skip(self):
        from django.test import override_settings

        from dramas.models import Follow, Work
        w = Work.objects.create(source_id=992, title="不想處理的動畫")
        Follow.objects.create(user=self.user, work=w)
        url = "/api/song-requests/missing/skip/"
        body = lambda d: self.client.post(url, json.dumps(d), content_type="application/json")   # noqa: E731
        self.assertEqual(body({"work_id": w.id}).status_code, 404)   # 不是管理者帳號
        with override_settings(SONG_OWNER="req"):
            self.assertTrue(body({"work_id": w.id}).json()["skipped"])
            body({"work_id": w.id})   # 重複按不會出錯
            items = self.client.get("/api/song-requests/missing/").json()["items"]
            self.assertEqual([(x["title"], x["skipped"]) for x in items], [("不想處理的動畫", True)])
            self.assertFalse(body({"work_id": w.id, "undo": True}).json()["skipped"])
            self.assertFalse(self.client.get("/api/song-requests/missing/").json()["items"][0]["skipped"])


class IntroAndBgmTests(TestCase):
    """🎬 新帳號第一次進首頁自動播介紹片；🎶 登入後每頁都有背景音樂"""
    def test_new_account_sees_intro_once(self):
        from datetime import datetime, timezone as tz
        old = User.objects.create_user("old", password="pw-123456")
        User.objects.filter(pk=old.pk).update(date_joined=datetime(2026, 1, 1, tzinfo=tz.utc))
        self.client.force_login(old)
        self.assertNotIn('id="intro"', self.client.get("/").content.decode())   # 舊帳號不打擾

        new = User.objects.create_user("new", password="pw-123456")
        self.client.force_login(new)
        html = self.client.get("/").content.decode()
        self.assertIn('id="intro"', html)
        self.assertIn("/guide/media/v-intro.mp4?v=", html)
        self.assertEqual(self.client.post("/api/intro-seen/").status_code, 200)
        self.assertNotIn('id="intro"', self.client.get("/").content.decode())
        # 記看過的同時不能把「新帳號預設只開音樂」弄掉
        from .models import HIDEABLE_TABS
        self.assertEqual(UserPrefs.hidden_for(new), list(HIDEABLE_TABS))

    def test_bgm_only_when_logged_in(self):
        from .playlist import BGM_SONG, bgm_url
        self.assertTrue(bgm_url().endswith(".m4a"))
        self.assertNotIn("data-bgm=", self.client.get("/accounts/login/").content.decode())
        self.client.force_login(User.objects.create_user("c", password="pw-123456"))
        html = self.client.get("/guide/").content.decode()
        self.assertIn("data-bgm=", html)
        self.assertRegex(html, r"js/bgm(\.[0-9a-f]+)?\.js")
        self.assertIn('id="u-bgm"', self.client.get("/").content.decode())
        from .playlist import load_snapshot
        self.assertIn(BGM_SONG + ".m4a", load_snapshot())   # 也在音樂清單裡

class AnimeMoviesTests(TestCase):
    """🎬 動畫電影場次（player/movies.py）：整理秀泰資料、只留動畫、特別場合併、更新時間點"""

    def setUp(self):
        from django.core.cache import caches
        caches["chat"].clear()

    # 開眼戲院頁的片段（結構照實際頁面）
    AT_PAGE = """
    <ul id="theaterShowtimeTable"><li class="filmTitle"><a href="/movie/fsjp1/">神隱少女</a></li>
      <li><ul><li><img src="x"></li><li>片長：125分</li></ul>
      <ul><li class="filmVersion">日語版</li><li>11：40</li><li>00：30</li>
      <li class="theaterElse"><a href="/showtime/fsjp1/a02/">其他戲院(1)</a></li></ul></li></ul>
    <ul id="theaterShowtimeTable"><li class="filmTitle"><a href="/movie/fsjp1/">神隱少女</a></li>
      <li><ul><li>片長：125分</li></ul>
      <ul><li class="filmVersion">4DX版</li><li>22：50</li></ul></li></ul>
    <ul id="theaterShowtimeTable"><li class="filmTitle"><a href="/movie/fujp2/">皎潔深宵之月</a></li>
      <li><ul><li>片長：118分</li></ul>
      <ul><li>16：55</li></ul></li></ul>
    """

    def _fake(self):
        from datetime import datetime
        from player import movies
        tw = movies.TAIPEI
        now = datetime(2026, 12, 14, 11, 0, tzinfo=tw)

        def iso(h, d=14):
            return datetime(2026, 12, d, h, 0, tzinfo=tw).astimezone(movies.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
        programs = [
            {"id": 1, "name": "神隱少女", "nameAlternative": "Spirited Away", "genres": ["drama", "animation"], "duration": 7500, "rating": "g"},
            {"id": 2, "name": "神隱少女 尋名之旅場", "nameAlternative": "Spirited Away", "genres": ["drama", "animation"], "duration": 7500},
            {"id": 3, "name": "沙丘：第三部", "nameAlternative": "DUNE: PART THREE", "genres": ["science fiction"]},
            {"id": 4, "name": "你與花火與約定", "nameAlternative": "You, Fireworks", "genres": ["romance"]},
        ]
        events = [
            {"programId": 1, "startedAt": iso(12), "status": "active", "meta": {"format": "數位 日語"}},
            {"programId": 1, "startedAt": iso(9), "status": "active", "meta": {"format": "數位 日語"}},          # 已開演，不留
            {"programId": 2, "startedAt": iso(17), "status": "active", "meta": {"format": "數位 日語"}},
            {"programId": 1, "startedAt": iso(20, 15), "status": "active", "meta": {"format": "ULTRA 4DX 3D 日語"}},
            {"programId": 3, "startedAt": iso(13), "status": "active", "meta": {"format": "IMAX 英語"}},           # 不是動畫
            {"programId": 4, "startedAt": iso(14), "status": "active", "meta": {"format": "數位 日語"}},          # 活動表有列
            {"programId": 1, "startedAt": iso(12, 30), "status": "active", "meta": {"format": "數位 日語"}},      # 超過 7 天
        ]
        payload = {"programs": programs, "events": events}
        return now, payload

    def test_build_keeps_anime_and_merges_specials(self):
        from unittest import mock
        from player import movies
        now, payload = self._fake()
        sheet = [{"type": "電影", "name": "你與花火與約定"}, {"type": "快閃店", "name": "沙丘：第三部 快閃"}]
        with mock.patch.object(movies, "_get", return_value=payload), \
                mock.patch.object(movies, "_get_html", return_value=self.AT_PAGE), \
                mock.patch("player.events.get_events", return_value=(sheet, True)):
            data = movies.build(now)
        names = [f["name"] for f in data["films"]]
        self.assertEqual(names, ["你與花火與約定", "神隱少女"])          # 活動表的排前面；沙丘不是動畫也不在活動表
        sen = data["films"][1]
        self.assertEqual(sen["event"], "")
        five = len([t for t in movies.THEATERS if t["chain"] == "秀泰"])
        self.assertEqual(len([x for x in sen["sessions"] if x["th"].startswith("st-")]), 3 * five)   # 秀泰每家：12:00、17:00 特別場、明天 4DX
        first = next(x for x in sen["sessions"] if x["th"].startswith("st-"))
        self.assertEqual((first["at"], first["fmt"], first["lang"], first["tag"]), ("2026-12-14T12:00", "一般", "日語", ""))
        self.assertIn(("尋名之旅場", "2026-12-14T17:00"), {(x["tag"], x["at"]) for x in sen["sessions"]})
        self.assertIn("ULTRA 4DX 3D", {x["fmt"] for x in sen["sessions"]})
        self.assertEqual(data["films"][0]["event"], "你與花火與約定")
        vs = [t for t in data["theaters"] if t["chain"] == "威秀"]
        self.assertTrue(vs and all(t["hasTimes"] and "atmovies" in t["src"] for t in vs))
        # 威秀（開眼）：神隱少女併進同一部、4DX 版＝版本、日語版＝語言；不是動畫的片不收
        vs_sen = [x for x in sen["sessions"] if x["th"].startswith("vs-")]
        self.assertIn(("4DX", "", "2026-12-14T22:50"), {(x["fmt"], x["lang"], x["at"]) for x in vs_sen})
        self.assertIn(("一般", "日語", "2026-12-15T00:30"), {(x["fmt"], x["lang"], x["at"]) for x in vs_sen})   # 凌晨場算隔天
        self.assertNotIn("皎潔深宵之月", [f["name"] for f in data["films"]])

    def test_vieshow_page_failure_only_marks_that_theater(self):
        from unittest import mock
        from player import movies
        now, payload = self._fake()
        def flaky(url):
            if "t02b08" in url:
                raise OSError("down")
            return self.AT_PAGE
        with mock.patch.object(movies, "_get", return_value=payload), \
                mock.patch.object(movies, "_get_html", side_effect=flaky), \
                mock.patch("player.events.get_events", return_value=([], True)):
            data = movies.build(now)
        ok = {t["id"]: t["hasTimes"] for t in data["theaters"]}
        self.assertFalse(ok["vs-TX"])
        self.assertTrue(ok["vs-TP"])

    def test_version_split(self):
        from player.movies import split_version
        self.assertEqual(split_version("日語版"), ("一般", "日語", ""))
        self.assertEqual(split_version("IMAX 3D版"), ("IMAX 3D", "", ""))
        self.assertEqual(split_version("十週年重映"), ("一般", "", "十週年重映"))

    def test_title_and_format_helpers(self):
        from player.movies import norm_title, split_format
        self.assertEqual(norm_title("《神隱少女》25 周年重返大銀幕"), norm_title("神隱少女"))
        self.assertEqual(norm_title("劇場版 來自深淵：覺醒的神秘"), norm_title("劇場版 來自深淵: 覺醒的神祕"))
        self.assertEqual(split_format("數位 日語"), ("一般", "日語"))
        self.assertEqual(split_format("Dolby Vision + Atmos IV 英語"), ("Dolby Vision + Atmos IV", "英語"))
        self.assertEqual(split_format(""), ("一般", ""))

    def test_refresh_points(self):
        from datetime import datetime
        from player.movies import TAIPEI, last_refresh_point
        def at(m, d, h, mi):
            return datetime(2026, m, d, h, mi, tzinfo=TAIPEI)
        # 12/14 是週一：22:00 → 當天 21:30；09:00 → 前一天（週日，沒有晚上那次）10:30
        self.assertEqual(last_refresh_point(at(12, 14, 22, 0)), at(12, 14, 21, 30).timestamp())
        self.assertEqual(last_refresh_point(at(12, 14, 9, 0)), at(12, 13, 10, 30).timestamp())
        # 12/18 週五 23:00 → 當天 10:30（週五沒有晚上那次）
        self.assertEqual(last_refresh_point(at(12, 18, 23, 0)), at(12, 18, 10, 30).timestamp())

    def test_api_uses_shared_cache(self):
        from unittest import mock
        from player import movies
        user = User.objects.create_user("mv1", password="pw-123456")
        self.assertEqual(self.client.get("/api/movies/").status_code, 302)    # 要登入
        self.client.force_login(user)
        fake = {"theaters": [], "films": [], "fetched": "12/14 11:00", "days": 7}
        with mock.patch.object(movies, "build", return_value=dict(fake)) as b:
            r1 = self.client.get("/api/movies/").json()
            r2 = self.client.get("/api/movies/").json()
        self.assertEqual(b.call_count, 1)                                     # 第二次用快取
        self.assertTrue(r1["fresh"] and r2["fresh"])
        self.assertNotIn("_ts", r1)
        with mock.patch.object(movies, "build", side_effect=OSError("down")):
            from django.core.cache import caches
            caches["chat"].clear()
            movies._retry_at = 0.0
            res = self.client.get("/api/movies/")
        movies._retry_at = 0.0
        self.assertEqual(res.status_code, 503)


class BackstreetPageTests(TestCase):
    """🌧️ 雨後巷弄：要登入、頁面載入打包好的 backstreet.js，AI 創作分頁有入口"""

    def test_page(self):
        self.client.force_login(get_user_model().objects.create_user("bs", password="pw-123456"))
        res = self.client.get("/ai/backstreet/")
        self.assertEqual(res.status_code, 200)
        self.assertContains(res, "/static/backstreet/backstreet.")
        self.assertContains(res, "CITY_BACK_URL")
        self.assertContains(self.client.get("/"), "/ai/backstreet/")

    def test_login_required(self):
        self.assertEqual(self.client.get("/ai/backstreet/").status_code, 302)


class Harune3DPageTests(TestCase):
    """🌸 晴音 3D：要登入、頁面載入打包好的 harune3d.js，模型與動作從卡面庫 gzip 檔代為讀取"""

    def setUp(self):
        from player import views
        views._media_cache._d.clear()
        views._media_cache._size = 0

    def login(self):
        self.client.force_login(get_user_model().objects.create_user("h3", password="pw-123456"))

    def test_page(self):
        self.login()
        res = self.client.get("/ai/harune3d/")
        self.assertEqual(res.status_code, 200)
        self.assertContains(res, "/static/harune3d/harune3d.")
        self.assertContains(res, "CITY_BACK_URL")
        self.assertContains(res, "/ai/harune3d/f/harune.vrm?v=")
        self.assertContains(self.client.get("/"), "/ai/harune3d/")

    def test_login_required(self):
        self.assertEqual(self.client.get("/ai/harune3d/").status_code, 302)
        self.assertEqual(self.client.get("/ai/harune3d/f/harune.vrm").status_code, 302)

    def test_file_is_sent_gzipped(self):
        import gzip
        from unittest import mock
        from gacha import cards
        self.login()
        raw = b"glTF" + b"\0" * 1000
        with mock.patch.object(cards, "read_file", return_value=gzip.compress(raw)) as rf:
            res = self.client.get("/ai/harune3d/f/m/wave.vrma?v=1")
        rf.assert_called_once_with("harune3d/m/wave.vrma.gz")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res["Content-Encoding"], "gzip")
        self.assertEqual(res["X-File-Size"], str(len(raw)))
        self.assertIn("immutable", res["Cache-Control"])
        self.assertEqual(gzip.decompress(b"".join(res)), raw)

    def test_model_uses_versioned_file(self):
        import gzip
        from unittest import mock
        from gacha import cards
        from player import views
        self.login()
        with mock.patch.object(cards, "read_file", return_value=gzip.compress(b"glTF")) as rf:
            self.client.get("/ai/harune3d/f/harune.vrm?v=2")
        rf.assert_called_once_with(views.HARUNE3D_MODEL)

    def test_coat_files_use_versioned_names(self):
        import gzip
        from unittest import mock
        from gacha import cards
        from player import views
        self.login()
        for name in ["coat.json", "coat_off.bin"]:
            with mock.patch.object(cards, "read_file", return_value=gzip.compress(b"x")) as rf:
                res = self.client.get(f"/ai/harune3d/f/{name}?v=4")
            self.assertEqual(res.status_code, 200)
            rf.assert_called_once_with(views._HARUNE3D_FILES[name])
            self.assertIn("-v11.", views._HARUNE3D_FILES[name])

    def test_bad_names(self):
        self.login()
        for name in ["../index.json", "m/../../x.vrma", "harune.glb", "m/Wave.vrma"]:
            self.assertEqual(self.client.get("/ai/harune3d/f/" + name).status_code, 404, name)


class Boy3DPageTests(TestCase):
    """🧥 男角 3D：要登入、自己的模型、動作檔與晴音 3D 共用"""

    def setUp(self):
        from player import views
        views._media_cache._d.clear()
        views._media_cache._size = 0

    def login(self):
        self.client.force_login(get_user_model().objects.create_user("b3", password="pw-123456"))

    def test_page(self):
        self.login()
        res = self.client.get("/ai/boy3d/")
        self.assertEqual(res.status_code, 200)
        self.assertContains(res, "/static/boy3d/boy3d.")
        self.assertContains(res, "CITY_BACK_URL")
        self.assertContains(res, "/ai/boy3d/f/boy.vrm?v=")
        self.assertContains(res, "/ai/harune3d/f/m/__NAME__.vrma?v=")
        self.assertContains(self.client.get("/"), "/ai/boy3d/")

    def test_login_required(self):
        self.assertEqual(self.client.get("/ai/boy3d/").status_code, 302)
        self.assertEqual(self.client.get("/ai/boy3d/f/boy.vrm").status_code, 302)

    def test_model_is_sent_gzipped(self):
        import gzip
        from unittest import mock
        from gacha import cards
        from player import views
        self.login()
        raw = b"glTF" + b"\0" * 1000
        with mock.patch.object(cards, "read_file", return_value=gzip.compress(raw)) as rf:
            res = self.client.get("/ai/boy3d/f/boy.vrm?v=1")
        rf.assert_called_once_with(views.BOY3D_MODEL)
        self.assertEqual(res["Content-Encoding"], "gzip")
        self.assertEqual(res["X-File-Size"], str(len(raw)))
        self.assertIn("immutable", res["Cache-Control"])
        self.assertEqual(gzip.decompress(b"".join(res)), raw)


class Seiya3DPageTests(TestCase):
    """🌌 星夜 3D：要登入、自己的模型、動作檔與晴音 3D 共用"""

    def setUp(self):
        from player import views
        views._media_cache._d.clear()
        views._media_cache._size = 0

    def login(self):
        self.client.force_login(get_user_model().objects.create_user("s3", password="pw-123456"))

    def test_page(self):
        self.login()
        res = self.client.get("/ai/seiya3d/")
        self.assertEqual(res.status_code, 200)
        self.assertContains(res, "/static/seiya3d/seiya3d.")
        self.assertContains(res, "CITY_BACK_URL")
        self.assertContains(res, "/ai/seiya3d/f/seiya.vrm?v=")
        self.assertContains(res, "/ai/harune3d/f/m/__NAME__.vrma?v=")
        self.assertContains(self.client.get("/"), "/ai/seiya3d/")

    def test_login_required(self):
        self.assertEqual(self.client.get("/ai/seiya3d/").status_code, 302)
        self.assertEqual(self.client.get("/ai/seiya3d/f/seiya.vrm").status_code, 302)

    def test_model_is_sent_gzipped(self):
        import gzip
        from unittest import mock
        from gacha import cards
        from player import views
        self.login()
        raw = b"glTF" + b"\0" * 1000
        with mock.patch.object(cards, "read_file", return_value=gzip.compress(raw)) as rf:
            res = self.client.get("/ai/seiya3d/f/seiya.vrm?v=1")
        rf.assert_called_once_with(views.SEIYA3D_MODEL)
        self.assertEqual(res["Content-Encoding"], "gzip")
        self.assertEqual(res["X-File-Size"], str(len(raw)))
        self.assertIn("immutable", res["Cache-Control"])
        self.assertEqual(gzip.decompress(b"".join(res)), raw)


class TacticsStagingOnlyTests(TestCase):
    """⚔️ 晴音 Tactics 只在測試站開放：正式站的網址回 404、AI 創作分頁不顯示入口"""

    def setUp(self):
        self.client.force_login(get_user_model().objects.create_user("tac", password="pw-123456"))

    @override_settings(APP_ENV="production")
    def test_hidden_on_production(self):
        self.assertEqual(self.client.get("/ai/tactics/").status_code, 404)
        self.assertNotContains(self.client.get("/"), "/ai/tactics/")

    @override_settings(APP_ENV="staging")
    def test_open_on_staging(self):
        res = self.client.get("/ai/tactics/")
        self.assertEqual(res.status_code, 200)
        self.assertContains(res, "/static/tactics/game.")
        self.assertContains(self.client.get("/"), "/ai/tactics/")

    def test_login_required(self):
        self.client.logout()
        with override_settings(APP_ENV="staging"):
            self.assertEqual(self.client.get("/ai/tactics/").status_code, 302)


class WeatherTabTests(TestCase):
    """🌦️ 天氣分頁：前端直接呼叫 Open-Meteo，伺服器只負責分頁開關"""

    def test_hidden_by_default_and_toggle(self):
        from .models import HIDEABLE_TABS
        self.assertIn("weather", HIDEABLE_TABS)
        user = User.objects.create_user("wx", password="pw-123456")
        self.client.force_login(user)
        html = self.client.get("/").content.decode()
        self.assertIn('data-tab="weather" role="tab" hidden', html)    # 新帳號預設不顯示
        self.assertIn('<input type="checkbox" data-tab="weather">', html)
        for el_id in ("panel-weather", "wx-locate", "wx-msg", "wx-body", "wx-charts", "wx-detail"):
            self.assertIn(f'id="{el_id}"', html)
        # geo.js 要在 map.js、weather.js 之前載入（兩邊共用定位）
        geo = re.search(r'src="/static/js/geo[.\w]*\.js"', html)
        mp = re.search(r'src="/static/js/map[.\w]*\.js"', html)
        wx = re.search(r'src="/static/js/weather[.\w]*\.js"', html)
        self.assertTrue(geo and mp and wx)
        self.assertLess(geo.start(), mp.start())
        self.assertLess(geo.start(), wx.start())
        # 像素晴音（上方的小人）：harunepix.js 要在 weather.js 前面
        pix = re.search(r'src="/static/js/harunepix[.\w]*\.js"', html)
        self.assertTrue(pix)
        self.assertLess(pix.start(), wx.start())
        # 📌 我的地點：places.js 要在 map.js、weather.js、notify.js 前面
        pl = re.search(r'src="/static/js/places[.\w]*\.js"', html)
        nt = re.search(r'src="/static/js/notify[.\w]*\.js"', html)
        self.assertTrue(pl and nt)
        self.assertLess(pl.start(), min(mp.start(), wx.start(), nt.start()))
        for el_id in ("wx-hero", "wx-pix", "wx-pix2", "wx-verdict", "wx-brief", "wx-walk", "wx-places", "mp-places", "mp-pl-add", "n-wx-pick", "n-wx-list"):
            self.assertIn(f'id="{el_id}"', html)
        # 打開後就顯示
        r = self.client.post("/api/prefs/", data=json.dumps({"hidden_tabs": [t for t in HIDEABLE_TABS if t != "weather"]}), content_type="application/json")
        self.assertEqual(r.status_code, 200)
        self.assertNotIn("weather", r.json()["hidden_tabs"])
        self.assertIn('data-tab="weather" role="tab">', self.client.get("/").content.decode())

    def test_migration_hides_for_existing_accounts(self):
        import importlib

        from django.apps import apps
        mod = importlib.import_module("player.migrations.0007_hide_weather_tab")
        a = User.objects.create_user("a", password="pw-123456")
        b = User.objects.create_user("b", password="pw-123456")
        UserPrefs.objects.create(user=a, hidden_tabs=["video"])
        UserPrefs.objects.create(user=b, hidden_tabs=["weather"])
        mod.hide_weather(apps, None)
        self.assertEqual(UserPrefs.hidden_for(a), ["video", "weather"])
        self.assertEqual(UserPrefs.hidden_for(b), ["weather"])

    def test_script_calls_open_meteo_directly(self):
        from django.contrib.staticfiles import finders
        js = open(finders.find("js/weather.js"), encoding="utf-8").read()
        self.assertIn("https://api.open-meteo.com/v1/forecast", js)
        self.assertIn("precipitation_probability", js)
        self.assertIn("temperature_2m", js)
        self.assertIn("timezone: 'Asia/Taipei'", js)
        self.assertIn("credentials: 'omit'", js)
        self.assertNotIn("fetch('/", js)           # 不經過自己的伺服器
        self.assertNotIn("G.locate()", js.split("btn.addEventListener('click'")[0])   # 只有按按鈕才讀定位

    def test_pixel_harune_has_all_looks(self):
        from django.contrib.staticfiles import finders
        js = open(finders.find("js/harunepix.js"), encoding="utf-8").read()
        for look in ("idle", "sunny", "cloudy", "fog", "rain", "later", "storm", "snow", "night"):
            self.assertIn(f"{look}: {{ bg:", js)
        rows = re.findall(r"^      '([.A-Za-z]{1,40})',$", js, re.M)
        self.assertEqual(len(rows), 48)            # 晴音、星夜的身體各 24 列
        self.assertTrue(all(len(r) == 24 for r in rows))   # 每列都是 24 格
        wx = open(finders.find("js/weather.js"), encoding="utf-8").read()
        self.assertIn("RAIN_PROB = 40", wx)        # 帶傘規則：12 小時內任一小時 ≥ 40%
