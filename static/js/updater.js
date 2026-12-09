// Ukiyo 自動更新：加到主畫面的 App 切回前景時不會重新載入頁面，所以看不到新部署的功能。
// 這裡在 App 回到前景、以及開著時每 5 分鐘，向伺服器確認目前版本：
//   - 有新版本且沒在播放、沒在填表單 → 直接重新整理
//   - 正在聽歌／看影片或填到一半 → 不打斷，畫面下方顯示「有新版本，點我更新」
(() => {
  const meta = document.querySelector('meta[name="app-version"]');
  if (!meta) return;
  const current = meta.content;
  // 這個頁面的建置時間：換版時新舊機器並行，只在伺服器比自己新的時候才更新（不會被舊機器拉回舊版）
  const currentBuilt = Number((document.querySelector('meta[name="app-built"]') || {}).content || 0);
  const INTERVAL_MS = 5 * 60 * 1000;
  const MIN_GAP_MS = 30 * 1000;   // 短時間內切來切去不重複檢查
  let lastCheck = Date.now();
  let checking = false;
  let toast = null;

  // 正在播放影音、有輸入到一半的文字（搜尋框除外；聊天室的輸入框不在 form 裡也要算）、
  // 正在抽卡演出或正在傳檔案 → 不要自動重新整理
  function busy() {
    const playing = [...document.querySelectorAll('audio, video')].some((m) => !m.paused && !m.ended);
    const typing = [...document.querySelectorAll(
      'input:not([type=hidden]):not([type=search]):not([type=checkbox]):not([type=radio]):not([type=range]):not([readonly]), textarea')]
      // offsetParent：只算畫面上看得到的欄位（關掉的視窗、沒切到的分頁裡留著舊值的不算，否則永遠不會自動更新）
      .some((f) => f.value && f.value !== f.defaultValue && f.offsetParent !== null);
    const drawing = Boolean(document.querySelector('#g-stage:not([hidden])'));   // 🎴 抽卡演出中
    const transferring = document.body.classList.contains('x-busy');   // 📲 傳檔案進行中
    return playing || typing || drawing || transferring;
  }

  function showToast() {
    if (toast) return;
    toast = document.createElement('button');
    toast.type = 'button';
    toast.className = 'update-toast';
    toast.textContent = '✨ 有新版本，點我更新';
    toast.addEventListener('click', () => location.reload());
    document.body.appendChild(toast);
  }

  async function check(force = false) {
    if (checking || (!force && Date.now() - lastCheck < MIN_GAP_MS)) return;
    checking = true;
    lastCheck = Date.now();
    try {
      // loading:false → 背景檢查，不顯示載入遮罩
      const res = await fetch('/version.json', { loading: false, cache: 'no-store', credentials: 'same-origin' });
      const { version, built } = await res.json();
      const newer = !currentBuilt || (Number(built) || 0) > currentBuilt;   // 舊機器回的版本（建置時間較早或沒有）就忽略
      if (version && version !== current && newer) {
        if (busy()) showToast(); else location.reload();
      }
    } catch { /* 離線或伺服器休眠中：下次再檢查 */ }
    checking = false;
  }

  // 點推播通知時（App 原本就開著）：首頁直接切到對應分頁，其他頁面就前往通知的網址
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (!e.data || e.data.type !== 'notification-click') return;
      if (typeof window.handleAppLink === 'function' && location.pathname === '/') window.handleAppLink(e.data.url);
      else location.href = e.data.url;
    });
  }

  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  window.addEventListener('pageshow', (e) => { if (e.persisted) check(true); });
  setInterval(() => { if (document.visibilityState === 'visible') check(true); }, INTERVAL_MS);
})();
