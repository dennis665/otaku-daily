// 12 個月的資料。之後要換圖、加動畫素材（例如 cast 立繪、影片）就改這裡。
// 圖片位置：本機版讀 assets/；放進其他網站時，可在載入這支檔案前定義
//   window.CAL_IMG = (kind, mm) => 網址   （kind 是 "month" 或 "thumb"，mm 是 "01"～"12"）
window.MONTHS = Array.from({ length: 12 }, (_, i) => {
  const m = String(i + 1).padStart(2, "0");
  const img = window.CAL_IMG || ((kind, mm) => `assets/${kind === "month" ? "months" : "thumbs"}/${mm}.jpg`);
  const en = ["January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"][i];
  return {
    month: i + 1,
    label: `${i + 1}月`,
    en,
    image: img("month", m),   // 單月全畫面
    thumb: img("thumb", m),   // 總覽格子
    // anim: { video: "assets/anim/01.mp4", cast: [...] },  // 之後導入動畫用
  };
});
