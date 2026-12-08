// 12 個月的資料。之後要換圖、加動畫素材（例如 cast 立繪、影片）就改這裡。
// 圖片都「不含月曆」：月曆面板由 js/panel.js 依選的年份畫在圖上，所以同一套圖可以給 2026、2027 用。
// 圖片位置：本機版讀 assets/；放進其他網站時，可在載入這支檔案前定義
//   window.CAL_IMG = (kind, mm) => 網址
//   kind：raw＝單月大圖（不含月曆）、thumb＝格子縮圖、anim＝動態影片；mm 是 "01"～"12"
window.MONTHS = Array.from({ length: 12 }, (_, i) => {
  const m = String(i + 1).padStart(2, "0");
  const LOCAL = {
    raw: (mm) => `assets/raw/${mm}.jpg`,
    thumb: (mm) => `assets/thumbs/${mm}.jpg`,
    anim: (mm) => `assets/anim/${mm}.mp4`,
  };
  const img = window.CAL_IMG || ((kind, mm) => LOCAL[kind](mm));
  const en = ["January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"][i];
  return {
    month: i + 1,
    label: `${i + 1}月`,
    en,
    image: img("raw", m),     // 單月全畫面（月曆面板另外畫）
    thumb: img("thumb", m),   // 總覽格子
    anim: img("anim", m),     // 單月動態影片（js/motion.js 播放）
  };
});
