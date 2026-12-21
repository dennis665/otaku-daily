// 🗺️ 活動地圖：把「活動」分頁的北部動漫活動標在地圖上（座標來自試算表的「座標」欄），可讀取目前位置、依距離排序
// - 活動資料跟 🎪 活動分頁共用（events.js 的 window.UkiyoEvents），不另外打 API
// - 地圖用 Leaflet＋OpenStreetMap 圖磚（免費、不用金鑰）；Leaflet 第一次打開地圖分頁才下載
// - 目前位置只在手機上用來畫藍點、算距離，不會傳給伺服器
(() => {
  const $ = (id) => document.getElementById(id);
  const panel = $('panel-map');
  const tab = document.querySelector('.tab[data-tab="map"]');
  if (!panel || !tab) return;
  const box = $('mp-map');
  const msg = $('mp-msg');
  const listBox = $('mp-list');
  const locateBtn = $('mp-locate');

  const CENTER = [25.045, 121.535];   // 沒有任何標記時：台北車站與信義區之間
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const extLink = (cls, text, href) => { const a = el('a', cls, text); a.href = href; a.target = '_blank'; a.rel = 'noopener'; return a; };
  const say = (text, warn = false) => { msg.textContent = text; msg.classList.toggle('warn', warn); };

  // ---------- 載入 Leaflet（只載一次） ----------
  let leafletReady = null;
  function loadLeaflet() {
    if (window.L) return Promise.resolve();
    if (leafletReady) return leafletReady;
    leafletReady = new Promise((resolve, reject) => {
      const css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = panel.dataset.leafletCss;
      document.head.append(css);
      const js = document.createElement('script');
      js.src = panel.dataset.leafletJs;
      js.onload = () => resolve();
      js.onerror = () => { leafletReady = null; js.remove(); reject(new Error('leaflet')); };
      document.head.append(js);
    });
    return leafletReady;
  }

  // ---------- 狀態 ----------
  let map = null;
  let layer = null;        // 活動標記
  let meLayer = null;      // 我的位置（藍點＋誤差圈）
  let plLayer = null;      // 📌 我的地點
  let pending = null;      // 正在記錄的位置 { lat, lng }（暫時標記 pendingMark）
  let pendingMark = null;
  let events = [];
  let when = 'all';
  let me = null;           // { lat, lng, acc }
  let query = '';          // 🔍 搜尋文字（小寫、去頭尾空白）
  let mode = 'events';     // 'events'＝活動、'movies'＝🎬 動畫電影場次
  let movies = null;       // /api/movies/ 的資料
  let moviesLoading = null;
  let day = '';            // 電影模式選的日期 YYYY-MM-DD
  let film = '';           // 電影模式選的片（film.key），空＝全部
  let chain = '';          // 電影模式選的影城：''＝全部、'秀泰'、'威秀'
  let hintEl = null;       // 縮小時地圖上方的提示
  const markers = new Map();   // 座標 key → L.marker

  const keyOf = (e) => `${e.lat},${e.lng}`;
  const hasCoord = (e) => typeof e.lat === 'number' && typeof e.lng === 'number';

  // 兩點距離（公尺）
  function distance(a, b) {
    const R = 6371000;
    const rad = (d) => (d * Math.PI) / 180;
    const dLat = rad(b.lat - a.lat);
    const dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  const distText = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} 公尺` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} 公里`);

  function filtered() {
    const U = window.UkiyoEvents;
    return events.filter((e) => {
      if (query && !matches(e, query)) return false;
      if (when === 'now') return e.status.key === 'now';
      if (when === 'soon') return e.status.key === 'soon';
      if (when === 'weekend') return U.weekend.some((d) => U.activeOn(e, d));
      return true;
    });
  }

  // 搜尋：活動名稱、作品、地點、類型、摘要；空白隔開的每個字都要符合
  const norm = (t) => (t || '').toLowerCase().replace(/臺/g, '台');
  function matches(e, q) {
    const hay = norm([e.name, e.ip, e.place, e.type, e.summary].join(' '));
    return q.split(/\s+/).every((w) => hay.includes(w));
  }

  // 同一個場地（座標相同）的活動合成一個標記
  function groups(list) {
    const g = new Map();
    list.filter(hasCoord).forEach((e) => {
      const k = keyOf(e);
      if (!g.has(k)) g.set(k, { lat: e.lat, lng: e.lng, items: [] });
      g.get(k).items.push(e);
    });
    return [...g.values()];
  }

  // ---------- 標記與彈出視窗 ----------
  function pinIcon(items) {
    const { TYPE_EMOJI } = window.UkiyoEvents;
    const types = [...new Set(items.map((e) => e.type))];
    const emoji = types.length === 1 ? (TYPE_EMOJI[types[0]] || '🎪') : '🎪';
    const now = items.some((e) => e.status.key === 'now');
    const html = `<span class="mp-pin-in"><i>${emoji}</i></span>${items.length > 1 ? `<b>${items.length}</b>` : ''}`;
    return window.L.divIcon({ className: `mp-pin${now ? ' now' : ''}`, html, iconSize: [36, 36], iconAnchor: [18, 36], popupAnchor: [0, -32] });
  }

  function popup(g) {
    const U = window.UkiyoEvents;
    const wrap = el('div', 'mp-pop');
    if (me) wrap.append(el('p', 'mp-pop-dist', `📍 距離你約 ${distText(distance(me, g))}`));
    g.items.forEach((e) => {
      const it = el('div', 'mp-pop-item');
      const head = el('div', 'mp-pop-head');
      head.append(el('span', 'ev-type', `${U.TYPE_EMOJI[e.type] || '🎪'} ${e.type || '活動'}`), el('span', `ev-badge${e.status.hot ? ' hot' : ''}${e.status.key === 'now' ? ' now' : ''}`, e.status.text));
      it.append(head, el('strong', 'mp-pop-name', e.name), el('span', 'mp-pop-line', `📅 ${U.dateText(e)}`), el('span', 'mp-pop-line', `📍 ${e.place}`));
      const acts = el('div', 'mp-pop-acts');
      acts.append(extLink('act', '🧭 導航', `https://www.google.com/maps/dir/?api=1&destination=${e.lat},${e.lng}`));
      if (window.Planner) {
        const add = el('button', 'act', '＋ 加入行程');
        add.type = 'button';
        add.addEventListener('click', () => { map.closePopup(); window.Planner.addFromEvent(U.planPreset(e)); });
        acts.append(add);
      }
      if (e.url) acts.append(extLink('mp-pop-src', '來源 ↗', e.url));
      it.append(acts);
      wrap.append(it);
    });
    return wrap;
  }

  // ---------- 縮小時：地點依「縣市」或「區域」合成圓圈 ----------
  // 縮放 ≤ CITY_ZOOM：依縣市（台北市／新北市／基隆市）；到 DETAIL_ZOOM 之前：依區域（西門、信義…，離區域中心 3 公里內）；
  // DETAIL_ZOOM（約街道層級）以上才顯示各地點的大頭針。圓圈顯示總數＋名稱，點了看「各類型幾個、共幾筆」並可一鍵放大
  const DETAIL_ZOOM = 15;
  const CITY_ZOOM = 11;
  const MERGE_PX = 46;   // 區域圓圈在畫面上太近（會疊在一起）時合併
  const AREAS = [
    ['西門', 25.0421, 121.5070, '台北市'], ['台北車站', 25.0478, 121.5165, '台北市'], ['中山', 25.0530, 121.5210, '台北市'],
    ['華山・三創', 25.0448, 121.5300, '台北市'], ['東區', 25.0420, 121.5480, '台北市'], ['信義', 25.0355, 121.5645, '台北市'],
    ['松菸', 25.0437, 121.5605, '台北市'], ['公館', 25.0140, 121.5340, '台北市'], ['圓山', 25.0700, 121.5200, '台北市'],
    ['士林', 25.0930, 121.5260, '台北市'], ['內湖', 25.0810, 121.5700, '台北市'], ['南港', 25.0540, 121.6100, '台北市'],
    ['民權建國', 25.0620, 121.5370, '台北市'], ['板橋', 25.0135, 121.4660, '新北市'], ['新莊', 25.0600, 121.4500, '新北市'],
    ['三重', 25.0620, 121.4880, '新北市'], ['林口', 25.0710, 121.3620, '新北市'], ['新店', 24.9780, 121.5420, '新北市'],
    ['土城', 24.9790, 121.4450, '新北市'], ['樹林', 24.9955, 121.4285, '新北市'], ['中和', 25.0040, 121.4800, '新北市'],
    ['基隆', 25.1300, 121.7400, '基隆市'],
  ];
  function cityOfText(place) {
    const m = (place || '').match(/(台北市|臺北市|新北市|基隆市)/);
    return m ? m[1].replace('臺', '台') : '其他';
  }
  // 地點群組（同座標）屬於哪個區域：最近的區域中心（3 公里內），沒有就用縣市名稱
  function areaOf(g) {
    let best = null;
    let bestD = 3000;
    AREAS.forEach(([name, lat, lng, city]) => { const d = distance(g, { lat, lng }); if (d < bestD) { bestD = d; best = { name, city }; } });
    if (best) return best;
    const city = g.items ? cityOfText(g.items[0].place) : '其他';
    return { name: city, city };
  }

  function clusters(gs) {
    const z = map.getZoom();
    const byCity = z <= CITY_ZOOM;
    const buckets = new Map();
    gs.forEach((g) => {
      const a = areaOf(g);
      const key = byCity ? a.city : a.name;
      if (!buckets.has(key)) buckets.set(key, { names: [key], venues: [] });
      buckets.get(key).venues.push(g);
    });
    // 每個圓圈放在所屬地點的平均位置；畫面上疊在一起的再合併（名稱用「、」接起來，最多列 2 個）
    const out = [];
    [...buckets.values()]
      .map((b) => ({ ...b, n: b.venues.reduce((s, v) => s + v.items.length, 0), p: map.project([avg(b.venues, 'lat'), avg(b.venues, 'lng')], z) }))
      .sort((a, b) => b.n - a.n)
      .forEach((b) => {
        const hit = out.find((c) => c.p.distanceTo(b.p) < MERGE_PX);
        if (!hit) { out.push(b); return; }
        hit.names.push(...b.names);
        hit.venues.push(...b.venues);
        hit.p = map.project([avg(hit.venues, 'lat'), avg(hit.venues, 'lng')], z);
      });
    return out.map((c) => {
      const items = c.venues.flatMap((v) => v.items);
      const ll = map.unproject(c.p, z);
      const name = c.names.length > 2 ? `${c.names.slice(0, 2).join('、')}等` : c.names.join('、');
      return { lat: ll.lat, lng: ll.lng, venues: c.venues, items, name };
    });
  }
  function avg(list, k) { return list.reduce((s, v) => s + v[k], 0) / list.length; }

  function clusterIcon(c) {
    const n = c.items.length;
    const size = n >= 20 ? 58 : n >= 8 ? 50 : 42;
    const now = c.items.some((e) => e.status.key === 'now');
    const html = `<span class="mp-cl-in" style="width:${size}px;height:${size}px">${n}</span><em>${c.name}</em>`;
    return window.L.divIcon({ className: `mp-cl${now ? ' now' : ''}`, html, iconSize: [size, size], iconAnchor: [size / 2, size / 2], popupAnchor: [0, -size / 2] });
  }

  function zoomInto(c) {
    map.closePopup();
    if (c.venues.length === 1) map.setView([c.venues[0].lat, c.venues[0].lng], DETAIL_ZOOM + 1);
    else map.fitBounds(c.venues.map((v) => [v.lat, v.lng]), { padding: [40, 40], maxZoom: DETAIL_ZOOM + 1 });
    // fitBounds 算出來還不夠大時，至少放大到顯示各地點的層級
    map.once('zoomend', () => { if (map.getZoom() < DETAIL_ZOOM) map.setZoom(DETAIL_ZOOM); });
  }

  function clusterPopup(c) {
    const U = window.UkiyoEvents;
    const wrap = el('div', 'mp-pop mp-sum');
    wrap.append(el('strong', 'mp-pop-name', `📍 ${c.name}`));
    const counts = new Map();
    c.items.forEach((e) => counts.set(e.type || '活動', (counts.get(e.type || '活動') || 0) + 1));
    const ul = el('ul', 'mp-sum-list');
    [...counts.entries()].sort((a, b) => b[1] - a[1]).forEach(([t, n]) => {
      const li = el('li');
      li.append(el('span', null, `${U.TYPE_EMOJI[t] || '🎪'} ${t}`), el('b', null, `${n} 個`));
      ul.append(li);
    });
    wrap.append(ul);
    const nowN = c.items.filter((e) => e.status.key === 'now').length;
    const total = el('p', 'mp-sum-total', `共 ${c.items.length} 筆・${c.venues.length} 個地點`);
    wrap.append(total, el('p', 'mp-pop-line', `進行中 ${nowN}・即將開始 ${c.items.length - nowN}${me ? `・距離你約 ${distText(distance(me, c))}` : ''}`));
    const go = el('button', 'act mp-sum-go', '🔍 放大看地點');
    go.type = 'button';
    go.addEventListener('click', () => zoomInto(c));
    wrap.append(go);
    return wrap;
  }

  function drawMarkers(fit) {
    if (!map) return;
    if (mode === 'movies') { drawTheaters(fit); return; }
    const gs = groups(filtered());
    if (fit) fitAll(gs);   // fitBounds 會動畫縮放，縮放結束（zoomend）再依新的層級重畫一次
    // 重畫前記下開著視窗的大頭針（例如剛從搜尋或清單打開、前一次縮放動畫才結束又重畫），畫好再打開
    let openKey = null;
    markers.forEach((m, k) => { if (m.isPopupOpen()) openKey = k; });
    layer.clearLayers();
    markers.clear();
    const detail = map.getZoom() >= DETAIL_ZOOM;
    panel.classList.toggle('mp-zoomed-out', !detail && gs.length > 0);
    if (hintEl) hintEl.textContent = '🔍 放大地圖或點圓圈，才會顯示各地點';
    if (detail) {
      gs.forEach((g) => {
        const m = window.L.marker([g.lat, g.lng], { icon: pinIcon(g.items), title: g.items.map((e) => e.name).join('、') });
        m.bindPopup(() => popup(g), { maxWidth: 280, maxHeight: 300, autoPanPadding: [16, 16], autoPanPaddingTopLeft: [16, 60] });
        m.addTo(layer);
        markers.set(`${g.lat},${g.lng}`, m);
      });
      if (openKey && markers.has(openKey)) markers.get(openKey).openPopup();
      return;
    }
    clusters(gs).forEach((c) => {
      // 只有一個地點、而且只有一筆：直接畫大頭針（點了就看活動），不用多一層圓圈
      if (c.venues.length === 1 && c.items.length === 1) {
        const g = c.venues[0];
        const m = window.L.marker([g.lat, g.lng], { icon: pinIcon(g.items), title: g.items[0].name });
        m.bindPopup(() => popup(g), { maxWidth: 280, maxHeight: 300, autoPanPadding: [16, 16], autoPanPaddingTopLeft: [16, 60] });
        m.addTo(layer);
        return;
      }
      const m = window.L.marker([c.lat, c.lng], { icon: clusterIcon(c), title: `${c.name}：${c.items.length} 筆活動` });
      m.bindPopup(() => clusterPopup(c), { maxWidth: 240, autoPanPadding: [16, 16], autoPanPaddingTopLeft: [16, 60] });
      m.addTo(layer);
    });
  }

  function fitAll(gs) {
    const pts = gs.map((g) => [g.lat, g.lng]);
    if (me) pts.push([me.lat, me.lng]);
    if (!pts.length) map.setView(CENTER, 12);
    else if (pts.length === 1) map.setView(pts[0], 15);
    else map.fitBounds(pts, { padding: [28, 28], maxZoom: 15 });
  }

  // ---------- 地圖下方的清單 ----------
  function drawList() {
    if (mode === 'movies') { drawMovieList(); return; }
    const U = window.UkiyoEvents;
    const shown = filtered();
    const withPos = shown.filter(hasCoord);
    const noPos = shown.length - withPos.length;
    if (me) withPos.forEach((e) => { e.dist = distance(me, e); });
    if (me) withPos.sort((a, b) => a.dist - b.dist);
    listBox.innerHTML = '';
    const head = el('p', 'mp-count', me ? `地圖上 ${withPos.length} 筆活動（離你近的在前）` : `地圖上 ${withPos.length} 筆活動`);
    listBox.append(head);
    if (!withPos.length) listBox.append(el('p', 'empty', events.length ? '這個時段沒有標在地圖上的活動' : '目前沒有活動資料'));
    withPos.forEach((e) => {
      const b = el('button', `mp-item mp-${e.status.key}`);
      b.type = 'button';
      const top = el('span', 'mp-item-top');
      top.append(el('span', 'mp-item-name', `${U.TYPE_EMOJI[e.type] || '🎪'} ${e.name}`));
      if (me) top.append(el('span', 'mp-item-dist', distText(e.dist)));
      b.append(top, el('span', 'mp-item-sub', `${e.status.text}・${U.dateText(e)}・${e.place}`));
      b.addEventListener('click', () => {
        if (!full.hidden) { focusEvent(e); return; }
        box.scrollIntoView({ behavior: 'smooth', block: 'center' });
        focusEvent(e);
      });
      listBox.append(b);
    });
    if (noPos) listBox.append(el('p', 'mp-note', `另有 ${noPos} 筆沒有明確地點（例如全台戲院上映的電影、地點待公布），請到 🎪 活動分頁查看。`));
  }

  // 移到某個活動並打開它的視窗：先不帶動畫移過去（放大到顯示各地點的層級）、畫好大頭針再開，
  // Leaflet 才會把整個彈出視窗平移進地圖範圍
  function focusEvent(e) {
    // 上一個縮放動畫（例如搜尋後地圖縮放到結果）還沒播完：等它結束再移，否則動畫結束時會把視窗關掉
    if (map._animatingZoom) { map.once('zoomend', () => focusEvent(e)); return; }
    map.setView([e.lat, e.lng], Math.max(map.getZoom(), DETAIL_ZOOM + 1), { animate: false });
    drawMarkers(false);
    const pin = markers.get(keyOf(e));
    if (pin) pin.openPopup();
  }

  function render(fit) {
    drawMarkers(fit);
    drawList();
  }

  // ---------- 我的位置 ----------
  function showMe(pos, center) {
    if (!map) return;
    const { lat, lng, acc } = pos;
    me = { lat, lng, acc };
    if (meLayer) meLayer.remove();
    meLayer = window.L.layerGroup([
      window.L.circle([lat, lng], { radius: acc, className: 'mp-me-acc', interactive: false }),
      window.L.circleMarker([lat, lng], { radius: 8, className: 'mp-me', interactive: false }),
    ]).addTo(map);
    if (center) map.setView([lat, lng], Math.max(map.getZoom(), 14));
    say(`已顯示你的位置（誤差約 ${distText(me.acc)}），清單依距離排序。`);
    drawList();
    // 位置換了：已打開的彈出視窗距離要重算，關掉讓使用者重點
    map.closePopup();
  }

  // 定位共用 geo.js（🌦 天氣分頁按定位後，地圖也會跟著顯示同一個位置）
  function locate(center = true) {
    const G = window.UkiyoGeo;
    if (!G) return;
    locateBtn.disabled = true;
    G.locate({ quiet: !center })
      .then((pos) => { locateBtn.disabled = false; showMe(pos, center); })
      .catch((err) => {
        locateBtn.disabled = false;
        if (center) say(err.message, true);   // 自動定位失敗就安靜略過
      });
  }
  if (window.UkiyoGeo) window.UkiyoGeo.onChange((pos) => { if (map && (!me || me.lat !== pos.lat || me.lng !== pos.lng)) showMe(pos, false); });
  locateBtn.addEventListener('click', () => locate(true));

  // ---------- 開啟地圖分頁 ----------
  let started = null;
  function start() {
    if (started) return started;
    const U = window.UkiyoEvents;
    if (!U) return Promise.resolve();
    started = Promise.all([loadLeaflet(), U.load()])
      .then(([, list]) => {
        events = list || [];
        const L = window.L;
        map = L.map(box, { zoomControl: true, tap: false }).setView(CENTER, 12);
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
        }).addTo(map);
        layer = L.layerGroup().addTo(map);
        plLayer = L.layerGroup().addTo(map);
        map.on('click', (ev) => { if (!plForm.hidden) setPending(ev.latlng.lat, ev.latlng.lng, '地圖上選的位置'); });
        drawPlaces();
        // 縮放層級改變時重畫：縮小＝區域圓圈、放大＝各地點大頭針
        map.on('zoomend', () => drawMarkers(false));
        hintEl = el('p', 'mp-hint', '');
        box.parentElement.append(hintEl);
        let saved = 'events';
        try { saved = localStorage.getItem(MODE_KEY) || 'events'; } catch { /* 無痕模式 */ }
        if (saved === 'movies') setMode('movies'); else render(true);
        U.onChange((list2) => { events = list2; if (mode === 'events') render(false); });
        if (!events.some(hasCoord)) say('活動還沒有座標資料，之後試算表補上就會出現。');
        // 已經允許過定位：打開地圖就直接顯示位置（不會跳出詢問）
        const G = window.UkiyoGeo;
        if (G && G.last && Date.now() - G.last.t < 10 * 60e3) showMe(G.last, false);   // 天氣分頁剛定位過就直接用
        else if (G) G.granted().then((ok) => { if (ok) locate(false); });
      })
      .catch(() => {
        started = null;
        say('地圖載入失敗，請確認網路後再點一次「地圖」分頁。', true);
      });
    if (window.AppLoading) window.AppLoading.track(started);
    return started;
  }

  function onShow() {
    start().then(() => { if (map) requestAnimationFrame(() => map.invalidateSize()); });
  }
  tab.addEventListener('click', onShow);
  if (tab.classList.contains('active')) onShow();

  // ---------- 🎬 動畫電影場次（player/movies.py：秀泰公開資料；威秀改用開眼電影網，只有今明兩天） ----------
  const daysBox = $('mp-days');
  const whenBox = $('mp-when');
  const WEEK = '日一二三四五六';
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const dayLabel = (k) => {
    const d = new Date(`${k}T00:00`);
    const diff = Math.round((d - new Date(`${ymd(new Date())}T00:00`)) / 86400000);
    const name = ['今天', '明天', '後天'][diff];
    return `${name ? `${name} ` : ''}${d.getMonth() + 1}/${d.getDate()}（${WEEK[d.getDay()]}）`;
  };
  // 已經開演 10 分鐘以上的場次不顯示（資料一天只讀一兩次）
  const upcoming = (ss) => { const cut = Date.now() - 600000; return ss.filter((x) => new Date(x.at).getTime() >= cut); };
  const theaterOf = (id) => movies.theaters.find((t) => t.id === id);
  const filmMatches = (f, q) => q.split(/\s+/).every((w) => norm([f.name, f.alt, f.event].join(' ')).includes(w));
  const shownFilms = () => movies.films.filter((f) => (!film || f.key === film) && (!query || film || filmMatches(f, query)));
  // 影城篩選（全部／秀泰／威秀）：只看選的那家連鎖的影城與場次
  const chainOk = (id) => !chain || (theaterOf(id) || {}).chain === chain;
  const sess = (f) => upcoming(f.sessions).filter((x) => chainOk(x.th));
  const shownTheaters = () => movies.theaters.filter((t) => !chain || t.chain === chain);

  // 同一個版本（一般／IMAX／4DX…＋語言＋特別場）的場次合成一行：「4DX・日語　14:30 16:50」
  function formatRows(ss) {
    const rows = new Map();
    ss.forEach((x) => {
      const k = [x.fmt, x.lang, x.tag].filter(Boolean).join('・');
      if (!rows.has(k)) rows.set(k, []);
      rows.get(k).push(x.at.slice(11));
    });
    const box = el('div', 'mv-rows');
    [...rows.entries()].sort((a, b) => (a[0].startsWith('一般') ? 0 : 1) - (b[0].startsWith('一般') ? 0 : 1) || a[0].localeCompare(b[0])).forEach(([k, times]) => {
      const row = el('div', 'mv-row');
      row.append(el('span', `mv-fmt${k.startsWith('一般') ? '' : ' hi'}`, k));
      const ts = el('span', 'mv-times');
      times.forEach((t) => ts.append(el('b', null, t)));
      row.append(ts);
      box.append(row);
    });
    return box;
  }

  function filmTitle(f, cls = 'mv-name') {
    const t = el('strong', cls, f.name);
    if (f.event) t.append(el('span', 'mv-ev', '⭐ 活動表'));
    return t;
  }

  const isVs = (t) => t.chain === '威秀';
  const filmLink = (f) => (/showtimes\.com\.tw/.test(f.url) ? extLink('act', '🎟️ 秀泰訂票', f.url) : extLink('act', 'ℹ️ 電影資訊', f.url));
  // 威秀的場次來自開眼電影網：註明來源並連回去
  const vsSource = (t) => { const p = el('p', 'mv-src', '威秀場次來源：'); p.append(extLink('', '開眼電影網', t.src)); p.append('（只有今明兩天）'); return p; };

  function theaterIcon(t, n) {
    const html = `<span class="mv-pin-in"><i>🎬</i></span><em>${t.chain}</em>${n ? `<b>${n}</b>` : ''}`;
    return window.L.divIcon({ className: `mv-pin${isVs(t) ? ' vs' : ''}${t.hasTimes ? '' : ' nodata'}${film && !n ? ' dim' : ''}`, html, iconSize: [38, 38], iconAnchor: [19, 38], popupAnchor: [0, -34] });
  }

  function theaterPopup(t) {
    const wrap = el('div', 'mp-pop mv-pop');
    const head = el('div', 'mv-th-head');
    head.append(el('strong', 'mp-pop-name', t.name));
    if (me) head.append(el('span', 'mp-pop-dist', `📍 約 ${distText(distance(me, t))}`));
    wrap.append(head);
    if (!t.hasTimes) {
      wrap.append(el('p', 'mp-pop-line', '這家影城的場次暫時讀不到，請到官網的場次查詢選這家影城。'));
      const acts = el('div', 'mp-pop-acts');
      acts.append(extLink('act', '🎟️ 威秀場次查詢', t.url), extLink('act', '🧭 導航', `https://www.google.com/maps/dir/?api=1&destination=${t.lat},${t.lng}`));
      wrap.append(acts);
      return wrap;
    }
    wrap.append(el('p', 'mv-day', `📅 ${dayLabel(day)}`));
    let any = false;
    shownFilms().forEach((f) => {
      const ss = upcoming(f.sessions).filter((x) => x.th === t.id && x.at.startsWith(day));
      if (!ss.length) return;
      any = true;
      const it = el('div', 'mp-pop-item');
      it.append(filmTitle(f, 'mp-pop-name'), formatRows(ss));
      wrap.append(it);
    });
    if (!any) wrap.append(el('p', 'mp-pop-line', `${film ? '這天這家沒有這部片的場次' : '這天沒有動畫電影場次'}${isVs(t) ? '（威秀只查得到今明兩天）' : '，換個日期看看'}。`));
    const acts = el('div', 'mp-pop-acts');
    if (isVs(t)) acts.append(extLink('act', '🎟️ 威秀訂票', t.url));
    else acts.append(film ? filmLink(movies.films.find((f) => f.key === film)) : extLink('act', '🎟️ 秀泰訂票', t.url));
    acts.append(extLink('act', '🧭 導航', `https://www.google.com/maps/dir/?api=1&destination=${t.lat},${t.lng}`));
    wrap.append(acts);
    if (isVs(t)) wrap.append(vsSource(t));
    return wrap;
  }

  // 這家影城這天：選了片＝這部片的場次數；沒選＝有幾部動畫電影（films 給圓圈算不重複的片數）
  function theaterInfo(t, fs) {
    const info = { t, lat: t.lat, lng: t.lng, n: 0, films: new Set() };
    if (!t.hasTimes) return info;
    fs.forEach((f) => {
      const k = upcoming(f.sessions).filter((x) => x.th === t.id && x.at.startsWith(day)).length;
      if (k) { info.films.add(f.key); info.n += film ? k : 1; }
    });
    return info;
  }

  // 影城也依縮放合成圓圈：縮放 ≤ CITY_ZOOM 依縣市，其他時候畫面上相距不到 MERGE_PX 的影城合併（名稱用區域）
  function theaterClusters(list) {
    const z = map.getZoom();
    const byCity = z <= CITY_ZOOM;
    const buckets = new Map();
    list.forEach((it) => {
      const a = areaOf(it);
      const key = byCity ? a.city : it.t.id;
      if (!buckets.has(key)) buckets.set(key, { names: [byCity ? a.city : a.name], venues: [] });
      buckets.get(key).venues.push(it);
    });
    const out = [];
    [...buckets.values()]
      .map((b) => ({ ...b, p: map.project([avg(b.venues, 'lat'), avg(b.venues, 'lng')], z) }))
      .sort((a, b) => b.venues.length - a.venues.length)
      .forEach((b) => {
        const hit = out.find((c) => c.p.distanceTo(b.p) < MERGE_PX);
        if (!hit) { out.push(b); return; }
        hit.names.push(...b.names);
        hit.venues.push(...b.venues);
        hit.p = map.project([avg(hit.venues, 'lat'), avg(hit.venues, 'lng')], z);
      });
    return out.map((c) => {
      const ll = map.unproject(c.p, z);
      const names = [...new Set(c.names)];
      const name = names.length > 2 ? `${names.slice(0, 2).join('、')}等` : names.join('、');
      const n = film ? c.venues.reduce((s2, v) => s2 + v.n, 0) : new Set(c.venues.flatMap((v) => [...v.films])).size;
      return { lat: ll.lat, lng: ll.lng, venues: c.venues, name, n };
    });
  }

  function theaterClusterIcon(c) {
    const size = c.venues.length >= 5 ? 54 : c.venues.length >= 3 ? 48 : 42;
    const html = `<span class="mp-cl-in" style="width:${size}px;height:${size}px">${c.n}</span><em>${c.name}・${c.venues.length} 家</em>`;
    return window.L.divIcon({ className: `mp-cl mv${c.n ? '' : ' dim'}`, html, iconSize: [size, size], iconAnchor: [size / 2, size / 2], popupAnchor: [0, -size / 2] });
  }

  function theaterClusterPopup(c) {
    const wrap = el('div', 'mp-pop mp-sum');
    wrap.append(el('strong', 'mp-pop-name', `🎬 ${c.name}`), el('p', 'mv-day', `📅 ${dayLabel(day)}`));
    const ul = el('ul', 'mp-sum-list mv-cl-list');
    c.venues.slice().sort((a, b) => b.n - a.n).forEach((v) => {
      const li = el('li');
      const b = el('button', 'mv-cl-th', `${isVs(v.t) ? '🔴' : '🟠'} ${v.t.name}`);
      b.type = 'button';
      b.addEventListener('click', () => focusTheater(v.t));
      li.append(b, el('b', null, !v.t.hasTimes ? '讀不到' : film ? `${v.n} 場` : `${v.n} 部`));
      ul.append(li);
    });
    wrap.append(ul);
    const fn = film ? `${c.n} 場` : `${c.n} 部動畫電影`;
    wrap.append(el('p', 'mp-sum-total', `共 ${c.venues.length} 家影城・${fn}${me ? `・距離你約 ${distText(distance(me, c))}` : ''}`));
    const go = el('button', 'act mp-sum-go', '🔍 放大看影城');
    go.type = 'button';
    go.addEventListener('click', () => {
      map.closePopup();
      map.fitBounds(c.venues.map((v) => [v.lat, v.lng]), { padding: [50, 50], maxZoom: 16 });
    });
    wrap.append(go);
    return wrap;
  }

  // 移到某家影城並打開它的視窗（放大到不會跟旁邊影城合成圓圈）
  function focusTheater(t) {
    map.closePopup();
    map.setView([t.lat, t.lng], Math.max(map.getZoom(), 16), { animate: false });
    drawTheaters(false);
    const m = markers.get(t.id);
    if (m) m.openPopup();
  }

  function drawTheaters(fit) {
    const fs = movies ? shownFilms() : [];
    const list = movies ? shownTheaters().map((t) => theaterInfo(t, fs)) : [];
    // 先縮放再畫（縮放會觸發 zoomend 重畫一次，放在清除之前才不會畫兩份）
    if (fit && list.length) {
      // 選了片：只框有這部片的影城
      const pts = list.filter((v) => !film || v.n || (fs[0] && sess(fs[0]).some((x) => x.th === v.t.id))).map((v) => [v.lat, v.lng]);
      if (me && !film) pts.push([me.lat, me.lng]);
      if (pts.length) map.fitBounds(pts, { padding: [30, 30], maxZoom: 14, animate: false });
    }
    let openKey = null;
    markers.forEach((m, k) => { if (m.isPopupOpen()) openKey = k; });
    layer.clearLayers();
    markers.clear();
    panel.classList.remove('mp-zoomed-out');
    if (!movies) return;
    const cs = theaterClusters(list);
    const zoomedOut = cs.some((c) => c.venues.length > 1);
    panel.classList.toggle('mp-zoomed-out', zoomedOut);
    if (hintEl) hintEl.textContent = '🔍 放大地圖或點圓圈，才會顯示各影城';
    cs.forEach((c) => {
      if (c.venues.length === 1) {
        const { t, n } = c.venues[0];
        const m = window.L.marker([t.lat, t.lng], { icon: theaterIcon(t, n), title: t.name, zIndexOffset: n ? 100 : 0 });
        m.bindPopup(() => theaterPopup(t), { maxWidth: 290, maxHeight: 340, autoPanPadding: [16, 16], autoPanPaddingTopLeft: [16, 60] });
        m.addTo(layer);
        markers.set(t.id, m);
        return;
      }
      const m = window.L.marker([c.lat, c.lng], { icon: theaterClusterIcon(c), title: `${c.name}：${c.venues.length} 家影城`, zIndexOffset: c.n ? 100 : 0 });
      m.bindPopup(() => theaterClusterPopup(c), { maxWidth: 260, autoPanPadding: [16, 16], autoPanPaddingTopLeft: [16, 60] });
      m.addTo(layer);
    });
    if (openKey && markers.has(openKey)) markers.get(openKey).openPopup();
  }

  function drawDays() {
    daysBox.innerHTML = '';
    const keys = [];
    for (let i = 0; i < (movies ? movies.days : 7); i += 1) { const d = new Date(); d.setDate(d.getDate() + i); keys.push(ymd(d)); }
    if (!keys.includes(day)) [day] = keys;
    keys.forEach((k) => {
      const has = movies && movies.films.some((f) => sess(f).some((x) => x.at.startsWith(k)));
      const b = el('button', `chip${k === day ? ' active' : ''}${has ? '' : ' none'}`, dayLabel(k));
      b.type = 'button';
      b.addEventListener('click', () => { day = k; drawDays(); map.closePopup(); drawTheaters(false); });
      daysBox.append(b);
    });
  }

  function selectFilm(key) {
    film = key;
    if (key) { qInput.value = ''; query = ''; qClear.hidden = true; sugg.hidden = true; }
    // 選了片：日期跳到這部片最近有場次的那天
    const f = key && movies.films.find((x) => x.key === key);
    const first = f && sess(f)[0];
    if (first && !sess(f).some((x) => x.at.startsWith(day))) day = first.at.slice(0, 10);
    drawDays();
    map.closePopup();
    drawTheaters(true);
    drawMovieList();
  }

  function drawFilmSugg() {
    const hits = movies ? movies.films.filter((f) => filmMatches(f, query) && sess(f).length) : [];
    if (!hits.length) sugg.append(el('p', 'mp-sugg-empty', movies ? '找不到符合的動畫電影' : '場次資料還在讀取'));
    hits.slice(0, 6).forEach((f) => {
      const b = el('button', 'mp-sugg-item');
      b.type = 'button';
      const n = new Set(sess(f).map((x) => x.th)).size;
      b.append(el('span', 'mp-sugg-name', `🎬 ${f.name}`), el('span', 'mp-sugg-sub', `${n} 家影城・${sess(f).length} 場${f.event ? '・⭐ 活動表' : ''}`));
      b.addEventListener('pointerdown', (ev) => ev.preventDefault());
      b.addEventListener('click', () => { qInput.blur(); selectFilm(f.key); });
      sugg.append(b);
    });
    sugg.hidden = false;
  }

  // 地圖下方：沒選片＝片單；選了片＝各影城、各日期、各版本的場次
  function drawMovieList() {
    listBox.innerHTML = '';
    if (!movies) { listBox.append(el('p', 'empty', moviesLoading ? '讀取場次中…' : '場次資料暫時讀不到，請稍後再試')); return; }
    const st = shownTheaters().filter((t) => !isVs(t) && t.hasTimes).length;
    const vs = shownTheaters().filter((t) => isVs(t) && t.hasTimes).length;
    if (film) {
      const f = movies.films.find((x) => x.key === film);
      if (!f) { film = ''; drawMovieList(); return; }
      const card = el('div', 'mv-detail');
      const top = el('div', 'mv-detail-top');
      top.append(filmTitle(f));
      const back = el('button', 'chip', '✕ 看全部電影');
      back.type = 'button';
      back.addEventListener('click', () => selectFilm(''));
      top.append(back);
      card.append(top);
      const meta = [f.alt, f.minutes ? `${f.minutes} 分鐘` : ''].filter(Boolean).join('・');
      if (meta) card.append(el('p', 'mv-sub', meta));
      const acts = el('div', 'mp-pop-acts');
      acts.append(filmLink(f));
      card.append(acts);
      listBox.append(card);
      const ths = shownTheaters().filter((t) => t.hasTimes && sess(f).some((x) => x.th === t.id));
      if (me) ths.sort((a, b) => distance(me, a) - distance(me, b));
      if (!ths.length) listBox.append(el('p', 'empty', `接下來幾天${chain ? `${chain}` : ''}沒有這部片的場次`));
      ths.forEach((t) => {
        const box = el('div', 'mv-th');
        const h = el('button', 'mv-th-name', `🎬 ${t.name}${me ? `・約 ${distText(distance(me, t))}` : ''}`);
        h.type = 'button';
        h.addEventListener('click', () => {
          if (full.hidden) box.ownerDocument.getElementById('mp-map').scrollIntoView({ behavior: 'smooth', block: 'center' });
          focusTheater(t);
        });
        box.append(h);
        const byDay = new Map();
        upcoming(f.sessions).filter((x) => x.th === t.id).forEach((x) => {
          const k = x.at.slice(0, 10);
          if (!byDay.has(k)) byDay.set(k, []);
          byDay.get(k).push(x);
        });
        byDay.forEach((ss, k) => {
          const d = el('div', 'mv-th-day');
          d.append(el('span', 'mv-day', dayLabel(k)), formatRows(ss));
          box.append(d);
        });
        if (isVs(t)) box.append(vsSource(t));
        listBox.append(box);
      });
      if (movies.theaters.some((t) => isVs(t) && t.hasTimes)) listBox.append(el('p', 'mp-note', '威秀的場次來自開眼電影網，只查得到今明兩天；秀泰最多 7 天。'));
      return;
    }
    const fs = shownFilms();
    const shown = fs.filter((f) => sess(f).length);
    const ths = [st && `秀泰 ${st} 家`, vs && `威秀 ${vs} 家`].filter(Boolean).join('・');
    listBox.append(el('p', 'mp-count', `${shown.length} 部動畫電影${ths ? `・${ths}` : ''}（${movies.fetched} 更新）`));
    if (!shown.length) listBox.append(el('p', 'empty', query ? '找不到符合的動畫電影' : '接下來幾天沒有動畫電影場次'));
    shown.forEach((f) => {
      const ss = sess(f);
      if (!ss.length) return;
      const b = el('button', 'mp-item mv-item');
      b.type = 'button';
      const fmts = [...new Set(ss.map((x) => x.fmt))].sort((a, b) => (a === '一般' ? -1 : b === '一般' ? 1 : a.localeCompare(b)));
      const tags = [...new Set(ss.map((x) => x.tag).filter(Boolean))];
      b.append(filmTitle(f, 'mp-item-name'), el('span', 'mp-item-sub', `${new Set(ss.map((x) => x.th)).size} 家影城・${ss.length} 場・最近 ${dayLabel(ss[0].at.slice(0, 10))} ${ss[0].at.slice(11)}`));
      const chips = el('span', 'mv-chips');
      fmts.concat(tags).forEach((t) => chips.append(el('i', t === '一般' ? '' : 'hi', t)));
      b.append(chips);
      b.addEventListener('click', () => selectFilm(f.key));
      listBox.append(b);
    });
    const note = el('p', 'mp-note', '動畫電影＝秀泰分類為動畫的片，或北部動漫活動表裡的電影（⭐）。威秀的場次來自 ');
    note.append(extLink('', '開眼電影網', 'https://www.atmovies.com.tw/showtime/a02/'), '，只有今明兩天、而且只收秀泰也有上映或活動表有列的片。');
    listBox.append(note);
  }

  function loadMovies() {
    if (movies || moviesLoading) return moviesLoading || Promise.resolve();
    moviesLoading = fetch('/api/movies/', { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
      .then((d) => { movies = d; })
      .catch(() => { say('動畫電影場次暫時讀不到，請稍後再切換一次。', true); })
      .finally(() => { moviesLoading = null; });
    return moviesLoading;
  }

  const MODE_KEY = 'ukiyoMapMode';
  function setMode(m) {
    mode = m === 'movies' ? 'movies' : 'events';
    try { localStorage.setItem(MODE_KEY, mode); } catch { /* 無痕模式 */ }
    $('mp-mode').querySelectorAll('.mp-mode-btn').forEach((b) => {
      const on = b.dataset.mode === mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    panel.classList.toggle('mp-movies', mode === 'movies');
    whenBox.hidden = mode === 'movies';
    daysBox.hidden = mode !== 'movies';
    chainBox.hidden = mode !== 'movies';
    qInput.placeholder = mode === 'movies' ? '搜尋動畫電影片名' : '搜尋活動、作品、地點';
    qInput.value = '';
    query = '';
    qClear.hidden = true;
    sugg.hidden = true;
    say('');
    if (!map) return;
    map.closePopup();
    if (mode === 'events') { render(true); return; }
    drawDays();
    drawTheaters(false);
    drawMovieList();
    loadMovies().then(() => { if (mode === 'movies') { drawDays(); drawTheaters(true); drawMovieList(); } });
  }
  $('mp-mode').querySelectorAll('.mp-mode-btn').forEach((b) => b.addEventListener('click', () => { if (b.dataset.mode !== mode) setMode(b.dataset.mode); }));

  // 影城篩選（全部／秀泰／威秀），記在這台手機
  const chainBox = $('mp-chain');
  const CHAIN_KEY = 'ukiyoMapChain';
  function setChain(c) {
    chain = ['秀泰', '威秀'].includes(c) ? c : '';
    try { localStorage.setItem(CHAIN_KEY, chain); } catch { /* 無痕模式 */ }
    chainBox.querySelectorAll('.chip').forEach((b) => b.classList.toggle('active', b.dataset.chain === chain));
    if (!map || !movies || mode !== 'movies') return;
    map.closePopup();
    drawDays();
    drawTheaters(true);
    drawMovieList();
  }
  chainBox.querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => setChain(b.dataset.chain)));
  try { setChain(localStorage.getItem(CHAIN_KEY) || ''); } catch { /* 無痕模式 */ }

  // ---------- ⛶ 全畫面 ----------
  // 把地圖外框（#mp-wrap）搬進全畫面圖層 #mp-full，關掉時搬回原位；返回鍵會先關這層（backclose.js 的 SEL）
  const full = $('mp-full');
  const home = $('mp-home');
  const wrap = $('mp-wrap');
  const ctrl = $('mp-ctrl');
  const fullBtn = $('mp-full-btn');
  // 全畫面時上方控制列（活動／電影切換、時間、日期、影城）也一起搬過去
  function setFull(on) {
    if (on === !full.hidden) return;
    if (on) full.append(ctrl, wrap); else { home.before(ctrl); home.append(wrap); }
    full.hidden = !on;
    document.body.classList.toggle('mp-full-open', on);
    fullBtn.textContent = on ? '✕' : '⛶';
    fullBtn.setAttribute('aria-label', on ? '離開全畫面' : '全畫面地圖');
    fullBtn.title = on ? '離開全畫面' : '全畫面';
    if (map) requestAnimationFrame(() => map.invalidateSize());
  }
  fullBtn.addEventListener('click', () => setFull(full.hidden));
  $('mp-full-close').addEventListener('click', () => setFull(false));
  // 切到別的分頁時離開全畫面
  document.querySelectorAll('.tab').forEach((t) => { if (t !== tab) t.addEventListener('click', () => setFull(false)); });

  // ---------- 🔍 搜尋框（開關記在這台手機） ----------
  const searchBox = $('mp-search');
  const searchBtn = $('mp-search-btn');
  const qInput = $('mp-q');
  const qClear = $('mp-q-clear');
  const sugg = $('mp-sugg');
  const SEARCH_KEY = 'ukiyoMapSearch';
  function setSearch(on, focus) {
    searchBox.hidden = !on;
    searchBtn.classList.toggle('on', on);
    searchBtn.setAttribute('aria-pressed', String(on));
    try { localStorage.setItem(SEARCH_KEY, on ? '1' : '0'); } catch { /* 無痕模式 */ }
    if (on && focus) qInput.focus();
    if (!on && query) { qInput.value = ''; applyQuery(); }
  }
  searchBtn.addEventListener('click', () => setSearch(searchBox.hidden, true));
  try { if (localStorage.getItem(SEARCH_KEY) === '1') setSearch(true, false); } catch { /* 無痕模式 */ }

  // 建議清單：最多 6 筆，點了移到那個活動；沒座標的也列出來但標「地點未定」
  function drawSugg() {
    sugg.innerHTML = '';
    if (!query || document.activeElement !== qInput) { sugg.hidden = true; return; }
    if (mode === 'movies') { drawFilmSugg(); return; }
    const U = window.UkiyoEvents;
    const all = events.filter((e) => matches(e, query));
    const hits = all.filter(hasCoord);
    if (!all.length) sugg.append(el('p', 'mp-sugg-empty', '找不到符合的活動'));
    hits.slice(0, 6).forEach((e) => {
      const b = el('button', 'mp-sugg-item');
      b.type = 'button';
      b.append(el('span', 'mp-sugg-name', `${U.TYPE_EMOJI[e.type] || '🎪'} ${e.name}`), el('span', 'mp-sugg-sub', `${e.status.text}・${e.place}`));
      // pointerdown 先擋掉，輸入框才不會在點下去時失焦把清單收起來
      b.addEventListener('pointerdown', (ev) => ev.preventDefault());
      b.addEventListener('click', () => { qInput.blur(); sugg.hidden = true; focusEvent(e); });
      sugg.append(b);
    });
    const more = hits.length - 6;
    const noPos = all.length - hits.length;
    if (more > 0 || noPos > 0) {
      sugg.append(el('p', 'mp-sugg-empty', [more > 0 ? `還有 ${more} 筆在地圖上` : '', noPos > 0 ? `${noPos} 筆沒有地點` : ''].filter(Boolean).join('・')));
    }
    sugg.hidden = false;
  }
  let qTimer = 0;
  function applyQuery() {
    query = norm(qInput.value.trim());
    qClear.hidden = !qInput.value;
    drawSugg();
    if (!map) return;
    if (mode === 'movies') { drawMovieList(); return; }   // 電影模式：搜尋只篩下方片單，選了片才換地圖
    render(true);   // 地圖縮放到符合的活動（清空時回到全部）
    if (query && !filtered().some(hasCoord)) say('地圖上沒有符合搜尋的活動。', true);
    else if (msg.classList.contains('warn') && msg.textContent.startsWith('地圖上沒有符合')) say('');
  }
  qInput.addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(applyQuery, 250); });
  qInput.addEventListener('focus', drawSugg);
  qInput.addEventListener('blur', () => { sugg.hidden = true; });
  qInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); clearTimeout(qTimer); applyQuery(); qInput.blur(); }
    if (ev.key === 'Escape') qInput.blur();
  });
  qClear.addEventListener('click', () => { qInput.value = ''; applyQuery(); qInput.focus(); });
  // 地圖上的點擊、拖曳不要穿過搜尋框
  ['mp-search', 'mp-full-btn', 'mp-search-btn'].forEach((id) => {
    const n = $(id);
    ['click', 'dblclick', 'pointerdown', 'wheel', 'touchstart'].forEach((t) => n.addEventListener(t, (ev) => ev.stopPropagation(), { passive: true }));
  });

  // 時間篩選
  $('mp-when').querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => {
    when = b.dataset.when;
    $('mp-when').querySelectorAll('.chip').forEach((x) => x.classList.toggle('active', x === b));
    if (map) render(true);
  }));

  // ---------- 📌 我的地點（places.js；最多 5 個，存在帳號裡，天氣分頁與每日天氣播報可以選） ----------
  const plForm = $('mp-pl-form');
  const plName = $('mp-pl-name');
  const plSave = $('mp-pl-save');
  const plHint = $('mp-pl-hint');
  const plList = $('mp-pl-list');
  const plAddBtn = $('mp-pl-add');
  const P = window.UkiyoPlaces;
  let places = [];

  function placeIcon(p) {
    const html = `<span class="mp-pl-star">⭐</span><span class="mp-pl-tag">${p.name.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)}</span>`;
    return window.L.divIcon({ className: 'mp-pl-pin', html, iconSize: [30, 30], iconAnchor: [15, 15], popupAnchor: [0, -14] });
  }
  function weatherAt(p) {
    const t = document.querySelector('.tab[data-tab="weather"]');
    if (!t || !window.UkiyoWeather) return null;
    return () => { t.click(); window.UkiyoWeather.showPlace(p); };
  }
  function placePopup(p) {
    const box = el('div', 'mp-pop mp-pl-pop');
    box.append(el('b', null, `⭐ ${p.name}`));
    const row = el('div', 'mp-pl-acts');
    const go = weatherAt(p);
    if (go) {
      const w = el('button', 'chip', '🌦️ 看天氣');
      w.type = 'button';
      w.addEventListener('click', () => { map.closePopup(); go(); });
      row.append(w);
    }
    const del = el('button', 'chip', '🗑 刪除');
    del.type = 'button';
    del.addEventListener('click', () => removePlace(p));
    row.append(del);
    box.append(row);
    return box;
  }
  function drawPlaces() {
    $('mp-pl-count').textContent = `${places.length}／${P ? P.max : 5}`;
    plAddBtn.disabled = Boolean(P) && places.length >= P.max;
    plList.replaceChildren(...places.map((p) => {
      const b = el('button', 'chip mp-pl-chip', `⭐ ${p.name}`);
      b.type = 'button';
      b.addEventListener('click', () => {
        if (!map) return;
        map.setView([p.lat, p.lng], Math.max(map.getZoom(), 15));
        const m = plLayer && plLayer.getLayers().find((x) => x.options.placeId === p.id);
        if (m) m.openPopup();
        box.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      return b;
    }));
    if (!places.length) plList.append(el('p', 'mp-pl-empty', '記下常去的地方（家、公司…），🌦️ 天氣和每日天氣播報就能直接選。'));
    if (!plLayer) return;
    plLayer.clearLayers();
    places.forEach((p) => {
      const m = window.L.marker([p.lat, p.lng], { icon: placeIcon(p), title: p.name, zIndexOffset: 500, placeId: p.id });
      m.bindPopup(() => placePopup(p));
      plLayer.addLayer(m);
    });
  }
  async function removePlace(p) {
    if (!window.confirm(`刪除地點「${p.name}」？`)) return;
    try { await P.remove(p.id); map.closePopup(); } catch (err) { say(err.message, true); }
  }
  function setPending(lat, lng, label) {
    pending = { lat, lng };
    if (map) {
      if (pendingMark) pendingMark.remove();
      pendingMark = window.L.circleMarker([lat, lng], { radius: 9, className: 'mp-pl-pending', interactive: false }).addTo(map);
    }
    plHint.textContent = `📍 已選：${label}（可以再點地圖換位置）`;
    plSave.disabled = !plName.value.trim();
    if (!plName.value.trim()) plName.focus();
  }
  function closeForm() {
    plForm.hidden = true;
    pending = null;
    if (pendingMark) { pendingMark.remove(); pendingMark = null; }
    plName.value = '';
    plSave.disabled = true;
    plHint.textContent = '在地圖上點一下選位置，或';
    box.classList.remove('picking');
  }
  plAddBtn.addEventListener('click', () => {
    if (!plForm.hidden) { closeForm(); return; }
    if (P && places.length >= P.max) { say(`地點最多記 ${P.max} 個，先刪掉一個再新增。`, true); return; }
    plForm.hidden = false;
    box.classList.add('picking');
    say('');
  });
  $('mp-pl-cancel').addEventListener('click', closeForm);
  $('mp-pl-here').addEventListener('click', () => {
    const G = window.UkiyoGeo;
    if (!G) return;
    const recent = G.last && Date.now() - G.last.t < 2 * 60e3 ? Promise.resolve(G.last) : G.locate();
    recent.then((pos) => {
      setPending(pos.lat, pos.lng, `目前位置（誤差約 ${distText(pos.acc)}）`);
      if (map) map.setView([pos.lat, pos.lng], Math.max(map.getZoom(), 15));
    }).catch((err) => say(err.message, true));
  });
  plName.addEventListener('input', () => { plSave.disabled = !pending || !plName.value.trim(); });
  plName.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !plSave.disabled) plSave.click(); });
  plSave.addEventListener('click', async () => {
    if (!pending) { say('先在地圖上點一下，或按「📍 用目前位置」。', true); return; }
    plSave.disabled = true;
    try {
      const p = await P.add(plName.value.trim(), pending.lat, pending.lng);
      closeForm();
      say(`已記錄「${p.name}」，🌦️ 天氣和每日天氣播報可以選這個地點。`);
    } catch (err) {
      plSave.disabled = false;
      say(err.message, true);
    }
  });
  if (P) {
    P.onChange((list) => { places = list; drawPlaces(); });
    tab.addEventListener('click', () => P.list().then((list) => { places = list; drawPlaces(); }).catch(() => {}));
    if (tab.classList.contains('active')) P.list().then((list) => { places = list; drawPlaces(); }).catch(() => {});
  } else {
    $('mp-places').hidden = true;
  }
})();
