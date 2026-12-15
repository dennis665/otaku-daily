// 晴音 Tactics 原型 — 戰鬥核心（純邏輯、確定性：不用 Math.random、不碰 DOM）
// 同樣的狀態＋同樣的計畫 → 一定得到同樣的結果。預覽、執行、悔棋都用同一個 resolveTurn。
(function (root) {
  'use strict';

  const ROWS = 3, ALLY_COLS = 2, ENEMY_COLS = 4, RES_MAX = 6;
  const ROW_NAME = ['上排', '中排', '下排'];

  const ALLY_DEF = {
    h: { name: '晴音', hp: 9, spd: 3, cd: 2, color: '#f29cc2', role: '節奏',
         atk: '音符射擊：同排最前方的敵人 1 傷',
         skill: '音波推擊：選一排，每名敵人 1 傷並往後推 1 格；撞牆或撞到敵人，雙方各受撞擊傷害，並打斷蓄力',
         ult: '終幕・晴天協奏（共鳴滿）：全體敵人 2 傷（無視護甲）並往後推 1 格' },
    g: { name: '盾衛', hp: 14, spd: 2, cd: 2, color: '#8fb3d9', role: '坦克',
         atk: '盾擊：只能打第 1 列（最靠近我方）的敵人，3 傷',
         skill: '守護換位（最優先發動）：與一名隊友交換位置，本回合獲得 3 點護盾' },
    c: { name: '鎖鏈使', hp: 10, spd: 4, cd: 2, color: '#b9a0e0', role: '拉人',
         atk: '鎖鞭：同排最前方的敵人 2 傷',
         skill: '拉擊：任選一名敵人拉到第 1 列並造成 1 傷；途中撞到敵人雙方各受撞擊傷害，並打斷蓄力' },
    b: { name: '爆破手', hp: 8, spd: 1, cd: 3, color: '#f0b872', role: '範圍',
         atk: '投擲：任選一名敵人 2 傷',
         skill: '預埋炸彈：選敵方一格，「下回合」結束時以該格為中心 3×3 爆炸 4 傷（無視護甲）' },
  };
  const ALLY_ORDER = ['h', 'g', 'c', 'b'];
  const ALLY_START = { h: [1, 0], g: [1, 1], c: [0, 1], b: [2, 0] };

  const ENEMY_DEF = {
    grunt:    { name: '小兵',     hp: 4,  spd: 2, armor: 0, color: '#8a8f98', note: '在第 1 列時近戰攻擊同排最前方的角色 2 傷，否則前進' },
    shield:   { name: '盾牆',     hp: 7,  spd: 1, armor: 2, color: '#6b7a8f', note: '護甲 2（撞擊與炸彈無視護甲）；第 1 列時近戰 3 傷' },
    archer:   { name: '弓手',     hp: 4,  spd: 3, armor: 0, color: '#a8875a', note: '射擊同排「最後方」的角色 2 傷；被拉到第 1 列時無法射擊，會後撤' },
    charger:  { name: '衝鋒者',   hp: 8,  spd: 1, armor: 0, color: '#b06060', note: '蓄力 1 回合，下回合衝擊整排 5 傷；被推或被拉會打斷蓄力' },
    summoner: { name: '召喚師',   hp: 5,  spd: 1, armor: 0, color: '#7a5da3', note: '每 2 回合召喚 1 名小兵，其餘回合射擊同排最後方 1 傷' },
    boss:     { name: '鬼面武者', hp: 30, spd: 2, armor: 1, color: '#4f3d63', note: '無法被推拉。選角色最多的一排蓄力 → 下回合重擊整排 6 傷 → 召喚，循環', immovable: true },
  };

  const BATTLES = [
    { name: '第 1 戰：試刀',     enemies: [['grunt', 0, 1], ['grunt', 1, 2], ['grunt', 2, 1]] },
    { name: '第 2 戰：盾牆',     enemies: [['shield', 1, 0], ['grunt', 0, 2], ['grunt', 2, 2]] },
    { name: '第 3 戰：冷箭',     enemies: [['archer', 1, 3], ['grunt', 0, 0], ['grunt', 2, 1], ['archer', 0, 3]] },
    { name: '第 4 戰：衝鋒',     enemies: [['charger', 1, 0], ['grunt', 0, 1], ['grunt', 2, 1]] },
    { name: '第 5 戰：召喚',     enemies: [['summoner', 1, 3], ['shield', 1, 0], ['grunt', 0, 1]] },
    { name: '第 6 戰：交叉火網', enemies: [['archer', 0, 3], ['archer', 2, 3], ['charger', 1, 1], ['grunt', 1, 0]] },
    { name: '第 7 戰：鐵壁',     enemies: [['shield', 0, 0], ['shield', 2, 0], ['summoner', 1, 3], ['grunt', 1, 1]] },
    { name: '第 8 戰：雙衝',     enemies: [['charger', 0, 0], ['charger', 2, 1], ['archer', 1, 3], ['grunt', 1, 0]] },
    { name: '第 9 戰：總動員',   enemies: [['shield', 1, 0], ['charger', 0, 1], ['archer', 2, 3], ['summoner', 0, 3], ['grunt', 2, 0]] },
    { name: '第 10 戰：鬼面武者', enemies: [['boss', 1, 2], ['grunt', 0, 0], ['grunt', 2, 0]] },
  ];

  const UPGRADES = [
    { id: 'h_push2',  who: 'h', name: '音波增幅',   desc: '音波推擊改為推 2 格' },
    { id: 'h_atk',    who: 'h', name: '高音',       desc: '晴音普攻 +1 傷' },
    { id: 'g_guard',  who: 'g', name: '鐵壁',       desc: '守護換位的護盾 3 → 5' },
    { id: 'g_hp',     who: 'g', name: '強健',       desc: '盾衛最大 HP +4' },
    { id: 'c_stun',   who: 'c', name: '纏繞',       desc: '被拉擊的敵人本回合暈眩，行動取消' },
    { id: 'collide',  who: '*', name: '重心破壞',   desc: '所有撞擊傷害 +1' },
    { id: 'b_dmg',    who: 'b', name: '高爆火藥',   desc: '炸彈傷害 +2' },
    { id: 'b_cd',     who: 'b', name: '快速裝填',   desc: '預埋炸彈冷卻 -1' },
    { id: 'team_hp',  who: '*', name: '同心',       desc: '全隊最大 HP +2' },
    { id: 'res',      who: '*', name: '默契',       desc: '每場戰鬥開始時共鳴 +2' },
  ];

  // ---------- 工具 ----------
  const clone = (o) => JSON.parse(JSON.stringify(o));
  function rng(seed) { // mulberry32：只用在戰鬥「之外」（升級選項）
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const allyAt = (s, r, c) => s.allies.find((a) => a.alive && a.row === r && a.col === c);
  const enemyAt = (s, r, c) => s.enemies.find((e) => e.hp > 0 && e.row === r && e.col === c);
  const frontEnemy = (s, r) => { for (let c = 0; c < ENEMY_COLS; c++) { const e = enemyAt(s, r, c); if (e) return e; } return null; };
  const frontAlly = (s, r) => allyAt(s, r, 1) || allyAt(s, r, 0);
  const backAlly = (s, r) => allyAt(s, r, 0) || allyAt(s, r, 1);
  const unitById = (s, id) => s.allies.find((a) => a.id === id) || s.enemies.find((e) => e.id === id);
  const livingEnemies = (s) => s.enemies.filter((e) => e.hp > 0);
  const livingAllies = (s) => s.allies.filter((a) => a.alive);

  // ---------- 出征（跨戰鬥） ----------
  function newRun(seed) {
    const party = {};
    for (const id of ALLY_ORDER) party[id] = { hp: ALLY_DEF[id].hp, maxhp: ALLY_DEF[id].hp };
    return { seed: seed >>> 0, battle: 1, party, mods: { pushDist: 1, hAtk: 0, guardAmt: 3, chainStun: false, collide: 0, bombDmg: 0, bombCd: 0, resStart: 0 }, upgrades: [] };
  }

  function upgradeChoices(run) {
    const r = rng(run.seed * 31 + run.battle * 977);
    const pool = UPGRADES.filter((u) => !(run.upgrades.includes(u.id) && u.id !== 'team_hp' && u.id !== 'collide'));
    const out = [];
    while (out.length < 3 && pool.length) out.push(pool.splice(Math.floor(r() * pool.length), 1)[0]);
    return out;
  }

  function applyUpgrade(run, id) {
    const m = run.mods; run.upgrades.push(id);
    if (id === 'h_push2') m.pushDist = 2;
    if (id === 'h_atk') m.hAtk += 1;
    if (id === 'g_guard') m.guardAmt = 5;
    if (id === 'g_hp') { run.party.g.maxhp += 4; run.party.g.hp += 4; }
    if (id === 'c_stun') m.chainStun = true;
    if (id === 'collide') m.collide += 1;
    if (id === 'b_dmg') m.bombDmg += 2;
    if (id === 'b_cd') m.bombCd -= 1;
    if (id === 'team_hp') for (const k of ALLY_ORDER) { run.party[k].maxhp += 2; run.party[k].hp += 2; }
    if (id === 'res') m.resStart += 2;
  }

  // 戰鬥之間：回復 40%，倒下的角色以 40% 復活
  function restBetween(run) {
    for (const k of ALLY_ORDER) {
      const p = run.party[k];
      p.hp = Math.min(p.maxhp, Math.max(p.hp, 0) + Math.ceil(p.maxhp * 0.4));
    }
  }

  // ---------- 戰鬥 ----------
  function spawn(s, type, r, c) {
    const d = ENEMY_DEF[type];
    s.typeCount[type] = (s.typeCount[type] || 0) + 1;
    const tag = type === 'boss' ? '' : String.fromCharCode(64 + s.typeCount[type]);
    const e = { id: 'e' + s.nextId++, type, name: d.name + tag, hp: d.hp, maxhp: d.hp, armor: d.armor, spd: d.spd,
                row: r, col: c, tick: 0, charging: false, slamRow: r, stun: false, intent: null, immovable: !!d.immovable };
    s.enemies.push(e);
    return e;
  }

  function newBattle(run) {
    const n = run.battle;
    const s = { battle: n, title: BATTLES[n - 1].name, turn: 1, allies: [], enemies: [], bombs: [], res: Math.min(RES_MAX, run.mods.resStart),
                nextId: 1, typeCount: {}, result: null, mods: clone(run.mods) };
    for (const id of ALLY_ORDER) {
      const d = ALLY_DEF[id], p = run.party[id];
      s.allies.push({ id, name: d.name, hp: p.hp, maxhp: p.maxhp, spd: d.spd, row: ALLY_START[id][0], col: ALLY_START[id][1], cd: 0, guard: 0, alive: p.hp > 0 });
    }
    for (const [t, r, c] of BATTLES[n - 1].enemies) spawn(s, t, r, c);
    computeIntents(s);
    return s;
  }

  function rowWithMostAllies(s) {
    let best = 0, bestN = -1;
    for (let r = 0; r < ROWS; r++) {
      const n = s.allies.filter((a) => a.alive && a.row === r).length;
      if (n > bestN) { best = r; bestN = n; }
    }
    return best;
  }

  function intentFor(s, e) {
    if (e.stun) return { k: 'stun' };
    switch (e.type) {
      case 'grunt': return e.col === 0 ? { k: 'melee', dmg: 2, row: e.row } : { k: 'advance' };
      case 'shield': return e.col === 0 ? { k: 'melee', dmg: 3, row: e.row } : { k: 'advance' };
      case 'archer': return e.col === 0 ? { k: 'retreat' } : { k: 'snipe', dmg: 2, row: e.row };
      case 'charger': return e.charging ? { k: 'slam', dmg: 5, row: e.row } : { k: 'charge', row: e.row };
      case 'summoner': return e.tick % 2 === 0 ? { k: 'summon' } : { k: 'snipe', dmg: 1, row: e.row };
      case 'boss': {
        const ph = e.tick % 3;
        if (ph === 0) return { k: 'charge', row: rowWithMostAllies(s) };
        if (ph === 1) return { k: 'slam', dmg: 6, row: e.slamRow };
        return { k: 'summon' };
      }
    }
    return { k: 'idle' };
  }
  function computeIntents(s) { for (const e of livingEnemies(s)) e.intent = intentFor(s, e); }

  function intentLabel(i) {
    if (!i) return '';
    switch (i.k) {
      case 'melee': return `⚔${i.dmg} 近戰`;
      case 'snipe': return `🏹${i.dmg} 射後排`;
      case 'advance': return '⇠ 前進';
      case 'retreat': return '⇢ 後撤';
      case 'charge': return `⚡蓄力→${ROW_NAME[i.row]}`;
      case 'slam': return `💥${i.dmg} 重擊${ROW_NAME[i.row]}`;
      case 'summon': return '✦ 召喚';
      case 'stun': return '💫 暈眩';
    }
    return '…';
  }

  function checkEnd(s) {
    if (!livingEnemies(s).length) s.result = 'win';
    else if (!livingAllies(s).length) s.result = 'lose';
    return s.result;
  }

  function addRes(s, n, ev, why) {
    const before = s.res; s.res = Math.min(RES_MAX, s.res + n);
    if (s.res !== before) ev.push({ t: 'res', v: s.res, add: s.res - before, why });
  }

  function hitEnemy(s, e, dmg, ev, opt = {}) {
    if (e.hp <= 0) return 0;
    const d = opt.pierce ? dmg : Math.max(0, dmg - e.armor);
    e.hp = Math.max(0, e.hp - d);
    ev.push({ t: 'dmg', id: e.id, amt: d, hp: e.hp, heavy: d >= 4 || !!opt.heavy, blocked: dmg - d });
    if (e.hp === 0) { ev.push({ t: 'death', id: e.id }); if (opt.collide) addRes(s, 1, ev, '撞擊擊倒'); }
    return d;
  }

  function hitAlly(s, a, dmg, ev, src) {
    if (!a.alive) return;
    const ab = Math.min(a.guard, dmg); a.guard -= ab;
    const d = dmg - ab;
    a.hp = Math.max(0, a.hp - d);
    ev.push({ t: 'dmg', id: a.id, amt: d, hp: a.hp, heavy: d >= 4, blocked: ab, src });
    if (a.hp === 0) { a.alive = false; ev.push({ t: 'death', id: a.id }); }
  }

  const collideDmg = (s) => 2 + s.mods.collide;

  function moveEnemy(e, col, ev) { ev.push({ t: 'move', id: e.id, side: 'enemy', row: e.row, col, from: e.col }); e.col = col; }

  function interrupt(e, ev) { if (e.charging) { e.charging = false; ev.push({ t: 'text', id: e.id, msg: '蓄力被打斷！' }); } }

  // 把一排敵人往後推 1 格（後方的先處理）
  function pushRowOnce(s, row, ev) {
    const list = livingEnemies(s).filter((e) => e.row === row).sort((a, b) => b.col - a.col);
    for (const e of list) {
      if (e.hp <= 0) continue;
      if (e.immovable) { ev.push({ t: 'text', id: e.id, msg: '不動如山' }); continue; }
      interrupt(e, ev);
      const nc = e.col + 1;
      if (nc >= ENEMY_COLS) {
        ev.push({ t: 'collide', a: e.id, wall: true });
        hitEnemy(s, e, collideDmg(s), ev, { pierce: true, heavy: true, collide: true });
        addRes(s, 1, ev, '撞牆');
      } else {
        const blocker = enemyAt(s, row, nc);
        if (blocker) {
          ev.push({ t: 'collide', a: e.id, b: blocker.id });
          hitEnemy(s, e, collideDmg(s), ev, { pierce: true, heavy: true, collide: true });
          hitEnemy(s, blocker, collideDmg(s), ev, { pierce: true, heavy: true, collide: true });
          addRes(s, 1, ev, '互撞');
        } else moveEnemy(e, nc, ev);
      }
    }
  }

  function pull(s, e, ev) {
    if (e.immovable) { ev.push({ t: 'text', id: e.id, msg: '拉不動！' }); return; }
    interrupt(e, ev);
    while (e.col > 0) {
      const blocker = enemyAt(s, e.row, e.col - 1);
      if (blocker) {
        ev.push({ t: 'collide', a: e.id, b: blocker.id });
        hitEnemy(s, e, collideDmg(s), ev, { pierce: true, heavy: true, collide: true });
        hitEnemy(s, blocker, collideDmg(s), ev, { pierce: true, heavy: true, collide: true });
        addRes(s, 1, ev, '互撞');
        break;
      }
      moveEnemy(e, e.col - 1, ev);
    }
    if (e.hp > 0) hitEnemy(s, e, 1, ev);
    if (e.hp > 0 && s.mods.chainStun) { e.stun = true; ev.push({ t: 'text', id: e.id, msg: '暈眩' }); }
  }

  function skillCd(s, id) { return ALLY_DEF[id].cd + (id === 'b' ? s.mods.bombCd : 0); }

  // 角色可做的行動與需要的目標
  function actionOptions(s, a) {
    const opts = [
      { act: 'attack', label: '普攻', desc: ALLY_DEF[a.id].atk, ok: true },
      { act: 'skill', label: a.cd > 0 ? `技能（冷卻 ${a.cd}）` : '技能', desc: ALLY_DEF[a.id].skill, ok: a.cd === 0 },
      { act: 'move', label: '移動', desc: '移到相鄰的空格（上下左右）', ok: true },
      { act: 'wait', label: '防禦', desc: '本回合獲得 2 點護盾', ok: true },
    ];
    if (a.id === 'h') opts.push({ act: 'ult', label: `大招（共鳴 ${s.res}/${RES_MAX}）`, desc: ALLY_DEF.h.ult, ok: s.res >= RES_MAX });
    return opts;
  }

  // 回傳可選目標（null = 不需要目標）
  function validTargets(s, a, act) {
    const out = [];
    if (act === 'attack' && a.id === 'b') { for (const e of livingEnemies(s)) out.push({ side: 'enemy', row: e.row, col: e.col }); return out; }
    if (act === 'skill') {
      if (a.id === 'h') { for (let r = 0; r < ROWS; r++) for (let c = 0; c < ENEMY_COLS; c++) out.push({ side: 'enemy', row: r, col: c, rowPick: true }); return out; }
      if (a.id === 'g') { for (const o of livingAllies(s)) if (o.id !== a.id) out.push({ side: 'ally', row: o.row, col: o.col }); return out; }
      if (a.id === 'c') { for (const e of livingEnemies(s)) out.push({ side: 'enemy', row: e.row, col: e.col }); return out; }
      if (a.id === 'b') { for (let r = 0; r < ROWS; r++) for (let c = 0; c < ENEMY_COLS; c++) out.push({ side: 'enemy', row: r, col: c }); return out; }
    }
    if (act === 'move') {
      for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const r = a.row + dr, c = a.col + dc;
        if (r >= 0 && r < ROWS && c >= 0 && c < ALLY_COLS && !allyAt(s, r, c)) out.push({ side: 'ally', row: r, col: c });
      }
      return out;
    }
    return null;
  }

  function planLabel(s, id, p) {
    if (!p) return '（未下指令）';
    const a = unitById(s, id);
    const t = p.target;
    switch (p.act) {
      case 'attack': return id === 'b' ? `投擲 → ${(enemyAt(s, t.row, t.col) || {}).name || '該格'}` : '普攻';
      case 'skill':
        if (id === 'h') return `音波推擊 → ${ROW_NAME[t.row]}`;
        if (id === 'g') return `守護換位 ↔ ${(allyAt(s, t.row, t.col) || {}).name || '隊友'}`;
        if (id === 'c') return `拉擊 → ${(enemyAt(s, t.row, t.col) || {}).name || '該格'}`;
        if (id === 'b') return `預埋炸彈 → ${ROW_NAME[t.row]}第 ${t.col + 1} 列`;
        break;
      case 'move': return `移動 → ${ROW_NAME[t.row]}${t.col === 1 ? '前' : '後'}`;
      case 'wait': return '防禦';
      case 'ult': return '大招：終幕・晴天協奏';
    }
    return a ? a.name : '';
  }

  // 行動順序：守護換位最優先；其餘依速度；同速我方先
  function actionOrder(s, plan) {
    const actors = [];
    ALLY_ORDER.forEach((id, i) => {
      const a = unitById(s, id);
      if (a && a.alive && plan[id]) {
        const pri = (id === 'g' && plan[id].act === 'skill') ? 100 : a.spd;
        actors.push({ side: 'ally', id, pri, idx: i });
      }
    });
    livingEnemies(s).forEach((e, i) => actors.push({ side: 'enemy', id: e.id, pri: e.spd, idx: 10 + i }));
    actors.sort((x, y) => y.pri - x.pri || (x.side === 'ally' ? -1 : 1) - (y.side === 'ally' ? -1 : 1) || x.idx - y.idx);
    return actors;
  }

  function allyAct(s, a, p, ev) {
    const t = p.target;
    ev.push({ t: 'act', id: a.id, side: 'ally', label: planLabel(s, a.id, p) });
    switch (p.act) {
      case 'attack': {
        if (a.id === 'b') { const e = enemyAt(s, t.row, t.col); if (e) hitEnemy(s, e, 2, ev); else ev.push({ t: 'miss', id: a.id, msg: '目標已離開' }); break; }
        if (a.id === 'g') { const e = enemyAt(s, a.row, 0); if (e) hitEnemy(s, e, 3, ev, { heavy: true }); else ev.push({ t: 'miss', id: a.id, msg: '第 1 列沒有敵人' }); break; }
        const e = frontEnemy(s, a.row);
        if (e) hitEnemy(s, e, a.id === 'h' ? 1 + s.mods.hAtk : 2, ev); else ev.push({ t: 'miss', id: a.id, msg: '這排沒有敵人' });
        break;
      }
      case 'skill': {
        a.cd = skillCd(s, a.id) + 1;
        if (a.id === 'h') {
          for (const e of livingEnemies(s).filter((e) => e.row === t.row)) hitEnemy(s, e, 1, ev);
          for (let i = 0; i < s.mods.pushDist; i++) pushRowOnce(s, t.row, ev);
        } else if (a.id === 'g') {
          const o = allyAt(s, t.row, t.col);
          if (o) {
            const [r, c] = [a.row, a.col];
            ev.push({ t: 'move', id: a.id, side: 'ally', row: o.row, col: o.col });
            ev.push({ t: 'move', id: o.id, side: 'ally', row: r, col: c });
            a.row = o.row; a.col = o.col; o.row = r; o.col = c;
          }
          a.guard += s.mods.guardAmt; ev.push({ t: 'guard', id: a.id, v: a.guard });
        } else if (a.id === 'c') {
          const e = enemyAt(s, t.row, t.col);
          if (e) pull(s, e, ev); else ev.push({ t: 'miss', id: a.id, msg: '目標已離開' });
        } else if (a.id === 'b') {
          s.bombs.push({ row: t.row, col: t.col, timer: 1 });
          ev.push({ t: 'bombSet', row: t.row, col: t.col });
        }
        break;
      }
      case 'move': {
        if (!allyAt(s, t.row, t.col)) { ev.push({ t: 'move', id: a.id, side: 'ally', row: t.row, col: t.col }); a.row = t.row; a.col = t.col; }
        else ev.push({ t: 'miss', id: a.id, msg: '位置被佔' });
        break;
      }
      case 'wait': a.guard += 2; ev.push({ t: 'guard', id: a.id, v: a.guard }); break;
      case 'ult': {
        s.res = 0; ev.push({ t: 'ult', id: a.id }); ev.push({ t: 'res', v: 0, add: 0 });
        for (const e of livingEnemies(s)) hitEnemy(s, e, 2, ev, { pierce: true });
        for (let r = 0; r < ROWS; r++) pushRowOnce(s, r, ev);
        break;
      }
    }
  }

  function enemyAct(s, e, ev) {
    const i = e.intent || { k: 'idle' };
    ev.push({ t: 'act', id: e.id, side: 'enemy', label: intentLabel(i) });
    if (e.stun) { e.stun = false; ev.push({ t: 'miss', id: e.id, msg: '暈眩中，無法行動' }); return; }
    switch (i.k) {
      case 'advance':
        if (e.col > 0 && !enemyAt(s, e.row, e.col - 1)) moveEnemy(e, e.col - 1, ev); else ev.push({ t: 'miss', id: e.id, msg: '前方受阻' });
        break;
      case 'retreat':
        if (e.col < ENEMY_COLS - 1 && !enemyAt(s, e.row, e.col + 1)) moveEnemy(e, e.col + 1, ev); else ev.push({ t: 'miss', id: e.id, msg: '後方受阻' });
        break;
      case 'melee': {
        if (e.col !== 0) { ev.push({ t: 'miss', id: e.id, msg: '被推離前線，攻擊落空' }); addRes(s, 1, ev, '破解攻擊'); break; }
        const a = frontAlly(s, e.row);
        if (a) hitAlly(s, a, i.dmg, ev, e.id); else { ev.push({ t: 'miss', id: e.id, msg: '這排沒有目標' }); addRes(s, 1, ev, '閃避'); }
        break;
      }
      case 'snipe': {
        if (e.type === 'archer' && e.col === 0) { ev.push({ t: 'miss', id: e.id, msg: '近身無法射擊' }); addRes(s, 1, ev, '破解攻擊'); break; }
        const a = backAlly(s, e.row);
        if (a) hitAlly(s, a, i.dmg, ev, e.id); else { ev.push({ t: 'miss', id: e.id, msg: '這排沒有目標' }); addRes(s, 1, ev, '閃避'); }
        break;
      }
      case 'charge': e.charging = true; e.slamRow = i.row; ev.push({ t: 'text', id: e.id, msg: `蓄力中（下回合重擊${ROW_NAME[i.row]}）` }); break;
      case 'slam': {
        if (!e.charging) { ev.push({ t: 'miss', id: e.id, msg: '蓄力已被打斷' }); break; }
        e.charging = false;
        const targets = s.allies.filter((a) => a.alive && a.row === i.row);
        ev.push({ t: 'slam', id: e.id, row: i.row });
        if (!targets.length) { ev.push({ t: 'miss', id: e.id, msg: '整排撲空' }); addRes(s, 2, ev, '閃避重擊'); }
        for (const a of targets) hitAlly(s, a, i.dmg, ev, e.id);
        break;
      }
      case 'summon': {
        const order = [e.row, ...[0, 1, 2].filter((r) => r !== e.row)];
        let done = false;
        for (const r of order) { for (let c = 0; c < ENEMY_COLS && !done; c++) if (!enemyAt(s, r, c)) { const n = spawn(s, 'grunt', r, c); n.intent = { k: 'idle' }; ev.push({ t: 'summon', id: e.id, unit: clone(n) }); done = true; } if (done) break; }
        if (!done) ev.push({ t: 'miss', id: e.id, msg: '沒有空位' });
        break;
      }
    }
    e.tick++;
  }

  // 結算一回合：純函式，不修改 s0
  function resolveTurn(s0, plan) {
    const s = clone(s0), ev = [];
    for (const a of s.allies) a.guard = 0;
    for (const actor of actionOrder(s, plan)) {
      if (s.result) break;
      const u = unitById(s, actor.id);
      if (actor.side === 'ally') { if (!u.alive) continue; allyAct(s, u, plan[actor.id], ev); }
      else { if (u.hp <= 0 || u.intent?.k === 'idle') continue; enemyAct(s, u, ev); }
      checkEnd(s);
    }
    if (!s.result) {
      // 炸彈：上回合放的在這回合結束爆炸
      const keep = [];
      for (const b of s.bombs) {
        if (b.timer <= 0) {
          ev.push({ t: 'boom', row: b.row, col: b.col });
          let hits = 0;
          for (const e of livingEnemies(s)) if (Math.abs(e.row - b.row) <= 1 && Math.abs(e.col - b.col) <= 1) { hitEnemy(s, e, 4 + s.mods.bombDmg, ev, { pierce: true, heavy: true }); hits++; }
          if (hits >= 2) addRes(s, 2, ev, '炸到多名敵人');
        } else { b.timer--; keep.push(b); }
      }
      s.bombs = keep;
      checkEnd(s);
    }
    for (const a of s.allies) { a.cd = Math.max(0, a.cd - 1); a.guard = 0; }
    if (!s.result) { s.turn++; computeIntents(s); }
    return { s, ev };
  }

  // 預覽摘要：每個單位 HP 變化與倒下
  function summarize(s0, res) {
    const out = [];
    for (const u of [...s0.allies, ...s0.enemies]) {
      const before = u.hp, after = (unitById(res.s, u.id) || {}).hp;
      if (after === undefined || (u.alive === false) || before <= 0) continue;
      if (after !== before) out.push({ id: u.id, name: u.name, ally: !!ALLY_DEF[u.id], before, after, dead: after === 0 });
    }
    for (const e of res.s.enemies) if (!s0.enemies.find((x) => x.id === e.id)) out.push({ id: e.id, name: e.name, ally: false, summoned: true });
    const misses = res.ev.filter((x) => x.t === 'miss').map((x) => ({ name: (unitById(res.s, x.id) || {}).name, msg: x.msg }));
    return { changes: out, misses, res: res.s.res, result: res.s.result };
  }

  root.Core = { ROWS, ALLY_COLS, ENEMY_COLS, RES_MAX, ROW_NAME, ALLY_DEF, ALLY_ORDER, ENEMY_DEF, BATTLES, UPGRADES,
    clone, newRun, newBattle, upgradeChoices, applyUpgrade, restBetween, resolveTurn, actionOptions, validTargets,
    planLabel, actionOrder, intentLabel, summarize, allyAt, enemyAt, unitById, livingEnemies, livingAllies };
})(typeof window !== 'undefined' ? window : globalThis);
