// 晴音 Tactics（測試站限定的玩法原型）— 畫面、操作、演出。規則全部在 core.js（確定性模擬）。
// 原始原型：fun/Ukiyo看板娘_晴音/Live2D/像素版/prototype/（core.js 從那裡複製，兩邊改動要同步）
(() => {
  'use strict';
  const C = window.Core;
  const G = { run: null, s: null, plan: {}, sel: null, mode: null, busy: false, speed: 1, shake: true, undo: 1, snap: null, logLines: [], g: null };
  const $ = (id) => document.getElementById(id);
  const board = $('board');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms / G.speed));
  const PREF = 'ukiyoTactics';
  try { const p = JSON.parse(localStorage.getItem(PREF) || '{}'); if (p.speed) G.speed = p.speed; if (p.shake === false) G.shake = false; } catch (e) { /* 沒存過 */ }
  const savePref = () => { try { localStorage.setItem(PREF, JSON.stringify({ speed: G.speed, shake: G.shake })); } catch (e) { /* 無痕模式 */ } };

  // ---------- 版面尺寸：依畫面寬度算格子大小（手機約 50px，電腦最大 88px） ----------
  function layout() {
    const w = Math.min($('boardWrap').clientWidth - 10, 720);
    const ax = 18, mid = 16, gap = 4;
    const cell = Math.max(44, Math.min(88, Math.floor((w - ax - mid - 5 * gap - 2) / 6)));
    const rowh = cell + (cell < 64 ? 20 : 26), top = cell < 64 ? 34 : 38;
    const ex = ax + 2 * (cell + gap) + mid - gap;
    G.g = { cell, gap, ax, ex, rowh, top, unit: cell - 8 };
    board.style.width = (ex + 4 * (cell + gap)) + 'px';
    board.style.height = (top + 3 * rowh) + 'px';
    board.classList.toggle('compact', cell < 64);
    document.documentElement.style.setProperty('--cell', cell + 'px');
  }
  const cellXY = (side, r, c) => ({ x: (side === 'ally' ? G.g.ax : G.g.ex) + c * (G.g.cell + G.g.gap), y: G.g.top + r * G.g.rowh });

  function buildTiles() {
    layout();
    board.innerHTML = '';
    for (let r = 0; r < 3; r++) {
      const l = document.createElement('div'); l.className = 'rowlab'; l.style.top = (G.g.top + r * G.g.rowh + 4) + 'px'; l.textContent = C.ROW_NAME[r]; board.appendChild(l);
      for (let c = 0; c < 2; c++) addTile('ally', r, c);
      for (let c = 0; c < 4; c++) addTile('enemy', r, c);
    }
    const a = document.createElement('div'); a.className = 'sidelab'; a.style.left = G.g.ax + 'px'; a.textContent = G.g.cell < 64 ? '我方' : '我方 後｜前'; board.appendChild(a);
    const e = document.createElement('div'); e.className = 'sidelab'; e.style.left = G.g.ex + 'px'; e.textContent = G.g.cell < 64 ? '敵方 ← 第1列' : '敵方 第1列 → 第4列'; board.appendChild(e);
  }
  function addTile(side, r, c) {
    const t = document.createElement('div'); const p = cellXY(side, r, c);
    t.className = 'tile ' + side; t.style.left = p.x + 'px'; t.style.top = p.y + 'px';
    t.id = `t-${side}-${r}-${c}`; t.dataset.row = r;
    t.onclick = () => tileClick(side, r, c);
    t.oncontextmenu = (ev) => { ev.preventDefault(); cancelMode(); };
    t.onmouseenter = () => { if (G.mode && G.mode.rowPick && side === 'enemy') document.querySelectorAll(`.tile.enemy[data-row="${r}"]`).forEach((x) => x.classList.add('hoverrow')); };
    t.onmouseleave = () => document.querySelectorAll('.hoverrow').forEach((x) => x.classList.remove('hoverrow'));
    board.appendChild(t);
  }

  function placeEl(el, side, r, c) { const p = cellXY(side, r, c), o = (G.g.cell - G.g.unit) / 2; el.style.left = (p.x + o) + 'px'; el.style.top = (p.y + o) + 'px'; }
  function unitEl(u, side) {
    let el = $('u-' + u.id);
    if (!el) {
      el = document.createElement('div'); el.className = 'unit'; el.id = 'u-' + u.id;
      el.innerHTML = '<span class="tag"></span><span class="nm"></span><span class="hpt"></span><div class="hp"><s></s><b></b></div>';
      board.appendChild(el);
    }
    el.style.width = el.style.height = G.g.unit + 'px';
    el.style.background = side === 'ally' ? C.ALLY_DEF[u.id].color : C.ENEMY_DEF[u.type].color;
    placeEl(el, side, u.row, u.col);
    el.querySelector('.nm').textContent = u.name;
    setHp(el, u.hp, u.maxhp);
    el.querySelector('.tag').textContent = side === 'ally' ? `速${u.spd}` : (u.armor ? `甲${u.armor}` : `速${u.spd}`);
    return el;
  }
  function setHp(el, hp, max, predicted) {
    el.querySelector('.hp b').style.width = (100 * Math.max(0, predicted ?? hp) / max) + '%';
    const s = el.querySelector('.hp s');
    if (predicted !== undefined && predicted < hp) { s.style.left = (100 * predicted / max) + '%'; s.style.width = (100 * (hp - predicted) / max) + '%'; } else s.style.width = '0';
    el.querySelector('.hpt').textContent = predicted !== undefined && predicted !== hp ? `${hp}→${predicted}` : `${hp}/${max}`;
  }
  function setBadge(el, cls, text) {
    el.querySelectorAll('.badge,.warn').forEach((x) => x.remove());
    if (!text) return;
    const b = document.createElement('span'); b.className = cls; b.textContent = text; el.appendChild(b);
  }
  const resHtml = (v) => Array.from({ length: C.RES_MAX }, (_, i) => `<i class="${i < v ? 'on' : ''}"></i>`).join('');

  // ---------- 繪製 ----------
  function render() {
    const s = G.s;
    const live = new Set([...s.allies.filter((a) => a.alive).map((a) => 'u-' + a.id), ...s.enemies.filter((e) => e.hp > 0).map((e) => 'u-' + e.id)]);
    document.querySelectorAll('.unit').forEach((el) => { if (!live.has(el.id)) el.remove(); });
    document.querySelectorAll('.bomb').forEach((el) => el.remove());
    for (const a of s.allies) if (a.alive) unitEl(a, 'ally');
    for (const e of s.enemies) if (e.hp > 0) setBadge(unitEl(e, 'enemy'), 'badge', C.intentLabel(e.intent));
    for (const b of s.bombs) addBomb(b.row, b.col, b.timer + 1);
    $('hBattle').textContent = `${s.title}（${s.battle}/10）`;
    $('hTurn').textContent = `回合 ${s.turn}`;
    $('hRes').innerHTML = '共鳴 ' + resHtml(s.res);
    $('bUndo').disabled = !(G.snap && G.undo > 0) || G.busy;
    $('bUndo').textContent = `↺ 重來（${G.undo}）`;
    $('bExec').disabled = G.busy || !!s.result;
    document.querySelectorAll('.tile').forEach((t) => t.classList.remove('valid', 'sel', 'danger'));
    if (G.sel) { const a = C.unitById(s, G.sel); if (a?.alive) $(`t-ally-${a.row}-${a.col}`).classList.add('sel'); }
    if (G.mode) for (const v of G.mode.targets) $(`t-${v.side}-${v.row}-${v.col}`).classList.add('valid');
    renderSide(); renderPreview();
  }
  function addBomb(r, c, n) {
    const p = cellXY('enemy', r, c); const d = document.createElement('div'); d.className = 'bomb';
    d.style.left = (p.x + G.g.cell - 24) + 'px'; d.style.top = (p.y + G.g.cell - 24) + 'px'; d.textContent = n; d.title = `炸彈：${n} 回合結束時爆炸`; board.appendChild(d);
  }

  function renderSide() {
    const s = G.s, card = $('selCard');
    const a = G.sel && C.unitById(s, G.sel);
    if (!a || !a.alive) {
      card.innerHTML = '<h3>點我方角色下指令</h3><div class="desc">左邊是我方、右邊是敵方。敵人頭上的標籤是牠「下一步要做什麼」。每名角色選一個行動，再按下方「執行回合」。</div>';
    } else {
      const d = C.ALLY_DEF[a.id], cur = G.plan[a.id], opts = C.actionOptions(s, a);
      let html = `<h3>${d.name}（${d.role}）HP ${a.hp}/${a.maxhp}・速度 ${a.spd}</h3>`;
      if (G.mode) html += `<div class="desc" style="color:var(--ok)">請點棋盤上的綠框目標${G.mode.rowPick ? '（點任一格＝選那一整排）' : ''}　<button class="small" id="bCancel">取消</button></div>`;
      html += '<div class="acts">' + opts.map((o) => `<button data-act="${o.act}" ${o.ok ? '' : 'disabled'} class="${cur?.act === o.act ? 'on' : ''}">${o.label}</button>`).join('') + '</div>';
      html += opts.map((o) => `<div class="desc">・<b>${o.label.replace(/（.*）/, '')}</b>：${o.desc}</div>`).join('');
      if (cur) html += `<div style="margin-top:6px">目前指令：<b>${C.planLabel(s, a.id, cur)}</b>　<button class="small" id="bClr">清除</button></div>`;
      card.innerHTML = html;
      card.querySelectorAll('button[data-act]').forEach((b) => b.onclick = () => chooseAct(b.dataset.act));
      const clr = $('bClr'); if (clr) clr.onclick = () => { delete G.plan[a.id]; G.mode = null; render(); };
      const cn = $('bCancel'); if (cn) cn.onclick = () => { G.mode = null; render(); };
    }
    $('plan').innerHTML = s.allies.filter((x) => x.alive).map((x) => `<div data-id="${x.id}"><span>${x.name}</span><span class="${G.plan[x.id] ? '' : 'none'}">${C.planLabel(s, x.id, G.plan[x.id])}</span></div>`).join('');
    $('plan').querySelectorAll('div[data-id]').forEach((d) => d.onclick = () => { G.sel = d.dataset.id; G.mode = null; render(); });
    const ord = C.actionOrder(s, G.plan).map((o) => `<b class="${o.side === 'enemy' ? 'en' : ''}">${C.unitById(s, o.id).name}${o.pri === 100 ? '★' : ''}</b>`);
    $('order').innerHTML = '行動順序：' + ord.join(' → ') + '<br>（★ 守護換位最優先；同速度時我方先動）';
  }

  function renderPreview() {
    const s = G.s; if (s.result) { $('preview').innerHTML = ''; return; }
    const res = C.resolveTurn(s, G.plan), sum = C.summarize(s, res), idle = C.resolveTurn(s, {});
    for (const a of s.allies) if (a.alive) {
      const el = $('u-' + a.id), ia = C.unitById(idle.s, a.id), pa = C.unitById(res.s, a.id);
      setBadge(el, 'warn', ia.hp < a.hp ? `⚠ 不動受 ${a.hp - ia.hp}` : '');
      setHp(el, a.hp, a.maxhp, pa.hp); el.classList.toggle('preDead', pa.hp === 0);
      if (ia.hp < a.hp) $(`t-ally-${a.row}-${a.col}`).classList.add('danger');
    }
    for (const e of s.enemies) if (e.hp > 0) { const el = $('u-' + e.id), pe = C.unitById(res.s, e.id); setHp(el, e.hp, e.maxhp, pe.hp); el.classList.toggle('preDead', pe.hp === 0); }
    const L = [];
    if (sum.result === 'win') L.push('<div class="good">✔ 照這個計畫會贏下這場戰鬥</div>');
    if (sum.result === 'lose') L.push('<div class="bad">✖ 照這個計畫會全滅</div>');
    for (const c of sum.changes) {
      if (c.summoned) { L.push(`<div class="mid">＋ ${c.name} 被召喚</div>`); continue; }
      L.push(`<div class="${c.ally ? (c.dead ? 'bad' : 'mid') : (c.dead ? 'good' : '')}">${c.ally ? '我方' : '敵方'} ${c.name}：${c.before} → ${c.after}${c.dead ? '（倒下）' : ''}</div>`);
    }
    for (const m of sum.misses) L.push(`<div class="desc">・${m.name}：${m.msg}</div>`);
    if (sum.res > s.res) L.push(`<div class="good">共鳴 +${sum.res - s.res}</div>`);
    const un = s.allies.filter((a) => a.alive && !G.plan[a.id]).length;
    if (un) L.push(`<div class="mid">還有 ${un} 名角色未下指令（不下指令＝不行動）</div>`);
    $('preview').innerHTML = L.join('') || '<div class="desc">本回合沒有任何 HP 變化</div>';
  }

  // ---------- 操作 ----------
  function tileClick(side, r, c) {
    if (G.busy || G.s.result) return;
    if (G.mode) {
      const v = G.mode.targets.find((t) => t.side === side && t.row === r && t.col === c);
      if (v) { G.plan[G.sel] = { act: G.mode.act, target: { side, row: r, col: c } }; G.mode = null; nextUnplanned(); render(); }
      else if (side === 'ally' && C.allyAt(G.s, r, c)) { G.mode = null; G.sel = C.allyAt(G.s, r, c).id; render(); }
      return;
    }
    if (side === 'ally') { const a = C.allyAt(G.s, r, c); G.sel = a ? a.id : null; render(); }
  }
  function chooseAct(act) {
    const a = C.unitById(G.s, G.sel), targets = C.validTargets(G.s, a, act);
    if (targets === null) { G.plan[a.id] = { act, target: null }; G.mode = null; nextUnplanned(); render(); return; }
    if (!targets.length) { log(`${a.name}：沒有可選的目標`); return; }
    G.mode = { act, targets, rowPick: !!targets[0].rowPick };
    render();
  }
  function nextUnplanned() { const n = G.s.allies.find((x) => x.alive && !G.plan[x.id]); G.sel = n ? n.id : null; }
  function cancelMode() { if (G.mode) G.mode = null; else G.sel = null; render(); }
  function log(msg) { G.logLines.unshift(msg); G.logLines = G.logLines.slice(0, 80); $('log').innerHTML = G.logLines.map((l) => `<div>${l}</div>`).join(''); }

  // ---------- 執行與演出 ----------
  async function execute() {
    if (G.busy || G.s.result) return;
    G.busy = true; G.mode = null;
    G.snap = { s: C.clone(G.s), plan: C.clone(G.plan) };
    const res = C.resolveTurn(G.s, G.plan);
    document.querySelectorAll('.unit').forEach((el) => { el.classList.remove('preDead'); el.querySelectorAll('.warn').forEach((w) => w.remove()); });
    for (const u of [...G.s.allies, ...G.s.enemies]) { const el = $('u-' + u.id); if (el) setHp(el, u.hp, u.maxhp); }
    document.querySelectorAll('.tile').forEach((t) => t.classList.remove('valid', 'sel', 'danger'));
    $('bExec').disabled = true; $('bUndo').disabled = true;
    board.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    log(`── 回合 ${G.s.turn} ──`);
    await play(res.ev, G.s);
    G.s = res.s; G.plan = {}; G.busy = false;
    nextUnplanned(); render();
    if (G.s.result) setTimeout(() => endBattle(G.s.result), 350 / G.speed);
  }

  function popAt(id, text, color, small) {
    const el = $('u-' + id); if (!el) return;
    const p = document.createElement('div'); p.className = 'pop' + (small ? ' small' : '');
    p.style.left = (parseFloat(el.style.left) + 4) + 'px'; p.style.top = (parseFloat(el.style.top) - 6) + 'px';
    p.style.color = color || '#fff'; p.textContent = text; board.appendChild(p); setTimeout(() => p.remove(), 900);
  }
  function shakeBoard() { if (!G.shake) return; board.classList.remove('shake'); void board.offsetWidth; board.classList.add('shake'); }
  async function hitstop(el, frames) { el.classList.add('flash', 'hit'); await sleep(frames * 16); el.classList.remove('flash'); setTimeout(() => el.classList.remove('hit'), 150); }

  async function play(events, s0) {
    const disp = C.clone(s0);
    const name = (id) => (C.unitById(disp, id) || {}).name || id;
    for (const e of events) {
      const el = e.id ? $('u-' + e.id) : null;
      switch (e.t) {
        case 'act':
          document.querySelectorAll('.unit.acting').forEach((x) => x.classList.remove('acting'));
          if (el) el.classList.add('acting', e.side === 'ally' ? 'lungeR' : 'lungeL');
          log(`${name(e.id)}：${e.label}`);
          await sleep(170);
          if (el) el.classList.remove('lungeR', 'lungeL');
          break;
        case 'dmg': {
          const u = C.unitById(disp, e.id); if (u) u.hp = e.hp;
          if (el && u) { setHp(el, e.hp, u.maxhp); await hitstop(el, e.heavy ? 6 : 3); }
          popAt(e.id, e.amt > 0 ? `-${e.amt}` : (e.blocked ? '擋下' : '0'), e.amt > 0 ? (C.ALLY_DEF[e.id] ? '#ff8a8a' : '#fff') : '#9ad');
          if (e.blocked && e.amt > 0) popAt(e.id, `（擋 ${e.blocked}）`, '#9ad', true);
          if (e.heavy) shakeBoard();
          await sleep(e.heavy ? 160 : 90);
          break;
        }
        case 'death':
          if (el) { el.classList.add('squash'); await sleep(120); el.classList.add('dead'); }
          log(`　${name(e.id)} 倒下`); await sleep(160); break;
        case 'move': {
          const u = C.unitById(disp, e.id); if (u) { u.row = e.row; u.col = e.col; }
          if (el) placeEl(el, e.side, e.row, e.col);
          await sleep(150); break;
        }
        case 'collide': {
          const a = $('u-' + e.a), b = e.b && $('u-' + e.b);
          [a, b].forEach((x) => x && x.classList.add('squash'));
          popAt(e.a, e.wall ? '撞牆！' : '互撞！', '#f0b872', true); shakeBoard();
          await sleep(110); [a, b].forEach((x) => x && x.classList.remove('squash'));
          log(`　${name(e.a)}${e.wall ? ' 撞牆' : ' 撞上 ' + name(e.b)}`); break;
        }
        case 'miss': popAt(e.id, e.msg, '#bbb', true); log(`　${name(e.id)}：${e.msg}`); await sleep(260); break;
        case 'text': popAt(e.id, e.msg, '#ffd27a', true); log(`　${name(e.id)}：${e.msg}`); await sleep(200); break;
        case 'guard': popAt(e.id, `護盾 ${e.v}`, '#9ad', true); await sleep(150); break;
        case 'res': if (e.add) log(`　共鳴 +${e.add}（${e.why}）`); $('hRes').innerHTML = '共鳴 ' + resHtml(e.v); break;
        case 'bombSet': addBomb(e.row, e.col, 2); log(`　炸彈設置於${C.ROW_NAME[e.row]}第 ${e.col + 1} 列`); await sleep(150); break;
        case 'boom': {
          const p0 = cellXY('enemy', Math.max(0, e.row - 1), Math.max(0, e.col - 1)), p1 = cellXY('enemy', Math.min(2, e.row + 1), Math.min(3, e.col + 1));
          const d = document.createElement('div'); d.className = 'boom';
          Object.assign(d.style, { left: p0.x + 'px', top: p0.y + 'px', width: (p1.x - p0.x + G.g.cell) + 'px', height: (p1.y - p0.y + G.g.cell) + 'px' });
          board.appendChild(d); setTimeout(() => d.remove(), 600); shakeBoard(); log('　炸彈爆炸！'); await sleep(140); break;
        }
        case 'slam': {
          const p = cellXY('ally', e.row, 0), d = document.createElement('div'); d.className = 'slamrow';
          Object.assign(d.style, { left: (p.x - 3) + 'px', top: (p.y - 3) + 'px', width: (2 * (G.g.cell + G.g.gap) + 2) + 'px', height: (G.g.cell + 6) + 'px' });
          board.appendChild(d); setTimeout(() => d.remove(), 600); await sleep(120); break;
        }
        case 'summon': {
          disp.enemies.push(C.clone(e.unit)); const n = unitEl(e.unit, 'enemy'); n.style.opacity = 0; await sleep(30); n.style.opacity = 1;
          log(`　${name(e.id)} 召喚了 ${e.unit.name}`); await sleep(220); break;
        }
        case 'ult': await cutin(); break;
      }
    }
    document.querySelectorAll('.unit.acting').forEach((x) => x.classList.remove('acting'));
    await sleep(150);
  }

  async function cutin() {
    const ci = $('cutin'), band = ci.querySelector('.band');
    ci.style.display = 'block'; band.className = 'band'; void band.offsetWidth;
    band.classList.add('in'); await sleep(750);
    band.classList.add('out'); await sleep(260);
    ci.style.display = 'none';
  }

  // ---------- 戰鬥流程 ----------
  function startBattle() {
    G.s = C.newBattle(G.run); G.plan = {}; G.mode = null; G.undo = 1; G.snap = null;
    buildTiles(); nextUnplanned(); render();
    log(`══ ${G.s.title} ══`);
  }
  function endBattle(result) {
    const s = G.s;
    if (result === 'win') {
      for (const a of s.allies) G.run.party[a.id].hp = a.hp;
      if (G.run.battle >= 10) {
        overlay(`<h2>🎉 通關！</h2><p>晴音一行人擊敗了鬼面武者。</p><p>取得的強化：${G.run.upgrades.map((u) => C.UPGRADES.find((x) => x.id === u).name).join('、') || '無'}</p><button class="primary" data-new>再玩一次</button>`);
        return;
      }
      const ch = C.upgradeChoices(G.run);
      overlay(`<h2>勝利！</h2><p>戰鬥之間全隊回復 40% HP（倒下的角色復活）。選擇一個強化：</p><div class="ups">${ch.map((u) => `<button data-u="${u.id}"><b>${u.name}</b>${u.desc}</button>`).join('')}</div>`);
      document.querySelectorAll('.ups button').forEach((b) => b.onclick = () => { C.applyUpgrade(G.run, b.dataset.u); C.restBetween(G.run); G.run.battle++; closeOverlay(); startBattle(); });
    } else {
      const canUndo = G.snap && G.undo > 0;
      overlay(`<h2>全滅……</h2><p>${s.title}，第 ${s.turn} 回合。</p>${canUndo ? '<button class="primary" id="ovUndo">↺ 重來本回合（剩 1 次）</button> ' : ''}<button data-new>重新出征</button>`);
      if (canUndo) $('ovUndo').onclick = () => { closeOverlay(); undo(); };
    }
  }
  function undo() {
    if (!G.snap || G.undo <= 0 || G.busy) return;
    G.s = G.snap.s; G.plan = G.snap.plan; G.snap = null; G.undo--;
    buildTiles(); nextUnplanned(); render(); log('↺ 回到本回合開頭');
  }
  function overlay(html) {
    $('ovBox').innerHTML = html; $('overlay').style.display = 'flex';
    $('ovBox').querySelectorAll('[data-new]').forEach((b) => b.onclick = newRun);
    $('ovBox').querySelectorAll('[data-close]').forEach((b) => b.onclick = closeOverlay);
  }
  function closeOverlay() { $('overlay').style.display = 'none'; }
  function newRun() { closeOverlay(); G.run = C.newRun(Date.now() & 0xffff); G.logLines = []; $('log').innerHTML = ''; startBattle(); }

  function helpHtml(first) {
    const en = Object.values(C.ENEMY_DEF).map((d) => `<tr><td>${d.name}<br><span class="desc">HP ${d.hp}${d.armor ? '・甲 ' + d.armor : ''}・速 ${d.spd}</span></td><td>${d.note}</td></tr>`).join('');
    const al = C.ALLY_ORDER.map((id) => { const d = C.ALLY_DEF[id]; return `<tr><td>${d.name}<br><span class="desc">${d.role}・HP ${d.hp}・速 ${d.spd}・冷卻 ${d.cd}</span></td><td>${d.atk}<br>${d.skill}${d.ult ? '<br>' + d.ult : ''}</td></tr>`; }).join('');
    return `<h2>⚔️ 晴音 Tactics（玩法原型）</h2>
    <p><b>敵人的下一步全部寫在頭上。</b>想清楚再下指令，按「執行回合」後雙方依速度輪流行動。下方「預測結果」會即時算出照目前計畫會發生什麼事。</p>
    <ul>
      <li>點我方角色 → 選行動 → 點綠框目標。每名角色每回合 1 個行動。</li>
      <li><b>位置就是武器</b>：把敵人推離第 1 列，牠的近戰就會落空；推去撞牆或撞到其他敵人，雙方都受傷且無視護甲。</li>
      <li>衝鋒者蓄力時會標出「重擊哪一排」：推、拉可以打斷，或讓那排的人移開。</li>
      <li>連攜、破解敵人攻擊、閃避重擊會累積<b>共鳴</b>，滿 6 格晴音可以放大招。</li>
      <li>每場戰鬥有 1 次「重來本回合」。共 10 場戰鬥，每勝一場選 1 個強化。</li>
    </ul>
    <h3>我方</h3><table class="help">${al}</table>
    <h3>敵方</h3><table class="help">${en}</table>
    <p class="desc">🧪 測試站限定的玩法原型：方塊代替美術，數值未平衡。進度不會存檔。</p>
    ${first ? '<button class="primary" data-new>開始出征</button>' : '<button class="primary" data-close>關閉</button>'}`;
  }

  // ---------- 按鈕 ----------
  $('bExec').onclick = execute;
  $('bUndo').onclick = undo;
  $('bHelp').onclick = () => overlay(helpHtml(false));
  const speedTxt = () => { $('bSpeed').textContent = `演出 ${G.speed}×`; $('bShake').textContent = `震動 ${G.shake ? '開' : '關'}`; };
  $('bSpeed').onclick = () => { G.speed = G.speed === 1 ? 2 : G.speed === 2 ? 4 : 1; speedTxt(); savePref(); };
  $('bShake').onclick = () => { G.shake = !G.shake; speedTxt(); savePref(); };
  speedTxt();
  document.addEventListener('keydown', (e) => {
    if ($('overlay').style.display === 'flex') return;
    if (e.key === 'Enter') execute();
    if (e.key === 'Escape') cancelMode();
  });
  // 轉向或視窗變寬窄時重新排版（演出中不動）
  let rz = 0;
  window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (!G.busy && G.s) { const w = G.g.cell; layout(); if (G.g.cell !== w) { buildTiles(); render(); } } }, 200); });

  G.run = C.newRun(1); G.s = C.newBattle(G.run); buildTiles(); render();
  overlay(helpHtml(true));
})();
