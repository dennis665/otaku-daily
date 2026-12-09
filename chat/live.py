"""
聊天室「有沒有新訊息」的輕量檢查：沒有新訊息時完全不查資料庫

- 每個群組最新一則訊息的編號記在 caches["chat"]（正式站是 /tmp 底下的檔案快取，
  gunicorn 的多個工作程序共用同一份；測試時改用記憶體快取）
- 有新訊息（資料庫交易完成後）直接把快取更新成新編號；刪訊息時清掉，下次檢查再從資料庫算一次
- 前端每幾秒呼叫 /chat/api/groups/<id>/ping/，只帶簽章過的通行證（使用者＋群組），
  不讀登入 session、不查會員資格，因此閒置時一次資料庫查詢都沒有；
  看到編號比自己最新的大，才呼叫一般的訊息 API（那支會正常檢查登入與成員資格）
- 快取從資料庫算出來的值只保留 10 分鐘（極少數同時送出的競爭情況最多延遲這麼久）
"""
from django.core import signing
from django.core.cache import caches
from django.db import transaction
from django.db.models import Max

PING_SALT = "chat.ping"
PING_MAX_AGE = 60 * 60 * 12        # 通行證 12 小時有效，過期時前端改走一般 API 換新的
# 從資料庫算出的值保留 6 小時：新訊息、收回都會主動更新快取（_bump），不用常常回資料庫重算；
# 原本 10 分鐘，安靜的群組只要有人開著聊天頁就每 10 分鐘叫醒一次資料庫（Neon 依醒著的時間計費）
DB_VALUE_TTL = 60 * 60 * 6
PUSHED_VALUE_TTL = 60 * 60 * 24    # 送訊息時寫入的值保留 1 天


def _cache():
    return caches["chat"]


def _key(group_id):
    return f"chat:latest:{group_id}"


def latest_id(group_id):
    """群組最新訊息編號；快取有就不查資料庫"""
    v = _cache().get(_key(group_id))
    if v is not None:
        return v
    from .models import ChatMessage

    v = ChatMessage.objects.filter(group_id=group_id).aggregate(m=Max("id"))["m"] or 0
    # add：如果這段期間剛好有人送出新訊息、快取已被寫入較新的值，就不要用舊值蓋掉
    _cache().add(_key(group_id), v, DB_VALUE_TTL)
    return _cache().get(_key(group_id), v)


def _bump(key, value, ttl):
    """快取的值只往上加（取較大的）。讀－比－寫中間加鎖：兩個人幾乎同時送訊息時，
    不會發生較小的編號蓋掉較大的、有人一直看不到對方訊息的情形；搶不到鎖就刪掉，讓下一次從資料庫重算"""
    import time

    lock = f"{key}:lock"
    for _ in range(25):
        if _cache().add(lock, 1, 5):
            try:
                cur = _cache().get(key) or 0
                if value > cur:
                    _cache().set(key, value, ttl)
            finally:
                _cache().delete(lock)
            return
        time.sleep(0.02)
    _cache().delete(key)


def note_new_message(group_id, message_id):
    """新訊息存進資料庫後呼叫（等交易完成才更新，避免別人先看到編號卻讀不到訊息）"""
    transaction.on_commit(lambda: _bump(_key(group_id), message_id, PUSHED_VALUE_TTL))


def forget(group_id):
    transaction.on_commit(lambda: _cache().delete(_key(group_id)))


# ---------- 收回訊息：每個群組最後一次收回的時間（前端比對到不同就去讀「哪些被收回」） ----------
def _rev_key(group_id):
    return f"chat:rev:{group_id}"


def recall_rev(group_id):
    v = _cache().get(_rev_key(group_id))
    if v is not None:
        return v
    from .models import ChatMessage

    last = ChatMessage.objects.filter(group_id=group_id).aggregate(m=Max("recalled_at"))["m"]
    v = last.timestamp() if last else 0
    _cache().add(_rev_key(group_id), v, DB_VALUE_TTL)
    return _cache().get(_rev_key(group_id), v)


def note_recall(group_id, ts):
    transaction.on_commit(lambda: _bump(_rev_key(group_id), ts, PUSHED_VALUE_TTL))


# ---------- 已讀：有人的已讀位置往前移就換一個版本號，前端比對到不同才去讀大家的已讀位置 ----------
def _read_key(group_id):
    return f"chat:read:{group_id}"


def read_rev(group_id):
    """快取沒有就回 0（不查資料庫；前端看到不一樣只會多讀一次）"""
    return _cache().get(_read_key(group_id)) or 0


def note_read(group_id):
    import time

    transaction.on_commit(lambda: _cache().set(_read_key(group_id), round(time.time(), 3), PUSHED_VALUE_TTL))


# ---------- 通行證：簽章過的「使用者＋他所在的群組」，ping 不用查資料庫就知道可以回報哪些群組 ----------
MAX_TOKEN_GROUPS = 50


def make_token(user_id, group_ids):
    return signing.dumps([user_id, sorted(group_ids)[:MAX_TOKEN_GROUPS]], salt=PING_SALT, compress=True)


def read_token(token):
    """通行證有效 → 回傳群組編號清單；否則 None"""
    try:
        uid, gids = signing.loads(token or "", salt=PING_SALT, max_age=PING_MAX_AGE)
    except (signing.BadSignature, ValueError, TypeError):
        return None
    if not isinstance(gids, list):
        return None
    return [g for g in gids if isinstance(g, int)]
