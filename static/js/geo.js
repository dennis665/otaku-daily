// 📍 共用定位（🗺️ 地圖分頁、🌦 天氣分頁）：使用者按按鈕才讀一次 navigator.geolocation
// - 位置只放在這頁的記憶體（UkiyoGeo.last），不傳給伺服器；兩個分頁共用最近一次的位置
// - UkiyoGeo.locate({ quiet }) 回傳 Promise<{ lat, lng, acc, t }>；失敗時 reject 的 Error.message 是給使用者看的中文說明
(() => {
  const listeners = [];
  const MESSAGES = {
    1: '沒有定位權限：請到瀏覽器（或 iPhone「設定 → 隱私權 → 定位服務」）允許這個網站使用位置後再試。',
    2: '目前抓不到位置，請確認手機的定位功能有打開。',
    3: '定位逾時，請到空曠處或稍後再試一次。',
  };
  const geo = {
    last: null,
    supported: () => 'geolocation' in navigator,
    // 已允許過定位（不會跳出詢問）→ true
    granted() {
      if (!navigator.permissions || !navigator.permissions.query) return Promise.resolve(false);
      return navigator.permissions.query({ name: 'geolocation' }).then((p) => p.state === 'granted').catch(() => false);
    },
    locate({ quiet = false } = {}) {
      if (!geo.supported()) return Promise.reject(new Error('這個瀏覽器不支援定位。'));
      if (!window.isSecureContext) return Promise.reject(new Error('定位需要 HTTPS 連線，請用正式網址開啟。'));
      const done = !quiet && window.AppLoading ? window.AppLoading.start() : () => {};
      return new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            done();
            const { latitude: lat, longitude: lng, accuracy } = pos.coords;
            geo.last = { lat, lng, acc: Math.round(accuracy), t: Date.now() };
            listeners.forEach((fn) => { try { fn(geo.last); } catch { /* 忽略 */ } });
            resolve(geo.last);
          },
          (err) => { done(); reject(new Error(MESSAGES[err.code] || '定位失敗，請稍後再試。')); },
          { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 },
        );
      });
    },
    onChange(fn) { listeners.push(fn); },
  };
  window.UkiyoGeo = geo;
})();
