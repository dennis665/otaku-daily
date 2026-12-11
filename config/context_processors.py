from django.conf import settings


def app_env(request):
    """讓所有頁面都能判斷目前是正式站還是測試站"""
    return {"app_env": settings.APP_ENV, "app_version": settings.APP_VERSION, "app_built": settings.APP_BUILT}


def bgm(request):
    """登入後每一頁都放全站背景音樂（base.html 的 data-bgm，static/js/bgm.js 播放）"""
    user = getattr(request, "user", None)
    if not (user and user.is_authenticated):
        return {}
    from player.playlist import bgm_url
    return {"bgm_url": bgm_url()}
