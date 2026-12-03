"""大頭貼：從自己收藏到的卡片選一張（GachaState.avatar），顯示時裁成正方形（/gacha/img/<卡面>?w=a）

- 只能選自己有的卡（OwnedCard）；卡片下架時 cards.refund_removed 會把用那張卡的大頭貼清掉
- 沒設定的人顯示暱稱第一個字（聊天室）或不顯示（頁首）
"""
from .cards import IMAGE_VERSION
from .models import RARITIES, GachaState, OwnedCard


def file_url(file):
    return f"/gacha/img/{file}?v={IMAGE_VERSION}&w=a" if file else ""


def avatar_url(user):
    if not user or not user.is_authenticated:
        return ""
    return file_url(GachaState.objects.filter(user=user).values_list("avatar__file", flat=True).first())


def avatar_map(user_ids):
    """{使用者編號: 大頭貼網址}（一次查完，給聊天室訊息清單用；沒設定的不在裡面）"""
    ids = {i for i in user_ids if i}
    if not ids:
        return {}
    rows = GachaState.objects.filter(user_id__in=ids, avatar__isnull=False).values_list("user_id", "avatar__file")
    return {uid: file_url(f) for uid, f in rows if f}


def owned_choices(user):
    """可以選的卡：依作品分組，同作品稀有度高的在前 [{"title", "cards": [{"id", "name", "rarity", "thumb"}]}]"""
    rank = {r: i for i, r in enumerate(RARITIES)}
    groups = {}
    qs = (OwnedCard.objects.filter(user=user, card__isnull=False).exclude(card__file="")
          .select_related("card", "card__work", "card__work__franchise"))
    for o in qs:
        c = o.card
        title = c.work.franchise.name if c.work.franchise else c.work.title
        groups.setdefault(title, []).append({
            "id": c.id, "name": c.name, "rarity": c.rarity, "rank": rank.get(c.rarity, 0), "no": c.no,
            "thumb": f"/gacha/img/{c.file}?v={IMAGE_VERSION}&w=240",
        })
    out = []
    for title in sorted(groups):
        cards = sorted(groups[title], key=lambda x: (-x["rank"], x["no"], x["id"]))
        out.append({"title": title, "cards": cards})
    return out


def set_avatar(user, card_id):
    """設定大頭貼（card_id 空白＝改回預設）；不是自己有的卡回 False"""
    state, _ = GachaState.objects.get_or_create(user=user)
    if not card_id:
        state.avatar = None
    else:
        try:
            cid = int(card_id)
        except (TypeError, ValueError):
            return False
        if not OwnedCard.objects.filter(user=user, card_id=cid).exclude(card__file="").exists():
            return False
        state.avatar_id = cid
    state.save(update_fields=["avatar"])
    return True
