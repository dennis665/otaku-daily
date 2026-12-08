/*
 * 青春之箱 2027 年曆
 * - 總覽：背景 + 12 個月格子
 * - 點格子：卡片從格子位置放大成全畫面（FLIP 轉場）
 * - 全畫面：左右滑動／按鈕／方向鍵切換月份，✕ 或返回鍵回總覽
 *
 * 之後加動畫的掛點：每次狀態變化都會在 document 上發出事件
 *   calendar:open   { month }   展開單月
 *   calendar:change { month, from }   切換月份
 *   calendar:close  { month }   回到總覽
 * 例如：document.addEventListener("calendar:change", e => playMonthAnim(e.detail.month))
 */
(() => {
  const MONTHS = window.MONTHS;
  const $ = (s) => document.querySelector(s);
  const stage = $("#stage");
  const grid = $("#monthGrid");
  const viewer = $("#viewer");
  const track = $("#viewerTrack");
  const dots = $("#viewerDots");
  const btnPrev = $("#btnPrev");
  const btnNext = $("#btnNext");

  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const cssMs = (name) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;

  let index = -1;      // 目前全畫面的月份（0~11），-1 表示在總覽
  let busy = false;    // 轉場中不接受新操作

  const emit = (type, detail) => document.dispatchEvent(new CustomEvent(type, { detail }));

  /* ---------- 建立畫面 ---------- */
  MONTHS.forEach((m, i) => {
    const li = document.createElement("li");
    li.innerHTML = `
      <button class="month-card" style="--i:${i}" data-index="${i}" aria-label="${m.label}（${m.en}）">
        <img src="${m.thumb}" alt="" loading="eager" decoding="async">
        <span class="badge">${m.label}</span>
      </button>`;
    grid.appendChild(li);

    const slide = document.createElement("div");
    slide.className = "slide";
    slide.dataset.index = i;
    slide.innerHTML = `
      <div class="slide-blur"></div>
      <div class="slide-frame"><img alt="2027 年 ${m.label}" decoding="async" draggable="false"></div>`;
    track.appendChild(slide);

    dots.appendChild(document.createElement("span"));
  });
  const cards = [...grid.querySelectorAll(".month-card")];
  const slides = [...track.children];

  // 只載入目前月份與前後各一個月的大圖
  function ensureLoaded(i) {
    [i - 1, i, i + 1].forEach((k) => {
      const s = slides[k];
      if (!s || s.dataset.loaded) return;
      s.dataset.loaded = "1";
      s.querySelector(".slide-frame img").src = MONTHS[k].image;
      s.querySelector(".slide-blur").style.backgroundImage = `url("${MONTHS[k].thumb}")`;
    });
  }

  function setIndex(i, { animate = true } = {}) {
    const from = index;
    index = Math.max(0, Math.min(MONTHS.length - 1, i));
    ensureLoaded(index);
    if (!animate) track.classList.add("is-dragging");
    track.style.setProperty("--index", index);
    if (!animate) { track.offsetWidth; track.classList.remove("is-dragging"); }
    track.style.transform = "";
    btnPrev.disabled = index === 0;
    btnNext.disabled = index === MONTHS.length - 1;
    [...dots.children].forEach((d, k) => d.classList.toggle("on", k === index));
    if (from !== -1 && from !== index) emit("calendar:change", { month: index + 1, from: from + 1 });
  }

  /* ---------- FLIP：格子 ↔ 全畫面 ---------- */
  function flipTransform(fromRect, toRect) {
    const sx = fromRect.width / toRect.width;
    const sy = fromRect.height / toRect.height;
    const dx = fromRect.left - toRect.left;
    const dy = fromRect.top - toRect.top;
    return `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
  }

  async function open(i, { pushHistory = true } = {}) {
    if (busy || index !== -1) return;
    busy = true;
    setIndex(i, { animate: false });
    const card = cards[i];
    const frame = slides[i].querySelector(".slide-frame");

    viewer.classList.add("is-open");
    viewer.setAttribute("aria-hidden", "false");
    stage.dataset.state = "detail";
    card.classList.add("is-source");

    if (!reduceMotion) {
      const anim = frame.animate(
        [{ transform: flipTransform(card.getBoundingClientRect(), frame.getBoundingClientRect()), borderRadius: "16px" },
         { transform: "none", borderRadius: "0px" }],
        { duration: cssMs("--dur-open"), easing: "cubic-bezier(.2,.8,.2,1)" });
      await anim.finished.catch(() => {});
    }
    viewer.classList.add("is-settled");
    if (pushHistory) history.pushState({ month: i + 1 }, "", `#${i + 1}`);
    busy = false;
    emit("calendar:open", { month: i + 1 });
  }

  async function close({ fromHistory = false } = {}) {
    if (busy || index === -1) return;
    busy = true;
    const i = index;
    const card = cards[i];
    const frame = slides[i].querySelector(".slide-frame");
    cards.forEach((c) => c.classList.remove("is-source"));
    card.classList.add("is-source");
    viewer.classList.remove("is-settled");
    stage.dataset.state = "overview";

    if (!reduceMotion) {
      const cardRect = card.getBoundingClientRect();
      const anim = frame.animate(
        [{ transform: "none", borderRadius: "0px" },
         { transform: flipTransform(cardRect, frame.getBoundingClientRect()), borderRadius: "16px" }],
        { duration: cssMs("--dur-open") * .85, easing: "cubic-bezier(.65,0,.35,1)", fill: "forwards" });
      viewer.querySelector(".viewer-backdrop").style.opacity = "0";
      slides[i].querySelector(".slide-blur").style.opacity = "0";
      await anim.finished.catch(() => {});
      anim.cancel();
      viewer.querySelector(".viewer-backdrop").style.opacity = "";
      slides[i].querySelector(".slide-blur").style.opacity = "";
    }
    viewer.classList.remove("is-open");
    viewer.setAttribute("aria-hidden", "true");
    card.classList.remove("is-source");
    index = -1;
    busy = false;
    if (!fromHistory && location.hash) history.back();
    emit("calendar:close", { month: i + 1 });
  }

  function go(delta) {
    if (busy || index === -1) return;
    const next = index + delta;
    if (next < 0 || next >= MONTHS.length) return;
    setIndex(next);
    history.replaceState({ month: next + 1 }, "", `#${next + 1}`);
  }

  /* ---------- 操作 ---------- */
  grid.addEventListener("click", (e) => {
    const card = e.target.closest(".month-card");
    if (card) open(+card.dataset.index);
  });
  $("#btnClose").addEventListener("click", () => close());
  btnPrev.addEventListener("click", () => go(-1));
  btnNext.addEventListener("click", () => go(1));

  document.addEventListener("keydown", (e) => {
    if (index === -1) return;
    if (e.key === "Escape") close();
    else if (e.key === "ArrowLeft") go(-1);
    else if (e.key === "ArrowRight") go(1);
  });

  // 左右滑動切換、往下滑關閉
  let touch = null;
  track.addEventListener("pointerdown", (e) => {
    if (busy || index === -1 || e.button > 0) return;
    touch = { x: e.clientX, y: e.clientY, dx: 0, dy: 0, axis: null, id: e.pointerId };
  });
  track.addEventListener("pointermove", (e) => {
    if (!touch || e.pointerId !== touch.id) return;
    touch.dx = e.clientX - touch.x;
    touch.dy = e.clientY - touch.y;
    if (!touch.axis && Math.hypot(touch.dx, touch.dy) > 8) {
      touch.axis = Math.abs(touch.dx) > Math.abs(touch.dy) ? "x" : "y";
      track.setPointerCapture(e.pointerId);
      track.classList.add("is-dragging");
    }
    if (touch.axis === "x") {
      const edge = (index === 0 && touch.dx > 0) || (index === MONTHS.length - 1 && touch.dx < 0);
      const dx = edge ? touch.dx / 3 : touch.dx;
      track.style.transform = `translate3d(calc(${index * -100}% + ${dx}px), 0, 0)`;
    } else if (touch.axis === "y" && touch.dy > 0) {
      track.style.transform = `translate3d(${index * -100}%, ${touch.dy}px, 0)`;
    }
  });
  const endDrag = () => {
    if (!touch) return;
    const { axis, dx, dy } = touch;
    touch = null;
    track.classList.remove("is-dragging");
    const w = track.clientWidth;
    if (axis === "x" && Math.abs(dx) > w * 0.18) { go(dx < 0 ? 1 : -1); }
    else if (axis === "y" && dy > 120) { track.style.transform = ""; close(); }
    else track.style.transform = "";
  };
  track.addEventListener("pointerup", endDrag);
  track.addEventListener("pointercancel", endDrag);

  // 手機返回鍵／瀏覽器上一頁 = 關閉全畫面
  addEventListener("popstate", () => {
    if (window.AohakoCalendar && window.AohakoCalendar.leaving) return;   // 正要換到行程頁（events.js），不播關閉動畫
    const m = parseInt(location.hash.slice(1), 10);
    if (m >= 1 && m <= 12) { if (index === -1) open(m - 1, { pushHistory: false }); else go(m - 1 - index); }
    else if (index !== -1) close({ fromHistory: true });
  });

  // 網址帶 #7 直接開 7 月
  const initial = parseInt(location.hash.slice(1), 10);
  // 重新整理或從別頁退回來時，這一筆本來就是我們放的（後面已有全年那一筆），不要再多放，否則返回鍵要按很多下
  const st = history.state;
  if (st && st.month === initial) {
    if (st.daySheet) history.back();   // 當天清單已經不在了，退回到月份那一筆
    requestAnimationFrame(() => open(initial - 1, { pushHistory: false }));
  } else if (initial >= 1 && initial <= 12) {
    history.replaceState(null, "", location.pathname + location.search);   // 保留 ?y= 年份
    history.pushState({ month: initial }, "", `#${initial}`);
    requestAnimationFrame(() => open(initial - 1, { pushHistory: false }));
  }

  // leaving：events.js 換到行程頁前先退回全年那一筆，期間的 popstate 不處理
  window.AohakoCalendar = { open, close, go, leaving: false, get month() { return index + 1; } };
})();
