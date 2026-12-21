// 🌦 天氣分頁：依目前位置看接下來 12 小時的降雨機率與溫度（逐時長條圖）
// - 使用者按「📍 用我的位置查詢」才讀定位（geo.js，和 🗺️ 地圖分頁共用最近一次的位置）
// - 瀏覽器直接呼叫 Open-Meteo（免費、不用金鑰），位置與天氣都不經過我們的伺服器
// - 也可以選在 🗺️ 地圖記錄的「📌 我的地點」（places.js）查那個地方；查天氣一樣由瀏覽器直接呼叫 Open-Meteo
// - 結果存在這台手機（localStorage ukiyoWeather，登出時刪）：15 分鐘內、1 公里內的位置不重複呼叫
// - 解析度：台灣用 Open-Meteo 的 best_match＝ECMWF IFS 約 9 公里格點（溫度依 90 公尺地形修正海拔），
//   降雨機率來自系集預報、格點更粗，所以畫面寫「約 9 公里」，不是一公里
(() => {
  const $ = (id) => document.getElementById(id);
  const panel = $('panel-weather');
  if (!panel) return;
  const btn = $('wx-locate');
  const msg = $('wx-msg');
  const body = $('wx-body');
  const KEY = 'ukiyoWeather';
  const TTL = 15 * 60e3;        // 同一個位置 15 分鐘內用手機裡的結果
  const NEAR_KM = 1;            // 1 公里內算同一個位置
  const HOURS = 13;             // 這個小時＋接下來 12 小時
  const API = 'https://api.open-meteo.com/v1/forecast';

  const say = (text, warn = false) => { msg.textContent = text; msg.classList.toggle('warn', warn); };
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  // 兩點距離（公里）
  function distKm(a, b) {
    const r = Math.PI / 180;
    const dLat = (b.lat - a.lat) * r;
    const dLng = (b.lng - a.lng) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
    return 6371 * 2 * Math.asin(Math.sqrt(h));
  }

  // WMO 天氣代碼 → 圖示與文字
  function wmo(code, hour = 12) {
    if (code == null) return ['', ''];
    const night = hour >= 18 || hour < 6;
    if (code === 0) return [night ? '🌙' : '☀️', '晴'];
    if (code <= 2) return [night ? '🌙' : '🌤️', '晴時多雲'];
    if (code === 3) return ['☁️', '陰'];
    if (code <= 48) return ['🌫️', '霧'];
    if (code <= 57) return ['🌦️', '毛毛雨'];
    if (code <= 67) return ['🌧️', '下雨'];
    if (code <= 77) return ['🌨️', '下雪'];
    if (code <= 82) return ['🌦️', '陣雨'];
    if (code <= 86) return ['🌨️', '陣雪'];
    return ['⛈️', '雷雨'];
  }

  // ---------- 手機快取 ----------
  function readCache() {
    try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
  }
  function writeCache(c) {
    try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* 無痕模式：不存 */ }
  }
  const fresh = (c) => c && c.data && Date.now() - c.t < TTL;

  // 台灣時間現在是幾點（"2026-12-21T14"），用來切掉已經過去的小時
  function nowHourTW() {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}`;
  }

  // Open-Meteo 的逐時資料 → 從這個小時起的 13 筆
  function rows(data) {
    const h = data && data.hourly;
    if (!h || !Array.isArray(h.time)) return [];
    const now = nowHourTW();
    let start = h.time.findIndex((t) => t.slice(0, 13) >= now);
    if (start < 0) return [];
    return h.time.slice(start, start + HOURS).map((t, i) => ({
      time: t,
      hour: Number(t.slice(11, 13)),
      day: t.slice(0, 10),
      prob: h.precipitation_probability ? h.precipitation_probability[start + i] : null,
      rain: h.precipitation ? h.precipitation[start + i] : null,
      temp: h.temperature_2m ? h.temperature_2m[start + i] : null,
      code: h.weather_code ? h.weather_code[start + i] : null,
    }));
  }

  // ---------- 像素晴音（上方的小人）＋結論 ----------
  // 造型依「天氣公仔」對照表，同時符合時由上往下取：雷雨 → 下雪 → 下雨／待會下雨 → 晚上 → 霧 → 多雲 → 晴
  // 帶傘規則：現在在下雨，或接下來 12 小時任一小時降雨機率 ≥ 40%
  const RAIN_PROB = 40;
  function lookOf(rows) {
    const r = rows[0];
    if (!r) return 'idle';
    const code = r.code ?? 0;
    const night = r.hour >= 18 || r.hour < 6;
    if (code >= 95) return 'storm';
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
    if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
    if (rows.some((x) => (x.prob ?? 0) >= RAIN_PROB)) return 'later';
    if (night) return 'night';
    if (code === 45 || code === 48) return 'fog';
    if (code >= 2) return 'cloudy';
    return 'sunny';
  }
  function hero(look) {
    const P = window.HarunePix;
    if (!P) return;
    const names = { idle: '', sunny: '晴天的', cloudy: '多雲的', fog: '起霧的', rain: '撐傘的', later: '撐傘的', storm: '雷雨的', snow: '下雪的', night: '晚上的' };
    [['wx-pix', 'harune', '晴音'], ['wx-pix2', 'seiya', '星夜']].forEach(([id, who, name]) => {
      const box = $(id);
      if (!box || box.dataset.look === look) return;
      box.innerHTML = P.svg(look, who);
      box.style.background = P.bg(look);
      box.dataset.look = look;
      box.classList.toggle('dark', look === 'night');
      box.setAttribute('aria-label', `${names[look] || ''}像素${name}`);
    });
  }
  function verdict() {
    const r = list[0];
    if (!r) { hero('idle'); $('wx-verdict').textContent = '今天要帶傘嗎？'; $('wx-brief').textContent = '按下面的「📍 用我的位置查詢」'; return; }
    const look = lookOf(list);
    hero(look);
    const umbrella = look === 'rain' || look === 'later' || look === 'storm';
    $('wx-verdict').textContent = umbrella ? '要帶傘' : '不用帶傘';
    const maxP = Math.max(...list.map((x) => x.prob ?? 0));
    const first = list.find((x) => (x.prob ?? 0) >= RAIN_PROB);
    const when = look === 'later' && first ? `・${first.hour} 點起可能下雨` : '';
    $('wx-brief').textContent = `${r.temp == null ? '—' : Math.round(r.temp)}°C・降雨 ${maxP}%${when}`;
  }

  // ---------- 畫圖 ----------
  let list = [];
  let picked = 0;

  const label = (r, i) => (i === 0 ? '現在' : `${r.hour}時`);
  const fmtT = (v) => (v == null ? '—' : `${Math.round(v * 10) / 10}°`);
  const fmtP = (v) => (v == null ? '—' : `${v}%`);

  function chart(kind) {
    const box = el('div', `wx-chart wx-${kind}`);
    const temps = list.map((r) => r.temp).filter((v) => v != null);
    // 溫度長條從「最低溫 − 2 度」起算（左上標出），才看得出高低變化
    const lo = temps.length ? Math.floor(Math.min(...temps)) - 2 : 0;
    const hi = temps.length ? Math.ceil(Math.max(...temps)) : 1;
    const maxProb = Math.max(...list.map((r) => r.prob ?? 0));
    const maxTemp = temps.length ? Math.max(...temps) : null;
    const minTemp = temps.length ? Math.min(...temps) : null;
    const head = el('div', 'wx-chart-head');
    head.append(el('b', null, kind === 'rain' ? '☔ 降雨機率' : '🌡️ 溫度'));
    head.append(el('small', null, kind === 'rain' ? '0～100%' : `長條從 ${lo}° 起算`));
    box.append(head);
    const plot = el('div', 'wx-plot');
    if (kind === 'rain') [50, 100].forEach((g) => { const line = el('i', 'wx-grid'); line.style.bottom = `${g}%`; plot.append(line); });
    list.forEach((r, i) => {
      const col = el('button', 'wx-col');
      col.type = 'button';
      col.dataset.i = i;
      if (i === picked) col.classList.add('on');
      if (i > 0 && r.hour === 0) col.classList.add('newday');
      let pct; let text = null;
      if (kind === 'rain') {
        pct = r.prob ?? 0;
        // 只標最高的那根（和現在）：每根都寫數字太擠
        if (r.prob != null && (i === 0 || (r.prob === maxProb && maxProb > 0 && list.findIndex((x) => x.prob === maxProb) === i))) text = fmtP(r.prob);
        col.setAttribute('aria-label', `${label(r, i)} 降雨機率 ${fmtP(r.prob)}`);
      } else {
        pct = r.temp == null ? 0 : Math.max(4, ((r.temp - lo) / Math.max(1, hi - lo)) * 100);
        const first = (v) => list.findIndex((x) => x.temp === v) === i;
        if (r.temp != null && (i === 0 || (r.temp === maxTemp && first(maxTemp)) || (r.temp === minTemp && first(minTemp)))) text = fmtT(r.temp);
        col.setAttribute('aria-label', `${label(r, i)} 溫度 ${fmtT(r.temp)}`);
      }
      const bar = el('span', 'wx-bar');
      bar.style.height = `${pct}%`;
      if (text) bar.append(el('em', null, text));
      col.append(bar);
      plot.append(col);
    });
    box.append(plot);
    const axis = el('div', 'wx-axis');
    list.forEach((r, i) => axis.append(el('span', i > 0 && r.hour === 0 ? 'newday' : null, label(r, i))));
    box.append(axis);
    return box;
  }

  function icons() {
    const row = el('div', 'wx-icons');
    list.forEach((r) => { const [ic, name] = wmo(r.code, r.hour); const s = el('span', null, ic); s.title = name; row.append(s); });
    return row;
  }

  function detail() {
    const r = list[picked];
    const d = $('wx-detail');
    if (!r) { d.textContent = ''; return; }
    const [ic, name] = wmo(r.code, r.hour);
    const when = picked === 0 ? '現在' : `${r.day.slice(5).replace('-', '/')} ${r.hour}:00`;
    const parts = [when, `${ic} ${name}`, `☔ ${fmtP(r.prob)}`];
    if (r.rain != null) parts.push(`雨量 ${r.rain} 毫米`);
    parts.push(`🌡️ ${fmtT(r.temp)}`);
    d.replaceChildren(...parts.map((t) => el('span', null, t)));   // 每段不拆行
  }

  function summary() {
    const probs = list.filter((r) => r.prob != null);
    const temps = list.map((r) => r.temp).filter((v) => v != null);
    if (!probs.length && !temps.length) return '這個位置沒有預報資料。';
    const top = probs.reduce((a, b) => (b.prob > a.prob ? b : a), probs[0] || { prob: 0 });
    let rain;
    if (!top || top.prob < 20) rain = '接下來 12 小時應該不太會下雨';
    else if (top.prob < 50) rain = `${top.hour} 點左右有機會下雨（${top.prob}%），可以帶把傘`;
    else rain = `${top.hour} 點左右很可能下雨（${top.prob}%），記得帶傘`;
    const t = temps.length ? `，氣溫 ${Math.round(Math.min(...temps))}～${Math.round(Math.max(...temps))}°C` : '';
    return `${rain}${t}。`;
  }

  function render(c) {
    list = rows(c.data);
    if (!list.length) { body.hidden = true; list = []; verdict(); return false; }
    picked = Math.min(picked, list.length - 1);
    const charts = $('wx-charts');
    charts.replaceChildren(icons(), chart('rain'), chart('temp'));
    $('wx-sum').textContent = summary();
    verdict();
    detail();
    const mins = Math.max(0, Math.round((Date.now() - c.t) / 60e3));
    const acc = c.name ? `（📌 ${c.name}）` : c.acc ? `（定位誤差約 ${c.acc >= 1000 ? `${(c.acc / 1000).toFixed(1)} 公里` : `${c.acc} 公尺`}）` : '';
    $('wx-sub').textContent = c.name ? `📌 ${c.name}，逐時降雨機率與溫度` : '依你目前的位置，逐時降雨機率與溫度';
    placesBox.querySelectorAll('.chip').forEach((b) => b.classList.toggle('active', Boolean(c.name) && b.dataset.name === c.name));
    $('wx-when').textContent = `${mins < 1 ? '剛剛' : `${mins} 分鐘前`}更新${acc}`;
    body.hidden = false;
    return true;
  }

  $('wx-charts').addEventListener('click', (e) => {
    const col = e.target.closest('.wx-col');
    if (!col) return;
    picked = Number(col.dataset.i);
    panel.querySelectorAll('.wx-col').forEach((n) => n.classList.toggle('on', Number(n.dataset.i) === picked));
    detail();
  });

  // ---------- 查詢 ----------
  function fetchForecast(pos) {
    const q = new URLSearchParams({
      latitude: pos.lat.toFixed(3),
      longitude: pos.lng.toFixed(3),
      hourly: 'temperature_2m,precipitation_probability,precipitation,weather_code',
      timezone: 'Asia/Taipei',
      forecast_hours: String(HOURS + 1),   // 多拿一小時：快取跨過整點時還有 13 筆
    });
    return fetch(`${API}?${q}`, { credentials: 'omit' })
      .then((r) => r.json().then((d) => {
        if (!r.ok || d.error) throw new Error(d.reason || `HTTP ${r.status}`);
        return d;
      }));
  }

  function show(pos) {
    const c = readCache();
    if (fresh(c) && distKm(c, pos) <= NEAR_KM) {   // 15 分鐘內、1 公里內：不再呼叫
      c.acc = pos.acc;
      c.name = pos.name || '';
      writeCache(c);
      if (render(c)) { say(''); return Promise.resolve(); }
    }
    say('讀取天氣預報中…');
    return fetchForecast(pos)
      .then((data) => {
        const nc = { lat: pos.lat, lng: pos.lng, acc: pos.acc, name: pos.name || '', t: Date.now(), data };
        writeCache(nc);
        picked = 0;
        if (render(nc)) say(''); else say('這個位置沒有預報資料。', true);
      })
      .catch(() => say('天氣資料讀取失敗，請確認網路後再試一次。', true));
  }

  btn.addEventListener('click', () => {
    const G = window.UkiyoGeo;
    if (!G) return;
    btn.disabled = true;
    // 地圖分頁 2 分鐘內剛定位過就直接用，不再讀一次
    const recent = G.last && Date.now() - G.last.t < 2 * 60e3 ? Promise.resolve(G.last) : G.locate();
    recent.then(show)
      .catch((err) => say(err.message, true))
      .finally(() => { btn.disabled = false; });
  });

  // ---------- 📌 我的地點 ----------
  const placesBox = $('wx-places');
  function drawPlaces(list) {
    placesBox.replaceChildren(...list.map((p) => {
      const b = el('button', 'chip', `⭐ ${p.name}`);
      b.type = 'button';
      b.dataset.name = p.name;
      b.addEventListener('click', () => showPlace(p));
      return b;
    }));
    placesBox.hidden = !list.length;
    const c = readCache();
    if (c && c.name) placesBox.querySelectorAll('.chip').forEach((b) => b.classList.toggle('active', b.dataset.name === c.name));
  }
  function showPlace(p) {
    return show({ lat: p.lat, lng: p.lng, acc: null, name: p.name });
  }
  window.UkiyoWeather = { showPlace };
  const PL = window.UkiyoPlaces;
  if (PL) PL.onChange(drawPlaces);
  const loadPlaces = () => { if (PL) PL.list().then(drawPlaces).catch(() => {}); };

  // 打開分頁（或開 App）時：手機裡還有 15 分鐘內的結果就直接畫出來（不讀定位、不連網）
  function restore() {
    const c = readCache();
    if (fresh(c) && render(c)) say('');
  }
  const tab = document.querySelector('.tab[data-tab="weather"]');
  if (tab) { tab.addEventListener('click', restore); tab.addEventListener('click', loadPlaces); if (tab.classList.contains('active')) loadPlaces(); }
  // 🚶 走路／🧍 站著：只換動畫，設定存在這台手機
  const WALK_KEY = 'ukiyoWxWalk';
  const walkBtn = $('wx-walk');
  function setWalk(on) {
    $('wx-hero').classList.toggle('walk', on);
    walkBtn.setAttribute('aria-pressed', String(on));
    walkBtn.textContent = on ? '🧍 站著' : '🚶 走路';
    try { localStorage.setItem(WALK_KEY, on ? '1' : '0'); } catch { /* 無痕模式 */ }
  }
  let walkOn = false;
  try { walkOn = localStorage.getItem(WALK_KEY) === '1'; } catch { /* 無痕模式 */ }
  setWalk(walkOn);
  walkBtn.addEventListener('click', () => setWalk(walkBtn.getAttribute('aria-pressed') !== 'true'));

  hero('idle');
  restore();
  // 開著分頁跨過整點：重畫一次（切掉過去的小時）
  setInterval(() => {
    if (body.hidden) return;
    if (fresh(readCache())) restore();
    else { body.hidden = true; list = []; verdict(); say('預報已超過 15 分鐘，請再按一次「📍 用我的位置查詢」。'); }
  }, 60e3);
})();
