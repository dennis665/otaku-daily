// Ukiyo 影音播放器：音樂 / 影片兩個分頁，各自有清單、循環模式與搜尋
(() => {
  const playlist = JSON.parse(document.getElementById('playlist-data').textContent);
  const songs = playlist.filter((s) => s.audio);
  const videos = playlist.filter((s) => s.video);
  const $ = (id) => document.getElementById(id);
  const audio = $('audio');
  const video = $('video');

  // localStorage 在無痕模式等情況可能無法使用，讀寫都要包 try/catch
  const store = {
    get(key, fallback) { try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 忽略 */ } },
  };

  // 換歌或換影片時顯示載入遮罩，直到可以開始播放（或載入失敗）為止
  // 播放中途的短暫緩衝不鎖畫面，否則連暫停、換歌都按不了
  function trackMediaLoading(el) {
    const done = window.AppLoading ? window.AppLoading.start() : () => {};
    const finish = () => {
      el.removeEventListener('canplay', finish);
      el.removeEventListener('error', finish);
      done();
    };
    el.addEventListener('canplay', finish);
    el.addEventListener('error', finish);
  }

  const LOOP_MODES = ['ALL', 'ONE', 'SHUFFLE'];
  const LOOP_LABEL = { ALL: ['🔁', '全部循環'], ONE: ['🔂', '單曲循環'], SHUFFLE: ['🔀', '隨機播放'] };
  const fmt = (t) => (isFinite(t) ? `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}` : '0:00');

  // ---------- 分頁切換 ----------
  document.querySelectorAll('.tab').forEach((tab) => {
    if (tab.matches('a[href], .tab-add')) return;   // 💬 聊天、🗓️ 行事曆是連結（另一個頁面）、＋ 是開設定，不參與分頁切換
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
      document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${tab.dataset.tab}`));
      // 切換分頁時暫停另一邊，避免兩個同時發聲
      // 切到「活動」分頁時音樂繼續播（邊聽歌邊看活動）
      // 隱藏中的分頁量不到寬度：切過來時重新計算標題要不要滑動
      requestAnimationFrame(() => document.querySelectorAll(`#panel-${tab.dataset.tab} .mq-box[data-mq-always]`).forEach((b) => marquee(b)));
      if (tab.dataset.tab === 'music') video.pause();
      if (tab.dataset.tab === 'video') audio.pause();
      store.set('tab', tab.dataset.tab);
    });
  });

  // ---------- 跑馬燈：文字太長被截斷時，左右來回慢慢滑動顯示全名 ----------
  // box＝裁切的外框（overflow hidden），裡面第一個子元素 .mq-in 是會移動的文字
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function marquee(box, on = true) {
    const inner = box && box.querySelector('.mq-in');
    if (!inner) return;
    box.classList.remove('mq');
    inner.style.removeProperty('--mq-d');
    if (!on || reduceMotion) return;
    requestAnimationFrame(() => {
      const over = box.scrollWidth - box.clientWidth;   // 外框不換行、超出部分隱藏，scrollWidth＝文字全長
      if (over <= 4) return;   // 放得下就不用動
      inner.style.setProperty('--mq-d', `${-over - 8}px`);
      inner.style.setProperty('--mq-t', `${Math.max(4, over / 30 + 2.5)}s`);   // 每秒約 30px，頭尾各停一下
      box.classList.add('mq');
    });
  }
  function setMarqueeText(el, text) {
    el.innerHTML = '';
    const inner = document.createElement('span');
    inner.className = 'mq-in';
    inner.textContent = text;
    el.appendChild(inner);
    marquee(el);
  }
  window.addEventListener('resize', () => document.querySelectorAll('.mq-box').forEach((b) => { if (b.classList.contains('mq') || b.dataset.mqAlways) marquee(b); }));

  // ---------- 共用：清單繪製與循環模式 ----------
  // 清單分頁：只畫出目前這一頁（清單資料很小，主要是讓畫面不用一次畫出上百列）
  // lists[listEl.id] = { items, onPick, pager, active }
  const lists = {};
  function renderList(listEl, items, onPick, decorate) {
    const key = listEl.id;
    const state = lists[key] || (lists[key] = { items, onPick, active: -1 });
    state.items = items;
    state.onPick = onPick;
    state.decorate = decorate;
    if (!state.pager) {
      state.pager = window.Pager.create({
        key, top: $(`${key}-pager-top`), bottom: $(`${key}-pager-bottom`),
        onChange: () => paintList(listEl),
      });
    }
    paintList(listEl);
  }
  function paintList(listEl) {
    const state = lists[listEl.id];
    const pageItems = state.pager.slice(state.items);
    const offset = (state.pager.page - 1) * state.pager.size;
    listEl.innerHTML = '';
    pageItems.forEach((item, k) => {
      const i = offset + k;
      const li = document.createElement('li');
      li.dataset.index = i;
      li.classList.toggle('active', i === state.active);
      li.innerHTML = '<span class="no"></span><span class="name"></span><span class="playing">▶</span>';
      li.querySelector('.no').textContent = i + 1;
      // 顯示名稱（作品＋類別，例：XX TV片頭曲 ①），下面小字是系列・播出季度；沒有就照檔名
      const nm = li.querySelector('.name');
      const l1 = document.createElement('span');
      l1.className = 'l1 mq-box';
      const inner = document.createElement('span');
      inner.className = 'mq-in';
      if (item.label) {   // 類別標籤放最前面
        const k = document.createElement('b');
        k.className = `kind${/片尾|ED/.test(item.label) ? ' ed' : /劇中/.test(item.label) ? ' ins' : ''}`;
        k.textContent = item.label;
        inner.append(k, document.createTextNode(item.work));
      } else inner.textContent = item.name || item.title;
      l1.appendChild(inner);
      nm.appendChild(l1);
      // 正在播的那列一直滑；其他列手指按住或滑鼠移過去時才滑（整頁一起動太亂）
      li.addEventListener('pointerenter', () => marquee(l1));
      li.addEventListener('pointerleave', () => { if (!li.classList.contains('active')) marquee(l1, false); });
      if (item.sub) { const sub = document.createElement('small'); sub.className = 'sub'; sub.textContent = item.sub; nm.appendChild(sub); }
      li.addEventListener('click', () => state.onPick(i));
      if (state.decorate) state.decorate(li, item, i);
      listEl.appendChild(li);
    });
  }
  function markActive(listEl, index) {
    const state = lists[listEl.id];
    if (state) {
      state.active = index;
      state.pager.showIndex(index, state.items.length);   // 換歌時自動翻到正在播的那一頁
    }
    listEl.querySelectorAll('li').forEach((li) => {
      const on = Number(li.dataset.index) === index;
      li.classList.toggle('active', on);
      marquee(li.querySelector('.l1'), on);
    });
    const cur = listEl.querySelector('li.active');
    if (cur) cur.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  // ---------- 搜尋：打字即時列出符合的項目，點一下直接播放 ----------
  // 比對時忽略大小寫、全形半形、空白與標點；多個關鍵字用空白分開，全部都要符合
  const norm = (s) => s.normalize('NFKC').toLowerCase().replace(/[\s\-_.・·•:：!！?？'"「」『』()（）[\]【】~～,，、。]/g, '');
  function setupFinder(prefix, items, onPick, getCurrent, unit) {
    const root = $(`${prefix}-finder`);
    const input = $(`${prefix}-search`);
    const clear = root.querySelector('.finder-clear');
    const status = root.querySelector('.finder-status');
    const results = root.querySelector('.finder-results');
    // 搜尋比對：顯示名稱＋標籤（作品名、日文名、別名、系列、季度、類別、原檔名）
    const index = items.map((item, i) => ({ i, title: item.name || item.title, sub: item.sub || '', key: norm(`${item.name || ''} ${item.title} ${item.tags || ''}`) }));
    let matches = [];

    // 把符合的關鍵字標亮（只處理原文中找得到的部分）
    function highlight(el, title, words) {
      const lower = title.toLowerCase();
      const marks = new Array(title.length).fill(false);
      words.forEach((w) => {
        if (!w) return;
        let at = lower.indexOf(w);
        while (at !== -1) { for (let k = at; k < at + w.length; k += 1) marks[k] = true; at = lower.indexOf(w, at + w.length); }
      });
      let buf = ''; let on = false;
      const flush = () => {
        if (!buf) return;
        if (on) { const m = document.createElement('mark'); m.textContent = buf; el.appendChild(m); } else el.appendChild(document.createTextNode(buf));
        buf = '';
      };
      for (let k = 0; k < title.length; k += 1) { if (marks[k] !== on) { flush(); on = marks[k]; } buf += title[k]; }
      flush();
    }

    function close() { results.hidden = true; }
    function pick(i) {
      onPick(i);
      input.value = '';
      update();
      input.blur();
    }
    function update() {
      const raw = input.value.trim();
      clear.hidden = !raw;
      results.innerHTML = '';
      if (!raw) { matches = []; status.textContent = `共 ${items.length} ${unit}，輸入關鍵字找找看`; close(); return; }
      const words = raw.toLowerCase().split(/\s+/);
      const keys = words.map(norm).filter(Boolean);
      const whole = norm(raw);
      matches = index.filter((x) => keys.every((k) => x.key.includes(k)))
        // 開頭就符合的排前面，其餘照清單順序
        .sort((a, b) => (b.key.startsWith(whole) - a.key.startsWith(whole)) || a.i - b.i);
      if (!matches.length) {
        status.textContent = `清單裡沒有「${raw}」，試試只打作品名的一部分`;
        close();
        return;
      }
      status.textContent = `找到 ${matches.length} ${unit}，點一下就播放（按 Enter 播第一${unit}）`;
      const current = getCurrent();
      matches.forEach((x) => {
        const li = document.createElement('li');
        li.setAttribute('role', 'option');
        const name = document.createElement('span');
        name.className = 'name';
        highlight(name, x.title, words);
        if (x.sub) { const sub = document.createElement('small'); sub.className = 'sub'; sub.textContent = x.sub; name.appendChild(sub); }
        const no = document.createElement('span');
        no.className = 'no';
        no.textContent = x.i + 1;
        li.append(no, name);
        if (x.i === current) { li.classList.add('active'); li.insertAdjacentHTML('beforeend', '<span class="tag">播放中</span>'); }
        li.addEventListener('click', () => pick(x.i));
        results.appendChild(li);
      });
      results.hidden = false;
      results.scrollTop = 0;
    }

    input.addEventListener('input', update);
    input.addEventListener('focus', () => { if (input.value.trim()) update(); });
    input.addEventListener('keydown', (e) => {
      // 注音／日文輸入法按 Enter 是在選字，不能當成「播放第一首」（iPhone Safari 選字時 keyCode 是 229）
      if (e.key === 'Enter' && matches.length && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); pick(matches[0].i); }
      if (e.key === 'Escape') { input.value = ''; update(); }
    });
    clear.addEventListener('click', () => { input.value = ''; update(); input.focus(); });
    // 點搜尋區以外的地方就收起結果（保留輸入的文字）
    document.addEventListener('pointerdown', (e) => { if (!root.contains(e.target)) close(); });
    update();
  }
  function nextIndex(mode, index, length, step) {
    if (mode === 'SHUFFLE' && length > 1) {
      let n;
      do { n = Math.floor(Math.random() * length); } while (n === index);
      return n;
    }
    return (index + step + length) % length;
  }
  function setupLoop(btn, textEl, key) {
    let mode = store.get(key, 'ALL');
    if (!LOOP_MODES.includes(mode)) mode = 'ALL';
    const paint = () => { btn.textContent = LOOP_LABEL[mode][0]; textEl.textContent = LOOP_LABEL[mode][1]; };
    btn.addEventListener('click', () => {
      mode = LOOP_MODES[(LOOP_MODES.indexOf(mode) + 1) % LOOP_MODES.length];
      store.set(key, mode);
      paint();
    });
    paint();
    return () => mode;
  }

  // ---------- 音樂 ----------
  const mList = $('m-list');
  let mIndex = -1;          // 目前歌曲在 queue 裡的位置
  let queue = songs;        // 目前選的歌單（全部歌曲或自訂歌單），上一首／下一首照這個順序
  let curSong = null;
  const mLoop = setupLoop($('m-loop'), $('m-loop-text'), 'musicLoop');

  function loadSong(i, autoplay = true, dir = 1, src = null) {
    if (!queue.length) return;
    if (!playable(queue[i])) {
      // 離線時往同一個方向找下一首已存到手機的歌
      let j = i;
      for (let k = 0; k < queue.length && !playable(queue[j]); k += 1) j = (j + dir + queue.length) % queue.length;
      if (!playable(queue[j])) { offNote(true, '📴 目前離線，這個歌單沒有已存到手機的歌'); return; }
      i = j;
    }
    mIndex = i;
    const s = queue[i];
    curSong = s;
    if (autoplay && !document.hidden) trackMediaLoading(audio);
    if (curBlob && curBlob !== src) { URL.revokeObjectURL(curBlob); curBlob = null; }
    if (src) curBlob = src;
    audio.src = src || s.audio;
    setMarqueeText($('m-title'), s.work || s.name || s.title);
    setMarqueeText($('m-sub'), [s.label, s.sub].filter(Boolean).join('・') || '動漫原聲');
    $('m-dl').href = s.audio;
    $('m-dl').setAttribute('download', `${s.title}.${(s.audio.split('.').pop() || 'm4a').toLowerCase()}`);
    $('m-seek').value = 0;
    $('m-cur').textContent = '0:00';
    markActive(mList, i);
    store.set('musicId', s.id);
    updateMediaSession(s);
    if (autoplay) audio.play().catch(() => {});
  }
  const playSong = () => (mIndex < 0 ? loadSong(0) : audio.play().catch(() => {}));
  $('m-play').addEventListener('click', () => (audio.paused ? playSong() : audio.pause()));
  // ⬇ 下載：歌在別的網域，瀏覽器會忽略 download 屬性、整個 App 被換成那首歌的網址（音樂停掉、回不來）。
  // 改成先抓成檔案再存（存在手機的歌由 service worker 直接給，不耗流量）
  $('m-dl').addEventListener('click', async (e) => {
    e.preventDefault();
    if (!curSong) return;
    const name = $('m-dl').getAttribute('download') || 'song.m4a';
    try {
      const res = await fetch(curSong.audio, { mode: 'cors' });
      if (!res.ok) throw new Error();
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch {
      window.open(curSong.audio, '_blank', 'noopener');
    }
  });
  $('m-prev').addEventListener('click', () => loadSong(nextIndex(mLoop(), Math.max(mIndex, 0), queue.length, -1), true, -1));
  $('m-next').addEventListener('click', () => playNext());
  audio.addEventListener('ended', () => (mLoop() === 'ONE' ? audio.play() : playNext()));

  // ---------- 背景連續播放 ----------
  // iPhone 鎖定畫面或切到別的 App 時，歌一停網頁就會被暫停，下一首要等回到 App 才開始下載，所以會卡很久。
  // 解法：每首歌開始播時，就先把「下一首」整首下載到記憶體；播完直接換上，不用等網路，中間不會停。
  let curBlob = null;       // 目前播放中、從記憶體播的那首（換歌時釋放）
  let plan = null;          // 預先準備的下一首：{ from, index, song, mode, url }
  function planNext() {
    if (!queue.length) return null;
    const mode = mLoop();
    if (plan && plan.from === curSong && plan.mode === mode && queue[plan.index] === plan.song) return plan;
    let j = nextIndex(mode, mIndex, queue.length, 1);
    for (let k = 0; k < queue.length && !playable(queue[j]); k += 1) j = (j + 1) % queue.length;
    dropPlan();
    plan = { from: curSong, index: j, song: queue[j], mode, url: null, loading: false };
    return plan;
  }
  function dropPlan() {
    if (plan && plan.ctrl && !plan.url) plan.ctrl.abort();   // 還在下載就停掉（連按下一首時不會一直多下載整首歌）
    if (plan && plan.url && plan.url !== curBlob) URL.revokeObjectURL(plan.url);
    plan = null;
  }
  async function prefetchNext() {
    const p = planNext();
    if (!p || p.url || p.loading) return;
    p.loading = true;
    p.ctrl = new AbortController();
    try {
      const res = await fetch(p.song.audio, { loading: false, mode: 'cors', signal: p.ctrl.signal });   // 存在手機的歌會由 service worker 直接給
      if (res.status === 200) {
        const url = URL.createObjectURL(await res.blob());
        if (plan === p) p.url = url; else URL.revokeObjectURL(url);
      }
    } catch { /* 下載失敗就照舊從網路播 */ }
    p.loading = false;
  }
  function playNext() {
    const p = planNext();
    if (!p) return;
    if (!p.url && p.ctrl) p.ctrl.abort();   // 還沒下載完：直接從網路播，不要同一首再下載一次
    plan = null;   // 用掉了
    loadSong(p.index, true, 1, p.url);
  }
  audio.addEventListener('playing', () => { prefetchNext(); });

  const setPlaying = (on) => {
    $('m-play').textContent = on ? '⏸' : '▶';
    $('disc').classList.toggle('spin', on);
    $('eq').classList.toggle('on', on);
  };
  audio.addEventListener('play', () => setPlaying(true));
  audio.addEventListener('pause', () => setPlaying(false));

  // 進度條：拖曳時不被 timeupdate 覆蓋
  const seek = $('m-seek');
  let seeking = false;
  seek.addEventListener('input', () => { seeking = true; $('m-cur').textContent = fmt((seek.value / 1000) * audio.duration); });
  seek.addEventListener('change', () => {
    if (isFinite(audio.duration)) audio.currentTime = (seek.value / 1000) * audio.duration;
    seeking = false;
  });
  let shownSec = -1;
  audio.addEventListener('timeupdate', () => {
    if (seeking || !isFinite(audio.duration)) return;
    // 一秒約觸發 4 次：秒數有變才更新畫面（少觸發其他觀察畫面變化的程式）
    const sec = Math.floor(audio.currentTime);
    if (sec === shownSec) return;
    shownSec = sec;
    seek.value = (audio.currentTime / audio.duration) * 1000;
    $('m-cur').textContent = fmt(audio.currentTime);
  });
  audio.addEventListener('loadedmetadata', () => { $('m-dur').textContent = fmt(audio.duration); });

  // 音量 (iPhone 不允許網頁調整音量，只能用實體按鍵，CSS 會隱藏這一列)
  const vol = $('m-vol');
  let lastVol = 100;
  const applyVol = (v) => {
    v = Number(v);
    audio.volume = v / 100;
    video.volume = v / 100;
    vol.value = v;
    $('m-mute').textContent = v === 0 ? '🔇' : '🔊';
    store.set('volume', v);
  };
  vol.addEventListener('input', () => applyVol(vol.value));
  $('m-mute').addEventListener('click', () => {
    if (Number(vol.value) > 0) { lastVol = Number(vol.value); applyVol(0); } else applyVol(lastVol || 100);
  });

  // 搜尋找的是全部歌曲；不在目前歌單裡的歌，先切回「全部歌曲」再播放
  setupFinder('m', songs, (i) => {
    let at = queue.indexOf(songs[i]);
    if (at < 0) { selectList('all'); at = i; }
    loadSong(at);
  }, () => (curSong ? songs.indexOf(curSong) : -1), '首');

  // ---------- 自訂歌單（存在伺服器，換手機也看得到） ----------
  const csrf = () => (document.querySelector('input[name=csrfmiddlewaretoken]') || {}).value || '';
  async function api(url, body) {
    if (!isOnline()) throw new Error('目前離線，暫時不能修改，連上網路後再試');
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
  const openSheet = (id) => { $(id).hidden = false; document.body.classList.add('sheet-open'); };
  const closeSheet = (id) => {
    $(id).hidden = true;
    if (!document.querySelector('.sheet-backdrop:not([hidden])')) document.body.classList.remove('sheet-open');
  };
  ['s-sheet', 'm-add', 'm-edit'].forEach((id) => {
    $(id).addEventListener('click', (e) => { if (e.target.id === id || e.target.closest('[data-close]')) closeSheet(id); });
  });
  const showError = (id, msg) => { const el = $(id); el.textContent = msg || ''; el.hidden = !msg; };

  const songById = new Map(songs.map((s) => [s.id, s]));
  const videoById = new Map(videos.map((s) => [s.id, s]));
  // 改過名的歌：舊名稱／舊網址 → 目前的（伺服器提供）
  const aliases = (() => { try { return JSON.parse($('song-aliases').textContent); } catch { return { ids: {}, urls: {} }; } })();
  const findSong = (id) => songById.get(id) || songById.get(aliases.ids[id]);
  let myLists = [];   // 音樂歌單與影片歌單都在這裡（kind＝audio／video）
  const listsOf = (kind) => myLists.filter((p) => (p.kind || 'audio') === kind);
  let listId = store.get('musicList', 'all');
  // 離線時選到的歌單如果沒有存到手機的歌，就先顯示「全部歌曲」（不改掉記住的選擇）
  const currentList = () => {
    const p = listsOf('audio').find((x) => x.id === listId) || null;
    if (p && !isOnline() && !p.songs.some((id) => songById.has(id) && saved.has(songById.get(id).audio))) return null;
    return p;
  };

  function paintLists() {
    const cur = currentList();
    const box = $('m-lists');
    box.innerHTML = '';
    const chip = (id, label, n) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.classList.toggle('active', cur ? cur.id === id : id === 'all');
      b.textContent = `${label} `;
      const count = document.createElement('b');
      count.textContent = n;
      b.append(count);
      b.addEventListener('click', () => selectList(id));
      box.appendChild(b);
    };
    const usable = (id) => songById.has(id) && playable(songById.get(id));
    chip('all', '🎵 全部歌曲', songs.filter(playable).length);
    listsOf('audio').forEach((p) => {
      const n = p.songs.filter(usable).length;
      if (n || isOnline()) chip(p.id, p.name, n);   // 離線模式：沒有存到手機的歌的歌單不顯示
    });
    $('m-list-bar').hidden = !cur;
    $('m-list-empty').hidden = !cur || queue.length > 0;
    if (cur) $('m-list-info').textContent = `「${cur.name}」共 ${queue.length} 首・依加入順序播放`;
  }

  // 每一列右邊的按鈕：＋ 加入歌單（已在其他歌單裡顯示 ✓）；在自訂歌單裡多一個 ✕ 移出這個歌單
  function addActs(li, song, kind, cur) {
    const mk = (cls, text, title, fn) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `li-act${cls ? ` ${cls}` : ''}`;
      btn.textContent = text;
      btn.title = title;
      btn.setAttribute('aria-label', title);
      btn.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
      li.appendChild(btn);
    };
    const inOther = listsOf(kind).some((p) => (!cur || p.id !== cur.id) && p.songs.includes(song.id));
    mk(inOther ? 'on' : '', inOther ? '✓' : '＋', cur ? '加入其他歌單' : '加入歌單', () => openAdd(song, kind));
    if (cur) mk('rm', '✕', `從「${cur.name}」移除`, () => toggleSong(cur, song, false).catch((err) => alert(err.message)));
  }
  function decorateSong(li, song) {
    li.classList.toggle('unavail', !playable(song));
    if (saved.has(song.audio)) {
      const mark = document.createElement('span');
      mark.className = 'saved-mark';
      mark.textContent = '📱';
      mark.title = '已存到手機，可離線播放';
      li.insertBefore(mark, li.querySelector('.playing'));
    }
    addActs(li, song, 'audio', currentList());
  }

  // 重新整理目前的播放清單；resetPage＝切換歌單時回到第一頁（或正在播的那一頁）
  function refreshQueue(resetPage) {
    const cur = currentList();
    queue = cur ? cur.songs.map((id) => songById.get(id)).filter(Boolean) : songs;
    if (!isOnline()) queue = queue.filter(playable);   // 離線模式：只列出存在手機的歌
    mIndex = curSong ? queue.indexOf(curSong) : -1;
    const state = lists[mList.id];
    if (state) {
      state.active = mIndex;
      if (resetPage) state.pager.reset();
    }
    renderList(mList, queue, (i) => loadSong(i), decorateSong);
    // 翻到正在播的那一頁（不捲動畫面）
    if (resetPage && mIndex >= 0) lists[mList.id].pager.showIndex(mIndex, queue.length);
    paintLists();
    paintOffline();
  }
  function selectList(id) {
    listId = id;
    store.set('musicList', id);
    refreshQueue(true);
  }
  function replaceList(p) {
    const i = myLists.findIndex((x) => x.id === p.id);
    if (i >= 0) myLists[i] = p; else myLists.push(p);
  }
  async function toggleSong(p, song, on) {
    const res = await api(`/api/playlists/${p.id}/`, on ? { add: song.id } : { remove: song.id });
    replaceList(res.playlist);
    refreshAll();
    return res.playlist;
  }
  function refreshAll() { refreshQueue(false); refreshVQueue(false); }

  // 加入歌單視窗：每個歌單一個開關，打開＝加入、關掉＝移出
  let addSong = null;
  let addKind = 'audio';   // 加入音樂歌單或影片歌單
  function paintAdd() {
    const box = $('m-add-lists');
    const mine = listsOf(addKind);
    box.innerHTML = '';
    box.hidden = !mine.length;
    $('m-add-name').placeholder = mine.length ? `或建立新歌單並加入這${addKind === 'video' ? '部' : '首'}` : '還沒有歌單，輸入名稱建立一個';
    mine.forEach((p) => {
      const row = document.createElement('label');
      row.className = 'toggle-row';
      const name = document.createElement('span');
      name.textContent = p.name;
      const n = document.createElement('em');
      n.textContent = `${p.songs.length} ${addKind === 'video' ? '部' : '首'}`;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = p.songs.includes(addSong.id);
      cb.addEventListener('change', async () => {
        cb.disabled = true;
        showError('m-add-error', '');
        try {
          const np = await toggleSong(myLists.find((x) => x.id === p.id), addSong, cb.checked);
          n.textContent = `${np.songs.length} ${addKind === 'video' ? '部' : '首'}`;
        } catch (err) {
          cb.checked = !cb.checked;
          showError('m-add-error', err.message);
        }
        cb.disabled = false;
      });
      row.append(name, n, cb);
      box.appendChild(row);
    });
  }
  function openAdd(song, kind = 'audio') {
    addSong = song;
    addKind = kind;
    $('m-add').querySelector('h3').textContent = kind === 'video' ? '🎬 加入影片歌單' : '🎶 加入歌單';
    $('m-add-song').textContent = `${kind === 'video' ? '🎬' : '🎵'} ${song.name || song.title}`;
    $('m-add-name').value = '';
    showError('m-add-error', '');
    paintAdd();
    openSheet('m-add');
  }
  $('m-add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('m-add-name').value.trim();
    if (!name) { showError('m-add-error', '請輸入歌單名稱'); return; }
    try {
      const res = await api('/api/playlists/', { name, kind: addKind, songs: [addSong.id] });
      replaceList(res.playlist);
      $('m-add-name').value = '';
      showError('m-add-error', '');
      paintAdd();
      refreshAll();
    } catch (err) { showError('m-add-error', err.message); }
  });

  // 新增 / 改名 / 刪除歌單
  let editing = null;
  let editKind = 'audio';
  function openEdit(p, kind = 'audio') {
    editing = p;
    editKind = kind;
    $('m-edit-title').textContent = p ? '✏️ 編輯歌單' : (kind === 'video' ? '＋ 新影片歌單' : '＋ 新歌單');
    $('m-edit-name').value = p ? p.name : '';
    $('m-edit-delete').hidden = !p;
    showError('m-edit-error', '');
    openSheet('m-edit');
  }
  $('m-list-new').addEventListener('click', () => openEdit(null));
  $('m-list-edit').addEventListener('click', () => openEdit(currentList()));
  // 🎬 一鍵複製成影片歌單：同名的影片歌單已存在就整份更新，沒有影片的歌略過
  $('m-list-copy').addEventListener('click', async () => {
    const cur = currentList();
    if (!cur) return;
    const all = cur.songs.filter((id) => songById.has(id));
    const ids = all.filter((id) => videoById.has(id));
    if (!ids.length) { alert('這個歌單的歌都沒有影片'); return; }
    const same = listsOf('video').find((p) => p.name === cur.name);
    const skip = all.length - ids.length;
    const msg = `${same ? '更新' : '建立'}影片歌單「${cur.name}」：共 ${ids.length} 部影片${skip ? `（${skip} 首沒有影片，略過）` : ''}`
      + (same ? '\n原本這個影片歌單的內容會換成這一份。' : '');
    if (!window.confirm(msg)) return;
    try {
      const res = same ? await api(`/api/playlists/${same.id}/`, { songs: ids })
        : await api('/api/playlists/', { name: cur.name, kind: 'video', songs: ids });
      replaceList(res.playlist);
      selectVList(res.playlist.id);
      refreshQueue(false);
      if (window.confirm(`已${same ? '更新' : '建立'}影片歌單「${cur.name}」（${ids.length} 部），要切到影片分頁看看嗎？`)) tabBtnOf('video').click();
    } catch (err) { alert(err.message); }
  });
  $('m-edit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('m-edit-name').value.trim();
    if (!name) { showError('m-edit-error', '請輸入歌單名稱'); return; }
    try {
      const res = editing ? await api(`/api/playlists/${editing.id}/`, { name }) : await api('/api/playlists/', { name, kind: editKind });
      replaceList(res.playlist);
      closeSheet('m-edit');
      if (editing) refreshAll(); else if (editKind === 'video') selectVList(res.playlist.id); else selectList(res.playlist.id);
    } catch (err) { showError('m-edit-error', err.message); }
  });
  $('m-edit-delete').addEventListener('click', async () => {
    if (!editing || !window.confirm(`確定刪除歌單「${editing.name}」？（歌曲本身不會被刪除）`)) return;
    try {
      await api(`/api/playlists/${editing.id}/delete/`, {});
      myLists = myLists.filter((p) => p.id !== editing.id);
      closeSheet('m-edit');
      if (editKind === 'video') selectVList('all'); else selectList('all');
    } catch (err) { showError('m-edit-error', err.message); }
  });

  // ---------- 離線聽歌：把歌存到手機（service worker 會改從手機播放），歌單也在手機存一份最近的副本 ----------
  const SONG_CACHE = 'ukiyo-offline-songs';
  const canSave = 'caches' in window && 'serviceWorker' in navigator;
  const saved = new Map();          // 已存到手機的音樂：網址 → 檔案大小（bytes），容量自己算，刪掉馬上更新
  let saving = null;                // 下載中：{ stop: false }
  function isOnline() { return navigator.onLine !== false; }
  function playable(s) { return isOnline() || saved.has(s.audio); }
  const tellWorker = () => { if (navigator.serviceWorker && navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage({ type: 'songs-changed' }); };
  function offNote(show, text) {
    const el = $('m-off-note');
    el.textContent = text || '📴 離線模式：只顯示存在手機的歌，連上網路後會自動恢復';
    el.hidden = !show;
  }
  async function paintOffline() {
    const box = $('m-offline');
    if (!canSave) { box.hidden = true; return; }
    box.hidden = false;
    const have = queue.filter((s) => saved.has(s.audio)).length;
    const name = currentList() ? '這個歌單' : '全部歌曲';
    $('m-off-info').textContent = saving ? `存到手機中… ${saving.done}／${saving.total} 首` : `📱 ${name}已存 ${have}／${queue.length} 首`;
    $('m-off-get').textContent = saving ? '⏹ 停止' : '📥 存到手機';
    $('m-off-get').hidden = !saving && (have === queue.length || !queue.length);
    $('m-off-get').disabled = !saving && !isOnline();
    $('m-off-del').hidden = !!saving || !have;
    offNote(!isOnline());
    // 只算存到手機的歌（瀏覽器自己的用量統計會延遲更新，也包含 App 本身的檔案）
    let bytes = 0;
    saved.forEach((n) => { bytes += n; });
    if (bytes && !saving) {
      const mb = bytes / 1048576;
      $('m-off-info').textContent += `・歌曲共 ${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
    }
  }
  async function saveSongs() {
    const todo = queue.filter((s) => !saved.has(s.audio));
    if (!todo.length) return;
    const mb = Math.round(todo.length * 1.1);
    if (todo.length > 20 && !window.confirm(`要把 ${todo.length} 首存到手機嗎？約 ${mb} MB，建議連 Wi-Fi 再下載。`)) return;
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});   // 請瀏覽器不要自動清掉
    saving = { stop: false, done: 0, total: todo.length };
    let failed = 0;
    const cache = await caches.open(SONG_CACHE);
    for (const s of todo) {
      if (saving.stop) break;
      paintOffline();
      try {
        const res = await fetch(s.audio, { loading: false, mode: 'cors', cache: 'no-store' });
        if (res.status !== 200) throw new Error(res.status);
        const size = Number(res.headers.get('content-length')) || 0;
        await cache.put(s.audio, res);
        saved.set(s.audio, size);
      } catch {
        failed += 1;
        if (!isOnline()) break;
      }
      saving.done += 1;
    }
    saving = null;
    tellWorker();
    refreshQueue(false);
    if (failed) alert(`有 ${failed} 首沒存成功（可能是網路不穩或手機空間不足），可以再按一次「存到手機」補存。`);
  }
  async function removeSongs() {
    const list = queue.filter((s) => saved.has(s.audio));
    const name = currentList() ? `「${currentList().name}」` : '全部歌曲';
    if (!list.length || !window.confirm(`要把${name}已存到手機的 ${list.length} 首刪掉嗎？（之後播放會改用網路，可以再存回來）`)) return;
    const cache = await caches.open(SONG_CACHE);
    await Promise.all(list.map((s) => cache.delete(s.audio, { ignoreVary: true }).then(() => saved.delete(s.audio))));
    tellWorker();
    refreshQueue(false);
  }
  async function loadSaved() {
    if (!canSave) return;
    try {
      const cache = await caches.open(SONG_CACHE);
      const current = new Set(songs.map((s) => s.audio));
      for (const req of await cache.keys()) {
        // 影音庫已經換掉或刪掉的檔案：從手機清掉，不佔空間
        if (!current.has(req.url)) {
          // 歌改名了：手機裡的檔案改用新網址存，不用重新下載；其他（已刪掉的歌）清掉不佔空間
          const to = aliases.urls[req.url];
          if (to && current.has(to) && !(await cache.match(to, { ignoreVary: true }))) {
            const old = await cache.match(req, { ignoreVary: true });
            if (old) {
              const size = Number(old.headers.get('content-length')) || 0;
              await cache.put(to, old);
              saved.set(to, size);
            }
          }
          await cache.delete(req);
          tellWorker();
          continue;
        }
        const res = await cache.match(req, { ignoreVary: true });
        saved.set(req.url, (res && Number(res.headers.get('content-length'))) || (res ? (await res.blob()).size : 0));
      }
    } catch { /* 無痕模式等情況無法使用 */ }
    refreshQueue(false);
    applyOfflineMode();
  }
  $('m-off-get').addEventListener('click', () => {
    if (saving) saving.stop = true; else saveSongs().catch((err) => { saving = null; alert(err.message); paintOffline(); });
  });
  $('m-off-del').addEventListener('click', () => removeSongs().catch((err) => alert(err.message)));
  // 離線模式：只留音樂分頁的歌單與存在手機的歌，其他用不到的（其他分頁、設定、搜尋、新增歌單等）都藏起來
  function applyOfflineMode() {
    const off = !isOnline();
    document.body.classList.toggle('offline-mode', off);
    // 音樂分頁上的數字：離線時改成存在手機的歌數
    const count = document.querySelector('.tab[data-tab="music"] b');
    if (count) {
      if (!count.dataset.all) count.dataset.all = count.textContent;
      count.textContent = off ? songs.filter((s) => saved.has(s.audio)).length : count.dataset.all;
    }
    // 離線只留音樂與抽卡（卡冊）分頁
    const active = document.querySelector('.tab.active');
    if (off && !['music', 'gacha'].includes(active && active.dataset.tab)) tabBtnOf('music').click();
  }
  window.addEventListener('online', () => { applyOfflineMode(); refreshQueue(false); loadMyLists(); });
  window.addEventListener('offline', () => { applyOfflineMode(); refreshQueue(false); });
  // 登出：刪掉手機裡的個人歌單副本；存的主頁與歌保留，沒網路時仍可以聽存在手機的歌（離線模式）
  const logout = document.querySelector('form[action$="/logout/"]');
  if (logout) logout.addEventListener('submit', () => {
    try {
      localStorage.removeItem('myLists');
      // 聊天室存在手機的最近訊息（ukiyoChat:帳號:群組）也一起刪掉，換別人登入看不到
      Object.keys(localStorage).filter((k) => k.startsWith('ukiyoChat:')).forEach((k) => localStorage.removeItem(k));
      localStorage.removeItem('ukiyoNotifyChecked');   // 換別人登入時重新確認這台的通知訂閱
      localStorage.removeItem('ukiyoWeather');         // 天氣分頁存的位置與預報
    } catch { /* 忽略 */ }
    store.set('loggedOut', true);
  });
  // 已登出、沒網路打開的是存在手機的主頁：不顯示帳號名稱，改標示離線模式
  function showLoggedOut(on) {
    $('u-name').textContent = on ? '📴 離線模式' : $('u-name').dataset.name;
    if (logout) logout.hidden = on;
  }
  if (store.get('loggedOut', false) && !isOnline()) showLoggedOut(true);

  // 背景讀取歌單（不顯示載入遮罩）；讀不到（離線）就用手機裡最近一次的副本
  function loadMyLists() {
    return fetch('/api/playlists/', { credentials: 'same-origin', loading: false, cache: 'no-store' })
      .then((r) => {
        // 用存在手機的主頁打開、但其實已經登出（網路恢復後）：回到登入頁
        if (r.redirected && new URL(r.url).pathname.startsWith('/accounts/login')) { location.replace('/accounts/login/'); return Promise.reject(); }
        return r;
      })
      .then((r) => (r.ok && (r.headers.get('content-type') || '').includes('json') ? r.json() : Promise.reject()))
      .then((res) => {
        myLists = res.playlists || [];
        store.set('myLists', myLists);
        if (store.get('loggedOut', false)) { store.set('loggedOut', false); showLoggedOut(false); }
        refreshQueue(true);
        refreshVQueue(true);
      })
      .catch(() => {
        myLists = store.get('myLists', []);
        if (store.get('loggedOut', false)) showLoggedOut(true);
        refreshQueue(true);
        refreshVQueue(true);
      });
  }
  myLists = isOnline() ? [] : store.get('myLists', []);
  refreshQueue(false);
  loadMyLists();
  loadSaved();

  // ---------- 個人設定：要顯示哪些分頁 ----------
  const tabBtnOf = (name) => document.querySelector(`.tab[data-tab="${name}"]`);
  const toggles = [...document.querySelectorAll('#s-tabs input[data-tab]')];
  const addBtn = $('tab-add');   // 分頁列最後的「＋ 更多」：還有沒打開的分頁才顯示
  const syncAddBtn = () => { addBtn.hidden = toggles.every((x) => !tabBtnOf(x.dataset.tab).hidden); };
  const openTabSheet = () => {
    toggles.forEach((cb) => { cb.checked = !tabBtnOf(cb.dataset.tab).hidden; });
    showError('s-error', '');
    openSheet('s-sheet');
  };
  $('s-open').addEventListener('click', openTabSheet);
  addBtn.addEventListener('click', openTabSheet);
  toggles.forEach((cb) => cb.addEventListener('change', async () => {
    const hidden = toggles.filter((x) => !x.checked).map((x) => x.dataset.tab);
    toggles.forEach((x) => { x.disabled = true; });
    try {
      await api('/api/prefs/', { hidden_tabs: hidden });
      toggles.forEach((x) => {
        const btn = tabBtnOf(x.dataset.tab);
        btn.hidden = !x.checked;
        if (btn.hidden && btn.classList.contains('active')) tabBtnOf('music').click();
      });
      syncAddBtn();
      showError('s-error', '');
    } catch (err) {
      cb.checked = !cb.checked;
      showError('s-error', err.message);
    }
    toggles.forEach((x) => { x.disabled = false; });
  }));

  // ---------- 影片 ----------
  const vList = $('v-list');
  let vIndex = -1;            // 目前影片在 vQueue 裡的位置
  let vQueue = videos;        // 目前選的影片歌單（全部影片或自訂），上一部／下一部照這個順序
  let curVideo = null;
  let vListId = store.get('videoList', 'all');
  const vLoop = setupLoop($('v-loop'), $('v-loop-text'), 'videoLoop');
  const currentVList = () => listsOf('video').find((x) => x.id === vListId) || null;

  function loadVideo(i, autoplay = true) {
    if (!vQueue.length) return;
    vIndex = i;
    const s = vQueue[i];
    curVideo = s;
    if (autoplay) trackMediaLoading(video);
    video.src = s.video;
    setMarqueeText($('v-title'), s.name || s.title);
    markActive(vList, i);
    store.set('videoId', s.id);
    if (autoplay) video.play().catch(() => {});
  }
  $('v-prev').addEventListener('click', () => loadVideo(nextIndex(vLoop(), Math.max(vIndex, 0), vQueue.length, -1)));
  $('v-next').addEventListener('click', () => loadVideo(nextIndex(vLoop(), vIndex, vQueue.length, 1)));
  video.addEventListener('ended', () => (vLoop() === 'ONE' ? video.play() : loadVideo(nextIndex(vLoop(), vIndex, vQueue.length, 1))));

  function paintVLists() {
    const cur = currentVList();
    const box = $('v-lists');
    box.innerHTML = '';
    const chip = (id, label, n) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.classList.toggle('active', cur ? cur.id === id : id === 'all');
      b.textContent = `${label} `;
      const count = document.createElement('b');
      count.textContent = n;
      b.append(count);
      b.addEventListener('click', () => selectVList(id));
      box.appendChild(b);
    };
    chip('all', '🎬 全部影片', videos.length);
    listsOf('video').forEach((p) => chip(p.id, p.name, p.songs.filter((id) => videoById.has(id)).length));
    $('v-list-bar').hidden = !cur;
    $('v-list-empty').hidden = !cur || vQueue.length > 0;
    if (cur) $('v-list-info').textContent = `「${cur.name}」共 ${vQueue.length} 部・依加入順序播放`;
  }
  function refreshVQueue(resetPage) {
    const cur = currentVList();
    vQueue = cur ? cur.songs.map((id) => videoById.get(id)).filter(Boolean) : videos;
    vIndex = curVideo ? vQueue.indexOf(curVideo) : -1;
    const state = lists[vList.id];
    if (state) {
      state.active = vIndex;
      if (resetPage) state.pager.reset();
    }
    renderList(vList, vQueue, (i) => loadVideo(i), (li, s) => addActs(li, s, 'video', currentVList()));
    if (resetPage && vIndex >= 0) lists[vList.id].pager.showIndex(vIndex, vQueue.length);
    paintVLists();
  }
  function selectVList(id) {
    vListId = id;
    store.set('videoList', id);
    refreshVQueue(true);
  }
  $('v-list-new').addEventListener('click', () => openEdit(null, 'video'));
  $('v-list-edit').addEventListener('click', () => openEdit(currentVList(), 'video'));
  refreshVQueue(false);
  // 搜尋找的是全部影片；不在目前影片歌單裡的，先切回「全部影片」再播放
  setupFinder('v', videos, (i) => {
    let at = vQueue.indexOf(videos[i]);
    if (at < 0) { selectVList('all'); at = i; }
    loadVideo(at);
  }, () => (curVideo ? videos.indexOf(curVideo) : -1), '部');

  // ---------- 鎖定畫面 / 耳機按鍵控制 ----------
  function updateMediaSession(s) {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: s.name || s.title,
      artist: s.sub || '動漫原聲',
      album: 'Ukiyo',
      artwork: [{ src: '/static/icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
    });
  }
  if ('mediaSession' in navigator) {
    navigator.mediaSession.setActionHandler('play', playSong);
    navigator.mediaSession.setActionHandler('pause', () => audio.pause());
    navigator.mediaSession.setActionHandler('previoustrack', () => $('m-prev').click());
    navigator.mediaSession.setActionHandler('nexttrack', () => $('m-next').click());
  }

  // ---------- 還原上次的狀態 (不自動播放，瀏覽器也不允許) ----------
  applyVol(store.get('volume', 100));
  const lastSong = findSong(store.get('musicId', '')) || songs[store.get('musicIndex', -1)];
  if (lastSong && queue.includes(lastSong)) loadSong(queue.indexOf(lastSong), false);
  const lastVideo = videoById.get(store.get('videoId', '')) || videos[store.get('videoIndex', -1)];
  const videoOn = !tabBtnOf('video').hidden;   // 影片分頁關掉時不預先載入影片
  if (videoOn && lastVideo && vQueue.includes(lastVideo)) loadVideo(vQueue.indexOf(lastVideo), false);
  // 指定分頁：網址 ?tab=plan（例如從邀請頁回來）優先，否則還原上次的分頁
  const params = new URLSearchParams(location.search);
  window.appLaunchParams = params;   // 給行程頁讀取 ?invite= 等參數（網址列稍後會清掉）
  const wantTab = params.get('tab') || store.get('tab', 'music');
  if (params.has('tab')) history.replaceState(null, '', location.pathname);
  const tabBtn = document.querySelector(`.tab[data-tab="${wantTab}"]`);
  // 網址指定的分頁沒打開（例如聊天室的追劇連結、通知）：這次先暫時顯示，不改分頁設定
  if (tabBtn && tabBtn.hidden && params.has('tab') && !tabBtn.classList.contains('tab-link')) tabBtn.hidden = false;
  if (tabBtn && !tabBtn.hidden && wantTab !== 'music') tabBtn.click();
  applyOfflineMode();

  // 💬 聊天的未讀數（全部群組的未讀＋待回覆的邀請），開 App 與切回前景時更新（間隔至少 30 秒）
  const chatTab = tabBtnOf('chat');
  let chatCheckedAt = 0;
  async function refreshChatUnread() {
    if (!chatTab || chatTab.hidden || !isOnline() || Date.now() - chatCheckedAt < 30000) return;
    chatCheckedAt = Date.now();
    try {
      const r = await fetch('/chat/api/unread/', { credentials: 'same-origin', loading: false });
      if (!r.ok) return;
      const d = await r.json();
      const n = (d.unread || 0) + (d.invitations || 0);
      const b = document.getElementById('c-count');
      b.textContent = n > 99 ? '99+' : n;
      b.hidden = !n;
    } catch { /* 背景更新，失敗就算了 */ }
  }
  refreshChatUnread();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshChatUnread(); });
  window.addEventListener('pageshow', (e) => { if (e.persisted) { chatCheckedAt = 0; refreshChatUnread(); } });   // 從聊天室按返回回來
  window.addEventListener('ukiyo-sub-close', () => { chatCheckedAt = 0; refreshChatUnread(); });   // 關掉蓋在首頁上的子頁面（subpage.js）

  // 點通知時 App 已經開著：切到指定分頁，並交給該分頁處理其他參數（例如群組邀請）
  window.handleAppLink = (url) => {
    const p = new URL(url, location.origin).searchParams;
    const btn = document.querySelector(`.tab[data-tab="${p.get('tab')}"]`);
    if (btn && btn.hidden && !btn.classList.contains('tab-link')) btn.hidden = false;   // 沒打開的分頁暫時顯示
    if (btn) btn.click();
    window.dispatchEvent(new CustomEvent('app-link', { detail: p }));
  };
})();
