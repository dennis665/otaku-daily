"""超時空輝耀姬 Q 版貼圖：白底影片去背＋切段＋輸出透明動態 WebP。

去背原則（避免銀髮被挖空）：
1. 背景＝從畫面邊緣連通的「純白」（中性、>=244）。先侵蝕再連通，輪廓線的小縫不會讓背景漏進頭髮。
2. 被包住的白洞（髮包圈內、手臂空隙）只在「夠大、跟背景一樣平整中性」時才挖掉。
3. 背景旁的淡色（輪廓抗鋸齒、光暈、光點）用白底反推透明度與原色（去白邊）。
"""
import sys, json, glob, os
import cv2
import scipy.ndimage
import numpy as np
from PIL import Image

W = 253.0
ML_HOLE = float(os.environ.get("ML_HOLE", 0.5))
ML_GAP = float(os.environ.get("ML_GAP", 0.6))
ML_SOLID = float(os.environ.get("ML_SOLID", 0.85))
_SESSION = None


def ml_mask(bgr):
    """isnet-anime 動漫角色遮罩（rembg），回傳 0～1"""
    global _SESSION
    from rembg import new_session, remove
    if _SESSION is None:
        _SESSION = new_session("isnet-anime")
    # 先裁出角色範圍再判斷：整張 1920×1080 送進模型會被縮到 1024，角色只佔一小塊，
    # 頭髮與肩膀間的小白縫會被糊成「角色」；裁切後解析度夠，才分得出縫隙是背景
    h, w = bgr.shape[:2]
    out = np.zeros((h, w), np.float32)
    ys, xs = np.nonzero(bgr.min(2) < 236)
    if len(xs) == 0:
        return out
    # 裁成正方形（模型輸入是正方形，長寬比不對會變形、判斷變差），超出畫面的部分補白
    pad = 32
    cx, cy = (int(xs.min()) + int(xs.max())) // 2, (int(ys.min()) + int(ys.max())) // 2
    half = max(int(xs.max()) - int(xs.min()), int(ys.max()) - int(ys.min())) // 2 + pad
    X0, Y0 = cx - half, cy - half
    side = 2 * half
    sq = np.full((side, side, 3), 253, np.uint8)
    x0, y0, x1, y1 = max(X0, 0), max(Y0, 0), min(X0 + side, w), min(Y0 + side, h)
    sq[y0 - Y0:y1 - Y0, x0 - X0:x1 - X0] = bgr[y0:y1, x0:x1]
    m = remove(Image.fromarray(np.ascontiguousarray(sq[..., ::-1])), session=_SESSION, only_mask=True)
    m = np.asarray(m, np.float32) / 255
    out[y0:y1, x0:x1] = m[y0 - Y0:y1 - Y0, x0 - X0:x1 - X0]
    return out
K = lambda r: cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))


def reach(seed, mask):
    """mask 裡與 seed 連通的部分"""
    n, lab = cv2.connectedComponents(mask.astype(np.uint8), connectivity=4)
    ids = np.unique(lab[seed & mask])
    ids = ids[ids > 0]
    return np.isin(lab, ids)


