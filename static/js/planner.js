// Ukiyo 行程小幫手：行程看板（即將到來 / 時間未定 / 歷史）、新增編輯、決定時間、群組（一個行程可分享到多個群組）
// 從 LINE 版移植：LINE 群組改成 Ukiyo 群組（邀請連結加入），分享改用手機分享選單或複製連結
(() => {
  const $ = (id) => document.getElementById(id);
  const tab = document.querySelector('.tab[data-tab="plan"]');
  const list = $('p-list');
  const count = $('p-count');
  const csrf = () => (document.querySelector('input[name=csrfmiddlewaretoken]') || {}).value || '';

  const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
  // 每次算（App 開著過了午夜，「今天／明天／N 天後」才會跟著變）
  const todayTw = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());

  let data = { upcoming: [], tbd: [], history: [], groups: [], notify_choices: [], types: [] };
  let view = 'upcoming';
  let groupFilter = 'all';   // all / personal / 群組 id
  let editing = null;      // 正在編輯的行程（null = 新增）
  let finalizing = null;   // 正在決定時間的行程
  let expenses = [];       // 💰 固定消費（只有自己的）
  let editingExpense = null;

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const extLink = (cls, text, href) => { const a = el('a', cls, text); a.href = href; a.target = '_blank'; a.rel = 'noopener'; return a; };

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

  // ---------- 時間顯示 ----------
  function whenText(it) {
    if (!it.date_time) return '時間未定';
    const [d, t] = it.date_time.split('T');
    const date = new Date(`${d}T00:00:00Z`);
    return `${date.getUTCMonth() + 1}/${date.getUTCDate()}（${WEEK[date.getUTCDay()]}）${t}`;
  }
  function badge(it) {
    if (!it.date_time) return { text: '時間未定', cls: '' };
    const d = it.date_time.slice(0, 10);
    const diff = Math.round((new Date(`${d}T00:00:00Z`) - new Date(`${todayTw()}T00:00:00Z`)) / 86400000);
    if (view === 'history' || diff < 0) return { text: '已結束', cls: 'done' };
    if (diff === 0) return { text: '今天', cls: 'hot' };
    if (diff === 1) return { text: '明天', cls: 'hot' };
    return { text: `${diff} 天後`, cls: diff <= 7 ? 'hot' : '' };
  }

  // 每個群組固定一個顏色（依群組編號），卡片和篩選用同一色
  const hue = (id) => (Number(id) * 67) % 360;
  function groupChip(g, cls = 'g-chip') {
    const c = el('span', cls, `👥 ${g.name}`);
    c.style.setProperty('--h', hue(g.id));
    return c;
  }

  // ---------- 卡片 ----------
  function card(it) {
    const c = el('article', `ev plan-card${view === 'tbd' ? ' ev-soon' : ''}`);
    c.dataset.id = it.id;
    const head = el('div', 'ev-head');
    const b = badge(it);
    head.append(el('span', 'ev-type', it.type_label), el('span', `ev-badge ${b.cls}`, b.text));
    // 群組標籤放在標題上方，一眼看出是哪個群組的行程
    const chips = el('div', 'g-chips');
    if (it.groups.length) it.groups.forEach((g) => chips.append(groupChip(g)));
    else chips.append(el('span', 'g-chip personal', '🔒 個人'));
    c.append(head, chips, el('h3', 'ev-name', it.title));

    const info = el('ul', 'ev-info');
    info.append(el('li', null, `📅 ${whenText(it)}`));
    if (it.location) {
      const li = el('li');
      li.append(extLink(null, `📍 ${it.location}`, `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(it.location)}`));
      info.append(li);
    }
    it.links.forEach((l) => { const li = el('li'); li.append(extLink(null, `🔗 ${l.title || l.url}`, l.url)); info.append(li); });
    if (it.date_time && view !== 'history') info.append(el('li', 'muted', `⏰ 提醒：${it.notify_label}・建立者 ${it.creator}`));
    c.append(info);
    if (it.notes) c.append(el('p', 'ev-sum', it.notes));

    // 操作按鈕
    const acts = el('div', 'plan-acts');
    const btn = (text, fn, cls = '') => { const x = el('button', `act ${cls}`, text); x.type = 'button'; x.addEventListener('click', fn); acts.append(x); };
    if (view === 'tbd' && it.can_manage) btn('🗓 決定時間', () => openFinalize(it));
    if (view !== 'history' && it.can_manage) btn('✏️ 編輯', () => openForm(it));
    btn('📤 分享', () => shareIt(it));
    if (it.gcal_url && view !== 'history') { const a = extLink('act', '📆 日曆', it.gcal_url); acts.append(a); }
    if (view === 'history') btn('🙈 隱藏', () => hideIt(it));
    if (it.can_manage) btn('🗑', () => deleteIt(it), 'danger');
    c.append(acts);
    return c;
  }

  // 收到的群組邀請：顯示在行程頁最上方
  function renderInvites() {
    const box = $('p-invites');
    box.innerHTML = '';
    (data.invitations || []).forEach((inv) => {
      const row = el('div', 'invite-row');
      row.append(el('span', null, `📨 ${inv.inviter} 邀請你加入「${inv.group}」`));
      const yes = el('button', 'btn primary sm', '加入'); yes.type = 'button';
      const no = el('button', 'btn ghost sm', '婉拒'); no.type = 'button';
      yes.addEventListener('click', () => run(async () => { await api(`/plan/api/invitations/${inv.id}/accept/`, {}); await reload(); }));
      no.addEventListener('click', () => run(async () => { await api(`/plan/api/invitations/${inv.id}/decline/`, {}); await reload(); }));
      row.append(yes, no);
      box.append(row);
    });
  }

  // 群組篩選列：全部 / 個人 / 各群組（有群組時才顯示）
  function renderGroupFilter() {
    const box = $('p-gfilter');
    box.innerHTML = '';
    if (!data.groups.length) { box.hidden = true; groupFilter = 'all'; return; }
    box.hidden = false;
    if (groupFilter !== 'all' && groupFilter !== 'personal' && !data.groups.some((g) => String(g.id) === String(groupFilter))) groupFilter = 'all';
    const add = (key, node) => {
      node.classList.add('gf');
      node.classList.toggle('active', String(groupFilter) === String(key));
      node.setAttribute('role', 'button');
      node.tabIndex = 0;
      node.addEventListener('click', () => { groupFilter = key; render('reset'); });
      box.append(node);
    };
    add('all', el('span', 'g-chip all', '全部'));
    add('personal', el('span', 'g-chip personal', '🔒 個人'));
    data.groups.forEach((g) => add(g.id, groupChip(g)));
  }
  const matchGroup = (it) => groupFilter === 'all'
    || (groupFilter === 'personal' ? !it.groups.length : it.groups.some((g) => String(g.id) === String(groupFilter)));

  // 分頁：清單上下各一組頁碼，只畫出目前這一頁
  const pager = window.Pager.create({ key: 'plan', top: $('p-pager-top'), bottom: $('p-pager-bottom'), defaultSize: 10, onChange: () => render() });

  // 切換分類或群組篩選才回到第一頁；刪除、隱藏等操作後停在原本那一頁
  function render(resetPage) {
    if (resetPage === 'reset') pager.reset();
    renderInvites();
    const isExpense = view === 'expense';
    $('p-new').textContent = isExpense ? '＋ 新增固定消費' : '＋ 新增行程';
    ['p-pager-top', 'p-pager-bottom'].forEach((id) => { $(id).hidden = isExpense; });
    if (isExpense) $('p-gfilter').hidden = true; else renderGroupFilter();
    $('p-tabs').querySelectorAll('.chip').forEach((chip) => {
      chip.classList.toggle('active', chip.dataset.view === view);
      chip.querySelector('b').textContent = chip.dataset.view === 'expense'
        ? (expenses.length || '') : ((data[chip.dataset.view] || []).filter(matchGroup).length || '');
    });
    count.textContent = data.upcoming.length + data.tbd.length + (data.invitations || []).length;
    if (isExpense) { renderExpenses(); return; }
    const items = (data[view] || []).filter(matchGroup);
    list.innerHTML = '';
    if (!items.length) {
      const msg = groupFilter !== 'all' ? '這個分類沒有行程' : { upcoming: '還沒有即將到來的行程，按「＋ 新增行程」或到「活動」頁把有興趣的活動加進來', tbd: '沒有時間未定的行程', history: '還沒有歷史行程' }[view];
      list.append(el('p', 'empty', msg));
    } else pager.slice(items).forEach((it) => list.append(card(it)));
    if (!items.length) pager.slice([]);
  }

  async function reload() {
    data = await api('/plan/api/itineraries/');
    render();
  }

  // 背景重新讀取（不顯示載入遮罩），切回 App 時用
  let reloadedAt = Date.now();
  async function quietReload() {
    reloadedAt = Date.now();
    try {
      const r = await fetch('/plan/api/itineraries/', { loading: false, credentials: 'same-origin' });
      if (r.ok) { data = await r.json(); await loadExpenses(); render(); }
    } catch { /* 下次再試 */ }
  }

  // 從邀請通知進來：直接問要不要加入
  function promptInvite(id) {
    const inv = (data.invitations || []).find((i) => String(i.id) === String(id));
    if (!inv) return;   // 已經處理過了
    view = 'upcoming';
    render();
    setTimeout(() => {
      if (!confirm(`📨 ${inv.inviter} 邀請你加入「${inv.group}」

要加入這個群組嗎？（取消的話邀請會保留在行程頁上方）`)) return;
      run(async () => {
        await api(`/plan/api/invitations/${inv.id}/accept/`, {});
        await reload();
        alert(`已加入「${inv.group}」！群組的行程會出現在這裡。`);
      });
    }, 300);
  }

  // ---------- 操作 ----------
  async function run(fn) {
    try { await fn(); } catch (err) { alert(err.message); }
  }
  const hideIt = (it) => run(async () => { await api(`/plan/api/itineraries/${it.id}/hide/`, {}); await reload(); });
  const deleteIt = (it) => {
    if (!confirm(`確定要刪除「${it.title}」？${it.groups.length ? '群組成員都會看不到。' : ''}`)) return;
    run(async () => { await api(`/plan/api/itineraries/${it.id}/delete/`, {}); await reload(); });
  };
  async function shareIt(it) {
    const text = `${it.title}｜${whenText(it)}${it.location ? `｜${it.location}` : ''}`;
    if (navigator.share) {
      try { await navigator.share({ title: it.title, text, url: it.share_url }); } catch { /* 使用者取消 */ }
      return;
    }
    try { await navigator.clipboard.writeText(`${text}\n${it.share_url}`); alert('邀約連結已複製，貼到 LINE 給朋友吧！'); } catch { prompt('複製這個邀約連結：', it.share_url); }
  }

  // ---------- 視窗共用 ----------
  function openSheet(id) { $(id).hidden = false; document.body.classList.add('sheet-open'); }
  function closeSheet(id) { $(id).hidden = true; if (!document.querySelector('.sheet-backdrop:not([hidden])')) document.body.classList.remove('sheet-open'); }
  document.querySelectorAll('.sheet-backdrop').forEach((bd) => {
    bd.addEventListener('click', (e) => { if (e.target === bd || e.target.closest('[data-close]')) closeSheet(bd.id); });
  });
  const showError = (id, msg) => { const p = $(id); p.textContent = msg; p.hidden = !msg; };

  // ---------- 💰 固定消費：每月／每年固定哪天的支出，只有自己看得到，顯示在青春之箱行事曆上 ----------
  const money = (n) => `$${Number(n || 0).toLocaleString('zh-TW')}`;
  const whenExpense = (e) => (e.period === 'YEARLY' ? `每年 ${e.month}/${e.day}` : `每月 ${e.day} 號`);
  async function loadExpenses() {
    try {
      const r = await fetch('/plan/api/expenses/', { loading: false, credentials: 'same-origin' });
      if (r.ok) expenses = (await r.json()).items || [];
    } catch { /* 下次再試 */ }
  }
  function renderExpenses() {
    list.innerHTML = '';
    if (!expenses.length) {
      list.append(el('p', 'empty', '還沒有固定消費。按「＋ 新增固定消費」記下每月或每年固定要付的項目（例如訂閱、房租、保險），會顯示在 🗓️ 行事曆上'));
      return;
    }
    const monthly = expenses.filter((e) => e.period === 'MONTHLY').reduce((t, e) => t + e.amount, 0);
    const yearly = expenses.filter((e) => e.period === 'YEARLY').reduce((t, e) => t + e.amount, 0);
    const sum = el('p', 'exp-sum');
    sum.textContent = `每月固定 ${money(monthly)}・每年固定 ${money(yearly)}・全年合計約 ${money(monthly * 12 + yearly)}`;
    list.append(sum);
    expenses.forEach((e) => {
      const c = el('article', 'ev plan-card exp-card');
      c.dataset.id = e.id;
      const head = el('div', 'ev-head');
      head.append(el('span', 'ev-type', `💰 ${e.period_label}`), el('span', 'ev-badge', whenExpense(e)));
      c.append(head, el('h3', 'ev-name', e.title));
      const info = el('ul', 'ev-info');
      info.append(el('li', 'exp-amount', money(e.amount)));
      if (e.notes) info.append(el('li', 'muted', e.notes));
      c.append(info);
      const acts = el('div', 'plan-acts');
      const edit = el('button', 'act', '✏️ 編輯'); edit.type = 'button'; edit.addEventListener('click', () => openExpense(e));
      const del = el('button', 'act danger', '🗑'); del.type = 'button'; del.setAttribute('aria-label', '刪除');
      del.addEventListener('click', () => {
        if (!confirm(`確定要刪除固定消費「${e.title}」？`)) return;
        run(async () => { await api(`/plan/api/expenses/${e.id}/delete/`, {}); await loadExpenses(); render(); });
      });
      acts.append(edit, del);
      c.append(acts);
      list.append(c);
    });
  }

  const eForm = $('e-form');
  const DAYS_IN = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  function syncExpenseDays() {
    const yearly = eForm.elements.period.value === 'YEARLY';
    $('e-month').hidden = !yearly;
    const max = yearly ? DAYS_IN[Number($('e-month').value) - 1] : 31;
    const keep = Math.min(Number($('e-day').value) || 1, max);
    $('e-day').innerHTML = '';
    for (let d = 1; d <= max; d += 1) $('e-day').append(new Option(`${d} 號`, d));
    $('e-day').value = keep;
  }
  for (let m = 1; m <= 12; m += 1) $('e-month').append(new Option(`${m} 月`, m));
  eForm.querySelectorAll('input[name=period]').forEach((r) => r.addEventListener('change', syncExpenseDays));
  $('e-month').addEventListener('change', syncExpenseDays);

  function openExpense(e = null, preset = {}) {
    editingExpense = e;
    const v = e || { title: '', amount: '', period: 'MONTHLY', month: 1, day: 1, notes: '', ...preset };
    $('e-form-title').textContent = e ? '編輯固定消費' : '新增固定消費';
    eForm.elements.title.value = v.title;
    eForm.elements.amount.value = v.amount === '' ? '' : v.amount;
    eForm.querySelector(`input[name=period][value=${v.period}]`).checked = true;
    $('e-month').value = v.month || 1;
    $('e-day').innerHTML = `<option value="${v.day}">${v.day}</option>`;
    $('e-day').value = v.day;
    syncExpenseDays();
    eForm.elements.notes.value = v.notes || '';
    showError('e-form-error', '');
    openSheet('e-sheet');
    if (!e) eForm.elements.title.focus();
  }

  eForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const body = {
      title: eForm.elements.title.value,
      amount: Number(eForm.elements.amount.value || 0),
      period: eForm.elements.period.value,
      month: Number($('e-month').value),
      day: Number($('e-day').value),
      notes: eForm.elements.notes.value,
    };
    api(editingExpense ? `/plan/api/expenses/${editingExpense.id}/` : '/plan/api/expenses/', body)
      .then(async () => {
        if (calActive) { backToCalendar(launch.get('ym') || ''); return; }
        await loadExpenses();
        view = 'expense';
        render();
        closeSheet('e-sheet');
      })
      .catch((err) => showError('e-form-error', err.message));
  });

  // ---------- 新增 / 編輯 ----------
  const form = $('p-form');
  function fillSelects() {
    $('p-type').innerHTML = '';
    data.types.forEach(([v, label]) => $('p-type').append(new Option(label, v)));
    const pick = $('p-group-pick');
    pick.innerHTML = '';
    if (!data.groups.length) pick.append(el('small', 'muted', '還沒有群組，這會是個人行程（可以到「👥 群組」建立）'));
    data.groups.forEach((g) => {
      const lab = el('label', 'plan-gpick');
      const box = el('input'); box.type = 'checkbox'; box.value = g.id;
      lab.style.setProperty('--h', hue(g.id));
      lab.append(box, document.createTextNode(` 👥 ${g.name}`));
      pick.append(lab);
    });
    $('p-notify').innerHTML = '';
    data.notify_choices.forEach(([v, label]) => $('p-notify').append(new Option(label, v)));
  }
  function addLinkRow(link = {}) {
    const row = el('div', 'link-row');
    const t = el('input'); t.placeholder = '名稱（可不填）'; t.value = link.title || ''; t.maxLength = 60; t.className = 'l-title';
    const u = el('input'); u.type = 'url'; u.placeholder = 'https://…'; u.value = link.url || ''; u.className = 'l-url';
    const x = el('button', 'icon sm', '✕'); x.type = 'button'; x.setAttribute('aria-label', '移除連結'); x.addEventListener('click', () => row.remove());
    row.append(t, u, x);
    $('p-links').append(row);
  }
  function syncTbd() { $('p-dt').disabled = $('p-tbd').checked; if ($('p-tbd').checked) $('p-dt').value = ''; }
  $('p-tbd').addEventListener('change', syncTbd);
  $('p-add-link').addEventListener('click', () => addLinkRow());

  function openForm(it = null, preset = {}) {
    editing = it;
    fillSelects();
    const v = it || { title: '', type: 'OTHER', groups: [], date_time: '', location: '', notes: '', links: [], notify_minutes_before: 1440, ...preset };
    $('p-form-title').textContent = it ? '編輯行程' : '新增行程';
    form.elements.title.value = v.title;
    form.elements.type.value = v.type;
    const chosen = new Set((it ? it.groups.map((g) => g.id) : (preset.group_ids || [])).map(String));
    $('p-group-pick').querySelectorAll('input').forEach((b) => { b.checked = chosen.has(b.value); });
    form.elements.date_time.value = v.date_time || '';
    $('p-tbd').checked = !v.date_time && (it ? true : Boolean(preset.tbd));
    syncTbd();
    form.elements.location.value = v.location;
    form.elements.notes.value = v.notes;
    form.elements.notify_minutes_before.value = v.notify_minutes_before;
    $('p-links').innerHTML = '';
    v.links.forEach((l) => addLinkRow(l));
    showError('p-form-error', '');
    openSheet('p-sheet');
    if (!it && !preset.title) form.elements.title.focus();   // 從活動帶入時標題已填好，不要讓手機鍵盤蓋住表單
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();   // 這裡自己用 fetch 送出（載入遮罩會自動顯示）
    if (!$('p-tbd').checked && !form.elements.date_time.value) { showError('p-form-error', '請選擇時間，或勾選「時間還沒決定」'); return; }
    const body = {
      title: form.elements.title.value,
      type: form.elements.type.value,
      group_ids: [...$('p-group-pick').querySelectorAll('input:checked')].map((b) => Number(b.value)),
      date_time: $('p-tbd').checked ? '' : form.elements.date_time.value,
      location: form.elements.location.value,
      notes: form.elements.notes.value,
      notify_minutes_before: Number(form.elements.notify_minutes_before.value),
      links: [...$('p-links').querySelectorAll('.link-row')].map((r) => ({ title: r.querySelector('.l-title').value, url: r.querySelector('.l-url').value })).filter((l) => l.url),
    };
    api(editing ? `/plan/api/itineraries/${editing.id}/` : '/plan/api/itineraries/', body)
      .then(async () => {
        // 先讀好最新行程再關表單，不要在重新讀取前閃一下「還沒有行程」
        view = body.date_time ? 'upcoming' : 'tbd';
        // 從行事曆來的關掉表單後換回行事曆（回到行程那個月）
        if (calActive) { backToCalendar(body.date_time); return; }
        await reload();
        closeSheet('p-sheet');
      })
      .catch((err) => showError('p-form-error', err.message));
  });

  // 用目前位置帶入地點（OpenStreetMap 反查地址）
  $('p-locate').addEventListener('click', () => {
    if (!navigator.geolocation) { alert('這台裝置不支援定位'); return; }
    const done = window.AppLoading ? window.AppLoading.start() : () => {};
    navigator.geolocation.getCurrentPosition(async (pos) => {
      const { latitude: lat, longitude: lon } = pos.coords;
      try {
        const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&accept-language=zh-TW&lat=${lat}&lon=${lon}`, { loading: false });
        const j = await r.json();
        const a = j.address || {};
        const parts = [a.city || a.county, a.suburb || a.town || a.district, a.road, a.house_number && `${a.house_number}號`, j.name].filter(Boolean);
        form.elements.location.value = parts.length ? [...new Set(parts)].join(' ') : `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
      } catch {
        form.elements.location.value = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
      }
      done();
    }, (err) => {
      done();
      alert(err.code === 1 ? '請允許定位權限才能帶入目前位置' : '定位失敗，請手動輸入地點');
    }, { enableHighAccuracy: true, timeout: 12000 });
  });

  // ---------- 決定時間 ----------
  function openFinalize(it) {
    finalizing = it;
    $('p-final-name').textContent = it.title;
    $('p-final-dt').value = '';
    showError('p-final-error', '');
    openSheet('p-final');
  }
  $('p-final-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const dt = $('p-final-dt').value;
    if (!dt) { showError('p-final-error', '請選擇時間'); return; }
    api(`/plan/api/itineraries/${finalizing.id}/finalize/`, { date_time: dt })
      .then(async () => { closeSheet('p-final'); view = 'upcoming'; await reload(); })
      .catch((err) => showError('p-final-error', err.message));
  });

  // ---------- 群組 ----------
  async function renderGroups() {
    const { groups } = await api('/plan/api/groups/');
    const box = $('p-group-list');
    box.innerHTML = '';
    if (!groups.length) box.append(el('p', 'empty', '還沒有群組'));
    groups.forEach((g) => {
      const row = el('div', 'group-row');
      const info = el('div', 'group-info');
      info.append(el('strong', null, `👥 ${g.name}`), el('small', null, `${g.members.length} 人：${g.members.join('、')}`));
      if (g.pending.length) info.append(el('small', 'pending', `邀請中：${g.pending.join('、')}`));
      const add = el('button', 'btn ghost sm', '➕ 邀請');
      add.type = 'button';
      add.addEventListener('click', () => toggleSearch(row, g));
      const invite = el('button', 'btn ghost sm', '🔗');
      invite.type = 'button';
      invite.title = '分享邀請連結（給還沒註冊的朋友）';
      invite.setAttribute('aria-label', '分享邀請連結');
      invite.addEventListener('click', async () => {
        const text = `邀請你加入 Ukiyo 行程群組「${g.name}」`;
        if (navigator.share) { try { await navigator.share({ title: g.name, text, url: g.invite_url }); } catch { /* 取消 */ } return; }
        try { await navigator.clipboard.writeText(`${text}\n${g.invite_url}`); alert('邀請連結已複製，貼給朋友吧！'); } catch { prompt('複製這個邀請連結：', g.invite_url); }
      });
      const leave = el('button', 'btn ghost sm', '離開');
      leave.type = 'button';
      leave.addEventListener('click', () => {
        if (!confirm(`確定要離開「${g.name}」？${g.members.length === 1 ? '你是最後一位成員，群組會被刪除。' : ''}`)) return;
        run(async () => { await api(`/plan/api/groups/${g.id}/leave/`, {}); await renderGroups(); await reload(); });
      });
      row.append(info, add, invite, leave);
      box.append(row);
    });
  }

  // 在群組底下展開搜尋框：輸入帳號名稱（至少 2 個字）→ 點「邀請」
  function toggleSearch(row, g) {
    const next = row.nextElementSibling;
    if (next && next.classList.contains('member-search')) { next.remove(); return; }
    document.querySelectorAll('.member-search').forEach((x) => x.remove());
    const panel = el('div', 'member-search');
    const input = el('input');
    input.type = 'search';
    input.placeholder = '輸入對方的帳號名稱（至少 2 個字）';
    input.autocomplete = 'off';
    const results = el('div', 'member-results');
    const hint = el('small', null, '找不到人？用 🔗 分享邀請連結，對方註冊後點連結就能加入');
    panel.append(input, results, hint);
    row.after(panel);
    input.focus();

    let timer = null;
    let seq = 0;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const q = input.value.trim();
        const my = ++seq;
        results.innerHTML = '';
        if (q.length < 2) return;
        const r = await fetch(`/plan/api/users/search/?group=${g.id}&q=${encodeURIComponent(q)}`, { loading: false, credentials: 'same-origin' }).then((x) => x.json()).catch(() => ({ users: [] }));
        if (my !== seq) return;   // 已經有更新的搜尋
        if (!r.users.length) { results.append(el('p', 'empty', '找不到符合的會員')); return; }
        r.users.forEach((u) => {
          const line = el('div', 'member-line');
          line.append(el('span', null, u.name && u.name !== u.username ? `👤 ${u.name}（${u.username}）` : `👤 ${u.username}`));
          const b = el('button', 'btn ghost sm', u.invited ? '已邀請' : '邀請');
          b.type = 'button';
          b.disabled = u.invited;
          b.addEventListener('click', () => run(async () => {
            await api(`/plan/api/groups/${g.id}/invite/`, { username: u.username });
            b.textContent = '已邀請 ✓';
            b.disabled = true;
          }));
          line.append(b);
          results.append(line);
        });
      }, 300);
    });
  }
  $('p-groups-open').addEventListener('click', () => run(async () => { await renderGroups(); openSheet('p-groups'); }));
  $('p-group-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('p-group-name');
    const name = input.value.trim();
    if (!name) { alert('請先輸入群組名稱，例如：週末出遊團'); input.focus(); return; }
    run(async () => { await api('/plan/api/groups/', { name }); $('p-group-name').value = ''; await renderGroups(); await reload(); });
  });

  // ---------- 分頁與載入 ----------
  $('p-tabs').querySelectorAll('.chip').forEach((chip) => chip.addEventListener('click', () => { view = chip.dataset.view; render('reset'); }));
  $('p-new').addEventListener('click', () => (view === 'expense' ? openExpense() : openForm()));

  // 分頁有打開才讀（新帳號預設只開音樂）：關掉的分頁不打 API，伺服器與資料庫都省；
  // 之後打開分頁、點通知、從行事曆或活動頁用到行程時才開始讀（kickLoad）
  let loaded = false;
  let kickLoad;
  const loading = new Promise((resolve) => { kickLoad = resolve; })
    .then(() => fetch('/plan/api/itineraries/', { loading: false, credentials: 'same-origin' }))
    .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(async (j) => { data = j; await loadExpenses(); render(); })
    .catch(() => { count.textContent = '!'; list.innerHTML = ''; list.append(el('p', 'empty', '行程載入失敗，請稍後重新整理')); })
    .finally(() => { loaded = true; });
  const waitIfNeeded = () => { kickLoad(); if (!loaded && window.AppLoading) window.AppLoading.track(loading); };
  tab.addEventListener('click', waitIfNeeded);
  if (tab.classList.contains('active')) waitIfNeeded();
  const needNow = window.appLaunchParams && ['invite', 'from'].some((k) => window.appLaunchParams.get(k));
  if (!tab.hidden || needNow) kickLoad();
  else {   // 在 🧩 分頁設定打開這個分頁時才讀
    const o = new MutationObserver(() => { if (!tab.hidden) { o.disconnect(); kickLoad(); } });
    o.observe(tab, { attributes: true, attributeFilter: ['hidden'] });
  }

  // 開 App 時網址帶 ?invite=（點邀請通知開啟）
  const launchInvite = window.appLaunchParams && window.appLaunchParams.get('invite');
  if (launchInvite) loading.then(() => promptInvite(launchInvite));

  // 從青春之箱行事曆點日期進來：?tab=plan&from=cal&new=2026-12-24（新增那天的行程）或 &item=12（打開那筆行程）
  let launch = window.appLaunchParams;
  const fromCalendar = Boolean(launch && launch.get('from') === 'cal');
  // 行事曆開在首頁的視窗裡（音樂播放中，見 subpage.js）：回行事曆時也用視窗開，不換頁
  let calViaSub = false;
  // 行事曆用 location.replace 換到這裡，這裡存檔或取消也用 replace 換回去，瀏覽紀錄只留「首頁 → 行事曆」。
  // 表單打開時 backclose.js 多放了一筆，要等它退掉（popstate）才能換頁，否則 history.back() 會把換頁取消。
  let calMonth = (launch && launch.get('ym')) || '';
  let leavingCal = false;
  // 行事曆開的表單還開著：關掉就回行事曆。沒開成表單（找不到、不能編輯）就當成一般進入行程頁，
  // 觀察者也要停掉，否則之後自己開的表單一關掉也會跳回行事曆
  let calActive = fromCalendar;
  const calObservers = [];
  function stopCalendar() {
    calActive = false;
    calObservers.forEach((o) => o.disconnect());
    calObservers.length = 0;
  }
  function calUrl() {
    const m = /^(\d{4})-(\d{2})/.exec(calMonth);
    return m ? `/ai/calendar2027/?y=${m[1]}#${Number(m[2])}` : '/ai/calendar2027/';
  }
  function backToCalendar(dateTime) {
    if (dateTime) calMonth = dateTime;
    const open = ['p-sheet', 'e-sheet'].find((id) => !$(id).hidden);
    if (open) closeSheet(open);   // 下面的觀察者接手換頁
    else leaveCalendar();
  }
  function leaveNav() {
    if (calViaSub && window.UkiyoSub) {
      const u = calUrl();
      stopCalendar();
      leavingCal = false;
      calViaSub = false;
      window.UkiyoSub.open(u);
      return;
    }
    location.replace(calUrl());
  }
  function leaveCalendar() {
    if (leavingCal) return;
    leavingCal = true;
    if (!(history.state && history.state.ukiyoSheet)) { leaveNav(); return; }
    let done = false;
    const go = () => { if (!done) { done = true; leaveNav(); } };
    window.addEventListener('popstate', go, { once: true });
    setTimeout(go, 800);
  }
  function startFromCalendar() {
    stopCalendar();
    calActive = true;
    leavingCal = false;
    calMonth = launch.get('ym') || '';
    // 從行事曆開的表單一關掉（存檔、取消、✕、返回鍵）就回行事曆
    const watch = (id) => {
      const o = new MutationObserver(() => { if (calActive && $(id).hidden) leaveCalendar(); });
      o.observe($(id), { attributes: true, attributeFilter: ['hidden'] });
      calObservers.push(o);
    };
    watch('p-sheet');
    watch('e-sheet');
    const day = launch.get('new');
    const itemId = launch.get('item');
    const expDay = launch.get('newexp');     // 新增固定消費，帶入那天（每月 X 號）
    const expId = launch.get('expense');     // 編輯固定消費
    loading.then(() => {
      if (expDay || expId) {
        view = 'expense';
        render('reset');
        if (expId) {
          const e = expenses.find((x) => String(x.id) === expId);
          if (e) openExpense(e); else { stopCalendar(); alert('找不到這筆固定消費（可能已刪除）'); }
        } else if (/^\d{4}-\d{2}-\d{2}$/.test(expDay)) {
          openExpense(null, { month: Number(expDay.slice(5, 7)), day: Number(expDay.slice(8, 10)) });
        } else stopCalendar();
        return;
      }
      if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) { openForm(null, { date_time: `${day}T10:00` }); return; }
      if (!itemId) { stopCalendar(); return; }
      const lists = ['upcoming', 'tbd', 'history'];
      const where = lists.find((k) => (data[k] || []).some((it) => String(it.id) === itemId));
      if (!where) { stopCalendar(); alert('找不到這筆行程（可能已刪除或隱藏）'); return; }
      const it = data[where].find((x) => String(x.id) === itemId);
      view = where;
      groupFilter = 'all';
      render('reset');
      if (it.can_manage && where !== 'history') openForm(it);
      else {
        stopCalendar();
        const node = list.querySelector(`[data-id="${it.id}"]`);
        if (node) { node.scrollIntoView({ block: 'center' }); node.classList.add('plan-flash'); }
      }
    });
  }
  if (fromCalendar) startFromCalendar();

  // App 已開著時點通知：重新讀取後處理邀請
  window.addEventListener('app-link', async (e) => {
    if (e.detail.get('from') === 'cal') {   // 從首頁視窗裡的行事曆點進來（subpage.js）
      launch = e.detail;
      calViaSub = true;
      kickLoad();
      startFromCalendar();
      return;
    }
    kickLoad();
    await loading;
    await quietReload();
    const id = e.detail.get('invite');
    if (id) promptInvite(id);
  });

  // 切回 App 時背景更新行程與邀請
  document.addEventListener('visibilitychange', () => {
    // 至少隔 1 分鐘、分頁有打開才背景更新（每次切回 App 都打 API 會一直叫醒資料庫）
    if (document.visibilityState === 'visible' && loaded && !tab.hidden && Date.now() - reloadedAt > 60000) quietReload();
  });

  // 給「活動」頁用：把活動帶入新增行程
  window.Planner = {
    async addFromEvent(preset) {
      waitIfNeeded();   // 還沒讀過行程：開始讀並顯示載入遮罩
      await loading;
      if (tab.hidden) tab.hidden = false;   // 行程分頁沒打開：這次先暫時顯示（不改分頁設定），跟點通知一樣
      tab.click();
      openForm(null, preset);
    },
  };
})();
