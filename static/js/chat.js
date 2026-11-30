(() => {
  const B = window.CHAT_BOOT;
  if (!B) return;

  const state = {
    groups: B.groups || [],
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
    const tick = () => {
      if (document.visibilityState !== "visible") {
        state.canvasRaf = null;
        return;
      }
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
        p.x += p.vx;
        p.y += p.vy;
        p.a += p.va;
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
  }

  function applySettings() {
    const s = state.settings;
    document.documentElement.style.setProperty("--chat-font-size", `${s.font_size}px`);
    document.documentElement.style.setProperty("--chat-bg-opacity", String(s.bg_opacity / 100));

    stopBgAnim();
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
    syncSettingsUI();
  }

  function syncSettingsUI() {
    const s = state.settings;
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
    try { localStorage.setItem("ukiyoChatSettings", JSON.stringify(state.settings)); } catch (e) {}
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      api("/chat/api/settings/", { method: "POST", body: state.settings, loading: false }).catch(() => {});
    }, 350);
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (state.settings.bg_mode === "dynamic") applySettings();
      pollNewMessages();
    } else {
      stopBgAnim();
    }
  });

  // ===== 訊息渲染 =====
  function renderCardHtml(m) {
    const c = m.card_data || {};
    const thumb = c.thumb ? `<img class="chat-card-thumb" src="${esc(c.thumb)}" alt="" loading="lazy">` : "";
    let action = "";
    if (m.card_type === "music" && c.url) {
      action = `<audio class="chat-card-audio" controls preload="none" src="${esc(c.url)}"></audio>`;
    } else if (m.card_type === "video" && c.url) {
      action = `<button type="button" class="chat-card-btn" data-play-video="${esc(c.url)}" data-video-title="${esc(c.title)}">▶ 觀看影片</button>`;
    } else if (c.url) {
      let href = c.url;
      if (m.card_type === "drama" && href.includes("tab=drama") && !href.includes("dq=") && c.title) {
        href = `/?tab=drama&dq=${encodeURIComponent(c.title)}`;
      }
      const target = href.startsWith("http") ? ' target="_blank" rel="noopener"' : "";
      action = `<a class="chat-card-btn" href="${esc(href)}"${target}>查看詳情 →</a>`;
    }
    const cap = m.body ? `<div class="chat-bubble" style="margin-bottom:4px;">${esc(m.body)}</div>` : "";
    return `${cap}<div class="chat-card">${thumb}<div class="chat-card-body"><span class="chat-card-badge">${esc(c.badge || "分享")}</span><div class="chat-card-title">${esc(c.title)}</div>${c.subtitle ? `<div class="chat-card-sub">${esc(c.subtitle)}</div>` : ""}${action}</div></div>`;
  }

  function createMessageNode(m) {
    const row = document.createElement("div");
    row.className = "chat-row" + (m.is_mine ? " is-mine" : "");
    row.dataset.msgId = m.id;
    row.dataset.date = m.date;

    let contentHtml = "";
    if (m.kind === "sticker" && m.sticker) {
      contentHtml = `<img class="chat-sticker-img" src="${esc(m.sticker.url)}" alt="${esc(m.sticker.label)}" loading="lazy">`;
    } else if (m.kind === "card") {
      contentHtml = renderCardHtml(m);
    } else {
      contentHtml = `<div class="chat-bubble">${esc(m.body)}</div>`;
    }

    row.innerHTML = `
      ${m.is_mine ? "" : `<div class="chat-avatar" aria-hidden="true">${esc(m.sender_initial)}</div>`}
      <div class="chat-col">
        ${m.is_mine ? "" : `<div class="chat-sender">${esc(m.sender_name)}</div>`}
        <div class="chat-bubble-wrap">
          ${contentHtml}
          <span class="chat-time">${esc(m.time)}</span>
        </div>
      </div>
    `;
    return row;
  }

  function renderAllMessages() {
    msgList.innerHTML = "";
    let lastDate = "";
    for (const m of state.messages) {
      if (m.date !== lastDate) {
        const sep = document.createElement("div");
        sep.className = "chat-date-sep";
        sep.textContent = m.date;
        msgList.appendChild(sep);
        lastDate = m.date;
      }
      msgList.appendChild(createMessageNode(m));
    }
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

  // ===== 載入群組訊息（初次 30 則 / 往上滑補載 20 則 / 智慧輪詢） =====
  async function loadInitialMessages(groupId) {
    state.activeGroupId = groupId;
    state.messages = [];
    state.hasMore = false;
    updateGroupHeader();
    historyBar.textContent = "載入最新訊息中…";
    msgList.innerHTML = "";

    try {
      const data = await api(`/chat/api/groups/${groupId}/messages/?limit=${B.initialPageSize}`, { loading: false });
      state.messages = data.messages || [];
      state.hasMore = Boolean(data.has_more);
      renderAllMessages();
      scrollToBottom();
    } catch (e) {
      toast(e.message);
    }
  }

  async function loadOlderMessages() {
    if (state.loadingOlder || !state.hasMore || !state.messages.length) return;
    state.loadingOlder = true;
    updateHistoryBar();
    const oldestId = state.messages[0].id;
    const prevHeight = msgContainer.scrollHeight;
    const prevTop = msgContainer.scrollTop;

    try {
      const data = await api(
        `/chat/api/groups/${state.activeGroupId}/messages/?before_id=${oldestId}&limit=${B.historyPageSize}`,
        { loading: false }
      );
      const older = data.messages || [];
      state.hasMore = Boolean(data.has_more);
      if (older.length) {
        state.messages = older.concat(state.messages);
        renderAllMessages();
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

  async function pollNewMessages() {
    if (document.visibilityState !== "visible" || !state.activeGroupId) return;
    const newestId = state.messages.length ? state.messages[state.messages.length - 1].id : 0;
    const nearBottom = msgContainer.scrollHeight - msgContainer.scrollTop - msgContainer.clientHeight < 120;
    try {
      const data = await api(`/chat/api/groups/${state.activeGroupId}/messages/?after_id=${newestId}`, { loading: false });
      const incoming = data.messages || [];
      if (incoming.length) {
        const existingIds = new Set(state.messages.map((x) => x.id));
        let added = false;
        for (const m of incoming) {
          if (!existingIds.has(m.id)) {
            state.messages.push(m);
            added = true;
          }
        }
        if (added) {
          renderAllMessages();
          if (nearBottom) scrollToBottom();
        }
      }
    } catch (e) {
      // 靜默略過背景輪詢偶發錯誤
    }
  }

  msgContainer.addEventListener("scroll", () => {
    if (msgContainer.scrollTop < 70 && state.hasMore && !state.loadingOlder) {
      loadOlderMessages();
    }
  });

  // 影片卡片播放委派
  msgList.addEventListener("click", (e) => {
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
        renderAllMessages();
        scrollToBottom();
      }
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
    state.groups.forEach((g) => {
      const item = document.createElement("div");
      item.className = "chat-group-item" + (g.id === state.activeGroupId ? " active" : "");
      item.innerHTML = `
        <div style="min-width:0;flex:1;">
          <div style="font-weight:700;font-size:14px;">${g.is_lobby ? "🌸 " : "💬 "}${esc(g.name)} <span style="font-size:12px;color:#b8b4e6;">(${g.member_count})</span></div>
          ${g.preview ? `<div style="font-size:12px;color:#b2aee0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(g.preview)}</div>` : ""}
        </div>
        ${g.can_delete ? `<button type="button" class="chat-btn-danger" data-del-group="${g.id}">刪除</button>` : (!g.is_lobby && !g.is_owner ? `<button type="button" class="chat-btn-danger" data-leave-group="${g.id}">退出</button>` : "")}
      `;
      item.addEventListener("click", (e) => {
        if (e.target.closest("[data-del-group]") || e.target.closest("[data-leave-group]")) return;
        closeSheet(document.getElementById("sheet-groups"));
        loadInitialMessages(g.id);
      });
      box.appendChild(item);
    });
    updateGroupHeader();
  }

  document.getElementById("group-list-box").addEventListener("click", async (e) => {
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
      state.createdCount = res.created_count;
      renderGroupList();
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
        .map((m) => `<span class="chat-card-badge">${m.is_owner ? "👑 " : ""}${esc(m.name)}</span>`)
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
          ? res.users.map((u) => `<button type="button" class="chat-share-row" data-invite-u="${esc(u.username)}"><span>👤 ${esc(u.name)}（${esc(u.username)}）</span><span style="margin-left:auto;color:#a29bfe;">＋加入</span></button>`).join("")
          : `<div style="font-size:12px;color:#aaa;">找不到符合的會員</div>`;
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
      toast(res.added ? `已將 ${res.name} 加入群組` : `${res.name} 已在群組內`);
      const g = getActiveGroup();
      if (g) g.member_count = res.member_count;
      updateGroupHeader();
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
  state.pollTimer = setInterval(pollNewMessages, 4000);
})();