def matte(bgr, dbg=None, ml=None):
    """ml：isnet-anime 角色遮罩（0～1，同尺寸）。有給就用它判斷白洞／細縫是不是背景、角色本體維持實心。"""
    im = bgr.astype(np.float32)
    mn = im.min(2)
    sat = im.max(2) - mn
    h, w = mn.shape
    border = np.zeros((h, w), bool)
    border[:2] = border[-2:] = True
    border[:, :2] = border[:, -2:] = True

    # 1) 背景：嚴格純白，侵蝕 2px 後從邊緣連通，再膨脹回來
    cand = (mn >= 244) & (sat <= 9)
    ce = cv2.erode(cand.astype(np.uint8), K(2)).astype(bool)
    n, lab, stats, _ = cv2.connectedComponentsWithStats(ce.astype(np.uint8), connectivity=4)
    border_ids = set(np.unique(lab[border & ce]).tolist()) - {0}
    keep = np.zeros(n, bool)
    holes = []
    for i in range(1, n):
        if i in border_ids:
            keep[i] = True
            continue
        x, y, bw, bh, area = stats[i]
        if area < 300:
            continue
        # 被包住的白區：外圍大多是黑色輪廓線才算「露出背景的洞」
        # （銀髮亮部的邊緣是漸層，不是輪廓線）
        x0, y0, x1, y1 = max(x - 20, 0), max(y - 20, 0), min(x + bw + 20, w), min(y + bh + 20, h)
        m = (lab[y0:y1, x0:x1] == i).astype(np.uint8)
        full = cv2.dilate(cv2.dilate(m, K(2)) & cand[y0:y1, x0:x1].astype(np.uint8), K(1))
        ring = cv2.dilate(full, K(6)).astype(bool) & ~cv2.dilate(full, K(1)).astype(bool)
        dark = float((mn[y0:y1, x0:x1][ring] < 140).mean())
        px = im[y0:y1, x0:x1][m.astype(bool)]
        pmn = px.min(1)
        if ml is not None:
            ok = float(ml[y0:y1, x0:x1][m.astype(bool)].mean()) < ML_HOLE and pmn.mean() >= 245
        else:
            ok = dark >= 0.55 and pmn.mean() >= 247 and (px.max(1) - pmn).mean() <= 4
        if ok:
            keep[i] = True
            holes.append((int(x), int(y), int(area), round(dark, 2)))
    bg = keep[lab]
    bg = cv2.dilate(bg.astype(np.uint8), K(2)).astype(bool) & cand

    # 1b) 細縫：頭髮與袖子之間、髮束之間露出的背景只有幾 px 寬，侵蝕後就消失，
    #     上面找不到。改用沒侵蝕的白區再找一次：兩側大多貼著輪廓線、純白中性才挖掉
    #     （銀髮亮部邊緣是漸層，貼不到深色線）
    # 有 AI 遮罩把關時放寬顏色（壓縮讓縫隙稍微偏灰或帶色偏）
    cand2 = ((mn >= 236) & (sat <= 14)) if ml is not None else cand
    n2, lab2, st2, _ = cv2.connectedComponentsWithStats((cand2 & ~bg).astype(np.uint8), connectivity=4)
    gaps = np.zeros(n2, bool)
    for i in range(1, n2):
        x, y, bw, bh, area = st2[i]
        if area < int(os.environ.get("GAPMIN", 30 if ml is not None else 40)):
            continue
        x0, y0, x1, y1 = max(x - 8, 0), max(y - 8, 0), min(x + bw + 8, w), min(y + bh + 8, h)
        m = (lab2[y0:y1, x0:x1] == i).astype(np.uint8)
        ring = cv2.dilate(m, K(4)).astype(bool) & ~cv2.dilate(m, K(1)).astype(bool)
        dark = float((mn[y0:y1, x0:x1][ring] < 170).mean())
        px = im[y0:y1, x0:x1][m.astype(bool)]
        pmn = px.min(1)
        if ml is not None:
            ok = float(ml[y0:y1, x0:x1][m.astype(bool)].mean()) < ML_GAP and pmn.mean() >= 240
        else:
            ok = dark >= float(os.environ.get("GAPDARK", 0.45)) and pmn.mean() >= 247 and (px.max(1) - pmn).mean() <= 4
        if ok:
            gaps[i] = True
            holes.append((int(x), int(y), int(area), round(dark, 2), "gap"))
    bg |= gaps[lab2]

    # 2) 淡色區：從背景往外，經過「亮的」像素連通（同樣先侵蝕防漏）
    light = mn > 150
    le = cv2.erode(light.astype(np.uint8), K(2)).astype(bool)
    soft = reach(cv2.dilate(bg.astype(np.uint8), K(1)).astype(bool), le)
    soft = cv2.dilate(soft.astype(np.uint8), K(2)).astype(bool) & light & ~bg
    n_s, lab_s = cv2.connectedComponents(soft.astype(np.uint8), connectivity=8)
    if n_s > 1:
        thin = np.zeros(n_s, bool)
        # 淡色區外圍大多直接碰到背景＝光暈（光點、光芒、光軌）；
        # 被輪廓線包住、只在小縫碰到背景＝實心（臉、腿、頭髮），不能做成半透明
        ring = cv2.dilate(soft.astype(np.uint8), K(2)).astype(bool) & ~soft
        ring_lab = np.where(ring, scipy.ndimage.grey_dilation(lab_s, size=(5, 5)), 0)
        frac = scipy.ndimage.mean(bg.astype(np.float32), ring_lab, index=np.arange(1, n_s))
        thin[1:] = np.nan_to_num(np.asarray(frac)) >= float(os.environ.get("OPEN", 0.45))
        # 或是很薄（最厚處離背景 16px 內：光點、光軌、黏在頭髮旁的光芒）
        dist = cv2.distanceTransform((~bg).astype(np.uint8), cv2.DIST_L2, 5)
        mx = scipy.ndimage.maximum(dist, lab_s, index=np.arange(1, n_s))
        thin[1:] |= np.asarray(mx) <= float(os.environ.get("THIN", 16))
        # 輪廓外側的壓縮雜色（白邊）：從背景出發、不穿過輪廓線走 7px 內的淡色像素
        near = bg.copy()
        for _ in range(int(os.environ.get("NEAR", 7))):
            near = cv2.dilate(near.astype(np.uint8), K(1)).astype(bool) & (light | bg)
        soft = thin[lab_s] | (near & soft)
        # 光暈裡較深、不鮮豔的顏色（膚色、淡色愛心：亮度 < 225 且鮮豔度 < 50）離背景超過 7px 就當實心：
        # 輪廓線很淡的腿會跟旁邊光暈連成一片，不能整片變半透明
        soft &= near | (mn >= float(os.environ.get("SKIN", 225))) | (sat >= float(os.environ.get("SKINSAT", 50)))
        if ml is not None:
            # 模型很確定是角色的地方（臉、腿、白色噴氣）離背景超過 7px 就維持實心
            soft &= near | (ml < ML_SOLID)
    # 背景周圍 3px 的過渡帶（輪廓抗鋸齒）一律反推
    band = cv2.dilate(bg.astype(np.uint8), K(3)).astype(bool)
    unmix = (soft | band) & ~bg

    # 3) 反推透明度：參考色＝附近最深的顏色（輪廓），上限 160 讓光暈半透明
    ref = cv2.erode(mn, K(4))
    ref = np.minimum(ref, float(os.environ.get("CAP", 150)))
    a = np.clip((W - mn) / np.maximum(W - ref, 20.0), 0, 1)
    alpha = np.ones((h, w), np.float32)
    # 淡色光點／光暈稍微加實（淡入中的愛心在深色底才不會灰灰的）
    a = a ** float(os.environ.get("GAMMA", 0.75))
    alpha[unmix] = a[unmix]
    alpha[bg] = 0
    alpha[alpha < 0.04] = 0
    n_, lab_, st_, _ = cv2.connectedComponentsWithStats((alpha > 0).astype(np.uint8), connectivity=8)
    alpha[np.isin(lab_, [i for i in range(1, n_) if st_[i, 4] < 4])] = 0

    # 去白邊：C = a*F + (1-a)*W
    af = np.maximum(alpha, 1e-3)[..., None]
    fg = np.clip((im - (1 - af) * W) / af, 0, 255)
    fg = np.where(alpha[..., None] > 0, fg, 0)
    if dbg is not None:
        dbg["holes"] = holes
    return fg, alpha


