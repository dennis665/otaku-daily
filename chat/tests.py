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

        # 送分享卡片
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
