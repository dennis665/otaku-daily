"""母檔後處理：被包住的不透明白塊，用 AI 在 512px 正方形母檔上再判斷一次。
很確定是背景（ML<0.3）就挖掉；前後格同位置都是透明的閃爍白塊放寬到 ML<0.6。
用法：python postfix.py 來源資料夾 輸出資料夾 名稱..."""
import sys, glob, os, numpy as np, cv2
from PIL import Image
from rembg import new_session, remove
sess = new_session("isnet-anime")
src, dst = sys.argv[1], sys.argv[2]
K = lambda r: cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2*r+1, 2*r+1))
for n in sys.argv[3:]:
    fs = sorted(glob.glob(f"{src}/{n}/*.png"))
    A = [np.array(Image.open(f).convert("RGBA")) for f in fs]
    N = len(A); os.makedirs(f"{dst}/{n}", exist_ok=True)
    out = [a.copy() for a in A]; log = []
    for k in range(N):
        a = A[k].astype(np.int32); rgb = a[..., :3]; al = a[..., 3]
        mn = rgb.min(-1); sat = rgb.max(-1) - mn
        w = ((al >= 200) & (mn >= 236) & (sat <= 14)).astype(np.uint8)
        c, lab, st, _ = cv2.connectedComponentsWithStats(w, connectivity=4)
        big = [i for i in range(1, c) if st[i, 4] >= 12]
        if not big: continue
        comp = (rgb * (al[..., None] / 255) + 255 * (1 - al[..., None] / 255)).astype(np.uint8)
        ml = np.asarray(remove(Image.fromarray(comp), session=sess, only_mask=True), np.float32) / 255
        p = A[(k-1) % N][..., 3]; q = A[(k+1) % N][..., 3]
        kill = np.zeros(al.shape, bool)
        for i in big:
            m = lab == i; v = ml[m].mean()
            fmin = min((p[m] < 30).mean(), (q[m] < 30).mean())
            flick = fmin >= 0.5
            if os.environ.get("DBG") and min((p[m] < 30).mean(), (q[m] < 30).mean()) >= 0.5: print("  cand", k, int(st[i,4]), int(st[i,0]), int(st[i,1]), round(float(v),2), round(float((p[m]<30).mean()),2), round(float((q[m]<30).mean()),2))
            if v < 0.3 or (flick and v < 0.6) or (fmin >= 0.75 and v < 0.85):
                kill |= m; log.append((k, int(st[i, 4]), round(float(v), 2), flick))
        if kill.any():
            # 連同旁邊 2px 的淡色抗鋸齒一起處理：近白的直接透明
            ring = cv2.dilate(kill.astype(np.uint8), K(2)).astype(bool) & ~kill & (mn >= 225) & (sat <= 20)
            o = out[k]; o[kill, 3] = 0; o[kill, :3] = 0
            # 輪廓抗鋸齒：用白底反推
            r = ring & (o[..., 3] > 0)
            ref = np.minimum(cv2.erode(mn.astype(np.float32), K(4)), 150)
            aa = np.clip((253 - mn) / np.maximum(253 - ref, 20), 0, 1)[r]
            o[r, 3] = np.minimum(o[r, 3], (aa * 255).astype(np.uint8))
            o[r & (o[..., 3] < 10), 3] = 0
    for f, o in zip(fs, out):
        Image.fromarray(o).save(f"{dst}/{n}/{os.path.basename(f)}")
    print(n, "removed", len(log), "area", sum(l[1] for l in log), log[:6], flush=True)
