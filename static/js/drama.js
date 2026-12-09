// Ukiyo 追劇小幫手：我的追劇、探索劇庫（只記「有在追」，不記集數）
// - 伺服器分頁：每次只讀取目前這一頁（劇庫 5000 多部，不會一次全部下載）
// - 分類導覽：季番（十年 → 年 → 季度）、動畫電影（十年 → 年 → 日版／台版），可折疊
(() => {
  const $ = (id) => document.getElementById(id);
  const tab = document.querySelector('.tab[data-tab="drama"]');
  const list = $('d-list');
  const search = $('d-search');
  const clearBtn = search.closest('.finder').querySelector('.finder-clear');
  const navBody = $('d-nav-body');
  const navToggle = $('d-nav-toggle');
  const csrf = () => (document.querySelector('input[name=csrfmiddlewaretoken]') || {}).value || '';

  let view = 'mine';
  let onlyNew = false;
  let mineTotal = 0;
  const label = { mine: '', explore: null };   // explore 第一次會預設為本季
  const navCache = {};
  let pinWork = '';   // 只顯示某一部作品（從聊天室分享卡片進來），見最下面

  const pinBar = document.createElement('div');
  pinBar.className = 'd-pin';
  pinBar.hidden = true;
  pinBar.innerHTML = '<span>📌 聊天室分享的作品</span><button type="button" class="chip">✕ 顯示全部</button>';
  $('d-pager-top').before(pinBar);
  const unpin = () => { if (!pinWork) return false; pinWork = ''; pinBar.hidden = true; return true; };
  pinBar.querySelector('button').addEventListener('click', () => { unpin(); restart(); });

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const extLink = (cls, text, href) => { const a = el('a', cls, text); a.href = href; a.target = '_blank'; a.rel = 'noopener'; return a; };

  async function getJSON(url, opts = {}) {
    const r = await fetch(url, { credentials: 'same-origin', ...opts });
    if (!r.ok) throw new Error('讀取失敗，請稍後再試');
    return r.json();
  }

  const pager = window.Pager.create({ key: 'drama', top: $('d-pager-top'), bottom: $('d-pager-bottom'), onChange: () => load() });

  // ---------- 卡片 ----------
  function card(w) {
    const c = el('article', 'd-card');
    const cover = el('div', 'd-cover');
    if (w.images.length) {
      const img = el('img');
      img.src = w.images[0];
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.onerror = () => { cover.classList.add('empty'); img.remove(); };
      cover.append(img);
      // 點縮圖：全螢幕看圖，有多張可以左右滑動
      cover.classList.add('zoomable');
      cover.setAttribute('role', 'button');
      cover.setAttribute('aria-label', `放大看「${w.title}」的圖片`);
      cover.addEventListener('click', () => window.ImageViewer.open(w.images, 0, w.title));
      if (w.images.length > 1) cover.append(el('span', 'd-imgs', `🖼 ${w.images.length}`));
    } else cover.classList.add('empty');
    if (w.is_new) cover.append(el('span', 'd-new', 'NEW'));

    const body = el('div', 'd-body');
    body.append(el('h3', 'd-title', w.title));
    if (w.alt_titles.length) body.append(el('p', 'd-alt', w.alt_titles.slice(0, 2).join('／')));
    const tags = el('div', 'd-tags');
    tags.append(el('span', 'd-tag media', w.media));
    if (w.latest) tags.append(el('span', 'd-tag', w.latest));
    if (w.followers) tags.append(el('span', 'd-tag muted', `👥 ${w.followers}`));
    body.append(tags);
    if (w.airings.length > 1) body.append(el('p', 'd-airings', `播出／上映：${w.airings.join('、')}`));
    if (w.franchise && w.franchise !== w.title) body.append(el('p', 'd-fr', `📚 ${w.franchise}`));

    const acts = el('div', 'd-acts');
    const fb = el('button', `act ${w.followed ? 'on' : ''}`, w.followed ? '✓ 追劇中' : '＋ 追劇');
    fb.type = 'button';
    fb.addEventListener('click', () => toggleFollow(w, fb));
    acts.append(fb);
    if (w.info_url) acts.append(extLink('act', '資訊 ↗', w.info_url));
    if (w.mp3.length) acts.append(extLink('act', '♪ 主題曲', w.mp3[0].url));
    if (w.mp4.length) acts.append(extLink('act', '▶ 影片', w.mp4[0].url));
    body.append(acts);

    c.append(cover, body);
    return c;
  }

  async function toggleFollow(w, btn) {
    if (btn.disabled) return;   // 連點兩下：等第一次的結果，不要送兩次（會追了又取消、數字算錯）
    btn.disabled = true;
    try {
      const r = await getJSON(`/dramas/api/works/${w.id}/follow/`, { method: 'POST', headers: { 'X-CSRFToken': csrf() }, loading: false });
      w.followed = r.followed;
      btn.textContent = r.followed ? '✓ 追劇中' : '＋ 追劇';
      btn.classList.toggle('on', r.followed);
      mineTotal += r.followed ? 1 : -1;
      delete navCache.mine;   // 我的追劇分類數量變了
      paintCount();
    } catch (err) { alert(err.message); } finally { btn.disabled = false; }
  }

  function paintCount() {
    $('d-count').textContent = mineTotal;
    $('d-views').querySelector('[data-view="mine"] b').textContent = mineTotal || '';
  }

  // ---------- 分類導覽 ----------
  async function getNav() {
    if (!navCache[view]) navCache[view] = await getJSON(`/dramas/api/filters/${view === 'mine' ? '?scope=mine' : ''}`);
    return navCache[view];
  }

  function chip(text, value, n) {
    const b = el('button', `chip${label[view] === value ? ' active' : ''}`);
    b.type = 'button';
    b.append(document.createTextNode(text));
    if (n != null) b.append(el('b', null, n));
    b.addEventListener('click', () => {
      label[view] = value;
      navBody.hidden = true;
      navToggle.setAttribute('aria-expanded', 'false');
      pager.reset();
      load();
    });
    return b;
  }

  // 十年 → 年 → 項目，用可折疊的區塊（含目前篩選的那一層會自動展開）
  function tree(decades, shortName) {
    const wrap = el('div', 'd-tree');
    decades.forEach((d) => {
      const dd = el('details', 'd-decade');
      const hasCurrent = d.years.some((y) => y.items.some((i) => i.label === label[view]));
      dd.open = hasCurrent;
      const ds = el('summary');
      ds.append(el('span', null, `${d.decade} 年代`), el('b', 'd-n', `${d.n} 筆`));
      dd.append(ds);
      d.years.forEach((y) => {
        const yd = el('details', 'd-year');
        yd.open = y.items.some((i) => i.label === label[view]);
        const ys = el('summary');
        ys.append(el('span', null, `${y.year} 年`), el('b', 'd-n', `${y.n} 筆`));
        const chips = el('div', 'chips wrap');
        y.items.forEach((i) => chips.append(chip(shortName(i.label), i.label, i.n)));
        yd.append(ys, chips);
        dd.append(yd);
      });
      wrap.append(dd);
    });
    return wrap;
  }

  async function renderNav() {
    const nav = await getNav();
    if (view === 'explore' && label.explore === null) {
      const hasCurrent = nav.tv.some((d) => d.years.some((y) => y.items.some((i) => i.label === nav.current)));
      label.explore = hasCurrent ? nav.current : '';
    }
    $('d-current').textContent = label[view] || '全部劇集';
    navBody.innerHTML = '';
    if (view === 'explore') {
      const s = nav.last_sync;
      navBody.append(el('p', 'd-sync', s ? `🔄 劇庫每天 16:00 自動更新・上次 ${s.at}（新增 ${s.created} 部）` : '🔄 劇庫每天 16:00 自動更新'));
    }
    navBody.append(el('div', 'chips wrap', null));
    navBody.lastChild.append(chip(`🌐 全部劇集`, '', nav.total));

    const tvSec = el('section', 'd-sec');
    tvSec.append(el('h4', null, '📺 季番動畫（依十年與年份）'));
    if (nav.announced) { const row = el('div', 'chips wrap'); row.append(chip('動畫化決定', nav.announced.label, nav.announced.n)); tvSec.append(row); }
    tvSec.append(tree(nav.tv, (l) => l.replace(/^\d{4}年/, '')));
    const mvSec = el('section', 'd-sec');
    mvSec.append(el('h4', null, '🎬 動畫電影／劇場版（依十年與年份）'));
    if (nav.movie_announced) { const row = el('div', 'chips wrap'); row.append(chip('電影製作決定', nav.movie_announced.label, nav.movie_announced.n)); mvSec.append(row); }
    mvSec.append(tree(nav.movie, (l) => (l.includes('日版') ? '🇯🇵 日版上映' : '🇹🇼 台版上映')));
    navBody.append(tvSec, mvSec);
  }

  navToggle.addEventListener('click', () => {
    navBody.hidden = !navBody.hidden;
    navToggle.setAttribute('aria-expanded', String(!navBody.hidden));
  });

  // ---------- 載入目前這一頁 ----------
  // seq：打字搜尋時前一次的結果可能比較晚回來，只畫最後一次的
  let seq = 0;
  async function load(quiet = false) {
    const my = ++seq;
    try {
      await renderNav();
      const params = new URLSearchParams({ page: pager.page, size: pager.size, q: search.value.trim(), label: label[view] || '' });
      pinBar.hidden = !pinWork;
      if (pinWork) params.set('work', pinWork);
      else if (view === 'explore') {
        params.set('media', $('d-media').value);
        if (onlyNew) params.set('only', 'new');
      }
      const data = await getJSON(`/dramas/api/${view === 'mine' ? 'mine' : 'works'}/?${params}`, quiet ? { loading: false } : {});
      if (my !== seq) return;
      if (view === 'mine') { mineTotal = data.total; paintCount(); }
      pager.update({ page: data.page, total: data.count });
      list.innerHTML = '';
      if (!data.items.length) {
        const empty = view === 'mine' && !search.value && !label.mine ? '還沒有追任何作品，到「🌐 探索劇庫」加入吧' : '沒有符合條件的作品';
        list.append(el('p', 'empty', empty));
      }
      data.items.forEach((w) => list.append(card(w)));
    } catch (err) {
      if (my !== seq) return;
      list.innerHTML = '';
      list.append(el('p', 'empty', err.message));
    }
  }

  const restart = (quiet = false) => { pager.reset(); load(quiet === true); };

  // ---------- 操作 ----------
  $('d-views').querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => {
    view = c.dataset.view;
    unpin();
    $('d-views').querySelectorAll('.chip').forEach((x) => x.classList.toggle('active', x === c));
    $('d-tools').hidden = view !== 'explore';
    search.placeholder = view === 'mine' ? '在我的追劇裡搜尋' : '搜尋整個劇庫（中文、日文、別名都可以）';
    navBody.hidden = true;
    restart();
  }));
  let timer = null;
  search.addEventListener('input', () => {
    clearBtn.hidden = !search.value;
    unpin();
    clearTimeout(timer);
    timer = setTimeout(() => restart(true), 350);   // 打字搜尋不顯示全站載入遮罩（遮罩會鎖住輸入）
  });
  clearBtn.addEventListener('click', () => { search.value = ''; clearBtn.hidden = true; restart(); });
  $('d-media').addEventListener('change', restart);
  $('d-new').addEventListener('click', () => { onlyNew = !onlyNew; $('d-new').classList.toggle('active', onlyNew); restart(); });

  // 首次切到追劇分頁才載入；分頁標籤上的數字在背景先讀
  // 網址 ?tab=drama&work=<作品編號>（聊天室分享卡片「到追劇分頁看」）：只顯示那一部，上方「✕ 顯示全部」回到原本的清單
  // player.js 切完分頁就把網址參數清掉了，所以從它留下的 window.appLaunchParams 讀
  // （舊的分享卡片是 &dq=<作品名>：改成在探索劇庫搜尋這個名稱）
  function applyLaunch(launch) {
    pinWork = launch.get('tab') === 'drama' ? (launch.get('work') || '') : '';
    const urlDq = launch.get('tab') === 'drama' ? launch.get('dq') : '';
    // 分享的作品不一定有追，所以一律在「探索劇庫」裡顯示
    if (pinWork || urlDq) {
      view = 'explore';
      if (!pinWork) {
        label.explore = '';
        search.value = urlDq;
        clearBtn.hidden = false;
      }
      $('d-views').querySelectorAll('.chip').forEach((x) => x.classList.toggle('active', x.dataset.view === 'explore'));
      $('d-tools').hidden = false;
      search.placeholder = '搜尋整個劇庫（中文、日文、別名都可以）';
    }
    return Boolean(pinWork || urlDq);
  }
  applyLaunch(window.appLaunchParams || new URLSearchParams(location.search));

  let started = false;
  const start = () => { if (!started) { started = true; load(); } };
  tab.addEventListener('click', start);
  if (tab.classList.contains('active')) start();
  // 首頁視窗裡的聊天室點「到追劇分頁看」（subpage.js 交給 handleAppLink）：App 沒重新開，在這裡套用
  window.addEventListener('app-link', (e) => {
    if (e.detail.get('tab') !== 'drama' || !applyLaunch(e.detail)) return;
    if (started) restart(); else start();
  });
  // 分頁上的追劇數：分頁有打開才讀（關掉的分頁不打 API）
  const loadCount = () => getJSON('/dramas/api/mine/?size=5', { loading: false })
    .then((d) => { mineTotal = d.total; paintCount(); }).catch(() => { $('d-count').textContent = '!'; });
  if (!tab.hidden) loadCount();
  else {
    const o = new MutationObserver(() => { if (!tab.hidden) { o.disconnect(); loadCount(); } });
    o.observe(tab, { attributes: true, attributeFilter: ['hidden'] });
  }
})();
