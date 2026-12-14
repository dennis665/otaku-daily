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
  let events = [];
  let when = 'all';
  let me = null;           // { lat, lng, acc }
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
      if (when === 'now') return e.status.key === 'now';
      if (when === 'soon') return e.status.key === 'soon';
      if (when === 'weekend') return U.weekend.some((d) => U.activeOn(e, d));
      return true;
    });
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

  function drawMarkers(fit) {
    if (!map) return;
    layer.clearLayers();
    markers.clear();
    const gs = groups(filtered());
    gs.forEach((g) => {
      const m = window.L.marker([g.lat, g.lng], { icon: pinIcon(g.items), title: g.items.map((e) => e.name).join('、') });
      m.bindPopup(() => popup(g), { maxWidth: 280, maxHeight: 300, autoPanPadding: [16, 16] });
      m.addTo(layer);
      markers.set(`${g.lat},${g.lng}`, m);
    });
    if (fit) fitAll(gs);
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
        const m = markers.get(keyOf(e));
        if (!m) return;
        box.scrollIntoView({ behavior: 'smooth', block: 'center' });
        // 先不帶動畫移過去再開視窗，Leaflet 才會把整個彈出視窗平移進地圖範圍
        map.setView([e.lat, e.lng], Math.max(map.getZoom(), 16), { animate: false });
        m.openPopup();
      });
      listBox.append(b);
    });
    if (noPos) listBox.append(el('p', 'mp-note', `另有 ${noPos} 筆沒有明確地點（例如全台戲院上映的電影、地點待公布），請到 🎪 活動分頁查看。`));
  }

  function render(fit) {
    drawMarkers(fit);
    drawList();
  }

  // ---------- 我的位置 ----------
  function showMe(pos, center) {
    const { latitude: lat, longitude: lng, accuracy } = pos.coords;
    me = { lat, lng, acc: Math.round(accuracy) };
    if (meLayer) meLayer.remove();
    meLayer = window.L.layerGroup([
      window.L.circle([lat, lng], { radius: accuracy, className: 'mp-me-acc', interactive: false }),
      window.L.circleMarker([lat, lng], { radius: 8, className: 'mp-me', interactive: false }),
    ]).addTo(map);
    if (center) map.setView([lat, lng], Math.max(map.getZoom(), 14));
    say(`已顯示你的位置（誤差約 ${distText(me.acc)}），清單依距離排序。`);
    drawList();
    // 位置換了：已打開的彈出視窗距離要重算，關掉讓使用者重點
    map.closePopup();
  }

  function locate(center = true) {
    if (!('geolocation' in navigator)) { say('這個瀏覽器不支援定位。', true); return; }
    if (!window.isSecureContext) { say('定位需要 HTTPS 連線，請用正式網址開啟。', true); return; }
    const done = center && window.AppLoading ? window.AppLoading.start() : () => {};
    locateBtn.disabled = true;
    navigator.geolocation.getCurrentPosition(
      (pos) => { done(); locateBtn.disabled = false; showMe(pos, center); },
      (err) => {
        done();
        locateBtn.disabled = false;
        if (!center) return;   // 自動定位失敗就安靜略過
        const text = {
          1: '沒有定位權限：請到瀏覽器（或 iPhone「設定 → 隱私權 → 定位服務」）允許這個網站使用位置後再試。',
          2: '目前抓不到位置，請確認手機的定位功能有打開。',
          3: '定位逾時，請到空曠處或稍後再試一次。',
        }[err.code] || '定位失敗，請稍後再試。';
        say(text, true);
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 },
    );
  }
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
        render(true);
        U.onChange((list2) => { events = list2; render(false); });
        if (!events.some(hasCoord)) say('活動還沒有座標資料，之後試算表補上就會出現。');
        // 已經允許過定位：打開地圖就直接顯示位置（不會跳出詢問）
        if (navigator.permissions && navigator.permissions.query) {
          navigator.permissions.query({ name: 'geolocation' }).then((p) => { if (p.state === 'granted') locate(false); }).catch(() => {});
        }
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

  // 時間篩選
  $('mp-when').querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => {
    when = b.dataset.when;
    $('mp-when').querySelectorAll('.chip').forEach((x) => x.classList.toggle('active', x === b));
    if (map) render(true);
  }));
})();
