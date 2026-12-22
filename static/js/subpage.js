// 音樂不斷線：首頁的音樂正在播時，點聊天、行事曆、功能介紹等「另一個頁面」不換頁，
// 改成在首頁上面蓋一層全螢幕視窗（iframe）打開那一頁。首頁沒被換掉，播放器就一直在。
// 子頁面那邊由 subframe.js 接手：點回首頁的連結時通知這裡關掉視窗（必要時切到網址指定的分頁）。
// 另外右側有可拖動的 ♪ 迷你播放器：蓋著子頁面、或在音樂以外的分頁時出現，點開可暫停、換歌、回音樂分頁。
(() => {
  const audio = document.getElementById('audio');
  if (!audio) return;
  const $ = (id) => document.getElementById(id);
  const bgmOn = () => !!(window.UkiyoBgm && window.UkiyoBgm.playing());   // 背景音樂在放也用視窗開，才不會斷掉

  // 要用視窗打開的頁面（其他連結照舊換頁）
  const PATHS = ['/chat/', '/ai/calendar2027/', '/ai/city/', '/ai/backstreet/', '/ai/harune3d/', '/ai/boy3d/', '/ai/seiya3d/', '/ai/tactics/', '/guide/', '/accounts/profile/', '/notify/reminders/', '/plan/i/'];
  const wants = (u) => u.origin === location.origin && PATHS.some((p) => u.pathname.startsWith(p));

  // ---------- 子頁面視窗 ----------
  const layer = document.createElement('div');
  layer.id = 'sub-layer';
  layer.className = 'sub-layer';
  layer.hidden = true;
  // 看不到的關閉鈕：backclose.js 按返回鍵時會按它（data-close）
  layer.innerHTML = '<button type="button" class="sub-close" data-close hidden></button>';
  document.body.append(layer);
  let frame = null;

  // 鍵盤彈出時跟著可見範圍縮小（首頁的 viewport 沒有 resizes-content，子頁面的輸入列才不會被鍵盤蓋住）
  const vv = window.visualViewport;
  function fit() {
    if (layer.hidden || !vv) return;
    layer.style.top = `${vv.offsetTop}px`;
    layer.style.height = `${vv.height}px`;
  }
  if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); }

  function open(url) {
    if (frame) frame.remove();
    frame = document.createElement('iframe');
    frame.className = 'sub-frame';
    frame.title = 'Ukiyo';
    frame.allow = 'fullscreen; autoplay; clipboard-read; clipboard-write; web-share; screen-wake-lock';
    frame.setAttribute('allowfullscreen', '');
    const done = window.AppLoading ? window.AppLoading.start() : () => {};
    frame.addEventListener('load', () => done(), { once: true });
    frame.src = url;
    layer.append(frame);
    layer.hidden = false;
    document.body.classList.add('sub-open');
    fit();
    mini.update();
  }
  function close() {
    if (layer.hidden) return;
    layer.hidden = true;
    document.body.classList.remove('sub-open');
    if (frame) { frame.remove(); frame = null; }   // 拆掉子頁面：聊天的輪詢、行事曆的影片都跟著停
    window.dispatchEvent(new CustomEvent('ukiyo-sub-close'));
    mini.update();
  }
  layer.querySelector('.sub-close').addEventListener('click', close);

  // 子頁面要回首頁：關掉視窗，網址有帶參數（?tab=plan&from=cal…）就交給首頁處理，跟點通知一樣
  function home(url) {
    setTimeout(() => {   // 從子頁面的程式呼叫進來：先回到首頁自己的流程再拆掉 iframe
      close();
      const u = new URL(url, location.origin);
      if ([...u.searchParams.keys()].length && typeof window.handleAppLink === 'function') window.handleAppLink(u.href);
    }, 0);
  }

  // 音樂播放中點站內連結：改用視窗開。在捕捉階段先處理，loader.js 看到 defaultPrevented 就不換頁；
  // 不擋住事件往下傳，帳號選單照樣會收起來
  window.addEventListener('click', (e) => {
    if (audio.paused && !bgmOn()) return;
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    if ((a.target && a.target !== '_self') || a.hasAttribute('download')) return;
    const u = new URL(a.href, location.href);
    if (!wants(u)) return;
    e.preventDefault();
    open(u.pathname + u.search + u.hash);
  }, true);

  window.UkiyoSub = {
    open, close, home,
    isOpen: () => !layer.hidden,
    wants: (url) => (!audio.paused || bgmOn()) && wants(new URL(url, location.href)),
  };

  // ---------- ♪ 迷你播放器 ----------
  const box = document.createElement('div');
  box.id = 'mini';
  box.className = 'mini';
  box.hidden = true;
  box.innerHTML = `
    <div class="mini-card" hidden>
      <div class="mini-name"></div>
      <div class="mini-btns">
        <button type="button" data-a="prev" title="上一首">⏮</button>
        <button type="button" data-a="play" class="mini-play" title="播放／暫停">▶</button>
        <button type="button" data-a="next" title="下一首">⏭</button>
        <button type="button" data-a="music" title="回到音樂分頁">🎵</button>
      </div>
    </div>
    <button type="button" class="mini-fab" aria-label="音樂播放器" aria-expanded="false"><span>♪</span></button>`;
  document.body.append(box);
  const card = box.querySelector('.mini-card');
  const fab = box.querySelector('.mini-fab');
  let played = false;   // 這次開 App 有播過才出現（上次的歌只是預先載入，不算）

  const activeTab = () => { const t = document.querySelector('.tab.active'); return t ? t.dataset.tab : 'music'; };
  const mini = {
    update() {
      const show = played && Boolean(audio.currentSrc) && !document.body.classList.contains('offline-mode')
        && (!layer.hidden || !['music', 'video'].includes(activeTab()));
      box.hidden = !show;
      if (!show) setCard(false);
      fab.classList.toggle('is-playing', !audio.paused);
      box.querySelector('.mini-play').textContent = audio.paused ? '▶' : '⏸';
      const t = $('m-title');
      box.querySelector('.mini-name').textContent = t ? t.textContent.trim() : '';
    },
  };
  function setCard(on) {
    card.hidden = !on;
    fab.setAttribute('aria-expanded', String(on));
  }
  audio.addEventListener('play', () => { played = true; mini.update(); });
  ['pause', 'loadedmetadata', 'emptied', 'ended'].forEach((ev) => audio.addEventListener(ev, () => mini.update()));
  // 換分頁：等 player.js 改完 active 再看要不要顯示
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => setTimeout(mini.update, 0)));

  card.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-a]');
    if (!b) return;
    const act = b.dataset.a;
    if (act === 'prev') $('m-prev').click();
    else if (act === 'next') $('m-next').click();
    else if (act === 'play') $('m-play').click();
    else if (act === 'music') {
      close();
      const t = document.querySelector('.tab[data-tab="music"]');
      if (t) t.click();
    }
    setTimeout(mini.update, 0);
  });

  // 拖動：上下移動位置（避開各頁面右下角的按鈕），沒拖動就是點一下展開／收起
  const KEY = 'ukiyoMiniY';
  const clampY = (y) => Math.min(Math.max(y, 0.08), 0.92);
  const place = (frac) => box.style.setProperty('--mini-y', `${(clampY(frac) * 100).toFixed(2)}%`);
  place(Number(localStorage.getItem(KEY)) || 0.72);
  let drag = null;
  fab.addEventListener('pointerdown', (e) => {
    drag = { y: e.clientY, moved: false };
    fab.setPointerCapture(e.pointerId);
  });
  fab.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!drag.moved && Math.abs(e.clientY - drag.y) < 6) return;
    drag.moved = true;
    place(e.clientY / window.innerHeight);
  });
  const endDrag = (e) => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    if (moved) { localStorage.setItem(KEY, String(clampY(e.clientY / window.innerHeight))); return; }
    if (e.type === 'pointerup') { setCard(card.hidden); mini.update(); }
  };
  fab.addEventListener('pointerup', endDrag);
  fab.addEventListener('pointercancel', endDrag);
  fab.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setCard(card.hidden); } });

  mini.update();
})();
