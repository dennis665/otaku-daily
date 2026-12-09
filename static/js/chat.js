(() => {
  const B = window.CHAT_BOOT;
  if (!B) return;

  const state = {
    groups: B.groups || [],
    invitations: B.invitations || [],
    rev: 0,
    rr: 0,        // 已讀版本（ping 比對到不同才重新讀大家的已讀位置）
    reads: [],    // 其他成員的已讀位置（由小到大），用來算自己的訊息幾人已讀
    activeGroupId: B.activeGroupId,
    createdCount: B.createdCount || 0,
    maxGroups: B.maxGroups || 5,
    settings: Object.assign({ font_size: 15, bg_mode: "dynamic", bg_id: "sakura_particles", bg_opacity: 40 }, B.settings || {}),
    stickers: B.stickers || [],
    backgrounds: B.backgrounds || { static: [], dynamic: [] },
    messages: [],
    hasMore: false,
    loadingOlder: false,
    pollTimer: null,
    activeStickerPack: 0,
    shareType: "drama",
    canvasRaf: null,
    saveTimer: null,
  };

  // DOM refs
  const msgContainer = document.getElementById("chat-messages");
  const msgList = document.getElementById("chat-list");
  const historyBar = document.getElementById("chat-history-bar");
  const bgLayer = document.getElementById("chat-bg-layer");
  const bgScrim = document.getElementById("chat-bg-scrim");
  const groupNameEl = document.getElementById("active-group-name");
  const groupCountEl = document.getElementById("active-group-count");
  const inputEl = document.getElementById("chat-input");
  const stickerTray = document.getElementById("sticker-tray");
  const toastEl = document.getElementById("chat-toast");

  function toast(text) {
    toastEl.textContent = text;
    toastEl.hidden = false;
    clearTimeout(toastEl._t);
    toastEl._t = setTimeout(() => { toastEl.hidden = true; }, 2400);
  }

  // 只允許站內路徑或 http(s) 網址（伺服器也會過濾，這裡再擋一次）
  function safeUrl(u) {
    u = String(u || "").trim();
    if (u.startsWith("/") && !u.startsWith("//")) return u;
    return /^https?:\/\//i.test(u) ? u : "";
  }

  function esc(str) {
    return String(str || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  async function api(url, opts = {}) {
    const headers = Object.assign({ "X-CSRFToken": B.csrfToken }, opts.headers || {});
    if (opts.body && typeof opts.body === "object") {
      headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(url, Object.assign({ credentials: "same-origin", headers }, opts));
    const data = await res.json().catch(() => ({ ok: false, error: "伺服器回應異常" }));
    if (!res.ok) throw new Error(data.error || "操作失敗");
    return data;
  }

  // ===== 背景與字體設定 =====
  function stopBgAnim() {
    if (state.canvasRaf) {
      cancelAnimationFrame(state.canvasRaf);
      state.canvasRaf = null;
    }
    const vid = bgLayer.querySelector("video");
    if (vid) vid.pause();
  }

  function startCanvasParticles(canvas, effect) {
    const ctx = canvas.getContext("2d");
    const particles = [];
    const count = effect === "sakura" ? 26 : 42;
    const resize = () => {
      canvas.width = canvas.offsetWidth || 390;
      canvas.height = canvas.offsetHeight || 760;
    };
    resize();
    for (let i = 0; i < count; i++) {
      particles.push({
        x: Math.random() * canvas.width,
        y: Math.random() * canvas.height,
        r: effect === "sakura" ? 4 + Math.random() * 5 : 1.2 + Math.random() * 2.2,
        vx: effect === "sakura" ? -0.3 + Math.random() * 0.8 : (Math.random() - 0.5) * 0.25,
        vy: effect === "sakura" ? 0.55 + Math.random() * 0.8 : 0.2 + Math.random() * 0.45,
        a: Math.random() * Math.PI * 2,
        va: (Math.random() - 0.5) * 0.04,
      });
    }
    let odd = false;
    const tick = () => {
      if (document.visibilityState !== "visible" || !canvas.isConnected) {
        state.canvasRaf = null;
        return;
      }
      // 粒子飄動很慢，每兩格才畫一次（約 30fps）就很順，手機省一半運算與電
      odd = !odd;
      if (odd) { state.canvasRaf = requestAnimationFrame(tick); return; }
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
      if (effect === "sakura") {
        grad.addColorStop(0, "#2c1747");
        grad.addColorStop(1, "#5c2754");
      } else {
        grad.addColorStop(0, "#10143b");
        grad.addColorStop(1, "#2a1f5d");
      }
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      for (const p of particles) {
        p.x += p.vx * 2;   // 每兩格畫一次，速度乘 2 維持原本的快慢
        p.y += p.vy * 2;
        p.a += p.va * 2;
        if (p.y > canvas.height + 12) { p.y = -12; p.x = Math.random() * canvas.width; }
        if (p.x > canvas.width + 12) p.x = -12;
        if (p.x < -12) p.x = canvas.width + 12;

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.a);
        if (effect === "sakura") {
          ctx.fillStyle = "rgba(255, 182, 215, 0.78)";
          ctx.beginPath();
          ctx.ellipse(0, 0, p.r, p.r * 0.55, 0, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = "rgba(195, 225, 255, 0.82)";
          ctx.beginPath();
          ctx.arc(0, 0, p.r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
      state.canvasRaf = requestAnimationFrame(tick);
    };
    state.canvasRaf = requestAnimationFrame(tick);
    state.resumeBg = () => { if (!state.canvasRaf) state.canvasRaf = requestAnimationFrame(tick); };
  }

  // 背景只有「模式或選的背景」改了才重建；拉字體大小、不透明度只改 CSS 變數，
  // 切回前景也只是讓粒子／影片繼續動，不會整個拆掉重來（拖拉桿時背景不會一直閃、影片不會重新下載）
  function applySettings() {
    const s = state.settings;
    document.documentElement.style.setProperty("--chat-font-size", `${s.font_size}px`);
    document.documentElement.style.setProperty("--chat-bg-opacity", String(s.bg_opacity / 100));

    const key = `${s.bg_mode}:${s.bg_id}`;
    if (key === state.bgKey && bgLayer.firstChild) {
      resumeBg();
      syncSettingsUI();
      return;
    }
    stopBgAnim();
    state.resumeBg = null;
    bgLayer.innerHTML = "";

    if (s.bg_mode === "none") {
      bgLayer.hidden = true;
      bgScrim.hidden = true;
    } else if (s.bg_mode === "static") {
      const list = state.backgrounds.static || [];
      const item = list.find((x) => x.id === s.bg_id) || list[0];
      if (item) {
        s.bg_id = item.id;
        const img = document.createElement("img");
        img.src = item.url;
        img.alt = "";
        bgLayer.appendChild(img);
        bgLayer.hidden = false;
        bgScrim.hidden = false;
      }
    } else {
      const list = state.backgrounds.dynamic || [];
      const item = list.find((x) => x.id === s.bg_id) || list[0];
      if (item) {
        s.bg_id = item.id;
        bgLayer.hidden = false;
        bgScrim.hidden = false;
        if (item.kind === "video" && item.url) {
          const vid = document.createElement("video");
          vid.src = item.url;
          if (item.poster) vid.poster = item.poster;
          vid.autoplay = true;
          vid.loop = true;
          vid.muted = true;
          vid.playsInline = true;
          bgLayer.appendChild(vid);
          vid.play().catch(() => {});
        } else {
          const canvas = document.createElement("canvas");
          bgLayer.appendChild(canvas);
          startCanvasParticles(canvas, item.effect || "sakura");
        }
      }
    }
    state.bgKey = `${s.bg_mode}:${s.bg_id}`;   // 上面可能把 bg_id 換成清單第一個
    syncSettingsUI();
  }

  function resumeBg() {
    const vid = bgLayer.querySelector("video");
    if (vid && vid.paused) vid.play().catch(() => {});
    if (state.resumeBg) state.resumeBg();
  }

  function syncSettingsUI() {
    const s = state.settings;
    msgList.classList.toggle("hide-recalled", Boolean(s.hide_recalled));
    document.getElementById("chk-hide-recalled").checked = Boolean(s.hide_recalled);
    document.getElementById("val-font-size").textContent = `${s.font_size}px`;
    document.getElementById("range-font-size").value = s.font_size;
    document.getElementById("val-bg-opacity").textContent = `${s.bg_opacity}%`;
    document.getElementById("range-bg-opacity").value = s.bg_opacity;

    document.querySelectorAll("#seg-bg-mode button").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === s.bg_mode);
    });

    const presetsField = document.getElementById("field-bg-presets");
    const opacityField = document.getElementById("field-bg-opacity");
    const presetsBox = document.getElementById("bg-presets-box");

    if (s.bg_mode === "none") {
      presetsField.hidden = true;
      opacityField.hidden = true;
    } else {
      presetsField.hidden = false;
      opacityField.hidden = false;
      const list = s.bg_mode === "static" ? state.backgrounds.static : state.backgrounds.dynamic;
      presetsBox.innerHTML = "";
      list.forEach((item) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "chat-preset-btn" + (item.id === s.bg_id ? " active" : "");
        b.textContent = item.name;
        b.addEventListener("click", () => {
          state.settings.bg_id = item.id;
          applySettings();
          saveSettingsDebounced();
        });
        presetsBox.appendChild(b);
      });
    }
  }

  function saveSettingsDebounced() {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      api("/chat/api/settings/", { method: "POST", body: state.settings, loading: false }).catch(() => {});
    }, 350);
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (state.settings.bg_mode === "dynamic") resumeBg();
      state.lastActivity = Date.now();   // 切回來時先用最快的間隔
      pollNewMessages();
      schedulePoll();
    } else {
      stopBgAnim();
    }
  });

  // ===== 訊息渲染 =====
  function renderCardHtml(m) {
    const c = m.card_data || {};
    const thumb = safeUrl(c.thumb) ? `<img class="chat-card-thumb" src="${esc(safeUrl(c.thumb))}" alt="" loading="lazy" referrerpolicy="no-referrer">` : "";
    let action = "";
    if (m.card_type === "music" && safeUrl(c.url)) {
      action = `<audio class="chat-card-audio" controls preload="none" src="${esc(safeUrl(c.url))}"></audio>`;
    } else if (m.card_type === "video" && safeUrl(c.url)) {
      action = `<button type="button" class="chat-card-btn" data-play-video="${esc(safeUrl(c.url))}" data-video-title="${esc(c.title)}">▶ 觀看影片</button>`;
    } else if (m.card_type === "drama" && c.id) {
      // 追劇：在聊天室裡直接打開作品（不離開聊天室，可直接加入追劇）
      action = `<button type="button" class="chat-card-btn" data-drama-card="${esc(c.id)}">查看作品 →</button>`;
    } else if (safeUrl(c.url)) {
      const href = safeUrl(c.url);
      const target = href.startsWith("http") ? ' target="_blank" rel="noopener"' : "";
      action = `<a class="chat-card-btn" href="${esc(href)}"${target}>查看詳情 →</a>`;
    }
    const cap = m.body ? `<div class="chat-bubble" style="margin-bottom:4px;">${esc(m.body)}</div>` : "";
    return `${cap}<div class="chat-card">${thumb}<div class="chat-card-body"><span class="chat-card-badge">${esc(c.badge || "分享")}</span><div class="chat-card-title">${esc(c.title)}</div>${c.subtitle ? `<div class="chat-card-sub">${esc(c.subtitle)}</div>` : ""}${action}</div></div>`;
  }

  // 大頭貼：有設定（收藏的卡片）就顯示圖片，沒有就顯示名字第一個字；網址由伺服器組成，仍再過濾一次
  function avatarHtml(url, initial, cls) {
    const u = url && /^\/gacha\/img\//.test(url) ? url : "";
    const img = u ? `<img src="${esc(u)}" alt="" loading="lazy" onerror="this.remove()">` : "";
    return `<div class="${cls}" aria-hidden="true">${esc(initial || "?")}${img}</div>`;
  }

  function createMessageNode(m) {
    const row = document.createElement("div");
    row.className = "chat-row" + (m.is_mine ? " is-mine" : "");
    row.dataset.msgId = m.id;
    row.dataset.date = m.date;

    if (m.recalled) {
      // 收回的訊息：置中一行灰字（外觀設定可選擇整個不顯示）
      row.className = "chat-row is-recalled";
      row.innerHTML = `<div class="chat-recalled">${m.is_mine ? "你" : esc(m.sender_name)}已收回訊息・${esc(m.time)}</div>`;
      return row;
    }

    let contentHtml = "";
    if (m.kind === "sticker" && m.sticker) {
      contentHtml = `<img class="chat-sticker-img" src="${esc(m.sticker.url)}" alt="${esc(m.sticker.label)}" loading="lazy">`;
    } else if (m.kind === "card") {
      contentHtml = renderCardHtml(m);
    } else {
      contentHtml = `<div class="chat-bubble">${esc(m.body)}</div>`;
    }

    row.innerHTML = `
      ${m.is_mine ? "" : avatarHtml(m.sender_avatar, m.sender_initial, "chat-avatar")}
      <div class="chat-col">
        ${m.is_mine ? "" : `<div class="chat-sender">${esc(m.sender_name)}</div>`}
        <div class="chat-bubble-wrap">
          ${contentHtml}
          <span class="chat-meta">${m.is_mine ? `<span class="chat-read">${readLabel(m.id)}</span>` : ""}<span class="chat-time">${esc(m.time)}</span></span>
        </div>
      </div>
    `;
    return row;
  }

  // 已讀：其他成員的已讀位置 >= 訊息編號就算讀過（兩人群組只顯示「已讀」，多人顯示人數）
  function readCount(id) {
    let lo = 0, hi = state.reads.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (state.reads[mid] >= id) hi = mid; else lo = mid + 1; }
    return state.reads.length - lo;
  }
  function readLabel(id) {
    const n = readCount(id);
    if (!n) return "";
    return state.reads.length === 1 ? "已讀" : `已讀 ${n}`;
  }
  // 還有自己的訊息沒被所有人讀過（才需要在已讀版本變動時重新讀）
  function waitingReads() {
    const others = state.reads.length;
    if (!others) return false;
    for (let i = state.messages.length - 1; i >= 0; i--) {
      const m = state.messages[i];
      if (m.is_mine && !m.recalled) return readCount(m.id) < others;
    }
    return false;
  }
  function setReads(data) {
    if (Array.isArray(data.reads)) state.reads = data.reads.slice().sort((a, b) => a - b);
    if (data.rr != null) state.rr = data.rr;
  }
  function updateReadMarks() {
    msgList.querySelectorAll(".chat-row.is-mine .chat-read").forEach((el) => {
      const t = readLabel(Number(el.closest(".chat-row").dataset.msgId));
      if (el.textContent !== t) el.textContent = t;
    });
  }

  // 渲染：只有切換群組時整個重畫；新訊息只在最後面加上新的、往上補載只在最前面插入、
  // 收回只換掉那一則，已經在畫面上的貼圖、影片、音樂不會被重建（手機不用一直重新解碼動態貼圖）
  function buildFragment(list, prevDate) {
    const frag = document.createDocumentFragment();
    let lastDate = prevDate;
    for (const m of list) {
      if (m.date !== lastDate) {
        const sep = document.createElement("div");
        sep.className = "chat-date-sep";
        sep.dataset.date = m.date;
        sep.textContent = m.date;
        frag.appendChild(sep);
        lastDate = m.date;
      }
      frag.appendChild(createMessageNode(m));
    }
    return frag;
  }

  function renderAllMessages() {
    msgList.replaceChildren(buildFragment(state.messages, ""));
    updateHistoryBar();
  }

  function appendMessages(list) {
    const lastRow = msgList.querySelector(".chat-row:last-child");
    msgList.appendChild(buildFragment(list, lastRow ? lastRow.dataset.date : ""));
    trimOldMessages();
  }

  function prependMessages(list) {
    const frag = buildFragment(list, "");
    // 原本最上面的日期分隔線若跟補進來的最後一天相同，就拿掉（避免同一天出現兩次）
    const firstSep = msgList.querySelector(".chat-date-sep");
    if (firstSep && list.length && firstSep.dataset.date === list[list.length - 1].date && msgList.firstElementChild === firstSep) firstSep.remove();
    msgList.prepend(frag);
    updateHistoryBar();
  }

  function replaceMessage(m) {
    const i = state.messages.findIndex((x) => x.id === m.id);
    if (i < 0) return;
    state.messages[i] = m;
    const old = msgList.querySelector(`.chat-row[data-msg-id="${m.id}"]`);
    if (old) old.replaceWith(createMessageNode(m));
  }

  // 畫面上最多保留 MAX_DOM 則：停在最底下聊很久時，把最舊的移出畫面（往上滑會再從伺服器補回來）
  const MAX_DOM = 300;
  function trimOldMessages() {
    const extra = state.messages.length - MAX_DOM;
    if (extra <= 0 || state.loadingOlder) return;
    const nearBottom = msgContainer.scrollHeight - msgContainer.scrollTop - msgContainer.clientHeight < 200;
    if (!nearBottom) return;   // 正在往上看舊訊息時不動
    state.messages.splice(0, extra);
    state.hasMore = true;
    const keepFirst = state.messages[0];
    // 移除第一則保留訊息之前的所有節點，再補回它的日期分隔線
    while (msgList.firstElementChild && msgList.firstElementChild.dataset.msgId !== String(keepFirst.id)) {
      msgList.firstElementChild.remove();
    }
    const sep = document.createElement("div");
    sep.className = "chat-date-sep";
    sep.dataset.date = keepFirst.date;
    sep.textContent = keepFirst.date;
    msgList.prepend(sep);
    updateHistoryBar();
  }

  function updateHistoryBar() {
    if (state.loadingOlder) {
      historyBar.textContent = "載入更早訊息中…";
    } else if (state.hasMore) {
      historyBar.textContent = "↑ 往上滑載入更早的歷史訊息";
    } else if (state.messages.length === 0) {
      historyBar.textContent = "還沒有訊息，快發送第一則打招呼或貼圖吧！";
    } else {
      historyBar.textContent = "已經是最初的訊息囉";
    }
  }

  function scrollToBottom() {
    msgContainer.scrollTop = msgContainer.scrollHeight;
  }

  // ===== 最近的訊息存在手機：打開群組先畫出上次看到的，再向伺服器拿最新的（依帳號分開存，登出時刪掉） =====
  const CACHE_N = 40;
  const cacheKey = (gid) => `ukiyoChat:${B.me}:${gid}`;
  function readCache(gid) {
    if (!B.me) return null;
    try { return JSON.parse(localStorage.getItem(cacheKey(gid)) || "null"); } catch (e) { return null; }
  }
  function saveCache() {
    const gid = state.activeGroupId;
    if (!B.me || !gid) return;
    const list = state.messages.slice(-CACHE_N);
    clearTimeout(state.cacheTimer);
    state.cacheTimer = setTimeout(() => {
      try { localStorage.setItem(cacheKey(gid), JSON.stringify(list)); } catch (e) { /* 空間不足：不存 */ }
    }, 400);
  }
  const sig = (list) => list.map((m) => `${m.id}${m.recalled ? "r" : ""}`).join(",");

  // ===== 載入群組訊息（初次 30 則 / 往上滑補載 20 則 / 智慧輪詢） =====
  async function loadInitialMessages(groupId) {
    state.activeGroupId = groupId;
    state.messages = [];
    state.hasMore = false;
    updateGroupHeader();
    historyBar.textContent = "載入最新訊息中…";
    msgList.innerHTML = "";
    const cached = readCache(groupId);
    if (cached && cached.length) {
      state.messages = cached;
      renderAllMessages();
      scrollToBottom();
      historyBar.textContent = "更新中…";
    }

    try {
      const data = await api(`/chat/api/groups/${groupId}/messages/?limit=${B.initialPageSize}`, { loading: false });
      if (groupId !== state.activeGroupId) return;   // 等待期間又切到別的群組
      // 跟手機裡的一樣（沒有新訊息、沒有收回）就不用整個重畫（動態貼圖不用重新解碼）
      const unchanged = Boolean(cached && cached.length && (data.messages || []).length
        && sig(cached.slice(-(data.messages || []).length)) === sig(data.messages || []));
      state.messages = unchanged ? cached : (data.messages || []);
      state.pingToken = data.ping_token || null;
      state.rev = data.rev || 0;
      setReads(data);
      state.lastActivity = Date.now();
      const g = state.groups.find((x) => x.id === groupId);
      if (g) {
        g.unread = 0;
        g.hasNew = false;
        if (state.messages.length) g.latest_id = state.messages[state.messages.length - 1].id;
      }
      updateGroupHeader();
      state.hasMore = Boolean(data.has_more);
      if (unchanged) {
        updateReadMarks();
        updateHistoryBar();
      } else {
        renderAllMessages();
        scrollToBottom();
      }
      saveCache();
    } catch (e) {
      if (cached && cached.length) updateHistoryBar();
      toast(e.message);
    }
  }

  async function loadOlderMessages() {
    if (state.loadingOlder || !state.hasMore || !state.messages.length) return;
    state.loadingOlder = true;
    updateHistoryBar();
    const oldestId = state.messages[0].id;
    const groupId = state.activeGroupId;

    try {
      const data = await api(
        `/chat/api/groups/${groupId}/messages/?before_id=${oldestId}&limit=${B.historyPageSize}`,
        { loading: false }
      );
      if (groupId !== state.activeGroupId) return;   // 等待期間切到別的群組
      const older = data.messages || [];
      state.hasMore = Boolean(data.has_more);
      if (older.length) {
        // 等資料回來後才量位置（等待期間手指可能還在慣性捲動），插入後畫面才不會跳回去
        const prevHeight = msgContainer.scrollHeight;
        const prevTop = msgContainer.scrollTop;
        state.messages = older.concat(state.messages);
        prependMessages(older);
        // 鎖定捲動位置，畫面不跳動
        msgContainer.scrollTop = msgContainer.scrollHeight - prevHeight + prevTop;
      }
    } catch (e) {
      toast(e.message);
    } finally {
      state.loadingOlder = false;
      updateHistoryBar();
    }
  }

  // 輪詢：先用 ping（只讀伺服器快取、不查資料庫）問「最新訊息編號」，比自己的新才真的去讀訊息
  // 有新訊息時每 4 秒問一次；一直沒動靜就慢慢放寬到每 15 秒（見 schedulePoll）
  let pollBusy = false;
  async function pollNewMessages() {
    if (document.visibilityState !== "visible" || !state.activeGroupId || pollBusy) return;
    const groupId = state.activeGroupId;
    const newestId = state.messages.length ? state.messages[state.messages.length - 1].id : 0;
    pollBusy = true;
    try {
      if (state.pingToken) {
        const r = await fetch(`/chat/api/ping/?t=${encodeURIComponent(state.pingToken)}`, { credentials: "same-origin", loading: false });
        if (r.ok) {
          const p = await r.json();
          markOtherGroups(p.latest || {});
          const latest = (p.latest || {})[groupId] || 0;
          const rev = (p.rev || {})[groupId] || 0;
          const rr = (p.rr || {})[groupId] || 0;
          // 有人讀了訊息：只有自己還有訊息沒被所有人讀過才需要重新讀已讀位置
          const needReads = rr !== state.rr && waitingReads();
          if (rr !== state.rr && !needReads) state.rr = rr;
          // 沒有新訊息、沒有人收回、已讀也不用更新：到此為止，伺服器完全沒碰資料庫
          if (!(latest > newestId) && rev === state.rev && !needReads) return;
        }
        // 通行證過期（403）或其他錯誤：改走一般 API，順便換一張新的通行證
      }
      await fetchNewMessages(groupId, newestId);
    } catch (e) {
      // 靜默略過背景輪詢偶發錯誤
    } finally {
      pollBusy = false;
    }
  }

  async function fetchNewMessages(groupId, newestId) {
    const nearBottom = msgContainer.scrollHeight - msgContainer.scrollTop - msgContainer.clientHeight < 120;
    const data = await api(`/chat/api/groups/${groupId}/messages/?after_id=${newestId}&recalled_since=${state.rev || 0}`, { loading: false });
    if (groupId !== state.activeGroupId) return;   // 等待期間切換了群組
    if (data.ping_token) state.pingToken = data.ping_token;
    // 別人（或自己在另一台裝置）收回的訊息：畫面上換成「已收回」
    for (const id of data.recalled || []) {
      const m = state.messages.find((x) => x.id === id);
      if (m && !m.recalled) replaceMessage({ id: m.id, sender_name: m.sender_name, is_mine: m.is_mine, recalled: true, kind: "recalled", time: m.time, date: m.date });
    }
    if (data.rev != null) state.rev = data.rev;
    setReads(data);
    updateReadMarks();
    const existingIds = new Set(state.messages.map((x) => x.id));
    const fresh = (data.messages || []).filter((m) => !existingIds.has(m.id));
    if ((data.recalled || []).length) saveCache();
    if (!fresh.length) return;
    state.lastActivity = Date.now();
    state.messages.push(...fresh);
    const g = getActiveGroup();
    if (g) g.latest_id = fresh[fresh.length - 1].id;
    appendMessages(fresh);
    if (nearBottom) scrollToBottom();
    saveCache();
  }

  // 其他群組有新訊息：群組按鈕亮紅點（ping 就有每個群組的最新編號，不用另外查）
  function markOtherGroups(latestMap) {
    let any = false;
    for (const g of state.groups) {
      if (g.id === state.activeGroupId) continue;
      if ((latestMap[g.id] || 0) > (g.latest_id || 0)) g.hasNew = true;
      if (g.hasNew || g.unread > 0) any = true;
    }
    document.getElementById("btn-open-groups").classList.toggle("has-new", any || state.invitations.length > 0);
  }

  // 輪詢間隔：最近 1 分鐘內有新訊息或自己有操作 → 4 秒；之後 → 8 秒；超過 5 分鐘沒動靜 → 15 秒
  function pollDelay() {
    const idle = Date.now() - (state.lastActivity || 0);
    return idle < 60000 ? 4000 : idle < 300000 ? 8000 : 15000;
  }
  function schedulePoll() {
    clearTimeout(state.pollTimer);
    state.pollTimer = setTimeout(async () => {
      await pollNewMessages();
      schedulePoll();
    }, pollDelay());
  }

  msgContainer.addEventListener("scroll", () => {
    if (msgContainer.scrollTop < 70 && state.hasMore && !state.loadingOlder) {
      loadOlderMessages();
    }
  });

  // ===== 追劇卡片：在聊天室裡打開作品 =====
  const dramaBox = document.getElementById("drama-sheet-body");
  function dramaBtn(tag, text, cls = "chat-card-btn") {
    const n = document.createElement(tag);
    n.className = cls;
    n.textContent = text;
    if (tag === "button") n.type = "button";
    return n;
  }
  async function openDramaCard(cid) {
    dramaBox.innerHTML = `<div class="chat-drama-empty">讀取中…</div>`;
    openSheet("sheet-drama");
    try {
      const { work: w } = await api(`/chat/api/drama/${encodeURIComponent(cid)}/`);
      dramaBox.innerHTML = "";
      const wrap = document.createElement("div");
      wrap.className = "chat-drama";
      const img = safeUrl(w.images && w.images[0]);
      wrap.innerHTML = `
        ${img ? `<img class="chat-drama-cover" src="${esc(img)}" alt="" referrerpolicy="no-referrer">` : ""}
        <div class="chat-drama-body">
          <h4>${esc(w.title)}</h4>
          ${w.alt_titles && w.alt_titles.length ? `<p class="chat-drama-alt">${esc(w.alt_titles.slice(0, 2).join("／"))}</p>` : ""}
          <div class="chat-drama-tags">
            <span>${esc(w.media)}</span>${w.latest ? `<span>${esc(w.latest)}</span>` : ""}${w.followers ? `<span>👥 ${esc(w.followers)}</span>` : ""}
          </div>
          ${w.airings && w.airings.length > 1 ? `<p class="chat-drama-alt">播出／上映：${esc(w.airings.join("、"))}</p>` : ""}
        </div>`;
      const acts = document.createElement("div");
      acts.className = "chat-drama-acts";
      const fb = dramaBtn("button", w.followed ? "✓ 追劇中" : "＋ 追劇");
      fb.classList.toggle("on", w.followed);
      fb.addEventListener("click", async () => {
        try {
          const r = await api(`/dramas/api/works/${w.id}/follow/`, { method: "POST", loading: false });
          w.followed = r.followed;
          fb.textContent = r.followed ? "✓ 追劇中" : "＋ 追劇";
          fb.classList.toggle("on", r.followed);
          toast(r.followed ? "已加入我的追劇" : "已從我的追劇移除");
        } catch (e) { toast(e.message); }
      });
      acts.append(fb);
      const song = w.mp3 && w.mp3[0] && safeUrl(w.mp3[0].url);
      if (song) {
        const au = document.createElement("audio");
        au.className = "chat-card-audio";
        au.controls = true;
        au.preload = "none";
        au.src = song;
        acts.append(au);
      }
      const go = dramaBtn("a", "📺 到追劇分頁看");
      go.href = safeUrl(w.drama_url) || "/?tab=drama";
      acts.append(go);
      if (safeUrl(w.info_url)) {
        const info = dramaBtn("a", "資訊 ↗");
        info.href = safeUrl(w.info_url);
        info.target = "_blank";
        info.rel = "noopener";
        acts.append(info);
      }
      wrap.append(acts);
      dramaBox.append(wrap);
    } catch (e) {
      dramaBox.innerHTML = `<div class="chat-drama-empty">${esc(e.message)}</div>`;
    }
  }

  // 卡片按鈕委派：追劇、影片
  msgList.addEventListener("click", (e) => {
    const dc = e.target.closest("[data-drama-card]");
    if (dc) { openDramaCard(dc.dataset.dramaCard); return; }
    const btn = e.target.closest("[data-play-video]");
    if (!btn) return;
    const vid = document.getElementById("chat-video-player");
    document.getElementById("video-modal-title").textContent = "🎬 " + (btn.dataset.videoTitle || "影片播放");
    vid.src = btn.dataset.playVideo;
    openSheet("sheet-video");
    vid.play().catch(() => {});
  });

  // ===== 傳送文字／貼圖／分享卡片 =====
  async function sendPayload(payload) {
    try {
      const data = await api(`/chat/api/groups/${state.activeGroupId}/send/`, {
        method: "POST",
        body: payload,
        loading: false,
      });
      if (data.message && !state.messages.some((x) => x.id === data.message.id)) {
        state.messages.push(data.message);
        const g = getActiveGroup();
        if (g) g.latest_id = data.message.id;
        appendMessages([data.message]);
        scrollToBottom();
        saveCache();
      }
      state.lastActivity = Date.now();   // 自己剛講話：對方很可能馬上回，改回最快的檢查間隔
      schedulePoll();
    } catch (e) {
      toast(e.message);
    }
  }

  document.getElementById("btn-send").addEventListener("click", () => {
    const text = inputEl.value.trim();
    if (!text) return;
    inputEl.value = "";
    inputEl.style.height = "auto";
    sendPayload({ kind: "text", body: text });
  });

  inputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      document.getElementById("btn-send").click();
    }
  });

  inputEl.addEventListener("input", () => {
    inputEl.style.height = "auto";
    inputEl.style.height = Math.min(110, inputEl.scrollHeight) + "px";
  });

  // ===== 貼圖抽屜 =====
  function renderStickerTray() {
    const tabs = document.getElementById("sticker-pack-tabs");
    const grid = document.getElementById("sticker-grid");
    tabs.innerHTML = "";
    grid.innerHTML = "";
    state.stickers.forEach((pack, idx) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "sticker-pack-tab" + (idx === state.activeStickerPack ? " active" : "");
      b.textContent = `${pack.icon || "✨"} ${pack.name}`;
      b.addEventListener("click", () => {
        state.activeStickerPack = idx;
        renderStickerTray();
      });
      tabs.appendChild(b);
    });
    const current = state.stickers[state.activeStickerPack];
    if (!current) return;
    current.stickers.forEach((s) => {
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "sticker-cell";
      cell.innerHTML = `<img src="${esc(s.url)}" alt="${esc(s.label)}" loading="lazy"><span>${esc(s.label)}</span>`;
      cell.addEventListener("click", () => {
        stickerTray.hidden = true;
        sendPayload({ kind: "sticker", sticker_id: s.id });
      });
      grid.appendChild(cell);
    });
  }

  document.getElementById("btn-toggle-stickers").addEventListener("click", () => {
    stickerTray.hidden = !stickerTray.hidden;
    if (!stickerTray.hidden) renderStickerTray();
  });

  // ===== 視窗開關 =====
  function openSheet(id) {
    stickerTray.hidden = true;
    document.getElementById(id).hidden = false;
  }

  function closeSheet(el) {
    if (!el) return;
    if (el.id === "sheet-video") {
      const vid = document.getElementById("chat-video-player");
      vid.pause();
      vid.removeAttribute("src");
    }
    el.querySelectorAll("audio").forEach((a) => a.pause());
    el.hidden = true;
  }

  document.querySelectorAll(".chat-sheet-backdrop").forEach((bd) => {
    bd.addEventListener("click", (e) => {
      if (e.target === bd || e.target.closest("[data-close]")) closeSheet(bd);
    });
  });

  // ===== 群組管理（上限 5 個） =====
  function getActiveGroup() {
    return state.groups.find((g) => g.id === state.activeGroupId) || state.groups[0];
  }

  function updateGroupHeader() {
    const g = getActiveGroup();
    if (!g) return;
    groupNameEl.textContent = g.name;
    groupCountEl.textContent = `(${g.member_count})`;
    document.getElementById("group-quota-label").textContent = `已建立 ${state.createdCount} / ${state.maxGroups} 個`;
  }

  function renderGroupList() {
    const box = document.getElementById("group-list-box");
    box.innerHTML = "";
    // 待回覆的邀請（對方同意才會加入群組）
    state.invitations.forEach((inv) => {
      const item = document.createElement("div");
      item.className = "chat-group-item chat-invite-item";
      item.innerHTML = `
        <div style="min-width:0;flex:1;">
          <div style="font-weight:700;font-size:14px;">📩 ${esc(inv.group_name)}</div>
          <div style="font-size:12px;color:#b2aee0;">${inv.inviter ? `${esc(inv.inviter)} 邀請你加入` : "邀請你加入"}</div>
        </div>
        <button type="button" class="chat-btn-ok" data-inv-accept="${inv.id}">加入</button>
        <button type="button" class="chat-btn-danger" data-inv-decline="${inv.id}">婉拒</button>`;
      box.appendChild(item);
    });
    state.groups.forEach((g) => {
      const item = document.createElement("div");
      item.className = "chat-group-item" + (g.id === state.activeGroupId ? " active" : "");
      const badge = g.id !== state.activeGroupId && g.unread > 0
        ? `<span class="chat-unread">${g.unread > 99 ? "99+" : g.unread}</span>`
        : (g.id !== state.activeGroupId && g.hasNew ? `<span class="chat-unread dot"></span>` : "");
      item.innerHTML = `
        <div style="min-width:0;flex:1;">
          <div style="font-weight:700;font-size:14px;">${g.is_lobby ? "🌸 " : "💬 "}${esc(g.name)} <span style="font-size:12px;color:#b8b4e6;">(${g.member_count})</span>${badge}</div>
          ${g.preview ? `<div style="font-size:12px;color:#b2aee0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(g.preview)}</div>` : ""}
        </div>
        ${g.can_delete ? `<button type="button" class="chat-btn-danger" data-del-group="${g.id}">刪除</button>` : (!g.is_lobby && !g.is_owner ? `<button type="button" class="chat-btn-danger" data-leave-group="${g.id}">退出</button>` : "")}
      `;
      item.addEventListener("click", (e) => {
        if (e.target.closest("[data-del-group]") || e.target.closest("[data-leave-group]")) return;
        if (g.id === state.activeGroupId) { closeSheet(document.getElementById("sheet-groups")); return; }
        closeSheet(document.getElementById("sheet-groups"));
        loadInitialMessages(g.id);
      });
      box.appendChild(item);
    });
    updateGroupHeader();
  }

  document.getElementById("group-list-box").addEventListener("click", async (e) => {
    const acc = e.target.closest("[data-inv-accept]");
    const dec = e.target.closest("[data-inv-decline]");
    if (acc || dec) {
      const id = Number((acc || dec).dataset[acc ? "invAccept" : "invDecline"]);
      try {
        const res = await api(`/chat/api/invitations/${id}/${acc ? "accept" : "decline"}/`, { method: "POST", loading: false });
        state.invitations = state.invitations.filter((x) => x.id !== id);
        if (acc && res.group) {
          if (res.ping_token) state.pingToken = res.ping_token;
          if (!state.groups.some((g) => g.id === res.group.id)) state.groups.push(res.group);
          closeSheet(document.getElementById("sheet-groups"));
          loadInitialMessages(res.group.id);
          toast(`已加入「${res.group.name}」`);
        } else {
          toast("已婉拒邀請");
        }
        renderGroupList();
        markOtherGroups({});
      } catch (err) { toast(err.message); }
      return;
    }
    const delBtn = e.target.closest("[data-del-group]");
    if (delBtn) {
      const gid = Number(delBtn.dataset.delGroup);
      if (!confirm("確定要刪除這個群組與所有訊息嗎？刪除後會釋出 1 個建立名額。")) return;
      try {
        const res = await api(`/chat/api/groups/${gid}/delete/`, { method: "POST" });
        state.createdCount = res.created_count;
        state.groups = state.groups.filter((g) => g.id !== gid);
        if (state.activeGroupId === gid && state.groups.length) {
          loadInitialMessages(state.groups[0].id);
        }
        renderGroupList();
        toast("已刪除群組");
      } catch (err) { toast(err.message); }
      return;
    }
    const leaveBtn = e.target.closest("[data-leave-group]");
    if (leaveBtn) {
      const gid = Number(leaveBtn.dataset.leaveGroup);
      if (!confirm("確定要退出這個群組嗎？")) return;
      try {
        await api(`/chat/api/groups/${gid}/leave/`, { method: "POST" });
        state.groups = state.groups.filter((g) => g.id !== gid);
        if (state.activeGroupId === gid && state.groups.length) {
          loadInitialMessages(state.groups[0].id);
        }
        renderGroupList();
        toast("已退出群組");
      } catch (err) { toast(err.message); }
    }
  });

  document.getElementById("btn-open-groups").addEventListener("click", async () => {
    try {
      const res = await api("/chat/api/groups/", { loading: false });
      state.groups = res.groups;
      state.invitations = res.invitations || [];
      state.createdCount = res.created_count;
      if (res.ping_token) state.pingToken = res.ping_token;
      renderGroupList();
      markOtherGroups({});
    } catch (e) {}
    openSheet("sheet-groups");
  });

  document.getElementById("btn-create-group").addEventListener("click", async () => {
    const nameEl = document.getElementById("new-group-name");
    const descEl = document.getElementById("new-group-desc");
    const name = nameEl.value.trim();
    if (!name) return toast("請輸入群組名稱");
    try {
      const res = await api("/chat/api/groups/create/", {
        method: "POST",
        body: { name, description: descEl.value.trim() },
      });
      state.groups.push(res.group);
      state.createdCount = res.created_count;
      if (res.ping_token) state.pingToken = res.ping_token;
      nameEl.value = "";
      descEl.value = "";
      renderGroupList();
      closeSheet(document.getElementById("sheet-groups"));
      loadInitialMessages(res.group.id);
      toast(`已建立群組「${res.group.name}」`);
    } catch (e) {
      toast(e.message);
    }
  });

  // ===== 成員與邀請 =====
  document.getElementById("btn-open-members").addEventListener("click", async () => {
    openSheet("sheet-members");
    try {
      const res = await api(`/chat/api/groups/${state.activeGroupId}/members/`, { loading: false });
      document.getElementById("invite-link-input").value = res.invite_url || "";
      const box = document.getElementById("member-list-box");
      box.innerHTML = res.members
        .map((m) => `<span class="chat-card-badge chat-member">${avatarHtml(m.avatar, (m.name || "?").slice(0, 1).toUpperCase(), "chat-member-av")}${m.is_owner ? "👑 " : ""}${esc(m.name)}</span>`)
        .join("") + (res.pending || [])
        .map((n) => `<span class="chat-card-badge" style="opacity:.6;">📩 ${esc(n)}（等待回覆）</span>`)
        .join("");
    } catch (e) { toast(e.message); }
  });

  document.getElementById("btn-copy-invite").addEventListener("click", () => {
    const val = document.getElementById("invite-link-input").value;
    if (!val) return;
    navigator.clipboard?.writeText(val).then(() => toast("已複製邀請連結！")).catch(() => toast("請長按手動複製"));
  });

  let userSearchTimer = null;
  document.getElementById("invite-user-search").addEventListener("input", (e) => {
    clearTimeout(userSearchTimer);
    const q = e.target.value.trim();
    const resBox = document.getElementById("invite-user-results");
    if (!q) { resBox.innerHTML = ""; return; }
    userSearchTimer = setTimeout(async () => {
      try {
        const res = await api(`/chat/api/users/search/?q=${encodeURIComponent(q)}`, { loading: false });
        resBox.innerHTML = res.users.length
          ? res.users.map((u) => `<button type="button" class="chat-share-row" data-invite-u="${esc(u.username)}"><span>👤 ${esc(u.name)}（${esc(u.username)}）</span><span style="margin-left:auto;color:#a29bfe;">📩 邀請</span></button>`).join("")
          : `<div style="font-size:12px;color:#aaa;">找不到符合的會員。不在同一個群組或行程群組的人，要輸入完整的帳號或暱稱才找得到。</div>`;
      } catch (err) {}
    }, 250);
  });

  document.getElementById("invite-user-results").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-invite-u]");
    if (!btn) return;
    try {
      const res = await api(`/chat/api/groups/${state.activeGroupId}/invite/`, {
        method: "POST",
        body: { username: btn.dataset.inviteU },
      });
      toast(res.invited ? `已邀請 ${res.name}，對方按「加入」後就會進群組` : `已經邀請過 ${res.name}，等待對方回覆`);
      document.getElementById("btn-open-members").click();
    } catch (err) { toast(err.message); }
  });

  // ===== 分享卡片（追劇／音樂／影片／活動） =====
  async function loadShareList() {
    const q = document.getElementById("share-search-input").value.trim();
    const listBox = document.getElementById("share-list");
    listBox.innerHTML = `<div style="text-align:center;font-size:13px;color:#b2aee0;padding:16px;">搜尋中…</div>`;
    try {
      const res = await api(`/chat/api/share/search/?type=${encodeURIComponent(state.shareType)}&q=${encodeURIComponent(q)}`, { loading: false });
      const items = res.items || [];
      if (!items.length) {
        listBox.innerHTML = `<div style="text-align:center;font-size:13px;color:#b2aee0;padding:16px;">沒有找到相關項目</div>`;
        return;
      }
      listBox.innerHTML = "";
      items.forEach((it) => {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "chat-share-row";
        row.innerHTML = `
          ${it.thumb ? `<img src="${esc(it.thumb)}" alt="" loading="lazy">` : ""}
          <div style="min-width:0;flex:1;">
            <div style="font-size:11px;color:#b9b2ff;">${esc(it.badge)}</div>
            <div style="font-weight:700;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(it.title)}</div>
            ${it.subtitle ? `<div style="font-size:12px;color:#b2aee0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(it.subtitle)}</div>` : ""}
          </div>
          <span style="color:#a29bfe;font-size:12px;flex-shrink:0;">分享 ➤</span>
        `;
        row.addEventListener("click", () => {
          closeSheet(document.getElementById("sheet-share"));
          sendPayload({ kind: "card", card_type: state.shareType, card_data: it });
        });
        listBox.appendChild(row);
      });
    } catch (e) {
      listBox.innerHTML = `<div style="text-align:center;font-size:13px;color:#ff9f9f;padding:16px;">${esc(e.message)}</div>`;
    }
  }

  document.getElementById("btn-open-share").addEventListener("click", () => {
    openSheet("sheet-share");
    loadShareList();
  });

  document.querySelectorAll("#share-tabs button").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#share-tabs button").forEach((x) => x.classList.remove("active"));
      btn.classList.add("active");
      state.shareType = btn.dataset.type;
      loadShareList();
    });
  });

  let shareTimer = null;
  document.getElementById("share-search-input").addEventListener("input", () => {
    clearTimeout(shareTimer);
    shareTimer = setTimeout(loadShareList, 250);
  });

  // ===== 外觀設定控制 =====
  document.getElementById("btn-open-settings").addEventListener("click", () => {
    syncSettingsUI();
    openSheet("sheet-settings");
  });

  document.getElementById("chk-hide-recalled").addEventListener("change", (e) => {
    state.settings.hide_recalled = e.target.checked;
    applySettings();
    saveSettingsDebounced();
  });

  // ===== 收回訊息：長按（電腦按右鍵）自己的訊息 =====
  const msgSheet = document.getElementById("sheet-msg");
  let pressTimer = null;
  let pressStart = null;
  let pickedMsg = null;
  function openMsgActions(row) {
    const m = state.messages.find((x) => String(x.id) === row.dataset.msgId);
    if (!m || m.recalled || !(m.is_mine || B.isStaff)) return;
    pickedMsg = m;
    document.getElementById("msg-act-copy").hidden = !(m.kind === "text" && m.body);
    document.getElementById("msg-act-recall").textContent = m.is_mine ? "↩️ 收回訊息" : "↩️ 收回這則訊息（管理者）";
    openSheet("sheet-msg");
  }
  const rowOf = (e) => e.target.closest(".chat-row:not(.is-recalled)");
  msgList.addEventListener("pointerdown", (e) => {
    const row = rowOf(e);
    if (!row || e.target.closest("button, a, audio, video")) return;
    pressStart = { x: e.clientX, y: e.clientY };
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => openMsgActions(row), 500);
  });
  msgList.addEventListener("pointermove", (e) => {
    if (pressStart && Math.hypot(e.clientX - pressStart.x, e.clientY - pressStart.y) > 10) clearTimeout(pressTimer);
  });
  for (const ev of ["pointerup", "pointercancel", "pointerleave"]) msgList.addEventListener(ev, () => clearTimeout(pressTimer));
  msgContainer.addEventListener("scroll", () => clearTimeout(pressTimer), { passive: true });
  msgList.addEventListener("contextmenu", (e) => {
    const row = rowOf(e);
    if (!row) return;
    const m = state.messages.find((x) => String(x.id) === row.dataset.msgId);
    if (m && (m.is_mine || B.isStaff)) {
      e.preventDefault();
      clearTimeout(pressTimer);
      openMsgActions(row);
    }
  });
  document.getElementById("msg-act-recall").addEventListener("click", async () => {
    const m = pickedMsg;
    closeSheet(msgSheet);
    if (!m) return;
    try {
      const res = await api(`/chat/api/messages/${m.id}/recall/`, { method: "POST", loading: false });
      replaceMessage(res.message);
      toast("已收回訊息");
    } catch (err) { toast(err.message); }
  });
  document.getElementById("msg-act-copy").addEventListener("click", () => {
    const m = pickedMsg;
    closeSheet(msgSheet);
    if (m && m.body) navigator.clipboard?.writeText(m.body).then(() => toast("已複製")).catch(() => {});
  });

  document.getElementById("range-font-size").addEventListener("input", (e) => {
    state.settings.font_size = Number(e.target.value);
    applySettings();
    saveSettingsDebounced();
  });

  document.getElementById("btn-font-dec").addEventListener("click", () => {
    state.settings.font_size = Math.max(12, state.settings.font_size - 1);
    applySettings();
    saveSettingsDebounced();
  });

  document.getElementById("btn-font-inc").addEventListener("click", () => {
    state.settings.font_size = Math.min(22, state.settings.font_size + 1);
    applySettings();
    saveSettingsDebounced();
  });

  document.querySelectorAll("#seg-bg-mode button").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.settings.bg_mode = btn.dataset.mode;
      applySettings();
      saveSettingsDebounced();
    });
  });

  document.getElementById("range-bg-opacity").addEventListener("input", (e) => {
    state.settings.bg_opacity = Number(e.target.value);
    applySettings();
    saveSettingsDebounced();
  });

  // ===== 初始化 =====
  applySettings();
  loadInitialMessages(state.activeGroupId);
  state.lastActivity = Date.now();
  schedulePoll();
  markOtherGroups({});   // 一進來就標出其他群組的未讀與待回覆的邀請
})();
