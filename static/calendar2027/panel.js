/*
 * 月曆面板：畫在每月插畫上（版面照 calendar_overlay.py：毛玻璃圓角面板、週末與放假日紅字、節日小字）
 * - 年份可切換（js/holidays.js 有資料的年份），記在這台手機 localStorage aohakoCalYear；網址 ?y=2026 優先
 * - 今天的日期畫圈；有行程的日期在數字下方畫紅點、固定消費扣款日畫綠點，面板右上角顯示本月固定消費合計（js/events.js 呼叫 setMarks）
 * - 點日期發出 calendar:day { date: "2026-12-24", month, day } 事件
 * - 換年份發出 calendar:year { year }
 * 尺寸都用 --u（＝插畫寬 1536 時的 1px），跟原本 PIL 版的座標一樣。
 */
(() => {
  const MONTHS = window.MONTHS;
  const YEARS = window.CAL_YEARS;
  const HOL = window.CAL_HOLIDAYS;
  const FEST = window.CAL_FESTIVALS;
  const KEY = "aohakoCalYear";
  const WEEK = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
  const pad = (n) => String(n).padStart(2, "0");
  const emit = (type, detail) => document.dispatchEvent(new CustomEvent(type, { detail }));

  const now = new Date();
  const dayStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  let todayStr = dayStr(now);
  const pick = (y) => (YEARS.includes(y) ? y : null);
  const urlYear = pick(parseInt(new URLSearchParams(location.search).get("y"), 10));
  let year = urlYear || pick(parseInt(localStorage.getItem(KEY), 10)) || pick(now.getFullYear()) || YEARS[YEARS.length - 1];
  let marks = {};   // { "2026-12-24": 2 } 這一年各日期的行程數
  let money = {};   // { "2026-12-05": 1 } 這一年各日期的固定消費項數（綠點）
  let monthSum = [];   // 各月固定消費合計（元），面板右上角顯示

  const frames = [...document.querySelectorAll("#viewerTrack .slide-frame")];

  /* ---------- 面板 ---------- */
  function weeksOf(y, m) {
    const first = new Date(y, m - 1, 1).getDay();
    const days = new Date(y, m, 0).getDate();
    const cells = Array(first).fill(0).concat(Array.from({ length: days }, (_, i) => i + 1));
    while (cells.length % 7) cells.push(0);
    return cells;
  }

  function build(i) {
    const m = i + 1;
    const cells = weeksOf(year, m);
    const rows = cells.length / 7;
    const hol = HOL[year] || {};
    const fest = FEST[year] || {};
    const panel = document.createElement("div");
    panel.className = `cal-panel rows-${rows}`;
    panel.style.setProperty("--rows", rows);
    const title = `${year} ${MONTHS[i].en} / ${m}月`;
    const sum = monthSum[i] || 0;
    let html = `<div class="cp-title">${title}</div>`
      + (sum ? `<div class="cp-sum" aria-label="本月固定消費合計 ${sum} 元">💰 $${sum.toLocaleString("zh-TW")}</div>` : "")
      + `<div class="cp-week">`;
    html += WEEK.map((w, k) => `<span${k === 0 || k === 6 ? ' class="red"' : ""}>${w}</span>`).join("");
    html += `</div><div class="cp-grid">`;
    cells.forEach((d, k) => {
      if (!d) { html += `<span></span>`; return; }
      const key = `${m}-${d}`;
      const date = `${year}-${pad(m)}-${pad(d)}`;
      const h = hol[key];
      const f = fest[key];
      const red = h || k % 7 === 0 || k % 7 === 6;
      const n = marks[date] || 0;
      const mn = money[date] || 0;
      const label = `${m}月${d}日${h ? `，${h}` : ""}${f ? `，${f}` : ""}${n ? `，${n} 個行程` : ""}${mn ? `，${mn} 項固定消費` : ""}`;
      html += `<button type="button" class="cp-day${red ? " red" : ""}${date === todayStr ? " today" : ""}${n ? " has" : ""}"`
        + ` data-date="${date}" aria-label="${label}"><b>${d}</b>`
        + `<i class="cp-dots">${"<em></em>".repeat(Math.min(n, 3))}${'<em class="m"></em>'.repeat(Math.min(mn, 2))}</i>`
        + (h ? `<small class="hol">${h}</small>` : "")
        + (f ? `<small class="fest">${f}</small>` : "")
        + `</button>`;
    });
    html += `</div>`;
    panel.innerHTML = html;
    frames[i].querySelector(".cal-panel")?.remove();
    frames[i].appendChild(panel);
    frames[i].querySelector("img").alt = `${year} 年 ${MONTHS[i].label}`;
  }

  const buildAll = () => frames.forEach((_, i) => build(i));

  // App 開著過了午夜：切回前景時把「今天」的圈圈移到新的日期
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || dayStr(new Date()) === todayStr) return;
    todayStr = dayStr(new Date());
    buildAll();
  });

  /* ---------- 年份切換：總覽標題＋單月上方按鈕 ---------- */
  const yearNum = document.querySelector(".year-num");
  const switcher = document.createElement("span");
  switcher.className = "year-switch";
  switcher.setAttribute("role", "group");
  switcher.setAttribute("aria-label", "選擇年份");
  switcher.innerHTML = YEARS.map((y) => `<button type="button" data-y="${y}">${y}</button>`).join("");
  yearNum.replaceWith(switcher);
  switcher.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b) setYear(+b.dataset.y);
  });

  const viewer = document.getElementById("viewer");
  const vYear = document.createElement("button");
  vYear.type = "button";
  vYear.className = "viewer-year";
  viewer.appendChild(vYear);
  vYear.addEventListener("click", () => setYear(YEARS[(YEARS.indexOf(year) + 1) % YEARS.length]));

  function paintYear() {
    switcher.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(+b.dataset.y === year)));
    const next = YEARS[(YEARS.indexOf(year) + 1) % YEARS.length];
    vYear.textContent = `${year} ⇄`;
    vYear.setAttribute("aria-label", `目前 ${year} 年，切換到 ${next} 年`);
    vYear.hidden = YEARS.length < 2;
    document.title = document.title.replace(/\d{4}/, year);
  }

  function setYear(y) {
    if (!YEARS.includes(y) || y === year) return;
    year = y;
    marks = {};
    money = {};
    monthSum = [];
    localStorage.setItem(KEY, String(y));
    const u = new URL(location.href);
    u.searchParams.set("y", y);
    history.replaceState(history.state, "", u);
    paintYear();
    buildAll();
    emit("calendar:year", { year });
  }

  /* ---------- 點日期 ---------- */
  document.getElementById("viewerTrack").addEventListener("click", (e) => {
    const b = e.target.closest(".cp-day");
    if (!b) return;
    const [, m, d] = b.dataset.date.split("-").map(Number);
    emit("calendar:day", { date: b.dataset.date, month: m, day: d, holiday: (HOL[year] || {})[`${m}-${d}`] || "", festival: (FEST[year] || {})[`${m}-${d}`] || "" });
  });

  window.AohakoPanel = {
    get year() { return year; },
    setYear,
    // 行程數 { "2026-12-24": 2 }、固定消費項數 { "2026-12-05": 1 }、各月固定消費合計 [12 個數字]；只畫目前年份的
    setMarks(y, map, moneyMap = {}, sums = []) {
      if (y !== year) return;
      marks = map || {};
      money = moneyMap || {};
      monthSum = sums || [];
      buildAll();
    },
  };

  if (urlYear) localStorage.setItem(KEY, String(urlYear));
  paintYear();
  buildAll();
})();
