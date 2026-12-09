/*
 * 單月全畫面的動態（每月一支 15 秒影片）
 * - 影片放在插畫那一層，月曆面板（js/panel.js 畫的毛玻璃面板）一直疊在最上面，影片播放時面板照樣顯示
 * - 全畫面左上兩個開關，設定記在這台手機（localStorage）：
 *     ✨ 動態：打開才播放影片；關掉就是原本的靜態月曆
 *     🔁 重複：打開會一直重複播放；關掉播完一次停在最後一格
 * - 只有看到的那個月才下載、播放影片（影片沒有聲音）
 * 依賴 calendar.js 發出的 calendar:open / calendar:change / calendar:close 事件。
 */
(() => {
  const MONTHS = window.MONTHS;
  const cal = window.AohakoCalendar;
  const viewer = document.getElementById("viewer");
  const slides = [...document.querySelectorAll("#viewerTrack .slide")];
  if (!cal || !viewer || !slides.length) return;

  const KEY = "aohakoCalMotion";
  const prefs = Object.assign({ on: true, loop: true }, JSON.parse(localStorage.getItem(KEY) || "{}"));
  const save = () => localStorage.setItem(KEY, JSON.stringify(prefs));
  const FADE_MS = 400;
  let current = -1;   // 正在播動態的月份（0~11）

  /* ---------- 開關 ---------- */
  const bar = document.createElement("div");
  bar.className = "viewer-motion";
  bar.innerHTML = `
    <button type="button" data-k="on" aria-label="動態">✨ 動態</button>
    <button type="button" data-k="loop" aria-label="重複播放">🔁 重複</button>`;
  viewer.appendChild(bar);
  const btns = [...bar.querySelectorAll("button")];
  const paint = () => btns.forEach((b) => {
    b.setAttribute("aria-pressed", String(!!prefs[b.dataset.k]));
    b.disabled = b.dataset.k === "loop" && !prefs.on;
  });
  bar.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.disabled) return;
    prefs[b.dataset.k] = !prefs[b.dataset.k];
    save();
    paint();
    if (b.dataset.k === "on") prefs.on ? play(cal.month - 1) : stopAll();
    else if (prefs.loop && current !== -1) {
      const v = layer(current).video;
      if (v.ended) restart(current);   // 已經播完停住的，打開重複就接著播
    }
  });
  paint();

  /* ---------- 影片圖層 ---------- */
  function layer(i) {
    const frame = slides[i].querySelector(".slide-frame");
    let video = frame.querySelector(".slide-video");
    if (!video) {
      video = document.createElement("video");
      video.className = "slide-video";
      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      video.setAttribute("playsinline", "");
      video.setAttribute("muted", "");
      video.preload = "none";
      video.disablePictureInPicture = true;
      // 月曆面板（js/panel.js 的 .cal-panel）疊在影片上面，所以影片插在面板前面
      frame.insertBefore(video, frame.querySelector(".cal-panel"));
      video.addEventListener("playing", () => { if (current === i) frame.classList.add("is-playing"); });
      video.addEventListener("ended", () => { if (current === i && prefs.loop) restart(i); });
    }
    return { frame, video };
  }

  function play(i) {
    if (!prefs.on || i < 0 || !MONTHS[i].anim) return;
    if (current !== i) stopAll();
    current = i;
    const { video } = layer(i);
    if (!video.src) video.src = MONTHS[i].anim;
    video.play().catch(() => {});   // 省電模式等不允許自動播放時，就維持靜態月曆
  }

  // 重複播放：先淡回靜態插畫，再從頭播，避免最後一格跳回第一格太突兀
  function restart(i) {
    const { frame, video } = layer(i);
    frame.classList.remove("is-playing");
    setTimeout(() => {
      if (current !== i || !prefs.on) return;
      video.currentTime = 0;
      video.play().catch(() => {});
    }, FADE_MS);
  }

  function stopAll() {
    slides.forEach((s, k) => {
      const v = s.querySelector(".slide-video");
      if (!v) return;
      v.pause();
      s.querySelector(".slide-frame").classList.remove("is-playing");
      setTimeout(() => {
        if (!v.paused) return;
        v.currentTime = 0;
        // 已經不是看的那個月：放掉影片（手機同時抓著好幾支影片的解碼器很吃記憶體），
        // 再滑回來時重新載入（service worker 存在手機裡，不用再下載）
        if (current !== k && v.getAttribute("src")) { v.removeAttribute("src"); v.load(); }
      }, FADE_MS);
    });
    current = -1;
  }

  document.addEventListener("calendar:open", (e) => play(e.detail.month - 1));
  document.addEventListener("calendar:change", (e) => { stopAll(); play(e.detail.month - 1); });
  document.addEventListener("calendar:close", stopAll);
  // 切到背景時暫停，回來再接著播
  document.addEventListener("visibilitychange", () => {
    if (current === -1) return;
    const v = layer(current).video;
    if (document.hidden) v.pause();
    else if (!v.ended) v.play().catch(() => {});
  });
})();
