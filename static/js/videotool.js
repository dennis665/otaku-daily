// 🎬 影片剪輯：選多個影片 → 每部取一段或好幾段（可微調到 0.05 秒）→ 排順序、每段調音量 → 合併成一個 mp4 下載。
// 全部在瀏覽器裡處理（WebCodecs，用 Mediabunny 讀寫影片，static/vendor/mediabunny.min.mjs），影片不上傳、不存；
// 關掉或重新整理頁面就清空。輸出一律重新轉檔：720p／540p H.264＋AAC，順便壓縮成適合手機看的大小。
window.VideoTool = (() => {
  const $ = (id) => document.getElementById(id);
  const fmt = (t) => (Math.round(t * 100) / 100).toFixed(2);
  const fmtLen = (t) => (t >= 60 ? `${Math.floor(t / 60)} 分 ${Math.round(t % 60)} 秒` : `${fmt(t)} 秒`);
  const mb = (n) => `${(n / 1048576).toFixed(n >= 104857600 ? 0 : 1)} MB`;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const MIN_SEG = 0.05;
  const IOS_LIMIT = 500 * 1048576;   // iPhone Safari 記憶體有限：素材合計超過就提醒
  // 畫質：短邊像素；位元率依畫面像素數算（每秒每像素幾 bit），直式 iPhone 尺寸像素較多就自動給多一點
  const QUALITY = { 1080: { short: 1080, bpp: 2.4 }, 720: { short: 720, bpp: 2.7 }, 540: { short: 540, bpp: 2.3 } };
  const IPHONE = { w: 1290, h: 2796 };   // iPhone 16 Plus 螢幕（直式像素，19.5:9）
  // 自動統一音量：目標響度（LUFS，手機常用 -16）；最多放大 24 dB、縮小 20 dB，而且放大後峰值不超過 -1 dBFS（不破音）
  const TARGET_LUFS = -16;
  const MAX_BOOST_DB = 24;
  const MAX_CUT_DB = -20;
  const PREF_KEY = 'ukiyoVideoTool';   // 只存輸出設定，不存影片
  const AUDIO_BITRATE = 128_000;
  const SR = 48000;

  let MB = null;
  let nextId = 1;
  const clips = [];   // { id, file, url, name, duration, w, h, hasAudio, thumb }
  const segs = [];    // { id, clipId, start, end, gain }
  let cur = null;     // 正在剪的素材
  let inPt = 0;
  let outPt = null;
  let preview = null; // 依順序預覽：{ list, i }
  let resultUrl = null;
  let cancelled = false;
  let working = false;

  const video = () => $('vt-video');

  // 預覽音量：iPhone 不理會 video.volume，而且 volume 最大只到 100%，所以接到 Web Audio 的增益節點調整（可以到 200%）。
  // AudioContext 要在使用者按按鈕時才能建立／恢復，所以在播放、預覽按鈕裡呼叫 ensureAudio()
  let actx = null;
  let gainNode = null;
  let bufGain = null;   // 變速預覽的聲音
  function ensureAudio() {
    try {
      if (!actx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        actx = new AC();
        gainNode = actx.createGain();
        actx.createMediaElementSource(video()).connect(gainNode);
        gainNode.connect(actx.destination);
        bufGain = actx.createGain();
        bufGain.connect(actx.destination);
      }
      if (actx.state === 'suspended') actx.resume().catch(() => {});
    } catch { actx = null; gainNode = null; bufGain = null; }
  }
  function setVol(g) {
    if (gainNode) { gainNode.gain.value = g; video().volume = 1; } else video().volume = Math.min(1, g);
  }
  const clipOf = (s) => clips.find((c) => c.id === s.clipId);
  const pick = (name) => (document.querySelector(`input[name="${name}"]:checked`) || {}).value;
  const autoOn = () => $('vt-auto').checked;
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);

  // ---------- ⏩ 倍速 ----------
  const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
  const segLen = (s) => (s.end - s.start) / (s.speed || 1);   // 這段在成品裡的長度
  const speedText = (v) => `${v}×`;
  // 變速不變調（WSOLA）：每 43 毫秒取一小塊，找波形最接近的位置疊起來，長度變成 outLen、音高不變
  function stretch(buf, speed, outLen) {
    const N = 2048;
    const Hs = N / 2;
    const Ha = Hs * speed;
    const TOL = 512;
    const chs = [];
    for (let ch = 0; ch < buf.numberOfChannels; ch += 1) chs.push(buf.getChannelData(ch));
    const inLen = buf.length;
    const mono = new Float32Array(inLen);
    chs.forEach((d) => { for (let i = 0; i < inLen; i += 1) mono[i] += d[i]; });
    const win = new Float32Array(N);
    for (let i = 0; i < N; i += 1) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
    const outs = chs.map(() => new Float32Array(outLen + N));
    const norm = new Float32Array(outLen + N);
    const maxPos = Math.max(0, inLen - N);
    const corr = (a, b, step) => {
      let sum = 0;
      for (let i = 0; i < N; i += step) sum += mono[a + i] * mono[b + i];
      return sum;
    };
    let prev = 0;
    for (let k = 0; k * Hs < outLen; k += 1) {
      let pos = Math.min(maxPos, Math.round(k * Ha));
      if (k > 0) {
        const want = Math.min(maxPos, prev + Hs);   // 上一塊自然延續的位置
        const lo = Math.max(0, pos - TOL);
        const hi = Math.min(maxPos, pos + TOL);
        let best = pos;
        let bestV = -Infinity;
        for (let c = lo; c <= hi; c += 8) { const v = corr(c, want, 8); if (v > bestV) { bestV = v; best = c; } }
        const lo2 = Math.max(0, best - 7);
        const hi2 = Math.min(maxPos, best + 7);
        bestV = -Infinity;
        for (let c = lo2; c <= hi2; c += 1) { const v = corr(c, want, 2); if (v > bestV) { bestV = v; best = c; } }
        pos = best;
      }
      prev = pos;
      const o = k * Hs;
      const n = Math.min(N, inLen - pos);
      for (let i = 0; i < n; i += 1) {
        const w = win[i];
        norm[o + i] += w;
        for (let ch = 0; ch < chs.length; ch += 1) outs[ch][o + i] += chs[ch][pos + i] * w;
      }
    }
    const res = new AudioBuffer({ numberOfChannels: chs.length, length: Math.max(1, outLen), sampleRate: buf.sampleRate });
    outs.forEach((d, ch) => {
      const out = res.getChannelData(ch);
      for (let i = 0; i < outLen; i += 1) out[i] = norm[i] > 1e-3 ? d[i] / Math.max(norm[i], 0.5) : 0;
    });
    return res;
  }

  // 輸出尺寸：iPhone 16 Plus 直式／橫式（19.5:9），或跟第一段一樣（原片比選的畫質小就不放大）
  function outSize() {
    const q = QUALITY[pick('vt-q')];
    const fmtSel = pick('vt-fmt');
    let W;
    let H;
    if (fmtSel === 'ipv' || fmtSel === 'iph') {
      const long = even((q.short * IPHONE.h) / IPHONE.w);
      [W, H] = fmtSel === 'ipv' ? [even(q.short), long] : [long, even(q.short)];
    } else {
      const first = segs.length ? clipOf(segs[0]) : clips[0];
      if (!first) return null;
      const portrait = first.h > first.w;
      const ratio = portrait ? first.h / first.w : first.w / first.h;
      const short = Math.min(q.short, portrait ? first.w : first.h) || q.short;
      W = portrait ? even(short) : even(short * ratio);
      H = portrait ? even(short * ratio) : even(short);
    }
    return { W, H, bitrate: Math.round(W * H * q.bpp) };
  }

  // ---------- 🔊 自動統一音量：分析每段的響度（ITU-R BS.1770 的 K 加權＋門檻，近似 LUFS）與峰值 ----------
  let analyzeQueue = Promise.resolve();
  function queueAnalyze(s) {
    s.lufs = undefined;   // undefined＝還在分析；null＝沒有聲音
    analyzeQueue = analyzeQueue.then(() => analyze(s)).catch((e) => { console.warn(e); s.lufs = null; }).then(paintAuto);
  }
  async function analyze(s) {
    const c = clipOf(s);
    if (!c || !c.hasAudio || !segs.includes(s)) { s.lufs = null; s.peak = null; return; }
    const input = new MB.Input({ formats: MB.ALL_FORMATS, source: new MB.BlobSource(c.file) });
    try {
      const sink = new MB.AudioBufferSink(await input.getPrimaryAudioTrack());
      const len = s.end - s.start;
      const block = Math.round(0.4 * SR);   // 400 毫秒一塊
      const energies = [];
      let peak = 0;
      for (let from = 0; from < len - 1e-6; from += 30) {
        if (!segs.includes(s)) return;   // 分析途中被刪掉
        const to = Math.min(len, from + 30);
        const off = new OfflineAudioContext(2, Math.max(1, Math.round((to - from) * SR)), SR);
        const shelf = off.createBiquadFilter();   // K 加權第一段：高頻 +4 dB
        shelf.type = 'highshelf';
        shelf.frequency.value = 1681.97;
        shelf.gain.value = 4;
        const hp = off.createBiquadFilter();      // 第二段：濾掉 38 Hz 以下
        hp.type = 'highpass';
        hp.frequency.value = 38.13;
        hp.Q.value = 0.5;
        shelf.connect(hp);
        hp.connect(off.destination);
        for await (const wb of sink.buffers(s.start + from, s.start + to)) {
          for (let ch = 0; ch < wb.buffer.numberOfChannels; ch += 1) {
            const d = wb.buffer.getChannelData(ch);
            for (let i = 0; i < d.length; i += 1) { const a = d[i] < 0 ? -d[i] : d[i]; if (a > peak) peak = a; }
          }
          const node = off.createBufferSource();
          node.buffer = wb.buffer;
          node.connect(shelf);
          const when = wb.timestamp - (s.start + from);
          if (when >= 0) node.start(when); else node.start(0, -when);
        }
        const r = await off.startRendering();
        const L = r.getChannelData(0);
        const R = r.getChannelData(1);
        const size = Math.min(block, r.length);
        for (let i = 0; i + size <= r.length; i += size) {
          let e = 0;
          for (let k = i; k < i + size; k += 1) e += L[k] * L[k] + R[k] * R[k];
          energies.push(e / size);
        }
      }
      const lufs = (e) => -0.691 + 10 * Math.log10(e);
      const loud = energies.filter((e) => e > 0 && lufs(e) > -70);   // 絕對門檻：太安靜的（靜音）不算
      if (!loud.length) { s.lufs = null; s.peak = null; return; }
      const rel = lufs(loud.reduce((a, b) => a + b, 0) / loud.length) - 10;   // 相對門檻：比平均小 10 LU 的不算
      const gated = loud.filter((e) => lufs(e) > rel);
      s.lufs = lufs(gated.reduce((a, b) => a + b, 0) / gated.length);
      s.peak = peak > 0 ? 20 * Math.log10(peak) : null;
    } finally {
      input.dispose();
    }
  }
  // 這段自動要調幾 dB（沒開、沒聲音、還沒分析完＝0）
  function autoDb(s) {
    if (!autoOn() || s.lufs == null) return 0;
    let db = Math.min(MAX_BOOST_DB, Math.max(MAX_CUT_DB, TARGET_LUFS - s.lufs));
    if (s.peak != null) db = Math.min(db, -1 - s.peak);
    return Math.max(MAX_CUT_DB, db);
  }
  const effGain = (s) => 10 ** (autoDb(s) / 20) * s.gain;   // 自動 × 手動微調
  function autoText(s) {
    const c = clipOf(s);
    if (!c || !c.hasAudio || !autoOn()) return '';
    if (s.lufs === undefined) return '🔊 分析音量中…';
    if (s.lufs === null) return '🔊 幾乎沒聲音，不調整';
    const db = autoDb(s);
    return `🔊 自動 ${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
  }
  function paintAuto() {
    document.querySelectorAll('.vt-seg').forEach((li) => {
      const s = segs.find((x) => String(x.id) === li.dataset.id);
      if (!s) return;
      li.querySelector('.vt-auto').textContent = autoText(s);
      li.querySelector('.vt-vol-label').textContent = autoOn() ? '微調' : '音量';
    });
    if (preview && preview.list[preview.i]) applyVol(preview.list[preview.i]);
  }

  // ---------- ① 素材 ----------
  async function readClip(file) {
    const input = new MB.Input({ formats: MB.ALL_FORMATS, source: new MB.BlobSource(file) });
    try {
      const vt = await input.getPrimaryVideoTrack();
      if (!vt) throw new Error('沒有影像');
      if (!(await vt.canDecode())) throw new Error('這台手機解不開這種影片格式');
      const at = await input.getPrimaryAudioTrack();
      const duration = await input.computeDuration();
      let thumb = '';
      try {   // 縮圖：取 0.5 秒（或中間）那一格
        const sink = new MB.CanvasSink(vt, { width: 208, height: 152, fit: 'cover', poolSize: 1 });
        const wc = await sink.getCanvas(Math.min(0.5, duration / 2));
        if (wc) thumb = wc.canvas.toDataURL ? wc.canvas.toDataURL('image/jpeg', 0.7) : '';
      } catch { /* 沒有縮圖也沒關係 */ }
      return {
        id: nextId++, file, url: URL.createObjectURL(file), name: file.name, duration,
        w: vt.displayWidth, h: vt.displayHeight, hasAudio: Boolean(at && (await at.canDecode())), thumb,
      };
    } finally {
      input.dispose();
    }
  }

  async function addFiles(files) {
    const bad = [];
    const job = (async () => {
      for (const f of files) {
        try { clips.push(await readClip(f)); } catch (e) { bad.push(`${f.name}：${e.message || '讀不出來'}`); }
      }
    })();
    if (window.AppLoading) window.AppLoading.track(job);
    await job;
    paintClips();
    if (!cur && clips.length) selectClip(clips[0].id);
    if (bad.length) alert(`這些影片沒辦法使用：\n${bad.join('\n')}`);
  }

  function paintClips() {
    const box = $('vt-clips');
    box.innerHTML = '';
    if (!clips.length) {
      box.innerHTML = '<p class="vt-empty">還沒有影片，按「＋ 選影片」從相簿挑（可以一次選多個）</p>';
    }
    clips.forEach((c) => {
      const b = document.createElement('div');
      b.className = `vt-clip${cur && cur.id === c.id ? ' on' : ''}`;
      b.setAttribute('role', 'button');
      b.tabIndex = 0;
      b.innerHTML = `${c.thumb ? `<img src="${c.thumb}" alt="">` : '<div class="vt-ph">🎞️</div>'}
        <span>${esc(c.name)}</span><small>${fmtLen(c.duration)}${c.hasAudio ? '' : '・無聲'}</small>
        <button type="button" class="vt-x" aria-label="移除">✕</button>`;
      b.addEventListener('click', (e) => {
        if (e.target.closest('.vt-x')) { removeClip(c.id); return; }
        selectClip(c.id);
      });
      box.append(b);
    });
    const total = clips.reduce((n, c) => n + c.file.size, 0);
    $('vt-total').textContent = clips.length
      ? `${clips.length} 部、共 ${mb(total)}${isIOS && total > IOS_LIMIT ? '・⚠️ iPhone 素材太大可能會當掉，建議分次處理' : ''}`
      : '';
    $('vt-editor').hidden = !clips.length;
  }

  function removeClip(id) {
    const used = segs.filter((s) => s.clipId === id).length;
    if (used && !confirm(`這部影片有 ${used} 個片段，也會一起移除，確定嗎？`)) return;
    const i = clips.findIndex((c) => c.id === id);
    if (i < 0) return;
    URL.revokeObjectURL(clips[i].url);
    clips.splice(i, 1);
    for (let k = segs.length - 1; k >= 0; k -= 1) if (segs[k].clipId === id) segs.splice(k, 1);
    if (cur && cur.id === id) { cur = null; video().removeAttribute('src'); video().load(); }
    paintClips();
    paintSegs();
    if (!cur && clips.length) selectClip(clips[0].id);
  }

  // ---------- ② 剪片段 ----------
  function selectClip(id, at = 0) {
    stopPreview();
    cur = clips.find((c) => c.id === id) || null;
    if (!cur) return;
    inPt = 0;
    outPt = null;
    const v = video();
    if (v.dataset.clip !== String(cur.id)) {
      v.dataset.clip = String(cur.id);
      v.src = cur.url;
    }
    setVol(1);
    seekTo(at);
    $('vt-cur-name').textContent = cur.name;
    $('vt-seek').max = String(cur.duration);
    $('vt-dur').textContent = fmt(cur.duration);
    paintMarks();
    paintClips();
  }

  function seekTo(t) {
    if (!cur) return;
    const v = video();
    const target = Math.min(Math.max(0, t), cur.duration);
    const go = () => { v.currentTime = target; };
    if (v.readyState >= 1) go(); else v.addEventListener('loadedmetadata', go, { once: true });
    $('vt-seek').value = String(target);
    $('vt-now').textContent = fmt(target);
  }

  function paintMarks() {
    $('vt-in-t').textContent = fmt(inPt);
    $('vt-out-t').textContent = outPt === null ? '—' : fmt(outPt);
  }

  function addSegment() {
    if (!cur) return;
    const end = outPt === null ? cur.duration : outPt;
    if (end - inPt < MIN_SEG) { alert('結束時間要比開始晚至少 0.05 秒'); return; }
    const seg = { id: nextId++, clipId: cur.id, start: inPt, end, gain: 1, speed: 1 };
    segs.push(seg);
    paintSegs();
    queueAnalyze(seg);
    // 方便接著剪下一段：從這段結尾開始
    inPt = Math.min(end, cur.duration);
    outPt = null;
    paintMarks();
  }

  // ---------- ③ 片段清單 ----------
  function paintSegs() {
    const ol = $('vt-segs');
    ol.innerHTML = '';
    segs.forEach((s, i) => {
      const c = clipOf(s);
      const li = document.createElement('li');
      li.className = 'vt-seg';
      li.dataset.id = String(s.id);
      li.innerHTML = `<div class="vt-info"><b>${esc(c ? c.name : '')}</b><small>${fmt(s.start)} → ${fmt(s.end)}（${fmt(s.end - s.start)} 秒${s.speed !== 1 ? ` → ${speedText(s.speed)} ${fmt(segLen(s))} 秒` : ''}）${c && !c.hasAudio ? '・無聲' : ''}</small><small class="vt-auto">${autoText(s)}</small></div>
        <div class="vt-btns">
          <button type="button" data-act="play" aria-label="預覽這段">▶</button>
          <button type="button" data-act="up" aria-label="往前" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" data-act="down" aria-label="往後" ${i === segs.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" data-act="del" aria-label="刪除">✕</button>
        </div>
        <label class="vt-vol">🎚 <span class="vt-vol-label">${autoOn() ? '微調' : '音量'}</span><input type="range" min="0" max="200" step="5" value="${Math.round(s.gain * 100)}"><output>${Math.round(s.gain * 100)}%</output></label>
        <label class="vt-speed">⏩ 速度<select aria-label="播放速度">${SPEEDS.map((v) => `<option value="${v}" ${v === s.speed ? 'selected' : ''}>${speedText(v)}${v === 1 ? ' 原速' : v < 1 ? ' 慢動作' : ''}</option>`).join('')}</select></label>`;
      ol.append(li);
    });
    const total = segs.reduce((n, s) => n + segLen(s), 0);
    $('vt-segs-total').textContent = segs.length ? `${segs.length} 段・共 ${fmtLen(total)}` : '';
    $('vt-segs-card').hidden = !segs.length;
    $('vt-out-card').hidden = !segs.length;
    paintEstimate();
  }

  function paintEstimate() {
    const total = segs.reduce((n, s) => n + segLen(s), 0);
    const o = outSize();
    if (!segs.length || !o) { $('vt-est').textContent = ''; return; }
    const bytes = (total * (o.bitrate + AUDIO_BITRATE)) / 8;
    $('vt-est').textContent = `輸出 ${o.W}×${o.H}・預估約 ${mb(bytes)}（實際依畫面內容而定）`;
  }

  $('vt-segs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const li = b.closest('.vt-seg');
    const i = segs.findIndex((s) => String(s.id) === li.dataset.id);
    if (i < 0) return;
    const act = b.dataset.act;
    if (act === 'play') { startPreview([segs[i]]); return; }
    if (act === 'up' && i > 0) [segs[i - 1], segs[i]] = [segs[i], segs[i - 1]];
    else if (act === 'down' && i < segs.length - 1) [segs[i + 1], segs[i]] = [segs[i], segs[i + 1]];
    else if (act === 'del') segs.splice(i, 1);
    stopPreview();
    paintSegs();
  });
  $('vt-segs').addEventListener('input', (e) => {
    if (e.target.type !== 'range') return;
    const li = e.target.closest('.vt-seg');
    const s = segs.find((x) => String(x.id) === li.dataset.id);
    if (!s) return;
    s.gain = Number(e.target.value) / 100;
    li.querySelector('output').textContent = `${e.target.value}%`;
    if (preview && preview.list[preview.i] === s) applyVol(s);
  });
  $('vt-segs').addEventListener('change', (e) => {
    if (e.target.tagName !== 'SELECT') return;
    const s = segs.find((x) => String(x.id) === e.target.closest('.vt-seg').dataset.id);
    if (!s) return;
    s.speed = Number(e.target.value) || 1;
    stopPreview();
    paintSegs();
  });

  // ---------- 預覽（在剪輯畫面依序播放；音量超過 100% 的部分預覽聽不出來，輸出時才會放大） ----------
  function startPreview(list) {
    if (!list.length) return;
    ensureAudio();
    preview = { list, i: -1 };
    nextPreview();
  }
  function nextPreview() {
    if (!preview) return;
    preview.i += 1;
    document.querySelectorAll('.vt-seg.playing').forEach((x) => x.classList.remove('playing'));
    const s = preview.list[preview.i];
    if (!s) { stopPreview(); return; }
    const row = document.querySelector(`.vt-seg[data-id="${s.id}"]`);
    if (row) row.classList.add('playing');
    const c = clipOf(s);
    const v = video();
    const keep = preview;
    if (!cur || cur.id !== c.id) {
      cur = c;
      v.dataset.clip = String(c.id);
      v.src = c.url;
      $('vt-cur-name').textContent = c.name;
      $('vt-seek').max = String(c.duration);
      $('vt-dur').textContent = fmt(c.duration);
      paintClips();
    }
    stopBuf();
    applyVol(s);
    v.preservesPitch = true;   // 預覽變速時聲音不變調
    v.playbackRate = s.speed || 1;
    seekTo(s.start);
    let play = () => { if (preview === keep) v.play().catch(() => stopPreview()); };
    if (useBuf(s)) {   // 先算好變速的聲音再開始播（播放時由 syncBuf 對齊）
      const ready = play;
      const job = previewBuffer(s).then((buf) => { if (preview === keep) { keep.buf = buf; keep.bufFor = s; } }).catch((e) => console.warn(e));
      if (window.AppLoading) window.AppLoading.track(job);
      play = () => job.then(ready);
    }
    if (v.readyState >= 1) play(); else v.addEventListener('loadedmetadata', play, { once: true });
  }
  function stopPreview() {
    if (!preview) return;
    preview = null;
    stopBuf();
    video().pause();
    video().playbackRate = 1;
    setVol(1);
    document.querySelectorAll('.vt-seg.playing').forEach((x) => x.classList.remove('playing'));
  }

  // 一段的聲音（片段內 from～to 秒）：統一成 48kHz 立體聲、套音量，變速時用 WSOLA 伸縮（不變調），長度＝原長÷速度
  async function renderChunk(asink, s, from, to, gainVal) {
    const sp = s.speed || 1;
    const off = new OfflineAudioContext(2, Math.max(1, Math.round((to - from) * SR)), SR);
    const gain = off.createGain();
    gain.gain.value = gainVal;
    gain.connect(off.destination);
    if (asink) {
      for await (const wb of asink.buffers(s.start + from, s.start + to)) {
        const node = off.createBufferSource();
        node.buffer = wb.buffer;
        node.connect(gain);
        const when = wb.timestamp - (s.start + from);
        if (when >= 0) node.start(when); else node.start(0, -when);
      }
    }
    const rendered = await off.startRendering();
    return sp === 1 ? rendered : stretch(rendered, sp, Math.max(1, Math.round(((to - from) / sp) * SR)));
  }

  // 變速預覽的聲音：iPhone Safari 的影片聲音接到 Web Audio 後，速度不是 1× 就會沒聲音，
  // 所以變速時影片本身靜音，改播事先算好的聲音（跟輸出一樣的處理），跟著影片的播放／暫停／跳轉同步
  const bufCache = new Map();   // 片段設定 → 算好的聲音（最多留 4 段）
  let bufSrc = null;
  const useBuf = (s) => !!(actx && s && (s.speed || 1) !== 1 && clipOf(s) && clipOf(s).hasAudio);
  async function previewBuffer(s) {
    const key = `${s.clipId}|${s.start}|${s.end}|${s.speed}`;
    if (bufCache.has(key)) return bufCache.get(key);
    const c = clipOf(s);
    const input = new MB.Input({ formats: MB.ALL_FORMATS, source: new MB.BlobSource(c.file) });
    try {
      const asink = new MB.AudioBufferSink(await input.getPrimaryAudioTrack());
      const len = s.end - s.start;
      const parts = [];
      for (let from = 0; from < len - 1e-6; from += 30) parts.push(await renderChunk(asink, s, from, Math.min(len, from + 30), 1));
      const total = parts.reduce((n, b) => n + b.length, 0);
      const buf = new AudioBuffer({ numberOfChannels: 2, length: Math.max(1, total), sampleRate: SR });
      let at = 0;
      parts.forEach((b) => { for (let ch = 0; ch < 2; ch += 1) buf.getChannelData(ch).set(b.getChannelData(Math.min(ch, b.numberOfChannels - 1)), at); at += b.length; });
      bufCache.set(key, buf);
      if (bufCache.size > 4) bufCache.delete(bufCache.keys().next().value);
      return buf;
    } finally {
      input.dispose();
    }
  }
  function stopBuf() {
    if (bufSrc) { try { bufSrc.stop(); } catch { /* 已停 */ } bufSrc.disconnect(); bufSrc = null; }
  }
  function syncBuf() {
    stopBuf();
    if (!preview) return;
    const s = preview.list[preview.i];
    const v = video();
    if (!preview.buf || preview.bufFor !== s || v.paused) return;
    const at = (v.currentTime - s.start) / s.speed;
    if (at < 0 || at >= preview.buf.duration) return;
    bufSrc = actx.createBufferSource();
    bufSrc.buffer = preview.buf;
    bufSrc.connect(bufGain);
    bufSrc.start(0, at);
  }
  // 預覽時的音量：變速＝影片靜音、算好的聲音照音量播；原速＝影片聲音照音量
  function applyVol(s) {
    if (useBuf(s)) { setVol(0); if (bufGain) bufGain.gain.value = effGain(s); } else setVol(effGain(s));
  }

  // ---------- ④ 合併輸出 ----------
  async function exportAll() {
    if (!segs.length || working) return;
    stopPreview();
    video().pause();
    // 尺寸見 outSize()；比例不同的片段依選擇補黑邊（contain）或裁切填滿（cover）
    const { W, H, bitrate } = outSize();
    const q = { bitrate };
    const fit = pick('vt-fit') === 'cover' ? 'cover' : 'contain';

    const vcodec = await MB.getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width: W, height: H, bitrate: q.bitrate });
    if (!vcodec) {
      alert(pick('vt-q') === '1080' ? `這台手機沒辦法轉出 ${W}×${H} 的影片，請改選 720p` : '這台手機的瀏覽器不支援影片轉檔，請改用較新的手機或電腦的 Chrome');
      return;
    }
    const anySound = segs.some((s) => clipOf(s).hasAudio);
    const acodec = anySound ? await MB.getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: SR, bitrate: AUDIO_BITRATE }) : null;
    if (anySound && !acodec && !confirm('這台手機的瀏覽器不支援聲音轉檔，輸出的影片會沒有聲音，要繼續嗎？')) return;

    working = true;
    cancelled = false;
    document.body.classList.add('x-busy');   // updater.js 不自動重新整理
    $('vt-busy').hidden = false;
    let wake = null;
    try { if (navigator.wakeLock) wake = await navigator.wakeLock.request('screen'); } catch { /* 不支援就算了 */ }
    const total = segs.reduce((n, s) => n + segLen(s), 0);
    const started = Date.now();
    const progress = (done, label) => {
      const p = Math.min(1, done / total);
      $('vt-bar').style.width = `${(p * 100).toFixed(1)}%`;
      const sec = (Date.now() - started) / 1000;
      const left = p > 0.03 ? Math.max(0, sec / p - sec) : null;
      $('vt-busy-text').textContent = `${label}・${Math.round(p * 100)}%${left !== null ? `・約剩 ${Math.ceil(left)} 秒` : ''}`;
    };

    if (autoOn() && segs.some((x) => x.lufs === undefined)) {   // 自動音量還在分析：等它做完
      $('vt-busy-text').textContent = '分析音量中…';
      await analyzeQueue;
    }
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    const output = new MB.Output({ format: new MB.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new MB.BufferTarget() });
    const vsrc = new MB.CanvasSource(canvas, { codec: vcodec, bitrate: q.bitrate, keyFrameInterval: 2 });
    output.addVideoTrack(vsrc);
    const asrc = acodec ? new MB.AudioBufferSource({ codec: acodec, bitrate: AUDIO_BITRATE }) : null;
    if (asrc) output.addAudioTrack(asrc);

    try {
      await output.start();
      let t = 0;   // 這段在成品裡的開始時間
      for (let k = 0; k < segs.length; k += 1) {
        const s = segs[k];
        const c = clipOf(s);
        const len = s.end - s.start;   // 原片長度
        const sp = s.speed || 1;
        const label = `第 ${k + 1}／${segs.length} 段`;
        const input = new MB.Input({ formats: MB.ALL_FORMATS, source: new MB.BlobSource(c.file) });
        try {
          // 影像：解出每一格（自動轉正直式影片），縮放放到成品畫面中間
          const vt = await input.getPrimaryVideoTrack();
          const sink = new MB.CanvasSink(vt, { width: W, height: H, fit, poolSize: 2 });
          let nextAt = -1;   // 加速時一秒最多放 30 格，多的跳過（檔案不會變大）
          for await (const wc of sink.canvases(s.start, s.end)) {
            if (cancelled) throw new Error('cancel');
            const a = Math.max(0, wc.timestamp - s.start) / sp;
            const b = Math.min(len, wc.timestamp + wc.duration - s.start) / sp;
            if (b - a <= 0.0005 || a < nextAt) continue;
            nextAt = a + 1 / 30 - 0.002;
            ctx.fillStyle = '#000';
            ctx.fillRect(0, 0, W, H);
            ctx.drawImage(wc.canvas, 0, 0, W, H);
            await vsrc.add(t + a, Math.max(b - a, Math.min(1 / 30, len / sp - a)));
            progress(t + b, label);
          }
          // 聲音：每 30 秒一批，用 OfflineAudioContext 統一成 48kHz 立體聲並套用音量；沒聲音的片段補靜音，畫面和聲音才對得上
          if (asrc) {
            const at = c.hasAudio ? await input.getPrimaryAudioTrack() : null;
            const asink = at ? new MB.AudioBufferSink(at) : null;
            for (let from = 0; from < len - 1e-6; from += 30) {
              if (cancelled) throw new Error('cancel');
              const to = Math.min(len, from + 30);
              await asrc.add(await renderChunk(asink, s, from, to, effGain(s)));
            }
          }
        } finally {
          input.dispose();
        }
        t += len / sp;
      }
      $('vt-busy-text').textContent = '收尾中…';
      await output.finalize();
      const blob = new Blob([output.target.buffer], { type: 'video/mp4' });
      showResult(blob, W, H, total, (Date.now() - started) / 1000);
    } catch (e) {
      try { await output.cancel(); } catch { /* 已經停了 */ }
      if (!cancelled) {
        console.error(e);
        alert(`合併失敗：${e && e.message ? e.message : e}\n影片太長或太大時，可以試試分次處理或改用 540p`);
      }
    } finally {
      working = false;
      document.body.classList.remove('x-busy');
      $('vt-busy').hidden = true;
      if (wake) wake.release().catch(() => {});
    }
  }

  function showResult(blob, W, H, total, took) {
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    resultUrl = URL.createObjectURL(blob);
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const name = `Ukiyo剪輯_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.mp4`;
    $('vt-result').hidden = false;
    $('vt-result-video').src = resultUrl;
    $('vt-result-info').textContent = `${W}×${H}・${fmtLen(total)}・${mb(blob.size)}・花了 ${Math.round(took)} 秒`;
    const dl = $('vt-download');
    dl.href = resultUrl;
    dl.download = name;
    // iPhone：用分享選單「儲存影片」存到相簿
    const file = new File([blob], name, { type: 'video/mp4' });
    const share = $('vt-share');
    share.hidden = !(navigator.canShare && navigator.canShare({ files: [file] }));
    share.onclick = () => navigator.share({ files: [file], title: name }).catch(() => {});
    $('vt-result').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ---------- 啟動 ----------
  async function init(lib) {
    MB = lib;
    const warn = $('vt-unsupported');
    const ok = 'VideoEncoder' in window && 'VideoDecoder' in window && (await MB.canEncodeVideo('avc').catch(() => false)
      || await MB.canEncodeVideo('vp9').catch(() => false));
    if (!ok) {
      warn.hidden = false;
      warn.textContent = '⚠️ 這台裝置的瀏覽器不支援影片轉檔（需要 iOS 16.4 以上的 Safari、或較新的 Chrome），可以看片段但沒辦法合併輸出。';
    }

    $('vt-files').addEventListener('change', (e) => {
      const files = [...e.target.files];
      e.target.value = '';
      if (files.length) addFiles(files);
    });
    const v = video();
    v.addEventListener('timeupdate', () => {
      if (preview) {
        const s = preview.list[preview.i];
        if (s && v.currentTime >= s.end - 0.02) { nextPreview(); return; }
      }
      $('vt-seek').value = String(v.currentTime);
      $('vt-now').textContent = fmt(v.currentTime);
    });
    v.addEventListener('seeked', () => { $('vt-now').textContent = fmt(v.currentTime); });
    v.addEventListener('play', () => { $('vt-play').textContent = '⏸'; });
    v.addEventListener('pause', () => { $('vt-play').textContent = '▶'; });
    v.addEventListener('ended', () => { if (preview) nextPreview(); });
    v.addEventListener('playing', syncBuf);
    ['pause', 'seeking', 'waiting'].forEach((ev) => v.addEventListener(ev, stopBuf));
    $('vt-play').addEventListener('click', () => {
      if (preview) { stopPreview(); return; }
      ensureAudio();
      if (v.paused) v.play().catch(() => {}); else v.pause();
    });
    $('vt-seek').addEventListener('input', (e) => { stopPreview(); v.pause(); seekTo(Number(e.target.value)); });
    document.querySelectorAll('[data-nudge]').forEach((b) => b.addEventListener('click', () => {
      stopPreview();
      v.pause();
      seekTo(v.currentTime + Number(b.dataset.nudge));
    }));
    $('vt-in').addEventListener('click', () => {
      inPt = v.currentTime;
      if (outPt !== null && outPt <= inPt) outPt = null;
      paintMarks();
    });
    $('vt-out').addEventListener('click', () => {
      if (v.currentTime - inPt < MIN_SEG) { alert('結束時間要比開始晚至少 0.05 秒'); return; }
      outPt = v.currentTime;
      paintMarks();
    });
    $('vt-add').addEventListener('click', addSegment);
    $('vt-preview').addEventListener('click', () => startPreview(segs.slice()));
    // 輸出設定記在這支手機（不含影片）
    try {
      const pref = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
      ['vt-q', 'vt-fmt', 'vt-fit'].forEach((n) => {
        const r = pref[n] && document.querySelector(`input[name="${n}"][value="${pref[n]}"]`);
        if (r) r.checked = true;
      });
      if (typeof pref.auto === 'boolean') $('vt-auto').checked = pref.auto;
    } catch { /* 沒存過 */ }
    const savePref = () => {
      localStorage.setItem(PREF_KEY, JSON.stringify({ 'vt-q': pick('vt-q'), 'vt-fmt': pick('vt-fmt'), 'vt-fit': pick('vt-fit'), auto: autoOn() }));
      paintEstimate();
    };
    document.querySelectorAll('input[name="vt-q"], input[name="vt-fmt"], input[name="vt-fit"]').forEach((r) => r.addEventListener('change', savePref));
    $('vt-auto').addEventListener('change', () => { savePref(); paintAuto(); });
    $('vt-export').addEventListener('click', exportAll);
    $('vt-export').disabled = !ok;
    $('vt-cancel').addEventListener('click', () => { cancelled = true; $('vt-busy-text').textContent = '取消中…'; });
    // 影片處理程式下載完才能選影片（太早選的話選了也沒反應）
    $('vt-files').disabled = false;
    $('vt-pick').classList.remove('is-loading');
    document.body.dataset.vtReady = '1';
    // 有素材時離開頁面先提醒（資料不會保留）
    window.addEventListener('beforeunload', (e) => {
      if (!clips.length && !resultUrl) return;
      e.preventDefault();
      e.returnValue = '';
    });
  }

  return { init };
})();
