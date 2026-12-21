// Ukiyo 推播通知設定（右上角 🔔）：開啟 / 關閉這台裝置的通知、傳送測試通知
// iPhone 只有「加入主畫面」後從主畫面打開才支援（iOS 16.4+）；權限要在使用者按按鈕時才能詢問
(() => {
  const $ = (id) => document.getElementById(id);
  const sheet = $('n-sheet');
  const statusEl = $('n-status');
  const btnEnable = $('n-enable');
  const btnTest = $('n-test');
  const btnDisable = $('n-disable');
  const csrf = () => (document.querySelector('input[name=csrfmiddlewaretoken]') || {}).value || '';

  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  async function api(url, body) {
    const opts = { credentials: 'same-origin' };
    if (body !== undefined) {
      opts.method = 'POST';
      opts.headers = { 'Content-Type': 'application/json', 'X-CSRFToken': csrf() };
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(url, opts);
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.ok === false) throw new Error(json.error || '操作失敗，請稍後再試');
    return json;
  }

  // 推播公開金鑰（base64url）轉成瀏覽器要的格式
  function keyToBytes(b64) {
    const pad = '='.repeat((4 - (b64.length % 4)) % 4);
    const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }

  // 手機上的訂閱是用哪一把金鑰建立的；和網站目前的金鑰不同就必須重新訂閱
  function sameKey(sub, key) {
    const used = sub && sub.options && sub.options.applicationServerKey;
    if (!used) return false;
    const a = new Uint8Array(used);
    const b = keyToBytes(key);
    return a.length === b.length && a.every((v, i) => v === b[i]);
  }

  // 取得與目前金鑰相符的訂閱（舊金鑰的先取消再重新訂閱），並登記到伺服器
  async function subscribeFresh(key) {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub, key)) { await sub.unsubscribe(); sub = null; }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyToBytes(key) });
    await api('/notify/api/subscribe/', sub.toJSON());
    return sub;
  }

  async function currentSubscription() {
    if (!supported) return null;
    const reg = await navigator.serviceWorker.ready;
    return reg.pushManager.getSubscription();
  }

  function show(el, on) { el.hidden = !on; }

  async function refresh() {
    show($('n-ios'), isIOS && !standalone);
    if (!supported) {
      statusEl.textContent = isIOS && !standalone ? '目前用瀏覽器開啟，無法接收通知。' : '這個瀏覽器不支援推播通知。';
      [btnEnable, btnTest, btnDisable].forEach((b) => show(b, false));
      return;
    }
    const [status, sub] = await Promise.all([api('/notify/api/status/'), currentSubscription()]);
    const onServer = sub && sameKey(sub, status.public_key) && status.devices.some((d) => d.endpoint === sub.endpoint);
    const perm = Notification.permission;
    if (perm === 'denied') {
      statusEl.textContent = '⛔ 通知權限被封鎖了，請到手機的「設定 → 通知 → Ukiyo」（或瀏覽器的網站設定）重新允許。';
    } else if (onServer) {
      statusEl.textContent = '✅ 這台裝置已開啟通知';
    } else {
      statusEl.textContent = '這台裝置還沒開啟通知';
    }
    show(btnEnable, perm !== 'denied' && !onServer);
    show(btnDisable, Boolean(onServer));
    show(btnTest, status.devices.length > 0);
    $('n-devices').textContent = status.devices.length
      ? `已開啟通知的裝置：${status.devices.map((d) => `${d.label}（${d.created}）`).join('、')}`
      : '';
    btnEnable.dataset.key = status.public_key;
    // 🌦️ 每日天氣播報：要有開啟通知的裝置才顯示
    show(wx, status.devices.length > 0);
    wxDraw(status.weather || [], status.weather_max || 2);
    wxPlaces();
  }

  // ---------- 🌦️ 每日天氣播報（最多 2 個地點；目前位置用 geo.js 讀，📌 我的地點用 places.js） ----------
  const wx = $('n-wx');
  const wxList = $('n-wx-list');
  const wxPick = $('n-wx-pick');
  const wxAdd = $('n-wx-addbtn');
  const wxNote = $('n-wx-note');
  const wxTest = $('n-wx-test');
  const WX_NOTE = wxNote.textContent;
  let places = [];
  let wxItems = [];
  let wxMax = 2;
  const elt = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  function wxBusy(on, text) {
    [wxPick, wxAdd, wxTest].forEach((b) => { b.disabled = on; });
    wxList.querySelectorAll('button').forEach((b) => { b.disabled = on; });
    wxNote.textContent = on ? text : WX_NOTE;
    if (!on) wxAdd.disabled = wxItems.length >= wxMax;
  }
  function wxDraw(items, max) {
    wxItems = items;
    wxMax = max;
    wxList.replaceChildren(...items.map((it) => {
      const li = elt('li', null);
      li.append(elt('span', null, `✅ ${it.name}`));
      const del = elt('button', 'n-wx-del', '取消');
      del.type = 'button';
      del.setAttribute('aria-label', `取消「${it.name}」的天氣播報`);
      del.addEventListener('click', async () => {
        try { await api('/notify/api/weather/off/', { id: it.id }); await refresh(); wxNote.textContent = `已取消「${it.name}」的播報，位置已刪除。`; } catch (err) { alert(err.message); }
      });
      li.append(del);
      return li;
    }));
    if (!items.length) wxList.append(elt('li', 'n-wx-none', '還沒有設定，選一個地點按「＋ 加入播報」'));
    wxAdd.disabled = items.length >= max;
    wxAdd.textContent = items.length >= max ? `最多 ${max} 個地點` : '＋ 加入播報';
  }
  function wxPlaces() {
    if (!window.UkiyoPlaces) return;
    window.UkiyoPlaces.list().then((list) => {
      places = list;
      const cur = wxPick.value;
      wxPick.replaceChildren(elt('option', null, '📍 目前位置'), ...list.map((p) => { const o = elt('option', null, `⭐ ${p.name}`); o.value = String(p.id); return o; }));
      wxPick.options[0].value = 'here';
      if ([...wxPick.options].some((o) => o.value === cur)) wxPick.value = cur;
    }).catch(() => {});
  }
  // 選的地點 → { name, lat, lng }（目前位置要讀一次定位）
  async function picked() {
    if (wxPick.value !== 'here') {
      const p = places.find((x) => String(x.id) === wxPick.value);
      if (p) return { name: p.name, lat: p.lat, lng: p.lng };
    }
    if (!window.UkiyoGeo || !UkiyoGeo.supported()) throw new Error('這個瀏覽器不能定位');
    const pos = await UkiyoGeo.locate();
    return { name: '', lat: pos.lat, lng: pos.lng };
  }
  wxAdd.addEventListener('click', async () => {
    wxBusy(true, '📍 讀取位置中…');
    try {
      const at = await picked();
      await api('/notify/api/weather/on/', { name: at.name || '目前位置', lat: at.lat, lng: at.lng });
      await refresh();
      wxBusy(false);
      wxNote.textContent = `✅ 已加入「${at.name || '目前位置'}」，每天早上 06:00 播報。`;
    } catch (err) {
      wxBusy(false);
      alert(`加入天氣播報失敗：${err.message}`);
    }
  });
  // 測試：手機自己向 Open-Meteo 查好逐時資料一起送去（伺服器的共用 IP 常被 Open-Meteo 擋）；手機查不到才讓伺服器查
  async function browserHourly(lat, lng) {
    try {
      const q = new URLSearchParams({
        latitude: lat.toFixed(2), longitude: lng.toFixed(2),
        hourly: 'temperature_2m,precipitation_probability,precipitation,weather_code',
        timezone: 'Asia/Taipei', forecast_hours: '12',
      });
      const r = await fetch(`https://api.open-meteo.com/v1/forecast?${q}`, { credentials: 'omit' });
      const d = await r.json();
      return r.ok && d.hourly ? d.hourly : null;
    } catch { return null; }
  }
  wxTest.addEventListener('click', async () => {
    wxBusy(true, '📍 讀取位置、查天氣中…');
    try {
      const at = await picked();
      const hourly = await browserHourly(at.lat, at.lng);
      const r = await api('/notify/api/weather/test/', hourly ? { name: at.name, hourly } : { name: at.name, lat: at.lat, lng: at.lng });
      wxBusy(false);
      wxNote.textContent = `已送出：${r.title}｜${r.body}`;
    } catch (err) {
      wxBusy(false);
      alert(err.message);
    }
  });

  // 打開 App 時自動修復：已經允許通知，但伺服器沒有這台裝置（例如測試站資料被清空、金鑰換了）就在背景重新訂閱
  // 一天檢查一次就好（每次開 App 都查會一直叫醒資料庫）：記住這台上次確認沒問題的訂閱與時間，訂閱換了才馬上再查
  const REPAIR_KEY = 'ukiyoNotifyChecked';
  async function autoRepair() {
    if (!supported || Notification.permission !== 'granted') return;
    try {
      const sub = await currentSubscription();
      const last = JSON.parse(localStorage.getItem(REPAIR_KEY) || 'null');
      if (sub && last && last.ep === sub.endpoint && Date.now() - last.at < 24 * 3600 * 1000) return;
      const res = await fetch('/notify/api/status/', { loading: false, credentials: 'same-origin' });
      if (!res.ok) return;
      const status = await res.json();
      const ok = sub && sameKey(sub, status.public_key) && status.devices.some((d) => d.endpoint === sub.endpoint);
      if (!ok) await subscribeFresh(status.public_key);
      const now = await currentSubscription();
      if (now) localStorage.setItem(REPAIR_KEY, JSON.stringify({ ep: now.endpoint, at: Date.now() }));
    } catch { /* 下次打開再試 */ }
  }
  autoRepair();

  $('n-open').addEventListener('click', async () => {
    sheet.hidden = false;
    document.body.classList.add('sheet-open');
    statusEl.textContent = '檢查中…';
    try { await refresh(); } catch (err) { statusEl.textContent = err.message; }
  });
  sheet.addEventListener('click', (e) => {
    if (e.target === sheet || e.target.closest('[data-close]')) {
      sheet.hidden = true;
      if (!document.querySelector('.sheet-backdrop:not([hidden])')) document.body.classList.remove('sheet-open');
    }
  });
})();
