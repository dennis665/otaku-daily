/*
 * 年曆 × 行程小幫手
 * - 讀取 window.CAL_EVENTS_URL?year=YYYY（宅日常網站的 /plan/api/calendar/）取得那一年的行程，
 *   有行程的日期在月曆數字下方畫小點（js/panel.js 的 setMarks）
 * - 點日期：底部跳出當天清單（放假日／節日＋行程），可「＋ 新增行程」或點行程到行程頁編輯
 *   連到 window.CAL_PLAN_URL?tab=plan&from=cal&ym=年-月&new=日期 或 &item=編號，存好或取消後行程頁會自動回到年曆
 *   （進出都用 location.replace，瀏覽紀錄只留一筆年曆，見 leaveTo）
 * - 💰 固定消費（行程頁的「固定消費」分類，每月／每年固定哪天）：扣款日畫綠點、面板右上角顯示本月合計，
 *   當天清單列出項目與金額，可「＋ 新增固定消費」（&newexp=日期）或點項目編輯（&expense=編號）
 * - 本機單獨預覽（沒有 CAL_EVENTS_URL）時只顯示放假日／節日
 */
(() => {
  const panel = window.AohakoPanel;
  const viewer = document.getElementById("viewer");
  if (!panel || !viewer) return;

  const API = window.CAL_EVENTS_URL || "";
  const PLAN = window.CAL_PLAN_URL || "";
  const cache = {};   // { 2026: { items: [行程…], expenses: [固定消費每次扣款…] } }
  const EMPTY = { items: [], expenses: [] };
  const money = (n) => `$${Number(n || 0).toLocaleString("zh-TW")}`;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* ---------- 讀取行程 ---------- */
  async function load(year, force = false) {
    if (!API) return EMPTY;
    if (cache[year] && !force) return cache[year];
    try {
      const r = await fetch(`${API}?year=${year}`, { credentials: "same-origin", loading: false });
      if (!r.ok) return cache[year] || EMPTY;
      const j = await r.json();
      cache[year] = { items: j.items || [], expenses: j.expenses || [] };
    } catch {
      return cache[year] || EMPTY;
    }
    return cache[year];
  }

  async function refresh(force = false) {
    const year = panel.year;
    const { items, expenses } = await load(year, force);
    const map = {};
    items.forEach((it) => { map[it.date] = (map[it.date] || 0) + 1; });
    const moneyMap = {};
    const sums = Array(12).fill(0);
    expenses.forEach((e) => {
      moneyMap[e.date] = (moneyMap[e.date] || 0) + 1;
      sums[+e.date.slice(5, 7) - 1] += e.amount;
    });
    panel.setMarks(year, map, moneyMap, sums);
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
      <p class="ds-sec ds-money-title">💰 固定消費</p>
      <ul class="ds-list ds-money"></ul>
      <a class="ds-add">＋ 新增這天的行程</a>
      <a class="ds-add2">💰 ＋ 新增這天的固定消費</a>
    </div>`;
  viewer.appendChild(sheet);
  const $ = (s) => sheet.querySelector(s);
  let sheetDate = "";

  function fillList(date) {
    const data = cache[panel.year] || EMPTY;
    const items = data.items.filter((it) => it.date === date);
    const exps = data.expenses.filter((e) => e.date === date);
    const ym = date.slice(0, 7);
    $(".ds-money").innerHTML = exps.map((e) => `
      <li><a href="${esc(`${PLAN}?tab=plan&from=cal&ym=${ym}&expense=${e.id}`)}">
        <span class="ds-time">${esc(money(e.amount))}</span>
        <span class="ds-main">
          <b>${esc(e.title)}</b>
          <small>${esc(e.period)}${e.notes ? `・${esc(e.notes)}` : ""}</small>
        </span>
        <span class="ds-go" aria-hidden="true">›</span>
      </a></li>`).join("");
    $(".ds-money-title").hidden = !exps.length;
    $(".ds-money").hidden = !exps.length;
    $(".ds-list:not(.ds-money)").innerHTML = items.map((it) => `
      <li><a href="${esc(`${PLAN}?tab=plan&from=cal&ym=${ym}&item=${it.id}`)}">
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
    if (PLAN) add.href = `${PLAN}?tab=plan&from=cal&ym=${date.slice(0, 7)}&new=${date}`;
    const add2 = $(".ds-add2");
    add2.hidden = !PLAN;
    if (PLAN) add2.href = `${PLAN}?tab=plan&from=cal&ym=${date.slice(0, 7)}&newexp=${date}`;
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
    if (e.target === sheet || e.target.closest(".ds-close")) { closeSheet(); return; }
    const a = PLAN && e.target.closest("a[href]");
    if (a) { e.preventDefault(); leaveTo(a.href); }
  });

  // 到行程頁：先退回全年那一筆（月份、當天清單各放了一筆），再用行程頁「取代」年曆。
  // 行程頁存檔或取消後也用取代換回年曆，所以來回幾次瀏覽紀錄都只有「首頁 → 年曆」，返回鍵不會要按很多下。
  function leaveTo(url) {
    const cal = window.AohakoCalendar;
    if (cal.leaving) return;
    // 開在首頁的視窗裡（Ukiyo 的 subframe.js）、要回首頁：交給外面的首頁關視窗，不在視窗裡換頁
    const nav = (u) => {
      if (window.UkiyoFrame && new URL(u, location.href).pathname === "/") window.UkiyoFrame.toParent(u);
      else location.replace(u);
    };
    const steps = (history.state && history.state.daySheet ? 1 : 0) + (history.state && history.state.month ? 1 : 0);
    if (!steps) { nav(url); return; }
    cal.leaving = true;
    let done = false;
    const go = () => { if (!done) { done = true; nav(url); } };
    addEventListener("popstate", go, { once: true });
    setTimeout(go, 800);   // 保險：沒收到 popstate 也照樣換頁
    history.go(-steps);
  }
  window.AohakoCalendar.leaveTo = leaveTo;
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !sheet.hidden) { e.stopImmediatePropagation(); closeSheet(); }
  }, true);
  // 手機返回鍵：先關清單（calendar.js 的 popstate 看到同一個月份不會有動作）
  addEventListener("popstate", () => { if (window.AohakoCalendar.leaving) return; if (!sheet.hidden && !(history.state && history.state.daySheet)) closeSheet({ fromHistory: true }); });

  document.addEventListener("calendar:day", (e) => openSheet(e.detail));
  document.addEventListener("calendar:close", () => closeSheet());
  document.addEventListener("calendar:year", () => { closeSheet(); markCards(panel.year, []); refresh(); });
  // 在別的分頁新增或修改行程後切回來：重新讀一次
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refresh(true); });
  window.addEventListener("pageshow", (e) => { if (e.persisted) refresh(true); });

  refresh();
})();
