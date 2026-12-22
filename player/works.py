"""
🎞 AI 動畫分頁：自己用 AI 製作的原創動畫作品。

新增作品：影片（H.264＋AAC、moov 在檔頭才能邊下載邊播，ffmpeg 加 -movflags +faststart）與封面圖
放 static/video/works/，在 WORKS 加一筆（新的放最前面）。直式影片加 "portrait": True（9:16 框）；有逐字歌詞 JSON 加 "lyrics"（影片下方卡拉 OK 歌詞，Ukiyo看板娘_晴音/MV/make_lyrics.py 產生）。影片由網站的靜態檔提供（WhiteNoise 支援分段讀取，
iPhone 可以邊下載邊播），service worker 不會把整支影片存進手機。
"""

WORKS = [
    {
        "slug": "harune-dance-ja",
        "title": "晴れ色ウキヨ",
        "en": "晴天色的 Ukiyo 日文版 — 晴音 3D 舞蹈 MV",
        "tagline": "晴れモード switch on！",
        "genre": "看板娘晴音・3D 舞蹈 MV（日文版）",
        "desc": "3D 晴音跟著原創主題曲跳完整首歌。從按下「晴天模式」開關開始，走過晨光房間、泡泡天空、"
                "彩虹雲海、霓虹轉蛋街與雨後的天空，場景和燈光都跟著節拍變化。影片附日文字幕。",
        "video": "video/works/harune-dance-ja.mp4",
        "poster": "video/works/harune-dance-ja.jpg",
        "duration": "3:49",
        "made": "2026 年 12 月",
        "tags": ["原創", "MV", "3D 舞蹈", "直式", "720p"],
        "portrait": True,
    },
    {
        "slug": "harune-dance-zh",
        "title": "晴天色的 Ukiyo",
        "en": "Harune 3D Dance MV",
        "tagline": "晴天模式，switch on！",
        "genre": "看板娘晴音・3D 舞蹈 MV（中文版）",
        "desc": "3D 晴音跟著原創主題曲跳完整首歌。從按下「晴天模式」開關開始，走過晨光房間、泡泡天空、"
                "彩虹雲海、霓虹轉蛋街與雨後的天空，場景和燈光都跟著節拍變化。影片附中文字幕。",
        "video": "video/works/harune-dance-zh.mp4",
        "poster": "video/works/harune-dance-zh.jpg",
        "duration": "3:49",
        "made": "2026 年 12 月",
        "tags": ["原創", "MV", "3D 舞蹈", "直式", "720p"],
        "portrait": True,
    },
    {
        "slug": "harune-mv",
        "title": "口袋裡的晴天",
        "en": "Pocket Full of Sunshine — 晴音 MV",
        "tagline": "晴天色的 Ukiyo，一起出發吧！",
        "genre": "看板娘晴音・原創歌曲 MV",
        "desc": "Ukiyo 看板娘晴音的第一支 MV。從清晨的房間出發，飛過九份老街、台北101、阿里山雲海，"
                "穿過仙境花園、日月潭與十分天燈，最後在 101 跨年煙火前唱完整首歌。歌曲、畫面全部用 AI 製作。",
        "video": "video/works/harune-mv.mp4",
        "poster": "video/works/harune-mv.jpg",
        "duration": "2:57",
        "made": "2026 年 12 月",
        "tags": ["原創", "MV", "直式", "720p"],
        "portrait": True,
        "lyrics": "video/works/harune-mv-lyrics.json",
    },
    {
        "slug": "daizhuan-99",
        "title": "待轉區的 99 秒",
        "en": "99 Seconds in the Waiting Box",
        "tagline": "全台灣最漫長的 99 秒紅燈，卻是我每天最希望永遠不要變綠燈的瞬間。",
        "genre": "台灣通勤日常・青春戀愛微喜劇",
        "desc": "每天早上 7:25，阿宇都準時滑進十字路口的機車待轉區，只為了跟背著大畫筒的小晴並排停這 99 秒。"
                "後照鏡裡的暗戀、早餐店阿姨的神助攻、午後雷陣雨的騎樓——一段發生在台灣街頭的青春小故事。",
        "video": "video/works/daizhuan-99.mp4",
        "poster": "video/works/daizhuan-99.jpg",
        "duration": "1:31",
        "made": "2026 年 11 月",
        "tags": ["原創", "Happy End", "720p"],
    },
]
