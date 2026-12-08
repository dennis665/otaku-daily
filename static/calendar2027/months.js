// 12 個月的資料。之後要換圖、加動畫素材（例如 cast 立繪、影片）就改這裡。
// 圖片位置：本機版讀 assets/；放進其他網站時，可在載入這支檔案前定義
//   window.CAL_IMG = (kind, mm) => 網址
//   kind：month＝單月大圖、thumb＝格子縮圖、anim＝動態影片、panel＝疊在影片上的月曆面板；mm 是 "01"～"12"
window.MONTHS = Array.from({ length: 12 }, (_, i) => {
  const m = String(i + 1).padStart(2, "0");
  const LOCAL = {
    month: (mm) => `assets/months/${mm}.jpg`,
    thumb: (mm) => `assets/thumbs/${mm}.jpg`,
    anim: (mm) => `assets/anim/${mm}.mp4`,
    panel: (mm) => `assets/panels/panel_${mm}.webp`,
  };
  const img = window.CAL_IMG || ((kind, mm) => LOCAL[kind](mm));
  const en = ["January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"][i];
  return {
    month: i + 1,
    label: `${i + 1}月`,
    en,
    image: img("month", m),   // 單月全畫面
    thumb: img("thumb", m),   // 總覽格子
    anim: img("anim", m),     // 單月動態影片（js/motion.js 播放）
    panel: img("panel", m),   // 疊在動態影片上的月曆面板（透明圖）
  };
});
