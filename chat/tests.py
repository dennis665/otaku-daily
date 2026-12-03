import json

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.urls import reverse

from .models import ChatGroup, ChatMember, ChatMessage, MAX_GROUPS_PER_USER

User = get_user_model()


class ChatAppTests(TestCase):
    def setUp(self):
        self.u1 = User.objects.create_user(username="alice", password="pw", first_name="愛麗絲")
        self.u2 = User.objects.create_user(username="bob", password="pw", first_name="鮑伯")
        self.client.login(username="alice", password="pw")

    def test_home_creates_lobby_and_loads(self):
        res = self.client.get(reverse("chat:home"))
        self.assertEqual(res.status_code, 200)
        self.assertTrue(ChatGroup.objects.filter(is_lobby=True).exists())

    def test_group_creation_limit_five_per_user(self):
        created_ids = []
        for i in range(MAX_GROUPS_PER_USER):
            res = self.client.post(
                reverse("chat:api_group_create"),
                data=json.dumps({"name": f"測試群組 {i+1}"}),
                content_type="application/json",
            )
            self.assertEqual(res.status_code, 200)
            created_ids.append(res.json()["group"]["id"])

        # 第 6 個應被擋下
        res6 = self.client.post(
            reverse("chat:api_group_create"),
            data=json.dumps({"name": "第6個群組"}),
            content_type="application/json",
        )
        self.assertEqual(res6.status_code, 400)
        self.assertIn("5", res6.json()["error"])

        # 刪除 1 個後應可再建立
        del_res = self.client.post(reverse("chat:api_group_delete", args=[created_ids[0]]))
        self.assertEqual(del_res.status_code, 200)
        res_retry = self.client.post(
            reverse("chat:api_group_create"),
            data=json.dumps({"name": "補建群組"}),
            content_type="application/json",
        )
        self.assertEqual(res_retry.status_code, 200)

    def test_cursor_pagination_and_polling(self):
        group = ChatGroup.objects.create(name="分頁測試群", created_by=self.u1)
        ChatMember.objects.create(group=group, user=self.u1, is_owner=True)

        msgs = [
            ChatMessage(group=group, sender=self.u1, kind=ChatMessage.Kind.TEXT, body=f"msg-{i}")
            for i in range(1, 46)
        ]
        ChatMessage.objects.bulk_create(msgs)

        # 初次載入最新 30 則
        r1 = self.client.get(reverse("chat:api_messages", args=[group.id]) + "?limit=30")
        d1 = r1.json()
        self.assertEqual(len(d1["messages"]), 30)
        self.assertTrue(d1["has_more"])
        self.assertEqual(d1["messages"][0]["body"], "msg-16")
        self.assertEqual(d1["messages"][-1]["body"], "msg-45")

        # 往上滑載入更早 20 則（剩 15 則）
        oldest_id = d1["messages"][0]["id"]
        r2 = self.client.get(reverse("chat:api_messages", args=[group.id]) + f"?before_id={oldest_id}&limit=20")
        d2 = r2.json()
        self.assertEqual(len(d2["messages"]), 15)
        self.assertFalse(d2["has_more"])
        self.assertEqual(d2["messages"][0]["body"], "msg-1")
        self.assertEqual(d2["messages"][-1]["body"], "msg-15")

        # 輪詢新訊息
        newest_id = d1["messages"][-1]["id"]
        ChatMessage.objects.create(group=group, sender=self.u1, kind=ChatMessage.Kind.TEXT, body="msg-46")
        r3 = self.client.get(reverse("chat:api_messages", args=[group.id]) + f"?after_id={newest_id}")
        d3 = r3.json()
        self.assertEqual(len(d3["messages"]), 1)
        self.assertEqual(d3["messages"][0]["body"], "msg-46")

    def test_send_sticker_and_card_and_non_member_blocked(self):
        group = ChatGroup.objects.create(name="貼圖卡片群", created_by=self.u1)
        ChatMember.objects.create(group=group, user=self.u1, is_owner=True)

        # 送動態貼圖
        r_st = self.client.post(
            reverse("chat:api_send", args=[group.id]),
            data=json.dumps({"kind": "sticker", "sticker_id": "p1_call"}),
            content_type="application/json",
        )
        self.assertEqual(r_st.status_code, 200)
        self.assertEqual(r_st.json()["message"]["kind"], "sticker")

        # 送分享卡片（內容由伺服器依作品編號查出）
        from dramas.models import Work

        Work.objects.create(source_id=3876, title="葬送的芙莉蓮")
        r_cd = self.client.post(
            reverse("chat:api_send", args=[group.id]),
            data=json.dumps({
                "kind": "card",
                "card_type": "drama",
                "card_data": {"id": "3876", "title": "葬送的芙莉蓮", "subtitle": "TV", "badge": "📺 追劇"},
            }),
            content_type="application/json",
        )
        self.assertEqual(r_cd.status_code, 200)
        self.assertEqual(r_cd.json()["message"]["card_type"], "drama")
        self.assertEqual(r_cd.json()["message"]["card_data"]["url"], "/?tab=drama&work=3876")

        # 非成員不能讀訊息；透過邀請碼加入後可讀
        self.client.login(username="bob", password="pw")
        r_forbid = self.client.get(reverse("chat:api_messages", args=[group.id]))
        self.assertEqual(r_forbid.status_code, 403)

        r_join = self.client.get(reverse("chat:join", args=[group.invite_code]))
        self.assertEqual(r_join.status_code, 302)
        r_ok = self.client.get(reverse("chat:api_messages", args=[group.id]))
        self.assertEqual(r_ok.status_code, 200)
        self.assertEqual(len(r_ok.json()["messages"]), 2)

    def test_per_user_settings_isolated(self):
        r1 = self.client.post(
            reverse("chat:api_settings"),
            data=json.dumps({"font_size": 19, "bg_mode": "static", "bg_id": "sakura_dusk", "bg_opacity": 65}),
            content_type="application/json",
        )
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r1.json()["settings"]["font_size"], 19)
        self.assertEqual(r1.json()["settings"]["bg_mode"], "static")
        self.assertEqual(r1.json()["settings"]["bg_opacity"], 65)

        # 另一位使用者維持預設值
        self.client.login(username="bob", password="pw")
        r2 = self.client.get(reverse("chat:api_settings"))
        self.assertEqual(r2.json()["settings"]["font_size"], 15)
        self.assertEqual(r2.json()["settings"]["bg_mode"], "dynamic")


