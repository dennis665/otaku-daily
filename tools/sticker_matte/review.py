"""審核用：把動態 WebP 的幾格畫在深色（聊天室）與洋紅底上，破洞與白邊一眼可見。"""
import sys
from PIL import Image

files = sys.argv[2:]
out = sys.argv[1]
cols = int(__import__("os").environ.get("COLS", 4))
S = int(__import__("os").environ.get("TS", 320))
rows = []
for f in files:
    im = Image.open(f)
    n = im.n_frames
    pick = [round(k * (n - 1) / (cols - 1)) for k in range(cols)]
    row = []
    for k in pick:
        im.seek(k)
        fr = im.convert("RGBA").resize((S, S), Image.LANCZOS)
        for bgc in ((26, 23, 54, 255), (255, 0, 160, 255)):
            bg = Image.new("RGBA", (S, S), bgc)
            bg.alpha_composite(fr)
            row.append(bg)
    rows.append(row)
W = Image.new("RGB", (S * cols * 2, S * len(rows)))
for y, row in enumerate(rows):
    for x, t in enumerate(row):
        W.paste(t.convert("RGB"), (x * S, y * S))
W.save(out, quality=88)
