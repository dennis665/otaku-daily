// 🌦️ 像素晴音（天氣分頁上方的小人）：24×24 一格一色，用程式一格一格畫成 SVG（不用圖片、沒有漸層）
// 參考「天氣公仔小工具」的作法：身體只畫一次，每種天氣只換「姿勢＋表情＋配件」三層，手臂同一個零件左右鏡射
// HarunePix.svg(造型) → SVG 字串、HarunePix.bg(造型) → 背景色；造型：idle sunny cloudy fog rain later storm snow night
(() => {
  // 色盤：輪廓深紫灰、櫻花粉頭髮（深一階）、天青藍髮尾、膚色、白（耳機、外套、襪子）、腮紅、琥珀金（髮夾、領巾）、粉紫（水手領）、天藍（裙子，深一階＝褶子）
  const PAL = {
    K: '#2a2340', P: '#ff7eb6', p: '#e8619e', B: '#5ee7ff', S: '#ffe4d4', W: '#ffffff', w: '#d8d4ea',
    R: '#ff9fbf', Y: '#ffd200', V: '#df9fff', C: '#7ccdf2', c: '#4fa9d6', E: '#c98a00', M: '#e0607a',
  };
  // 身體（每種天氣都同一個）：24 欄 × 24 列，「.」＝透明
  const BODY = [
    '.....KK..........KK.....',
    '....KWRK........KRWK....',
    '....KWRKKKKKKKKKKRWK....',
    '....KWWPPPPPPPPPPWWK....',
    '...KPPPPPPPPPPPPPPPPK...',
    '..KPPPPPPPPPPPPPPYPPPK..',
    '..KPPPPPPPPPPPPPYYYPPK..',
    '..KPPPPSSSPSSPSSSPYPPK..',
    '..KPPPSSSSSSSSSSSSPPPK..',
    '..KPPPSSSSSSSSSSSSPPPK..',
    '..KPPPSSSSSSSSSSSSPPPK..',
    '..KPPpSSSSSSSSSSSSpPPK..',
    '..KPPpSSSSSSSSSSSSpPPK..',
    '..KPPBKSSSSSSSSSSKBPPK..',
    '..KPPBKKKKSSSSKKKKBPPK..',
    '..KBBKWWVVYYYYVVWWKBBK..',
    '...KBKWWVVVYYVVVWWKBK...',
    '....KKWWWVVYYVVWWWKK....',
    '......KWWWWWWWWWWK......',
    '......KCCCCCCCCCCK......',
    '.....KCcCCcCCcCCcCK.....',
    '....KWWWWWWWWWWWWWWK....',
    '.......KWWK..KWWK.......',
    '......KRRRK..KRRRK......',
  ];
  // 手臂零件（左手；右手＝左右鏡射 23−x）：[x, y, 色]
  const ARM_DOWN = [
    [3, 15, 'K'], [4, 15, 'W'], [5, 15, 'W'],
    [3, 16, 'K'], [4, 16, 'W'], [5, 16, 'W'],
    [3, 17, 'K'], [4, 17, 'R'], [5, 17, 'K'],
    [3, 18, 'K'], [4, 18, 'S'], [5, 18, 'K'],
    [4, 19, 'K'],
  ];
  const ARM_UP = [
    [1, 8, 'K'], [2, 8, 'K'],
    [0, 9, 'K'], [1, 9, 'S'], [2, 9, 'S'], [3, 9, 'K'],
    [0, 10, 'K'], [1, 10, 'R'], [2, 10, 'R'], [3, 10, 'K'],
    [0, 11, 'K'], [1, 11, 'W'], [2, 11, 'W'], [3, 11, 'K'],
    [1, 12, 'K'], [2, 12, 'W'], [3, 12, 'W'], [4, 12, 'K'],
    [1, 13, 'K'], [2, 13, 'W'], [3, 13, 'W'], [4, 13, 'K'],
    [2, 14, 'K'], [3, 14, 'W'], [4, 14, 'W'], [5, 14, 'K'],
    [3, 15, 'K'], [4, 15, 'W'], [5, 15, 'W'],
    [3, 16, 'K'], [4, 16, 'K'], [5, 16, 'W'],
  ];
  const mirror = (part) => part.map(([x, y, col]) => [23 - x, y, col]);

  // 表情（疊在臉上）：左眼畫好，右眼鏡射
  const half = (pts) => pts.concat(mirror(pts));
  const FACES = {
    open: half([[8, 9, 'K'], [9, 9, 'K'], [8, 10, 'E'], [9, 10, 'K']]).concat([[11, 12, 'M'], [12, 12, 'M']]),
    smile: half([[7, 10, 'K'], [8, 9, 'K'], [9, 9, 'K'], [10, 10, 'K']]).concat([[10, 12, 'K'], [11, 13, 'M'], [12, 13, 'M'], [13, 12, 'K']]),
    cross: half([[7, 9, 'K'], [9, 9, 'K'], [8, 10, 'K'], [7, 11, 'K'], [9, 11, 'K']]).concat([[11, 12, 'K'], [12, 12, 'K']]),
    sleep: half([[7, 10, 'K'], [8, 11, 'K'], [9, 11, 'K'], [10, 10, 'K']]).concat([[11, 12, 'M']]),
  };
  const BLUSH = half([[6, 11, 'R'], [7, 11, 'R']]);

  // ---------- 配件 ----------
  const px = [];
  const add = (x, y, col) => px.push([x, y, col]);
  const row = (y, x0, x1, col) => { for (let x = x0; x <= x1; x += 1) add(x, y, col); };
  function sun(cx, cy) {
    [[-1, 1], [-2, 2], [-2, 2], [-2, 2], [-1, 1]].forEach(([a, b], i) => row(cy - 2 + i, cx + a, cx + b, 'Y'));
    [[cx, cy - 4], [cx, cy + 4], [cx - 4, cy], [cx + 4, cy], [cx - 3, cy - 3], [cx + 3, cy - 3], [cx - 3, cy + 3], [cx + 3, cy + 3]].forEach(([x, y]) => add(x, y, 'Y'));
  }
  function cloud(x, y, fill = 'w') {
    row(y, x + 2, x + 5, 'K');
    add(x + 1, y + 1, 'K'); row(y + 1, x + 2, x + 5, fill); add(x + 6, y + 1, 'K'); add(x + 7, y + 1, 'K');
    add(x, y + 2, 'K'); row(y + 2, x + 1, x + 7, fill); add(x + 8, y + 2, 'K');
    add(x, y + 3, 'K'); row(y + 3, x + 1, x + 7, fill); add(x + 8, y + 3, 'K');
    row(y + 4, x + 1, x + 7, 'K');
  }
  function umbrella() {   // 紅傘撐在頭上，傘柄握在右手（鏡射的舉手）
    row(-6, 9, 17, 'K');
    add(7, -5, 'K'); add(8, -5, 'K'); row(-5, 9, 17, 'U'); add(18, -5, 'K'); add(19, -5, 'K');
    add(5, -4, 'K'); add(6, -4, 'K'); row(-4, 7, 19, 'U'); add(13, -4, 'u'); add(9, -4, 'u'); add(17, -4, 'u'); add(20, -4, 'K'); add(21, -4, 'K');
    add(4, -3, 'K'); row(-3, 5, 21, 'U'); add(9, -3, 'u'); add(13, -3, 'u'); add(17, -3, 'u'); add(22, -3, 'K');
    row(-2, 4, 22, 'K');
    for (let y = -1; y <= 8; y += 1) add(21, y, 'H');
  }
  function drops(list) { list.forEach(([x, y]) => { add(x, y, 'D'); add(x, y + 1, 'D'); }); }
  function flakes(list) { list.forEach(([x, y]) => { add(x, y, 'F'); add(x - 1, y + 1, 'F'); add(x + 1, y + 1, 'F'); add(x, y + 1, 'F'); add(x, y + 2, 'F'); }); }
  function beanie() {   // 毛帽蓋住耳機
    add(11, -2, 'W'); add(12, -2, 'W'); add(11, -1, 'W'); add(12, -1, 'W');
    row(0, 7, 16, 'K');
    add(5, 1, 'K'); add(6, 1, 'K'); row(1, 7, 16, 'U'); add(17, 1, 'K'); add(18, 1, 'K');
    add(4, 2, 'K'); row(2, 5, 18, 'U'); add(19, 2, 'K');
    add(3, 3, 'K'); row(3, 4, 19, 'U'); add(20, 3, 'K');
    add(3, 4, 'K'); row(4, 4, 19, 'W'); add(20, 4, 'K');
    [6, 9, 12, 15, 18].forEach((x) => add(x, 2, 'u'));
  }
  function moon(x, y) {
    row(y, x + 1, x + 2, 'L'); add(x, y + 1, 'L'); add(x + 1, y + 1, 'L'); add(x, y + 2, 'L'); add(x + 1, y + 2, 'L');
    add(x, y + 3, 'L'); add(x + 1, y + 3, 'L'); add(x + 2, y + 3, 'L'); row(y + 4, x + 1, x + 3, 'L');
  }
  function bolt(x, y) {
    [[x + 2, y], [x + 3, y], [x + 1, y + 1], [x + 2, y + 1], [x, y + 2], [x + 1, y + 2], [x + 2, y + 2], [x + 3, y + 2],
      [x + 2, y + 3], [x + 1, y + 4], [x, y + 5]].forEach(([a, b]) => add(a, b, 'Y'));
  }

  // 每種天氣：背景、姿勢（左、右手）、表情、配件、身體是否變灰
  const LOOKS = {
    idle: { bg: '#e8f1ff', arms: ['down', 'up'], face: 'smile' },
    sunny: { bg: '#dcefff', arms: ['up', 'up'], face: 'smile', acc: () => sun(24, -3) },
    cloudy: { bg: '#e6e9f2', arms: ['down', 'down'], face: 'open', acc: () => cloud(18, -6) },
    fog: { bg: '#e9ebef', arms: ['down', 'down'], face: 'open', acc: () => cloud(18, -6), fog: true },
    rain: { bg: '#d6e4f5', arms: ['down', 'up'], face: 'open', acc: () => { umbrella(); drops([[-2, 2], [0, 7], [-3, 12], [25, 3], [26, 11], [-1, 18], [25, 17]]); } },
    later: { bg: '#dde8f6', arms: ['down', 'up'], face: 'open', acc: umbrella },
    storm: { bg: '#cfd3dd', arms: ['down', 'down'], face: 'cross', gray: true, acc: () => { bolt(21, -6); drops([[-2, 1], [0, 8], [-3, 14], [25, 6], [26, 13], [24, 19]]); } },
    snow: { bg: '#e3effb', arms: ['down', 'down'], face: 'smile', acc: () => { beanie(); flakes([[-2, 0], [25, 2], [-3, 10], [26, 12], [-1, 18], [25, 19]]); } },
    night: { bg: '#1f2347', arms: ['down', 'down'], face: 'sleep', acc: () => { moon(22, -6); [[0, -4], [4, -6], [-2, 6], [26, 6], [25, 15], [-3, 15]].forEach(([x, y]) => add(x, y, 'L')); } },
  };
  const EXTRA = { U: '#e2725b', u: '#bf5a45', H: '#6b4a3a', D: '#4f95e8', F: '#7fb5ff', L: '#ffe9a6' };

  const OX = 5; const OY = 7; const W = 34; const H = 32;   // 畫布：角色往右下移，留位置給配件
  function rects(list, pal) {
    return list.map(([x, y, col]) => {
      const fill = pal[col] || EXTRA[col];
      const X = x + OX; const Y = y + OY;
      if (!fill || X < 0 || Y < 0 || X >= W || Y >= H) return '';
      return `<rect x="${X}" y="${Y}" width="1.02" height="1.02" fill="${fill}"/>`;
    }).join('');
  }
  const GRAY = Object.fromEntries(Object.entries(PAL).map(([k, v]) => {
    const n = parseInt(v.slice(1), 16);
    const g = Math.round(((n >> 16) & 255) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11);
    const m = (c) => Math.round(c * 0.35 + g * 0.65);
    return [k, `rgb(${m((n >> 16) & 255)},${m((n >> 8) & 255)},${m(n & 255)})`];
  }));

  function svg(state) {
    const look = LOOKS[state] || LOOKS.idle;
    const pal = look.gray ? GRAY : PAL;
    const body = [];
    BODY.forEach((line, y) => [...line].forEach((col, x) => { if (col !== '.') body.push([x, y, col]); }));
    const arm = (kind) => (kind === 'up' ? ARM_UP : ARM_DOWN);
    const arms = arm(look.arms[0]).concat(mirror(arm(look.arms[1])));
    px.length = 0;
    if (look.acc) look.acc();
    const back = px.filter(([, , c]) => c === 'L' && state === 'night');
    const front = px.filter((p) => !back.includes(p));
    const fog = look.fog ? [18, 21, 24].map((y) => `<rect x="0" y="${y + OY}" width="${W}" height="1" fill="#fff" opacity=".75"/>`).join('') : '';
    return `<svg class="hp-svg" viewBox="0 0 ${W} ${H}" shape-rendering="crispEdges" aria-hidden="true">`
      + rects(back, PAL)
      + `<g class="hp-body">${rects(body, pal)}${rects(arms, pal)}${rects(look.face === 'cross' ? [] : BLUSH, pal)}${rects(FACES[look.face], pal)}</g>`
      + rects(front, PAL) + fog + '</svg>';
  }
  const bg = (state) => (LOOKS[state] || LOOKS.idle).bg;
  window.HarunePix = { svg, bg, states: Object.keys(LOOKS) };
})();
