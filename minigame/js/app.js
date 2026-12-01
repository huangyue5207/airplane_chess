// 游戏主逻辑：场景状态机、匹配流程、骰子与走子动画、AI 回合、点击处理、特效
(function (root) {
  'use strict';

  var P = root.AirplanePlatform;
  var E = root.AirplaneEngine;
  var R = root.AirplaneRender;
  var A = root.AirplaneAudio;

  // 对手昵称池：每局随机取，不重复
  var NICKS = [
    '风过无痕', '橘子汽水', '夜航船', '云端漫步', '机长小林',
    '柠檬不酸', '晚风信使', '凌晨三点', '奶茶三分糖', '摸鱼选手',
    '天空之城', '不吃香菜', '阿伟', '小飞侠', '路口卖瓜的',
    '半糖去冰', '一颗小行星', '会飞的猪', '随便玩玩', '老张来了',
    '周末不加班', '北方的狼', '追风少年', '一只小羊', '沉默是金'
  ];

  var state = {
    scene: 'menu',
    game: null,
    phase: 'idle',
    dice: 0,
    anim: null,
    pickable: null,
    tip: '',
    tipUntil: 0,
    banner: null,
    fx: [],
    flyers: [],
    shake: 0,
    players: null,
    match: null,
    humans: 0,
    spots: null,
    // 大厅只保留两个入口：单机模式 / 同屏对战
    menu: [
      { key: 'solo', label: '单机模式', hint: '选择 1 对 1 或 4 人对局' },
      { key: 'local', label: '同屏对战', hint: '2-4 人共用一台手机' }
    ],
    // 单机模式的人数选择
    soloModes: [
      { label: '1 对 1', hint: '红蓝对决 · 约 3 分钟', seats: ['human', null, 'ai', null] },
      { label: '4 人对局', hint: '四方混战 · 约 5 分钟', seats: ['human', 'ai', 'ai', 'ai'] }
    ],
    // 同屏对战的人数（2-4）
    localCount: 2,
    muted: false,
    bgmOn: true,
    // 暂停：冻结回合流程（AI 计时、骰子动画、走子动画都停住）
    paused: false,
    pauseStart: 0,
    freezeAt: 0
  };

  // 同屏人数 → 座位：2 人取红蓝对角，3 人取红黄蓝，4 人全上
  function localSeats(n) {
    var order = n <= 2 ? [0, 2] : (n === 3 ? [0, 1, 2] : [0, 1, 2, 3]);
    var seats = [null, null, null, null];
    for (var i = 0; i < order.length; i++) seats[order[i]] = 'human';
    return seats;
  }

  var token = 0;
  var lastTs = 0;

  // ---------- 可暂停的等待 ----------
  //
  // 回合流程是一长串 await sleep()：AI 思考、骰子滚动、每格走子。
  // 暂停不能靠"打断"，否则恢复后要么卡在中途，要么整回合重来（玩家已经
  // 掷出的点数就变了）。这里把每一段等待拆成可挂起的计时器：暂停时把
  // 续跑函数存进 pauseGate，恢复时统一放行，剩余时间原样续上。

  var pauseGate = [];

  function sleep(ms) {
    return new Promise(function (resolve) {
      var remain = ms;
      var last = Date.now();

      function step() {
        var t = Date.now();
        remain -= t - last;
        last = t;
        if (remain <= 0) { resolve(); return; }
        if (state.paused) { pauseGate.push(step); return; }
        setTimeout(step, Math.min(remain, 40));
      }

      step();
    });
  }

  function flushGate() {
    var q = pauseGate;
    pauseGate = [];
    for (var i = 0; i < q.length; i++) q[i]();
  }

  function dropGate() {
    pauseGate = [];
  }

  function rnd(a, b) { return a + Math.random() * (b - a); }

  function showTip(msg, ms) {
    state.tip = msg;
    state.tipUntil = Date.now() + (ms || 1600);
  }

  function showBanner(text, sub, color, dur) {
    state.banner = {
      text: text,
      sub: sub || '',
      color: color || '#fff',
      start: Date.now(),
      dur: dur || 1100
    };
  }

  function isHuman(p) {
    return state.game && state.game.seats[p] === 'human';
  }

  function pname(p) {
    if (state.players && state.players[p]) return state.players[p].name;
    return E.COLOR_NAMES[p] + '方';
  }

  function posOf(p, i, prog) {
    var c = R.pieceAt(p, i, prog);
    return { x: R.LAYOUT.boardX + c[0] * R.LAYOUT.u, y: R.LAYOUT.boardY + c[1] * R.LAYOUT.u };
  }

  // ---------- 特效 ----------

  function burst(x, y, color, n, power) {
    for (var i = 0; i < n; i++) {
      var a = Math.random() * Math.PI * 2;
      var sp = power * (0.35 + Math.random() * 0.95);
      state.fx.push({
        type: 'dot',
        x: x, y: y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        r: 1.4 + Math.random() * 2.8,
        life: 0.42 + Math.random() * 0.5,
        max: 0.92,
        color: color
      });
    }
  }

  function ring(x, y, color, r1, life) {
    state.fx.push({
      type: 'ring',
      x: x, y: y,
      r0: 5,
      r1: r1 || 34,
      life: life || 0.5,
      max: life || 0.5,
      color: color
    });
  }

  function updateFx(dt) {
    var arr = state.fx;
    for (var i = arr.length - 1; i >= 0; i--) {
      var q = arr[i];
      q.life -= dt;
      if (q.life <= 0) { arr.splice(i, 1); continue; }
      if (q.type === 'ring') continue;
      q.x += q.vx * dt;
      q.y += q.vy * dt;
      q.vy += 210 * dt;
      q.vx *= 0.985;
      q.vy *= 0.985;
    }

    var fl = state.flyers;
    var now = Date.now();
    for (var j = fl.length - 1; j >= 0; j--) {
      if (now - fl[j].start > fl[j].dur + 60) fl.splice(j, 1);
    }

    if (state.shake > 0.15) state.shake *= Math.pow(0.012, dt);
    else state.shake = 0;
  }

  // ---------- 玩家与匹配 ----------

  function buildPlayers(seats, humans) {
    var pool = NICKS.slice();
    var out = [null, null, null, null];
    for (var i = 0; i < 4; i++) {
      if (!seats[i]) continue;
      if (humans > 1) {
        out[i] = { name: E.COLOR_NAMES[i] + '方', tag: '' };
      } else if (seats[i] === 'human') {
        out[i] = { name: '你', tag: '' };
      } else {
        var k = Math.floor(Math.random() * pool.length);
        var nm = pool.splice(k, 1)[0];
        out[i] = { name: nm, tag: '' };
      }
    }
    return out;
  }

  // 进入对局（无匹配页）：同屏多人走这里
  function startGame(seats, players) {
    token++;
    state.humans = seats.filter(function (s) { return s === 'human'; }).length;
    state.players = players || buildPlayers(seats, state.humans);
    state.game = E.newGame(seats);
    state.scene = 'game';
    state.match = null;
    state.anim = null;
    state.pickable = null;
    state.dice = 0;
    state.fx = [];
    state.flyers = [];
    state.shake = 0;
    state.banner = null;
    startTurn();
  }

  // 匹配页：含 AI 的模式先走一遍拟真匹配
  function beginMatch(seats) {
    token++;
    var t = token;
    state.humans = seats.filter(function (s) { return s === 'human'; }).length;
    var players = buildPlayers(seats, state.humans);

    // 同屏多人不需要匹配，直接开
    if (state.humans > 1) {
      startGame(seats, players);
      return;
    }

    var slots = [];
    for (var i = 0; i < 4; i++) {
      if (!seats[i]) continue;
      slots.push({
        seat: i,
        name: players[i].name,
        joined: false,
        at: 0,
        tag: slots.length === 0 ? '房主' : '已加入'
      });
    }

    state.game = null;
    state.phase = 'idle';
    state.players = players;
    state.fx = [];
    state.flyers = [];
    state.match = {
      title: slots.length + ' 人对局',
      room: String(100000 + Math.floor(Math.random() * 899999)),
      slots: slots,
      status: '正在匹配对手',
      ready: false
    };
    state.scene = 'matching';

    // 自己立刻进房
    slots[0].joined = true;
    slots[0].at = Date.now();

    var delay = 260;
    for (var n = 1; n < slots.length; n++) {
      delay += rnd(340, 900);
      (function (idx, at) {
        setTimeout(function () {
          if (t !== token || !state.match) return;
          var s = state.match.slots[idx];
          s.joined = true;
          s.at = Date.now();
          P.vibrate(true);
        }, at);
      })(n, delay);
    }

    var allAt = delay + 700;
    setTimeout(function () {
      if (t !== token || !state.match) return;
      state.match.ready = true;
      state.match.status = '匹配完成';
    }, allAt);

    setTimeout(function () {
      if (t !== token) return;
      startGame(seats, players);
    }, allAt + 780);
  }

  // ---------- 回合 ----------

  function startTurn() {
    var g = state.game;
    state.phase = 'roll';
    state.dice = 0;
    state.pickable = null;
    state.anim = null;

    if (!isHuman(g.turn)) {
      var t = token;
      // 拟人思考时间：多数 0.6-1.4s，偶尔犹豫 2.0-2.9s
      var wait = Math.random() < 0.1 ? rnd(2000, 2900) : rnd(600, 1400);
      sleep(wait).then(function () {
        if (t === token && state.phase === 'roll') roll();
      });
    }
  }

  async function roll() {
    if (state.phase !== 'roll') return;
    var g = state.game;
    var t = token;
    state.phase = 'rolling';
    state.pickable = null;

    var p = g.turn;
    var human = isHuman(p);

    // 先定结果，再播滚动动画，避免"动画结束才随机"造成的不自然
    var value = E.rollDice(g, p);

    if (!human) {
      // 电脑的操作节奏：掷骰前的轻微停顿
      await sleep(rnd(80, 220));
      if (t !== token) return;
    }

    var spins = human ? 8 : 7;
    for (var k = 0; k < spins; k++) {
      state.dice = 1 + Math.floor(Math.random() * 6);
      await sleep(human ? 46 : rnd(40, 62));
      if (t !== token) return;
    }

    state.dice = value;
    P.vibrate(true);
    A.sfx('dice');

    // 6 点：轻特效
    if (value === 6) {
      var d = R.LAYOUT.dice;
      ring(d.x + d.size / 2, d.y + d.size / 2, R.COL[p], 46, 0.45);
    }

    var opts = E.movable(g, p, value);

    // 上一回合卡在敌方叠子上的飞机：本回合只能走它
    var stuckAt = -1;
    if (g.stuck) {
      for (var si = 0; si < g.pieces[p].length; si++) {
        if (g.stuck[p][si]) { stuckAt = si; break; }
      }
    }
    if (stuckAt >= 0 && human && opts.length === 1 && opts[0] === stuckAt) {
      showTip('卡在叠子上，本回合只能走这架', 1900);
    }

    if (!opts.length) {
      showTip('掷出 ' + value + '，没有可走的飞机', 1400);
      await sleep(human ? 820 : rnd(700, 1100));
      if (t !== token) return;
      endMove();
      return;
    }

    // 人类玩家且有多个不同选择时，等待点选
    var same = true;
    for (var oi = 1; oi < opts.length; oi++) {
      if (g.pieces[p][opts[oi]] !== g.pieces[p][opts[0]]) { same = false; break; }
    }

    if (human && !(opts.length === 1 || same)) {
      state.phase = 'pick';
      var map = {};
      for (var mi = 0; mi < opts.length; mi++) map[p + ':' + opts[mi]] = true;
      state.pickable = map;
      showTip('掷出 ' + value + '，选择一架飞机', 2200);
      return;
    }

    // 电脑"看着棋盘思考一下"再动手
    await sleep(human ? 170 : rnd(260, 620));
    if (t !== token) return;

    var choice = human ? opts[0] : E.aiChoose(g, p, value);
    doMove(choice);
  }

  function stepSpec(prev, next, first) {
    // 停机坪 → 起飞区：只是贴地滑进待飞位，还没离地
    if (first && prev === -1) return { dur: 520, lift: 0.85, ease: 'inout' };
    // 起飞区 → 外圈：这一跳才是真正拉起来
    if (first && prev === 0) return { dur: 520, lift: 2.6, ease: 'inout' };
    var d = Math.abs(next - prev);
    if (d <= 1) return { dur: 118, lift: 0.45, ease: 'linear' };
    if (d <= 6) return { dur: 265, lift: 1.7, ease: 'inout' };
    return { dur: 450, lift: 2.7, ease: 'inout' };
  }

  async function doMove(i) {
    if (state.phase !== 'pick' && state.phase !== 'roll' && state.phase !== 'rolling') return;
    var g = state.game;
    var t = token;
    var p = g.turn;
    state.phase = 'anim';
    state.pickable = null;

    var r = E.plan(g, p, i, state.dice);
    var toPad = r.from === -1;      // 从停机坪滑进起飞区
    var takeoff = r.from === 0;     // 从起飞区真正进入外圈

    if (toPad) {
      var st = posOf(p, i, -1);
      ring(st.x, st.y, R.COL[p], 34, 0.5);
      showBanner('进入起飞区', isHuman(p) ? '下一回合升空' : pname(p), R.COL[p], 950);
    }

    if (takeoff) {
      var st2 = posOf(p, i, 0);
      ring(st2.x, st2.y, R.COL[p], 40, 0.55);
      burst(st2.x, st2.y, R.COL[p], 10, 90);
      A.sfx('takeoff');
      showBanner('起飞', isHuman(p) ? '' : pname(p), R.COL[p], 900);
    }

    var prev = r.from;
    for (var si = 0; si < r.steps.length; si++) {
      var next = r.steps[si];
      var spec = stepSpec(prev, next, si === 0);
      // 声音：单格走子敲一下，跳跃/捷径用飞行的whoosh
      if (!(si === 0 && (prev === -1 || prev === 0))) {
        A.sfx(spec.dur >= 200 ? 'takeoff' : 'step');
      }
      state.anim = {
        p: p, i: i,
        prev: prev, prog: next,
        start: Date.now(),
        dur: spec.dur,
        lift: spec.lift,
        ease: spec.ease,
        // 目标点就是起飞区中心，直线滑过去即可
        via: null
      };
      await sleep(spec.dur);
      if (t !== token) return;
      prev = next;
    }

    state.anim = null;

    // 落地位置（击落特效要在 apply 之前取敌方坐标）
    var landPos = posOf(p, i, r.to);
    var bumpInfo = [];
    for (var bi = 0; bi < r.bumps.length; bi++) {
      var ep = r.bumps[bi][0];
      var ej = r.bumps[bi][1];
      bumpInfo.push({ p: ep, i: ej, from: posOf(ep, ej, g.pieces[ep][ej]) });
    }

    E.apply(g, p, i, state.dice);

    if (r.selfBack) {
      // 撞上敌方迭子：叠子全部 + 自己 一起回机场
      ring(landPos.x, landPos.y, '#fff', 52, 0.5);
      burst(landPos.x, landPos.y, '#ffd166', 14, 190);
      burst(landPos.x, landPos.y, R.COL[p], 10, 140);
      state.shake = 12;
      P.vibrate(false);
      A.sfx('bump');

      for (var bj0 = 0; bj0 < bumpInfo.length; bj0++) {
        var home0 = posOf(bumpInfo[bj0].p, bumpInfo[bj0].i, -1);
        state.flyers.push({
          p: bumpInfo[bj0].p,
          fromX: bumpInfo[bj0].from.x,
          fromY: bumpInfo[bj0].from.y,
          toX: home0.x,
          toY: home0.y,
          start: Date.now(),
          dur: 620
        });
      }
      // 自己也跟着飞回去
      var selfHome = posOf(p, i, -1);
      state.flyers.push({
        p: p,
        fromX: landPos.x,
        fromY: landPos.y,
        toX: selfHome.x,
        toY: selfHome.y,
        start: Date.now() + 90,
        dur: 640
      });

      showBanner('撞上叠子！', isHuman(p) ? '双方全部回营' : pname(p) + ' 与叠子同归于尽', '#ffd166', 1650);
    } else if (r.bumps.length) {
      // 击落：爆炸 + 震屏 + 敌机返航
      ring(landPos.x, landPos.y, '#fff', 52, 0.5);
      burst(landPos.x, landPos.y, '#ffd166', 14, 190);
      burst(landPos.x, landPos.y, R.COL[p], 10, 140);
      state.shake = 11;
      P.vibrate(false);
      A.sfx('bump');

      for (var bj = 0; bj < bumpInfo.length; bj++) {
        var home = posOf(bumpInfo[bj].p, bumpInfo[bj].i, -1);
        state.flyers.push({
          p: bumpInfo[bj].p,
          fromX: bumpInfo[bj].from.x,
          fromY: bumpInfo[bj].from.y,
          toX: home.x,
          toY: home.y,
          start: Date.now(),
          dur: 620
        });
      }

      var subTxt;
      if (isHuman(bumpInfo[0].p)) subTxt = '你的飞机被送回机场';
      else subTxt = pname(bumpInfo[0].p) + ' 的飞机回营';
      showBanner('击落！', subTxt, '#ffd166', 1500);
    } else if (r.stuck) {
      // 掷 6 压在敌方迭子上：下回合必须先走这架
      ring(landPos.x, landPos.y, '#ffd166', 42, 0.5);
      showBanner('卡在叠子上', isHuman(p) ? '下一回合必须先走这架' : pname(p) + ' 卡住了', '#ffd166', 1500);
    } else if (r.blocked) {
      showBanner('被叠子挡住', isHuman(p) ? '剩余步数原路后退' : pname(p) + ' 被挡住', '#98a5b8', 1350);
    } else if (r.flyBlocked) {
      showBanner('捷径被堵住', isHuman(p) ? '敌方叠子占着落点，改走外圈' : pname(p) + ' 绕行', '#98a5b8', 1450);
    } else if (r.flew) {
      ring(landPos.x, landPos.y, R.COL[p], 44, 0.5);
      burst(landPos.x, landPos.y, R.COL[p], 8, 100);
      showBanner('飞行捷径', '直飞对岸', R.COL[p], 1200);
    } else if (r.jumped) {
      ring(landPos.x, landPos.y, R.COL[p], 38, 0.4);
      showBanner('跳跃', '同色格前进 4 格', R.COL[p], 1050);
    } else if (r.jumpBlocked) {
      showBanner('跳跃失效', isHuman(p) ? '路线上有敌方叠子' : pname(p) + ' 的跳跃被挡', '#98a5b8', 1200);
    } else if (r.to === E.FINISH) {
      ring(landPos.x, landPos.y, '#ffe08a', 58, 0.7);
      burst(landPos.x, landPos.y, '#ffe08a', 18, 170);
      state.shake = 5;
      A.sfx('arrive');
      showBanner('抵达终点', isHuman(p) ? '一架飞机安全归位' : pname(p) + ' 一架飞机归位', '#ffe08a', 1400);
    }

    // 电脑走完不会立刻结束回合，留一点"人"的反应时间
    await sleep(isHuman(p) ? 300 : rnd(220, 560));
    if (t !== token) return;
    endMove();
  }

  function endMove() {
    var g = state.game;
    if (!g) return;

    if (g.winner >= 0) {
      state.phase = 'over';
      state.scene = 'over';
      var wt = token;
      setTimeout(function () {
        if (wt !== token) return;
        A.sfx('win');
      }, 420);
      return;
    }

    var prev = g.turn;
    E.nextTurn(g, state.dice);
    if (g.turn === prev) {
      showTip(pname(prev) + '掷出 6，再掷一次', 1300);
    }
    startTurn();
  }

  function inRect(x, y, rx, ry, rw, rh) {
    return x >= rx && x <= rx + rw && y >= ry && y <= ry + rh;
  }

  // ---------- 暂停 / 重开 / 退出 ----------

  function pauseGame() {
    if (state.scene !== 'game' || state.paused) return;
    state.paused = true;
    state.pauseStart = Date.now();
    state.freezeAt = 0;          // 下一帧 frame 会记住冻结时刻
    A.sfx('tap');
    P.vibrate(true);
  }

  function resumeGame() {
    if (!state.paused) return;
    var dt = Date.now() - state.pauseStart;
    state.paused = false;
    state.pauseStart = 0;
    state.freezeAt = 0;
    // 动画与提示都以绝对时间为基准，整段平移回来才不会在恢复瞬间跳帧
    if (state.anim) state.anim.start += dt;
    if (state.banner) state.banner.start += dt;
    if (state.tipUntil) state.tipUntil += dt;
    for (var i = 0; i < state.flyers.length; i++) state.flyers[i].start += dt;
    A.sfx('tap');
    flushGate();
  }

  function restartGame() {
    if (!state.game) { quitToMenu(); return; }
    var seats = state.game.seats.slice();
    var players = state.players;
    state.paused = false;
    state.pauseStart = 0;
    state.freezeAt = 0;
    dropGate();
    startGame(seats, players);   // 内部 token++，挂着的旧流程自然作废
  }

  function quitToMenu() {
    token++;
    dropGate();
    state.paused = false;
    state.pauseStart = 0;
    state.freezeAt = 0;
    state.scene = 'menu';
    state.phase = 'idle';
    state.game = null;
    state.match = null;
    state.banner = null;
    state.anim = null;
    state.pickable = null;
    state.dice = 0;
    state.fx = [];
    state.flyers = [];
    state.shake = 0;
  }

  function pickPiece(x, y) {
    var g = state.game;
    if (!g || !state.spots) return -1;
    var best = -1;
    var bd = (R.LAYOUT.u * 0.95) * (R.LAYOUT.u * 0.95);

    for (var key in state.spots) {
      if (!Object.prototype.hasOwnProperty.call(state.spots, key)) continue;
      var list = state.spots[key];
      for (var n = 0; n < list.length; n++) {
        var s = list[n];
        if (s.p !== g.turn) continue;
        if (!state.pickable || !state.pickable[s.p + ':' + s.i]) continue;
        var dx = s.sx - x;
        var dy = s.sy - y;
        var d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = s.i; }
      }
    }
    return best;
  }

  function onTap(x, y) {
    A.unlock();

    // 声音开关（除对局界面外都可点）
    if (state.scene !== 'game') {
      var sc = R.LAYOUT.sound;
      if (inRect(x, y, sc.x - 22, sc.y - 22, 44, 44)) {
        state.muted = A.toggle();
        return;
      }
    }

    if (state.scene === 'menu') {
      // 首页提示条可点：背景音乐被关掉时，直接在这里开回来
      var mpl = R.LAYOUT.menuPill;
      if (state.bgmOn === false && !state.muted && inRect(x, y, mpl.x, mpl.y, mpl.w, mpl.h)) {
        state.bgmOn = A.setBgmOn(true);
        A.sfx('tap');
        return;
      }

      var startY = R.LAYOUT.menuStartY;
      for (var i = 0; i < state.menu.length; i++) {
        if (inRect(x, y, 50, startY + i * R.LAYOUT.menuItemH, 275, 74)) {
          A.sfx('tap');
          state.scene = state.menu[i].key === 'solo' ? 'solo' : 'local';
          return;
        }
      }
      return;
    }

    if (state.scene === 'solo') {
      var bt = R.LAYOUT.backTop;
      if (inRect(x, y, bt.x, bt.y, bt.w, bt.h)) { A.sfx('tap'); state.scene = 'menu'; return; }
      for (var j = 0; j < state.soloModes.length; j++) {
        if (inRect(x, y, 46, R.LAYOUT.soloStartY + j * R.LAYOUT.soloItemH, 283, 96)) {
          A.sfx('tap');
          beginMatch(state.soloModes[j].seats.slice());
          return;
        }
      }
      return;
    }

    if (state.scene === 'local') {
      var bt2 = R.LAYOUT.backTop;
      if (inRect(x, y, bt2.x, bt2.y, bt2.w, bt2.h)) { A.sfx('tap'); state.scene = 'menu'; return; }

      if (inRect(x, y, 76, 272, 58, 58)) {
        if (state.localCount > 2) { state.localCount--; P.vibrate(true); A.sfx('tap'); }
        return;
      }
      if (inRect(x, y, 241, 272, 58, 58)) {
        if (state.localCount < 4) { state.localCount++; P.vibrate(true); A.sfx('tap'); }
        return;
      }
      var sb = R.LAYOUT.localStart;
      if (inRect(x, y, sb.x, sb.y, sb.w, sb.h)) {
        A.sfx('tap');
        startGame(localSeats(state.localCount));
        return;
      }
      return;
    }

    if (state.scene === 'matching') return;

    if (state.scene === 'over') {
      var rb = R.LAYOUT.resultButton;
      if (inRect(x, y, rb.x, rb.y, rb.w, rb.h)) {
        A.sfx('tap');
        beginMatch(state.game.seats.slice());
        return;
      }
      var bk = R.LAYOUT.back;
      if (inRect(x, y, bk.x, bk.y, bk.w, bk.h)) {
        A.sfx('tap');
        token++;
        state.scene = 'menu';
        state.phase = 'idle';
        state.game = null;
        state.match = null;
        state.banner = null;
        state.fx = [];
        state.flyers = [];
        state.shake = 0;
      }
      return;
    }

    // 游戏中
    var g = state.game;
    if (!g) return;

    // 暂停面板打开时，只认面板上的三个按钮
    if (state.paused) {
      var pp = R.LAYOUT.pausePanel;
      for (var pi = 0; pi < 3; pi++) {
        if (inRect(x, y, pp.btnX, pp.btnTop + pi * pp.btnGap, pp.btnW, pp.btnH)) {
          if (pi === 0) resumeGame();
          else if (pi === 1) restartGame();
          else quitToMenu();
          return;
        }
      }
      return;
    }

    // 左上角暂停
    var pb = R.LAYOUT.pause;
    if (inRect(x, y, pb.x, pb.y, pb.w, pb.h)) { pauseGame(); return; }

    // 右上角背景音乐开关：只切 BGM，音效保留
    var mb = R.LAYOUT.music;
    if (inRect(x, y, mb.x, mb.y, mb.w, mb.h)) {
      state.bgmOn = A.toggleBgm();
      return;
    }

    if (state.phase === 'roll' && isHuman(g.turn)) {
      var bb = R.LAYOUT.button;
      var dd = R.LAYOUT.dice;
      var hitBtn = inRect(x, y, bb.x, bb.y, bb.w, bb.h);
      var hitDice = inRect(x, y, dd.x, dd.y, dd.size, dd.size);
      if (hitBtn || hitDice) { roll(); return; }
    }

    if (state.phase === 'pick') {
      var idx = pickPiece(x, y);
      if (idx >= 0) { A.sfx('tap'); doMove(idx); }
    }
  }

  var fpsSmooth = 0;

  function frame(ts) {
    var time = ts || Date.now();
    var ctx = P.ctx;
    if (!ctx) { P.raf(frame); return; }

    var dt = lastTs ? Math.min(0.06, (time - lastTs) / 1000) : 0.016;
    lastTs = time;

    // 暂停时冻结一切随时间推进的东西：粒子、震屏、呼吸/闪烁动画
    if (state.paused) {
      if (!state.freezeAt) state.freezeAt = time;
      dt = 0;
    } else {
      state.freezeAt = 0;
    }
    var vt = state.paused && state.freezeAt ? state.freezeAt : time;

    if (dt > 0) {
      updateFx(dt);
      fpsSmooth = fpsSmooth ? fpsSmooth * 0.9 + (1 / dt) * 0.1 : 1 / dt;
    }

    P.clear('#0b0d14');

    // 单帧绘制异常不能中断渲染循环，否则画面会永久卡死
    try {
      if (state.scene === 'menu') {
        R.drawMenu(ctx, state, vt);
      } else if (state.scene === 'solo') {
        R.drawSolo(ctx, state, vt);
      } else if (state.scene === 'local') {
        R.drawLocal(ctx, state, vt);
      } else if (state.scene === 'matching') {
        R.drawMatch(ctx, state, vt);
      } else if (state.scene === 'game') {
        R.drawBackground(ctx);

        // 震屏只作用于棋盘与棋子
        var sh = state.paused ? 0 : state.shake;
        ctx.save();
        if (sh > 0.3) {
          ctx.translate((Math.random() - 0.5) * sh, (Math.random() - 0.5) * sh);
        }
        R.drawBoard(ctx, state);
        R.drawBaseLabels(ctx, state);
        R.drawPieces(ctx, state, vt);
        R.drawEffects(ctx, state, vt);
        ctx.restore();

        R.drawHUD(ctx, state);
        R.drawDice(ctx, state);
        R.drawButton(ctx, state);
        R.drawBanner(ctx, state);
        R.drawTip(ctx, state);
        R.drawPauseBtn(ctx, state);
        R.drawMusicBtn(ctx, state);
        if (state.paused) R.drawPausePanel(ctx, state, vt);
      } else if (state.scene === 'over') {
        R.drawResult(ctx, state, vt);
      }

      // 调试浮层：控制台执行 GameGlobal.AIRPLANE_DEBUG = 1 打开（微信/浏览器通用）
      if (typeof AIRPLANE_DEBUG !== 'undefined' && AIRPLANE_DEBUG) {
        R.drawDebug(ctx, state, {
          fps: Math.round(fpsSmooth),
          w: P.W,
          h: P.H,
          dpr: P.W ? P.canvas.width / P.W : 1
        });
      }
    } catch (e) {
      if (typeof console !== 'undefined' && console.error) console.error('draw error:', e);
    }

    P.raf(frame);
  }

  function boot(canvas) {
    P.init(canvas);
    if (A) { A.init(); state.muted = A.muted; state.bgmOn = A.bgmOn; }

    // 顶部按钮避开刘海屏安全区
    var st = P.safeTop || 0;
    if (st > 0) {
      R.LAYOUT.backTop.y += st;
      R.LAYOUT.sound.y += st;
      R.LAYOUT.pause.y += st;
      R.LAYOUT.music.y += st;
    }

    // 切后台自动暂停：否则回来时 AI 可能已经把整局走完了
    if (P.isWX) {
      if (typeof wx !== 'undefined' && wx.onHide) {
        wx.onHide(function () {
          if (state.scene === 'game' && !state.paused) pauseGame();
        });
      }
    } else if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('visibilitychange', function () {
        if (document.hidden && state.scene === 'game' && !state.paused) pauseGame();
      });
    }

    P.onTap(onTap);
    P.raf(frame);
    // 浏览器调试入口：?demo=1 直接进入四人局
    if (!P.isWX && typeof location !== 'undefined' && location.search.indexOf('demo') >= 0) {
      setTimeout(function () { startGame(['human', 'ai', 'ai', 'ai']); }, 120);
    }
  }

  root.AirplaneApp = {
    boot: boot,
    state: state,
    startGame: startGame,
    beginMatch: beginMatch,
    localSeats: localSeats
  };
})(typeof GameGlobal !== 'undefined' ? GameGlobal : (typeof globalThis !== 'undefined' ? globalThis : this));
