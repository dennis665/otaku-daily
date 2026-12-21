// 📌 我的地點：在 🗺️ 地圖記錄的位置（目前位置或在地圖上點選，自己命名，每人最多 5 個，存在帳號裡）
// 🌦️ 天氣分頁與 🔔 通知設定的每日天氣播報可以選這些地點。map.js／weather.js／notify.js 共用這份清單。
// - UkiyoPlaces.list() → Promise<[{id, name, lat, lng}]>（第一次才向伺服器拿，之後用記憶體裡的）
// - UkiyoPlaces.add(name, lat, lng)、remove(id) → 成功後通知所有 onChange 的監聽者
(() => {
  const csrf = () => (document.querySelector('input[name=csrfmiddlewaretoken]') || {}).value || '';
  let items = null;
  let loading = null;
  let max = 5;
  const subs = [];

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
  function changed() { subs.forEach((fn) => { try { fn(items.slice()); } catch { /* 個別監聽者出錯不影響其他 */ } }); }

  window.UkiyoPlaces = {
    get max() { return max; },
    list() {
      if (items) return Promise.resolve(items.slice());
      if (!loading) {
        loading = api('/api/places/')
          .then((r) => { items = r.places || []; max = r.max || max; return items.slice(); })
          .finally(() => { loading = null; });
      }
      return loading;
    },
    async add(name, lat, lng) {
      const r = await api('/api/places/', { name, lat, lng });
      if (!items) await this.list(); else items.push(r.place);
      changed();
      return r.place;
    },
    async remove(id) {
      await api(`/api/places/${id}/delete/`, {});
      if (items) items = items.filter((p) => p.id !== id);
      changed();
    },
    onChange(fn) { subs.push(fn); },
  };
})();
