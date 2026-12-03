from django.contrib.auth.models import User
from django.test import TestCase

from .names import NICKNAME_MAX, display_name



class ProfileTests(TestCase):
    def setUp(self):
        self.alice = User.objects.create_user("alice", password="pw-alice-123")
        self.bob = User.objects.create_user("bob", password="pw-bob-123")

    def test_set_and_clear_nickname(self):
        self.client.force_login(self.alice)
        self.assertEqual(self.client.get("/accounts/profile/", secure=True).status_code, 200)
        r = self.client.post("/accounts/profile/", {"nickname": "  芙莉蓮   粉 "}, secure=True)
        self.assertRedirects(r, "/accounts/profile/?saved=1", fetch_redirect_response=False)
        self.alice.refresh_from_db()
        self.assertEqual(self.alice.first_name, "芙莉蓮 粉")
        self.assertEqual(display_name(self.alice), "芙莉蓮 粉")
        self.client.post("/accounts/profile/", {"nickname": ""}, secure=True)
        self.alice.refresh_from_db()
        self.assertEqual(display_name(self.alice), "alice")

    def test_nickname_too_long(self):
        self.client.force_login(self.alice)
        r = self.client.post("/accounts/profile/", {"nickname": "長" * (NICKNAME_MAX + 1)}, secure=True)
        self.assertEqual(r.status_code, 200)
        self.alice.refresh_from_db()
        self.assertEqual(self.alice.first_name, "")

    def test_login_required(self):
        r = self.client.get("/accounts/profile/", secure=True)
        self.assertEqual(r.status_code, 302)

    def test_nickname_shown_in_planner(self):
        from planner.models import Group, GroupMember
        self.alice.first_name = "小愛"
        self.alice.save()
        g = Group.objects.create(name="週末團")
        GroupMember.objects.create(group=g, user=self.alice, is_owner=True)
        self.client.force_login(self.alice)
        data = self.client.get("/plan/api/groups/", secure=True).json()
        self.assertEqual(data["groups"][0]["members"], ["小愛"])
        # 用暱稱也搜尋得到，回傳帳號（邀請用）與暱稱（顯示用）
        self.client.force_login(self.bob)
        users = self.client.get("/plan/api/users/search/?q=小愛", secure=True).json()["users"]
        self.assertEqual(users, [{"username": "alice", "name": "小愛", "invited": False}])


class AvatarTests(TestCase):
    """大頭貼：只能選自己收藏到的卡片，聊天室與首頁顯示（gacha/avatar.py）"""

    def setUp(self):
        from dramas.models import Work
        from gacha.models import Card, OwnedCard

        self.alice = User.objects.create_user("alice", password="pw-alice-123")
        self.bob = User.objects.create_user("bob", password="pw-bob-123")
        w = Work.objects.create(source_id=9001, title="測試作品")
        self.mine = Card.objects.create(work=w, rarity="SSR", file="9001/SSR_1.webp", name="主角 微笑")
        self.other = Card.objects.create(work=w, rarity="R", file="9001/R_1.webp", name="配角")
        OwnedCard.objects.create(user=self.alice, card=self.mine, work=w, rarity="SSR")
        OwnedCard.objects.create(user=self.bob, card=self.other, work=w, rarity="R")
        self.client.force_login(self.alice)

    def test_pick_only_owned_card(self):
        from gacha.avatar import avatar_url

        page = self.client.get("/accounts/profile/", secure=True).content.decode()
        self.assertIn("9001/SSR_1.webp", page)
        self.assertNotIn("9001/R_1.webp", page)   # 別人的卡不會出現
        r = self.client.post("/accounts/profile/", {"section": "avatar", "avatar": self.other.id}, secure=True)
        self.assertIn("avatar_err=1", r["Location"])
        self.assertEqual(avatar_url(self.alice), "")
        r = self.client.post("/accounts/profile/", {"section": "avatar", "avatar": self.mine.id}, secure=True)
        self.assertIn("avatar=1", r["Location"])
        self.assertTrue(avatar_url(self.alice).startswith("/gacha/img/9001/SSR_1.webp?"))
        self.assertIn(avatar_url(self.alice).replace("&", "&amp;"), self.client.get("/", secure=True).content.decode())
        self.client.post("/accounts/profile/", {"section": "avatar", "avatar": ""}, secure=True)
        self.assertEqual(avatar_url(self.alice), "")

    def test_chat_messages_show_avatar_and_removed_card_clears_it(self):
        import json

        from chat.models import ChatGroup, ChatMember
        from gacha import cards
        from gacha.avatar import avatar_url, set_avatar
        from gacha.models import Card

        self.assertTrue(set_avatar(self.alice, self.mine.id))
        g = ChatGroup.objects.create(name="群", created_by=self.alice)
        ChatMember.objects.create(group=g, user=self.alice, is_owner=True)
        ChatMember.objects.create(group=g, user=self.bob)
        self.client.post(f"/chat/api/groups/{g.id}/send/", data=json.dumps({"kind": "text", "body": "嗨"}),
                         content_type="application/json", secure=True)
        self.client.force_login(self.bob)
        msgs = self.client.get(f"/chat/api/groups/{g.id}/messages/", secure=True).json()["messages"]
        self.assertEqual(msgs[-1]["sender_avatar"], avatar_url(self.alice))
        members = self.client.get(f"/chat/api/groups/{g.id}/members/", secure=True).json()["members"]
        self.assertEqual(next(m for m in members if m["username"] == "alice")["avatar"], avatar_url(self.alice))
        cards.refund_removed(Card.objects.filter(pk=self.mine.pk))   # 卡片下架：大頭貼改回預設
        self.assertEqual(avatar_url(self.alice), "")
