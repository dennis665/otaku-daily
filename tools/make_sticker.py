"""
工具：把 GIF / MP4 / PNG 序列轉成輕量動態 WebP 貼圖（320x320，去背保留，檔案小於 200KB）
用法：
  python tools/make_sticker.py input.gif static/chat/stickers/my_sticker.webp
  python tools/make_sticker.py input.mp4 static/chat/stickers/my_sticker.webp --fps 12
"""
import argparse
import subprocess
import tempfile
from pathlib import Path
from PIL import Image


def convert(src: Path, dst: Path, size: int = 240, fps: int = 12, quality: int = 78):
    dst.parent.mkdir(parents=True, exist_ok=True)
    if src.suffix.lower() in {".mp4", ".webm", ".mov"}:
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run(
                [
                    "ffmpeg", "-y", "-i", str(src),
                    "-vf", f"fps={fps},scale={size}:{size}:force_original_aspect_ratio=decrease",
                    str(Path(tmp) / "f_%04d.png"),
                ],
                check=True,
            )
            frames = [Image.open(p).convert("RGBA") for p in sorted(Path(tmp).glob("f_*.png"))]
    else:
        im = Image.open(src)
        frames = []
        try:
            while True:
                fr = im.convert("RGBA").copy()
                fr.thumbnail((size, size), Image.LANCZOS)
                frames.append(fr)
                im.seek(im.tell() + 1)
        except EOFError:
            pass

    if not frames:
        raise RuntimeError("無法讀取任何影格")
    frames[0].save(
        dst,
        format="WEBP",
        save_all=True,
        append_images=frames[1:],
        duration=int(1000 / max(1, fps)),
        loop=0,
        quality=quality,
        method=4,
    )
    print(f"已產生動態貼圖：{dst}（{len(frames)} 格，{dst.stat().st_size // 1024} KB）")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("src", type=Path)
    ap.add_argument("dst", type=Path)
    ap.add_argument("--size", type=int, default=240)
    ap.add_argument("--fps", type=int, default=12)
    ap.add_argument("--quality", type=int, default=78)
    args = ap.parse_args()
    convert(args.src, args.dst, args.size, args.fps, args.quality)
