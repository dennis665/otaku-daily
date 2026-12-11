// 🎶 全站背景音樂（base.html 的 data-bgm：影音庫裡的一首歌，登入後每一頁都有）
// - 進入 App 就循環播放；瀏覽器不准自動出聲時，等使用者第一次點畫面再開始
// - 任何「有聲音」的影音在播（音樂分頁、影片、介紹片、抽卡動畫、子頁面視窗裡的影片…）就暫停，全部停下 1.2 秒後再接著放
//   靜音的影片（年曆動態、等待畫面）不算；用 Web Audio 出聲但元素本身靜音的（影片剪輯預覽）加 data-bgm-pause 也算
// - App 切到背景就暫停，回來再放；換頁時記住播到哪裡（sessionStorage），下一頁接著放
// - 帳號選單「🎶 背景音樂」可以關掉（localStorage ukiyoBgm=off）
// - 第一次播成功就把這首存到手機（ukiyo-offline-songs，service worker 之後直接從手機播，不耗流量）
// - 被首頁用視窗（iframe，subpage.js）打開的子頁面不自己放，只把裡面影音的播放／停止告訴首頁
(() => {
  const url = document.body.dataset.bgm;
  if (!url) return;
  const KEY = 'ukiyoBgm';
  const POS = 'ukiyoBgmPos';
  const store = {
    get: (k, s = localStorage) => { try { return s.getItem(k); } catch { return null; } },
    set: (k, v, s = localStorage) => { try { s.setItem(k, v); } catch { /* 無痕模式 */ } },
  };

  // 這頁是不是首頁開的子頁面視窗：是的話只回報影音狀態給首頁
  let parentBgm = null;
  try { if (window.parent !== window && window.parent.UkiyoBgm) parentBgm = window.parent.UkiyoBgm; } catch { /* 不同網域 */ }

  // ---------- 有聲音的影音：播放中就讓背景音樂暫停 ----------
  const isBgm = (m) => m.dataset.bgm !== undefined;
  const audible = (m) => !m.muted && m.volume > 0 || m.dataset.bgmPause !== undefined;
  function watchMedia(hold, release) {
    const sync = (e) => {
      const m = e.target;
      if (!(m instanceof HTMLMediaElement) || isBgm(m)) return;
      if (!m.paused && !m.ended && audible(m)) hold(m); else release(m);
    };
    ['play', 'playing', 'pause', 'ended', 'emptied', 'volumechange', 'abort', 'error'].forEach((t) => document.addEventListener(t, sync, true));
    window.addEventListener('pagehide', () => document.querySelectorAll('audio, video').forEach((m) => release(m)));
  }
  if (parentBgm) {
    watchMedia((m) => parentBgm.hold(m), (m) => parentBgm.release(m));
    return;
  }

  const el = document.createElement('audio');
  el.src = url;
  el.loop = true;
  el.preload = 'auto';
  el.crossOrigin = 'anonymous';
  el.dataset.bgm = '';
  el.volume = 0.6;   // iPhone 不能用程式調音量，會跟音樂分頁一樣大聲（影音庫統一 -35 LUFS）
  el.hidden = true;
  document.body.appendChild(el);

  const holders = new Set();
  let enabled = store.get(KEY) !== 'off';
  let unlocked = false;   // 使用者點過畫面（或瀏覽器本來就准許自動播放）
  let resumeTimer = 0;

  function prune() {
    holders.forEach((m) => {
      const gone = !m.isConnected || !m.ownerDocument || !m.ownerDocument.defaultView;   // 子頁面視窗關掉了
      if (gone || m.paused || m.ended) holders.delete(m);
    });
  }
  const want = () => enabled && !document.hidden && (prune(), holders.size === 0);

  function start() {
    clearTimeout(resumeTimer);
    if (!want() || !el.paused) return;
    el.play().then(() => {
      unlocked = true;
      if (!want()) el.pause();   // 開始播的同時有別的影音搶先出聲
      else { setSession(); saveToPhone(); }
    }).catch(() => { /* 還沒點過畫面：等 unlock */ });
  }
  function stop() { clearTimeout(resumeTimer); if (!el.paused) el.pause(); }
  function later() { clearTimeout(resumeTimer); resumeTimer = setTimeout(start, 1200); }   // 換下一首的空檔不要插播

  const api = {
    hold(m) { holders.add(m); stop(); },
    release(m) { if (holders.delete(m) && holders.size === 0) later(); },
    playing: () => !el.paused,
    enabled: () => enabled,
    setEnabled(on) {
      enabled = !!on;
      store.set(KEY, enabled ? 'on' : 'off');
      if (enabled) start(); else stop();
      paintMenu();
    },
  };
  window.UkiyoBgm = api;
  watchMedia(api.hold, api.release);
  // 播放中的影音被整個移除（例如關掉介紹片視窗）時收不到停止事件：定期檢查
  setInterval(() => {
    if (!holders.size) return;
    prune();
    if (!holders.size) later();
  }, 1500);

  // 換頁接著放
  const saved = Number(store.get(POS, sessionStorage));
  if (saved > 0) el.addEventListener('loadedmetadata', () => { if (saved < el.duration) el.currentTime = saved; }, { once: true });
  window.addEventListener('pagehide', () => store.set(POS, String(el.currentTime || 0), sessionStorage));

  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); else later(); });

  // 瀏覽器不准自動出聲：第一次點畫面時開始（點到的如果是播歌，那首歌會接著讓背景音樂暫停）
  const unlock = () => {
    if (unlocked) return;
    start();
    if (!el.paused || !enabled) unlocked = true;
  };
  ['pointerup', 'touchend', 'click', 'keydown'].forEach((t) => document.addEventListener(t, unlock, { capture: true, passive: true }));
  start();

  // 鎖定畫面／通知列顯示的名稱
  function setSession() {
    if (!('mediaSession' in navigator) || !window.MediaMetadata) return;
    try { navigator.mediaSession.metadata = new MediaMetadata({ title: '窗邊的早晨', artist: 'Ukiyo 背景音樂' }); } catch { /* 忽略 */ }
  }

  // 第一次播成功就存到手機，之後不用再下載
  let savedOnce = false;
  async function saveToPhone() {
    if (savedOnce || !('caches' in window) || navigator.onLine === false) return;
    savedOnce = true;
    try {
      const cache = await caches.open('ukiyo-offline-songs');
      if (await cache.match(url, { ignoreVary: true })) return;
      const res = await fetch(url, { loading: false, mode: 'cors', cache: 'no-store' });
      if (res.status !== 200) return;
      await cache.put(url, res);
      if (navigator.serviceWorker && navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage({ type: 'songs-changed' });
    } catch { savedOnce = false; }
  }

  // 帳號選單的開關（只有首頁有）
  const item = document.getElementById('u-bgm');
  function paintMenu() { if (item) item.textContent = `🎶 背景音樂：${enabled ? '開' : '關'}`; }
  if (item) item.addEventListener('click', () => api.setEnabled(!enabled));
  paintMenu();
})();
