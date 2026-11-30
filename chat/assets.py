"""
貼圖包與背景素材管理架構：
- 貼圖設定檔：chat/data/stickers.json（支援本機 static 或外部 CDN 網址，推薦 Animated WebP）
- 背景設定檔：chat/data/backgrounds.json（支援靜態圖 static 與動態素材 dynamic：canvas 特效或輕量循環 mp4/webm）
新增素材時只要把檔案放到 static/chat/（或外部 CDN）並在對應 JSON 加上一筆即可生效。
"""
import json
from pathlib import Path

from django.templatetags.static import static

DATA_DIR = Path(__file__).resolve().parent / "data"


def _resolve_url(path_or_url: str) -> str:
    if not path_or_url:
        return ""
    if path_or_url.startswith(("http://", "https://", "/")):
        return path_or_url
    try:
        return static(path_or_url)
    except ValueError:
        return f"/static/{path_or_url.lstrip('/')}"


def load_sticker_packs():
    p = DATA_DIR / "stickers.json"
    if not p.exists():
        return []
    raw = json.loads(p.read_text(encoding="utf-8"))
    packs = []
    for pack in raw.get("packs", []):
        stickers = []
        for s in pack.get("stickers", []):
            stickers.append({
                "id": s["id"],
                "label": s.get("label", s["id"]),
                "url": _resolve_url(s.get("file", "")),
                "animated": bool(s.get("animated", True)),
            })
        packs.append({
            "id": pack["id"],
            "name": pack["name"],
            "icon": pack.get("icon", "✨"),
            "stickers": stickers,
        })
    return packs


def get_sticker_map():
    m = {}
    for pack in load_sticker_packs():
        for s in pack["stickers"]:
            m[s["id"]] = s
    return m


def load_backgrounds():
    p = DATA_DIR / "backgrounds.json"
    if not p.exists():
        return {"static": [], "dynamic": []}
    raw = json.loads(p.read_text(encoding="utf-8"))
    out = {"static": [], "dynamic": []}
    for bg in raw.get("static", []):
        out["static"].append({
            "id": bg["id"],
            "name": bg["name"],
            "url": _resolve_url(bg.get("file", "")),
            "thumb": _resolve_url(bg.get("thumb") or bg.get("file", "")),
        })
    for bg in raw.get("dynamic", []):
        out["dynamic"].append({
            "id": bg["id"],
            "name": bg["name"],
            "kind": bg.get("kind", "video"),  # "canvas" or "video"
            "effect": bg.get("effect", ""),
            "url": _resolve_url(bg.get("file", "")),
            "poster": _resolve_url(bg.get("poster", "")),
        })
    return out
