"""
cron-job.org「Ukiyo 提醒檢查」被自動停用時，網站醒來就自己把它重新啟用。

為什麼會被停用：Render 免費主機半夜休眠後，只有真的瀏覽器打開才叫得醒（排程服務、curl 這類請求
只會拿到 503／429，`x-render-routing: hibernate-rate-limited`），所以檢查時段開始（06:00）起 cron-job.org 每分鐘都失敗，
連續 26 次失敗就被 cron-job.org 自動停用（2026-12-12、12-21 都發生過），要等有人打開 App 網站才會醒。

做法：記下 /notify/tick/ 最後被呼叫的時間（`note_tick`）。其他請求進來時（＝有人打開 App），
如果在檢查時段內、而且超過 STALE 沒有 tick，就在背景呼叫 cron-job.org API：排程被停用就重新啟用。
平常 cron 每分鐘都有呼叫，所以完全不會呼叫 API（cron-job.org 免費帳號 API 每天有次數上限）；
同一個網站最多每 COOLDOWN 檢查一次。金鑰放在環境變數 CRONJOB_API_KEY（只在正式站設定），沒設定就什麼都不做。
"""
import json
import logging
import os
import threading
import urllib.request
from datetime import timedelta

from django.core.cache import caches
from django.utils import timezone

from .reminders import ACTIVE_END_HOUR, ACTIVE_START_HOUR

logger = logging.getLogger(__name__)

API = "https://api.cron-job.org/jobs/"
LAST_TICK = "notify:last-tick"
LAST_CHECK = "notify:cron-check"
STALE = timedelta(minutes=3)       # 超過這麼久沒有 tick 就當作排程停了
COOLDOWN = timedelta(minutes=15)   # 兩次檢查至少間隔


def _cache():
    return caches["chat"]


def _key():
    return os.environ.get("CRONJOB_API_KEY", "")


def _job_id():
    return os.environ.get("CRONJOB_JOB_ID", "8803256")


def note_tick(now=None):
    _cache().set(LAST_TICK, now or timezone.now(), 24 * 60 * 60)


def _in_active_hours(now):
    local = timezone.localtime(now)
    # 檢查時段剛開始的幾分鐘不檢查，給 cron-job.org 時間先呼叫
    return ACTIVE_START_HOUR <= local.hour <= ACTIVE_END_HOUR and not (local.hour == ACTIVE_START_HOUR and local.minute < 5)


def should_check(now=None):
    if not _key():
        return False
    now = now or timezone.now()
    if not _in_active_hours(now):
        return False
    last = _cache().get(LAST_TICK)
    if last and now - last < STALE:
        return False
    # add() 只有在沒有這個鍵時才成功，多個工作程序同時進來只有一個會去檢查
    return _cache().add(LAST_CHECK, True, int(COOLDOWN.total_seconds()))


def _request(method, data=None):
    req = urllib.request.Request(API + _job_id(), method=method, data=json.dumps(data).encode() if data else None,
                                 headers={"Authorization": f"Bearer {_key()}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as res:
        body = res.read()
    return json.loads(body) if body else {}


def ensure_enabled():
    """排程被停用就重新啟用；回傳 True＝這次有重新啟用"""
    try:
        if _request("GET").get("jobDetails", {}).get("enabled", True):
            return False
        _request("PATCH", {"job": {"enabled": True}})
        logger.warning("cron-job.org 的提醒檢查被停用了，已重新啟用")
        return True
    except Exception:   # 網路或 API 問題不影響網站
        logger.exception("檢查 cron-job.org 排程失敗")
        return False


class CronWatchMiddleware:
    """有人打開網站時順便檢查排程（在背景執行，不拖慢請求）"""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if not request.path.startswith("/notify/tick") and should_check():
            threading.Thread(target=ensure_enabled, daemon=True).start()
        return self.get_response(request)
