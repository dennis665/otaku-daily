# 新增 🌦️ 天氣分頁：已經設定過分頁的帳號也先隱藏（和新帳號一樣預設不顯示，要用再從 🧩 分頁設定打開）

from django.db import migrations


def hide_weather(apps, schema_editor):
    UserPrefs = apps.get_model("player", "UserPrefs")
    for p in UserPrefs.objects.all():
        tabs = list(p.hidden_tabs or [])
        if "weather" not in tabs:
            p.hidden_tabs = tabs + ["weather"]
            p.save(update_fields=["hidden_tabs"])


class Migration(migrations.Migration):

    dependencies = [
        ("player", "0006_intro_seen"),
    ]

    operations = [
        migrations.RunPython(hide_weather, migrations.RunPython.noop),
    ]