def best_loop(frames_small, min_len):
    F = frames_small
    n = len(F)
    best = None
    for i in range(n):
        for j in range(i + min_len, n):
            d = float(np.abs(F[i] - F[j]).mean())
            if best is None or d < best[0]:
                best = (d, i, j)
    return best


def main():
    src_dir, out_dir, name, a, b = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), int(sys.argv[5])
    size = int(os.environ.get("SIZE", 320))
    step = int(os.environ.get("STEP", 2))  # 30fps -> 15fps
    os.makedirs(out_dir, exist_ok=True)
    idx = list(range(a, b + 1))
    small = np.stack([cv2.resize(cv2.imread(f"{src_dir}/f{i:04d}.png", 0), (96, 54)).astype(np.float32) for i in idx])
    d, i0, j0 = best_loop(small, min(int(os.environ.get("MINLEN", 90)), len(idx) - 1))
    use = idx[i0:j0]  # j0 視為與 i0 相同，不重複
    use = use[::step]
    print(name, "loop", use[0], "->", idx[j0], "seam", round(d, 2), "frames", len(use))

    rgba = []
    hole_log = []
    for k in use:
        dbg = {}
        fr = cv2.imread(f"{src_dir}/f{k:04d}.png")
        fg, al = matte(fr, dbg, None if os.environ.get("NOML") else ml_mask(fr))
        hole_log.append(len(dbg["holes"]))
        rgba.append(np.dstack([fg[..., ::-1], al * 255]).astype(np.float32))
    print(name, "holes per frame", hole_log)

    # 銜接：頭尾差異大時，最後 4 格淡入到第一格（預乘色混合）
    fade = int(os.environ.get("FADE", 0))  # 淡入淡出會留下兩個姿勢疊在一起的殘影，預設不用
    if fade:
        first = rgba[0]
        for t in range(fade):
            w2 = (t + 1) / (fade + 1)
            cur = rgba[-fade + t]
            pa = cur[..., 3:] / 255 * (1 - w2) + first[..., 3:] / 255 * w2
            pc = cur[..., :3] * cur[..., 3:] / 255 * (1 - w2) + first[..., :3] * first[..., 3:] / 255 * w2
            col = np.where(pa > 1e-3, pc / np.maximum(pa, 1e-3), 0)
            rgba[-fade + t] = np.dstack([col, pa * 255])

    # 裁切：所有格聯集的外框，補成正方形留 3% 邊
    union = (np.max([r[..., 3] for r in rgba], axis=0) > 20).astype(np.uint8)
    # 忽略零星雜點（例如角落單一像素），不然裁切範圍會被撐大
    n_, lab_, st_, _ = cv2.connectedComponentsWithStats(union, connectivity=8)
    union = np.isin(lab_, [i for i in range(1, n_) if st_[i, 4] >= 40])
    ys, xs = np.where(union)
    y0, y1, x0, x1 = ys.min(), ys.max(), xs.min(), xs.max()
    side = int(max(y1 - y0, x1 - x0) * 1.06)
    cy, cx = (y0 + y1) // 2, (x0 + x1) // 2
    pad = side
    frames = []
    for r in rgba:
        r = cv2.copyMakeBorder(r, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=0)
        c = r[cy + pad - side // 2: cy + pad - side // 2 + side, cx + pad - side // 2: cx + pad - side // 2 + side]
        # 預乘後縮小，避免邊緣被透明黑色染暗
        al = c[..., 3:] / 255
        pm = np.dstack([c[..., :3] * al, al * 255])
        pm = cv2.resize(pm, (size, size), interpolation=cv2.INTER_AREA)
        al2 = pm[..., 3:] / 255
        col = np.where(al2 > 1e-3, pm[..., :3] / np.maximum(al2, 1e-3), 0)
        a8 = np.rint(np.clip(pm[..., 3:], 0, 255)); a8[a8 >= 252] = 255
        out = np.dstack([np.rint(np.clip(col, 0, 255)), a8]).astype(np.uint8)
        frames.append(Image.fromarray(out, "RGBA"))
    d2 = f"{out_dir}/{name}"
    os.makedirs(d2, exist_ok=True)
    for t, f in enumerate(frames):
        f.save(f"{d2}/{t:03d}.png")
    print(name, "crop", side, "->", size, "frames", len(frames))


if __name__ == "__main__":
    main()
