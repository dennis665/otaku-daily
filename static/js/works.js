// 🎞 AI 動畫分頁：播放原創動畫作品
// - 一開始播放（還沒載入到可以播）時顯示載入遮罩；播放中途的緩衝不遮罩
// - 播放作品時暫停音樂與影片分頁；切到別的分頁時暫停作品
(() => {
  const vids = [...document.querySelectorAll('.wk-video')];
  if (!vids.length) return;
  const others = () => [document.getElementById('audio'), document.getElementById('video')].filter(Boolean);

  vids.forEach((v) => {
    v.addEventListener('play', () => {
      others().forEach((m) => m.pause());
      vids.forEach((x) => { if (x !== v) x.pause(); });
      if (v.readyState < 3 && window.AppLoading) {   // 還沒緩衝到可以播：遮罩到可以播放或失敗為止
        const done = window.AppLoading.start();
        const finish = () => { ['playing', 'canplay', 'error', 'pause'].forEach((e) => v.removeEventListener(e, finish)); done(); };
        ['playing', 'canplay', 'error', 'pause'].forEach((e) => v.addEventListener(e, finish));
      }
    });
    v.addEventListener('error', () => {
      const card = v.closest('.wk-card');
      if (card && !card.querySelector('.alert')) card.insertAdjacentHTML('beforeend', '<p class="alert">影片載入失敗，請檢查網路後再試一次。</p>');
    }, true);
  });

  // 🎤 卡拉 OK 歌詞：影片下方 .wk-lyrics（data-src＝逐字時間 JSON），播放時唱到的字發光
  document.querySelectorAll('.wk-lyrics').forEach((box) => {
    const v = box.closest('.wk-card')?.querySelector('.wk-video');
    if (!v) return;
    let lines = null, inner = null, raf = 0, curLine = -1, curWord = null;
    const load = () => {
      if (lines) return Promise.resolve();
      return fetch(box.dataset.src, { loading: false }).then((r) => r.json()).then((d) => {
        lines = d.lines;
        inner = document.createElement('div');
        inner.className = 'wk-ly-in';
        lines.forEach((ln) => {
          const p = document.createElement('p');
          p.className = 'wk-ly-line';
          ln.els = [];
          ln.w.forEach(([t, at]) => {
            if (at === null) { p.append(' '); return; }
            const i = document.createElement('i');
            i.textContent = t;
            p.append(i);
            ln.els.push([i, at]);
          });
          ln.p = p;
          inner.append(p);
        });
        box.replaceChildren(inner);
      }).catch(() => {});
    };
    const render = () => {
      if (!lines) return;
      const t = v.currentTime;
      let li = -1;
      for (let k = 0; k < lines.length; k++) { if (lines[k].s - 0.4 <= t) li = k; else break; }
      if (li !== curLine) {
        if (curLine >= 0) lines[curLine].p.classList.remove('cur');
        curLine = li;
        const show = Math.max(li, 0);
        if (li >= 0) lines[li].p.classList.add('cur');
        const p = lines[show].p;
        inner.style.transform = `translateY(${box.clientHeight / 2 - p.offsetTop - p.offsetHeight / 2}px)`;
      }
      let now = null;
      lines.forEach((ln, k) => {
        ln.els.forEach(([el, at]) => {
          const on = k < li || (k === li && at <= t);
          el.classList.toggle('on', on);
          if (k === li && at <= t) now = el;
        });
      });
      if (li >= 0 && t > lines[li].e) now = null;
      if (now !== curWord) {
        if (curWord) curWord.classList.remove('now');
        if (now) now.classList.add('now');
        curWord = now;
      }
    };
    const loop = () => { render(); raf = v.paused ? 0 : requestAnimationFrame(loop); };
    v.addEventListener('play', () => { load().then(() => { if (!raf) loop(); }); });
    v.addEventListener('seeked', () => load().then(render));
    v.addEventListener('pause', render);
    v.addEventListener('timeupdate', () => { if (lines) render(); });   // 背景分頁沒有 requestAnimationFrame 時的備援
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); load().then(render); } });
      io.observe(box);
    }
  });

  // 切換分頁：離開 AI 動畫就暫停
  document.querySelectorAll('.tab:not(.tab-add)').forEach((tab) => tab.addEventListener('click', () => {
    if (tab.dataset.tab !== 'works') vids.forEach((v) => v.pause());
  }));
  // 音樂開始播時也暫停作品（例如從鎖定畫面按播放）
  others().forEach((m) => m.addEventListener('play', () => vids.forEach((v) => v.pause())));
})();