class ChatSecurityAndFeatureTests(TestCase):
    """卡片由伺服器組成、輕量 ping、未讀、邀請同意、收回、搜尋會員限制"""

    def setUp(self):
        from chat import live

        live._cache().clear()
        self.u1 = User.objects.create_user(username="alice", password="pw", first_name="愛麗絲")
        self.u2 = User.objects.create_user(username="bob", password="pw", first_name="鮑伯")
        self.u3 = User.objects.create_user(username="carol", password="pw", first_name="卡蘿")
        self.group = ChatGroup.objects.create(name="測試群", created_by=self.u1)
        ChatMember.objects.create(group=self.group, user=self.u1, is_owner=True)
        ChatMember.objects.create(group=self.group, user=self.u2)
        self.client.login(username="alice", password="pw")

    def send(self, payload, group=None):
        with self.captureOnCommitCallbacks(execute=True):
            return self.client.post(
                reverse("chat:api_send", args=[(group or self.group).id]),
                data=json.dumps(payload),
                content_type="application/json",
            )

    def test_card_ignores_client_url_and_rejects_unknown(self):
        from dramas.models import Work

        Work.objects.create(source_id=5333, title="作品", images=["https://img.example/a.jpg"])
        r = self.send({"kind": "card", "card_type": "drama", "card_data": {
            "id": "5333", "title": "假標題", "url": "javascript:alert(1)", "thumb": "javascript:x"}})
        card = r.json()["message"]["card_data"]
        self.assertEqual(card["title"], "作品")
        self.assertEqual(card["url"], "/?tab=drama&work=5333")
        self.assertEqual(card["thumb"], "https://img.example/a.jpg")
        r = self.send({"kind": "card", "card_type": "drama", "card_data": {"id": "999999", "title": "x"}})
        self.assertEqual(r.status_code, 400)

    def test_old_unsafe_card_is_cleaned_on_output(self):
        ChatMessage.objects.create(group=self.group, sender=self.u2, kind="card", card_type="event",
                                   card_data={"title": "x", "url": "javascript:alert(1)", "thumb": "data:x"})
        d = self.client.get(reverse("chat:api_messages", args=[self.group.id])).json()
        self.assertEqual(d["messages"][-1]["card_data"]["url"], "")
        self.assertEqual(d["messages"][-1]["card_data"]["thumb"], "")

    def test_plan_card_uses_share_link(self):
        from planner.models import Itinerary

        it = Itinerary.objects.create(creator=self.u1, title="聚餐")
        r = self.send({"kind": "card", "card_type": "event", "card_data": {"id": f"plan:{it.id}"}})
        self.assertEqual(r.json()["message"]["card_data"]["url"], reverse("planner:share", args=[it.share_token]))
        # 別人的行程（不在行程群組）不能分享
        other = Itinerary.objects.create(creator=self.u3, title="別人的")
        r = self.send({"kind": "card", "card_type": "event", "card_data": {"id": f"plan:{other.id}"}})
        self.assertEqual(r.status_code, 400)

    def test_ping_uses_no_database_when_idle(self):
        d = self.client.get(reverse("chat:api_messages", args=[self.group.id])).json()
        token = d["ping_token"]
        self.client.logout()   # ping 不靠登入 session
        url = reverse("chat:api_ping") + f"?t={token}"
        self.client.get(url)   # 第一次可能要從資料庫算最新編號
        with self.assertNumQueries(0):
            p = self.client.get(url).json()
        self.assertEqual(p["latest"][str(self.group.id)], 0)
        # 有人傳訊息後，ping 馬上看得到新編號（仍不查資料庫）
        self.client.login(username="bob", password="pw")
        r = self.send({"kind": "text", "body": "嗨"})
        with self.assertNumQueries(0):
            p = self.client.get(url).json()
        self.assertEqual(p["latest"][str(self.group.id)], r.json()["message"]["id"])
        self.assertEqual(self.client.get(reverse("chat:api_ping") + "?t=bad").status_code, 403)

    def test_unread_counts(self):
        self.client.get(reverse("chat:api_messages", args=[self.group.id]))
        self.client.login(username="bob", password="pw")
        for i in range(3):
            self.send({"kind": "text", "body": f"m{i}"})
        self.client.login(username="alice", password="pw")
        self.assertEqual(self.client.get(reverse("chat:api_unread")).json()["unread"], 3)
        g = next(g for g in self.client.get(reverse("chat:api_groups")).json()["groups"] if g["id"] == self.group.id)
        self.assertEqual(g["unread"], 3)
        self.client.get(reverse("chat:api_messages", args=[self.group.id]))   # 打開群組＝已讀
        self.assertEqual(self.client.get(reverse("chat:api_unread")).json()["unread"], 0)

    def test_read_receipts(self):
        msg_id = self.send({"kind": "text", "body": "看得到嗎"}).json()["message"]["id"]
        d = self.client.get(reverse("chat:api_messages", args=[self.group.id])).json()
        self.assertEqual(d["reads"], [0])   # 只列其他成員（bob 還沒讀）
        url = reverse("chat:api_ping") + f"?t={d['ping_token']}"
        rr = self.client.get(url).json()["rr"][str(self.group.id)]
        self.client.login(username="bob", password="pw")
        with self.captureOnCommitCallbacks(execute=True):
            self.client.get(reverse("chat:api_messages", args=[self.group.id]))   # bob 打開群組＝已讀
        with self.assertNumQueries(0):
            self.assertNotEqual(self.client.get(url).json()["rr"][str(self.group.id)], rr)   # ping 看得到已讀版本變了
        self.client.login(username="alice", password="pw")
        d = self.client.get(reverse("chat:api_messages", args=[self.group.id]) + f"?after_id={msg_id}").json()
        self.assertEqual(d["reads"], [msg_id])

    def test_invite_needs_consent(self):
        r = self.client.post(reverse("chat:api_group_invite", args=[self.group.id]),
                             data=json.dumps({"username": "carol"}), content_type="application/json")
        self.assertTrue(r.json()["invited"])
        self.assertFalse(ChatMember.objects.filter(group=self.group, user=self.u3).exists())
        self.client.login(username="carol", password="pw")
        invs = self.client.get(reverse("chat:api_groups")).json()["invitations"]
        self.assertEqual(len(invs), 1)
        self.assertEqual(self.client.get(reverse("chat:api_unread")).json()["invitations"], 1)
        r = self.client.post(reverse("chat:api_invitation_reply", args=[invs[0]["id"], "accept"]))
        self.assertEqual(r.status_code, 200)
        self.assertTrue(ChatMember.objects.filter(group=self.group, user=self.u3).exists())

    def test_user_search_limited_to_known_people(self):
        search = lambda q: [u["username"] for u in self.client.get(reverse("chat:api_user_search") + f"?q={q}").json()["users"]]
        self.assertEqual(search("bo"), ["bob"])     # 同群組：部分名稱就找得到
        self.assertEqual(search("car"), [])         # 不認識：部分名稱找不到
        self.assertEqual(search("carol"), ["carol"])  # 完整帳號可以
        self.assertEqual(search("卡蘿"), ["carol"])   # 完整暱稱可以

    def test_recall_and_poll_sees_it(self):
        self.client.login(username="bob", password="pw")
        msg_id = self.send({"kind": "text", "body": "秘密"}).json()["message"]["id"]
        self.client.login(username="alice", password="pw")
        d = self.client.get(reverse("chat:api_messages", args=[self.group.id])).json()
        rev0 = d["rev"]
        # 別人不能收回
        self.assertEqual(self.client.post(reverse("chat:api_recall", args=[msg_id])).status_code, 403)
        self.client.login(username="bob", password="pw")
        with self.captureOnCommitCallbacks(execute=True):
            r = self.client.post(reverse("chat:api_recall", args=[msg_id]))
        self.assertTrue(r.json()["message"]["recalled"])
        m = ChatMessage.objects.get(pk=msg_id)
        self.assertEqual(m.body, "")
        # 輪詢：ping 的收回版本變了 → 讀取時拿到被收回的編號
        p = self.client.get(reverse("chat:api_ping") + f"?t={d['ping_token']}").json()
        self.assertNotEqual(p["rev"][str(self.group.id)], rev0)
        self.client.login(username="alice", password="pw")
        d2 = self.client.get(reverse("chat:api_messages", args=[self.group.id]) + f"?after_id={msg_id}&recalled_since={rev0}").json()
        self.assertEqual(d2["recalled"], [msg_id])
        full = self.client.get(reverse("chat:api_messages", args=[self.group.id])).json()["messages"]
        self.assertTrue(full[-1]["recalled"])
        self.assertNotIn("body", full[-1])

    def test_group_name_cannot_break_out_of_script(self):
        self.group.name = "</script><script>alert(1)</script>"
        self.group.save()
        html = self.client.get(reverse("chat:home")).content.decode()
        self.assertNotIn("</script><script>alert(1)", html)

    def test_drama_card_api_and_drama_filter(self):
        from dramas import views as drama_views
        from dramas.models import Work

        # 追劇的「同名作品」清單有 10 分鐘快取：前後都清掉，不影響其他測試
        drama_views._dup_cache["at"] = 0
        self.addCleanup(drama_views._dup_cache.update, {"at": 0})
        w = Work.objects.create(source_id=4120, title="作品A")
        Work.objects.create(source_id=4121, title="作品A 第二季")
        d = self.client.get(reverse("chat:api_drama_card", args=["4120"])).json()
        self.assertEqual(d["work"]["id"], w.id)
        self.assertEqual(d["work"]["drama_url"], "/?tab=drama&work=4120")
        items = self.client.get("/dramas/api/works/?work=4120").json()["items"]
        self.assertEqual([i["title"] for i in items], ["作品A"])