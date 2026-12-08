/*
 * 年曆 × 行程小幫手
 * - 讀取 window.CAL_EVENTS_URL?year=YYYY（宅日常網站的 /plan/api/calendar/）取得那一年的行程，
 *   有行程的日期在月曆數字下方畫小點（js/panel.js 的 setMarks）
 * - 點日期：底部跳出當天清單（放假日／節日＋行程），可「＋ 新增行程」或點行程到行程頁編輯
 *   連到 window.CAL_PLAN_URL?tab=plan&from=cal&new=日期 或 &item=編號，存好後行程頁會自動回到年曆
 * - 本機單獨預覽（沒有 CAL_EVENTS_URL）時只顯示放假日／節日
 */
(() => {
  const panel = window.AohakoPanel;
  const viewer = document.getElementById("viewer");
  if (!panel || !viewer) return;

  const API = window.CAL_EVENTS_URL || "";
  const PLAN = window.CAL_PLAN_URL || "";
  const cache = {};   // { 2026: [行程…] }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* ---------- 讀取行程 ---------- */
  async function load(year, force = false) {
    if (!API) return [];
    if (cache[year] && !force) return cache[year];
    try {
      const r = await fetch(`${API}?year=${year}`, { credentials: "same-origin", loading: false });
      if (!r.ok) return cache[year] || [];
      cache[year] = (await r.json()).items || [];
    } catch {
      return cache[year] || [];
    }
    return cache[year];
  }

  async function refresh(force = false) {
    const year = panel.year;
    const items = await load(year, force);
    const map = {};
    items.forEach((it) => { map[it.date] = (map[it.date] || 0) + 1; });
    panel.setMarks(year, map);
    markCards(year, items);
    if (!sheet.hidden && sheetDate.startsWith(String(year))) fillList(sheetDate);
  }

  /* ---------- 總覽：有行程的月份格子右上角畫紅點＋數量 ---------- */
  const cards = [...document.querySelectorAll("#monthGrid .month-card")];
  function markCards(year, items) {
    if (year !== panel.year) return;
    const count = Array(12).fill(0);
    items.forEach((it) => { count[+it.date.slice(5, 7) - 1] += 1; });
    cards.forEach((card, i) => {
      let dot = card.querySelector(".plan-dot");
      if (!count[i]) { dot?.remove(); card.setAttribute("aria-label", card.getAttribute("aria-label").replace(/，\d+ 個行程$/, "")); return; }
      if (!dot) { dot = document.createElement("span"); dot.className = "plan-dot"; card.appendChild(dot); }
      dot.textContent = count[i] > 99 ? "99+" : count[i];
      card.setAttribute("aria-label", card.getAttribute("aria-label").replace(/，\d+ 個行程$/, "") + `，${count[i]} 個行程`);
    });
  }

  /* ---------- 當天清單 ---------- */
  const sheet = document.createElement("div");
  sheet.className = "day-sheet";
  sheet.hidden = true;
  sheet.innerHTML = `
    <div class="ds-card" role="dialog" aria-modal="true" aria-labelledby="dsTitle">
      <header class="ds-head">
        <h2 id="dsTitle"></h2>
        <button type="button" class="ds-close" aria-label="關閉">✕</button>
      </header>
      <p class="ds-tags"></p>
      <ul class="ds-list"></ul>
      <p class="ds-empty"></p>
      <a class="ds-add">＋ 新增這天的行程</a>
    </div>`;
  viewer.appendChild(sheet);
  const $ = (s) => sheet.querySelector(s);
  let sheetDate = "";

  function fillList(date) {
    const items = (cache[panel.year] || []).filter((it) => it.date === date);
    $(".ds-list").innerHTML = items.map((it) => `
      <li><a href="${esc(`${PLAN}?tab=plan&from=cal&item=${it.id}`)}">
        <span class="ds-time">${esc(it.time)}</span>
        <span class="ds-main">
          <b>${esc(it.title)}</b>
          <small>${esc(it.type_label)}${it.location ? `・📍 ${esc(it.location)}` : ""}${it.groups.length ? `・👥 ${esc(it.groups.join("、"))}` : "・🔒 個人"}</small>
        </span>
        <span class="ds-go" aria-hidden="true">›</span>
      </a></li>`).join("");
    $(".ds-empty").textContent = !API ? "行程要在宅日常網站裡才看得到" : items.length ? "" : "這天沒有行程";
    $(".ds-empty").hidden = Boolean(items.length);
  }

  function openSheet({ date, month, day, holiday, festival }) {
    sheetDate = date;
    const wd = "日一二三四五六"[new Date(panel.year, month - 1, day).getDay()];
    $("#dsTitle").textContent = `${panel.year} 年 ${month} 月 ${day} 日（${wd}）`;
    const tags = [holiday && `<span class="hol">🎌 ${esc(holiday)}</span>`, festival && `<span class="fest">🎈 ${esc(festival)}</span>`].filter(Boolean);
    $(".ds-tags").innerHTML = tags.join("");
    $(".ds-tags").hidden = !tags.length;
    const add = $(".ds-add");
    add.hidden = !PLAN;
    if (PLAN) add.href = `${PLAN}?tab=plan&from=cal&new=${date}`;
    fillList(date);
    if (sheet.hidden) history.pushState({ ...(history.state || {}), daySheet: 1 }, "", location.href);
    sheet.hidden = false;
    requestAnimationFrame(() => sheet.classList.add("is-open"));
    load(panel.year).then(() => { if (!sheet.hidden && sheetDate === date) fillList(date); });
  }

  function closeSheet({ fromHistory = false } = {}) {
    if (sheet.hidden) return;
    sheet.classList.remove("is-open");
    sheet.hidden = true;
    if (!fromHistory && history.state && history.state.daySheet) history.back();
  }

  sheet.addEventListener("click", (e) => {
    if (e.target === sheet || e.target.closest(".ds-close")) closeSheet();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !sheet.hidden) { e.stopImmediatePropagation(); closeSheet(); }
  }, true);
  // 手機返回鍵：先關清單（calendar.js 的 popstate 看到同一個月份不會有動作）
  addEventListener("popstate", () => { if (!sheet.hidden && !(history.state && history.state.daySheet)) closeSheet({ fromHistory: true }); });

  document.addEventListener("calendar:day", (e) => openSheet(e.detail));
  document.addEventListener("calendar:close", () => closeSheet());
  document.addEventListener("calendar:year", () => { closeSheet(); markCards(panel.year, []); refresh(); });
  // 在別的分頁新增或修改行程後切回來：重新讀一次
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refresh(true); });
  window.addEventListener("pageshow", (e) => { if (e.persisted) refresh(true); });

  refresh();
})();
