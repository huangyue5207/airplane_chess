// 飞行棋规则引擎
// 来源：改编自 PlayBox (https://github.com/yzfly/playbox)，MIT License
// Copyright (c) 2026 PlayBox contributors
// 本文件在原引擎基础上做了整理与少量增强，遵循 MIT 协议保留原始版权声明。
//
// 棋盘：15x15 十字盘，四色，每色 4 架飞机
// 棋子进度 prog：
//   -1     停机坪（机场里的 4 个机位）
//    0     起飞区（机场里的待飞位，掷 6 后停这里，下一次掷骰才进外圈）
//  1..51   外圈（顺时针 52 格）
//  52..56  终点通道
//   57     到达终点
(function (root) {
  'use strict';

  // 方位（与参考图一致）：0 左上黄 / 1 右上蓝 / 2 右下绿 / 3 左下红。
  // 颜色跟着 BASE 下标走，所以只改这张表就能换方位，跳格/捷径的相位不受影响
  // （跳格判定用的是 prog % 4，各家自己的颜色下标恒等于 p）。
  var COLORS = ['yellow', 'blue', 'green', 'red'];
  var COLOR_NAMES = ['黄', '蓝', '绿', '红'];
  var FINISH = 57;
  var LAST_TRACK = 51;
  var LAUNCH = 0;
  var JUMP = 4;
  var FLY_FROM = 18;
  var FLY_TO = 30;

  // 外圈 52 格坐标（顺时针，单位：格）
  var TRACK = (function () {
    var t = [];
    for (var x = 1; x <= 5; x++) t.push([x, 6]);
    for (var y = 5; y >= 0; y--) t.push([6, y]);
    t.push([7, 0]);
    for (var y2 = 0; y2 <= 5; y2++) t.push([8, y2]);
    for (var x2 = 9; x2 <= 14; x2++) t.push([x2, 6]);
    t.push([14, 7]);
    for (var x3 = 14; x3 >= 9; x3--) t.push([x3, 8]);
    for (var y3 = 9; y3 <= 14; y3++) t.push([8, y3]);
    t.push([7, 14]);
    for (var y4 = 14; y4 >= 9; y4--) t.push([6, y4]);
    for (var x4 = 5; x4 >= 0; x4--) t.push([x4, 8]);
    t.push([0, 7]);
    t.push([0, 6]);
    return t;
  })();

  // prog（1..51）→ 外圈 52 格的序号
  var abs = function (p, prog) { return (13 * p + prog - 1 + 52) % 52; };

  // 第 p 家进度 prog 所在格坐标（停机坪、起飞区、终点由渲染层单独处理）
  function cellOf(p, prog) {
    if (prog >= 1 && prog <= LAST_TRACK) return TRACK[abs(p, prog)];
    if (prog > LAST_TRACK && prog < FINISH) {
      var base = TRACK[abs(p, LAST_TRACK)];
      var dx = Math.sign(7 - base[0]);
      var dy = Math.sign(7 - base[1]);
      var k = prog - LAST_TRACK;
      return [base[0] + dx * k, base[1] + dy * k];
    }
    return [7, 7];
  }

  // 外圈配色：整圈旋转一格，于是每家出发格是"上一家"的颜色（红方从绿格出发），
  // 下一格才是自家颜色，之后黄、蓝、绿循环。计算式：红方 prog 1..4 = 绿红黄蓝。
  // 【必须同步】跳跃格/飞行格的进度判定要跟着平移一位（prog ≡ 2 mod 4），
  // 否则会出现"红飞机跳到绿格上还能跳"这种配色与规则错位的问题。
  var START_STRIDE = 13;
  var isStartCell = function (i) { return i % START_STRIDE === 0; };
  var JUMP_PHASE = 2;                       // prog ≡ 2 (mod 4) 的格子才是自家颜色 = 跳格
  var trackColor = function (i) { return (i + 3) % 4; };

  function newGame(seats) {
    // seats: 每家 'human' | 'ai' | null(不参加)
    var first = 0;
    for (var i = 0; i < seats.length; i++) { if (seats[i]) { first = i; break; } }
    return {
      seats: seats.slice(),
      turn: first,
      dice: 0,
      sixes: 0,
      winner: -1,
      rank: [],
      pieces: [[-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]],
      // 卡在敌方迭子上的飞机：下一次掷骰必须先走它（掷 6 时自动走的就是这架）
      stuck: [[false, false, false, false], [false, false, false, false],
              [false, false, false, false], [false, false, false, false]],
      missStreak: [0, 0, 0, 0],
      log: []
    };
  }

  // 掷骰。带"开局防挫败"：全部飞机都在机场时，连续掷不出 6 会逐步提高概率，
  // 避免玩家连着七八个回合都起不了飞。所有人（含 AI）规则一致，保证公平。
  function rollDice(g, p) {
    var allHome = true;
    for (var i = 0; i < g.pieces[p].length; i++) {
      if (g.pieces[p][i] !== -1) { allHome = false; break; }
    }
    var miss = g.missStreak[p] || 0;
    var sixChance = 1 / 6;
    if (allHome) {
      // 第 1、2 次：略高于标准概率；第 3 次起线性拉升，最高 0.76
      sixChance = miss >= 2 ? Math.min(0.76, 0.40 + (miss - 2) * 0.13) : 0.24;
    }
    var v = Math.random() < sixChance ? 6 : 1 + Math.floor(Math.random() * 5);

    if (allHome && v !== 6) g.missStreak[p] = miss + 1;
    else g.missStreak[p] = 0;

    g.dice = v;
    return v;
  }

  function movable(g, p, dice) {
    // 卡在敌方迭子上的飞机，本回合只能走它（传统规则的「下次掷骰自动走这架」）
    if (g.stuck) {
      for (var s = 0; s < g.pieces[p].length; s++) {
        if (g.stuck[p][s] && g.pieces[p][s] !== -1 && g.pieces[p][s] !== FINISH) return [s];
      }
    }
    var out = [];
    for (var i = 0; i < g.pieces[p].length; i++) {
      var prog = g.pieces[p][i];
      if (prog === FINISH) continue;
      if (prog === -1) {
        if (dice === 6) out.push(i);
        continue;
      }
      out.push(i);
    }
    return out;
  }

  // ---------- 迭子（同色飞机同格 ≥2 架）与阻挡 ----------
  // 规则对齐传统飞行棋的「迭机」，四条判定：
  //   (a) 正好停在迭子上        → 撞机，迭子全部 + 自己 一起回机场
  //   (b) 掷 6 且距离 < 6       → 停在迭子上面，下次掷骰必须先走这架（不撞机）
  //   (c) 其它点数且距离 < 点数 → 不能在迭子上飞过，走到迭子格后倒退剩余步数
  //   (d) 自己的迭子不阻挡，可以自由穿过和落上

  // 某格（外圈绝对序号 a）上的敌方飞机列表
  function enemiesAt(g, p, a) {
    var out = [];
    for (var op = 0; op < g.pieces.length; op++) {
      if (op === p || !g.seats[op]) continue;
      var arr = g.pieces[op];
      for (var j = 0; j < arr.length; j++) {
        var pr = arr[j];
        if (pr >= 1 && pr <= LAST_TRACK && abs(op, pr) === a) out.push([op, j]);
      }
    }
    return out;
  }

  // 该格是否有敌方迭子（同一家的 ≥2 架才算，混色各一架不算）
  function enemyStackAt(g, p, a) {
    var out = [];
    var bySeat = {};
    for (var op = 0; op < g.pieces.length; op++) {
      if (op === p || !g.seats[op]) continue;
      var arr = g.pieces[op];
      for (var j = 0; j < arr.length; j++) {
        var pr = arr[j];
        if (pr >= 1 && pr <= LAST_TRACK && abs(op, pr) === a) {
          out.push([op, j]);
          bySeat[op] = (bySeat[op] || 0) + 1;
        }
      }
    }
    for (var k in bySeat) { if (bySeat[k] >= 2) return out; }
    return null;
  }

  // 计算移动结果（不修改原局面）：返回路径与撞回的子
  function plan(g, p, i, dice) {
    var start = g.pieces[p][i];
    var steps = [];
    var bumps = [];
    var r = {
      from: start, to: start, steps: steps, bumps: bumps,
      jumped: false, flew: false,
      blocked: false,       // 被敌方迭子挡住，剩余步数后退
      stuck: false,         // 掷 6 卡在敌方迭子上
      selfBack: false,      // 撞上迭子，自己也被打回机场
      jumpBlocked: false,   // 跳跃路线上有敌方迭子，跳跃失效
      flyBlocked: false     // 捷径落点有敌方迭子，改走外圈
    };

    if (start === -1) {
      // 停机坪 → 起飞区：起飞本身不消耗点数，飞机停在待飞位上，
      // 等下一次掷骰才从起飞区滑进外圈第 1 格。
      r.to = LAUNCH;
      steps.push(LAUNCH);
      return r;
    }

    var prog = start;
    var remain = dice;
    var dir = 1;
    var halted = false;

    while (remain > 0) {
      var np = prog + dir;
      // 越过终点则掉头（终点反弹，和原来一致）
      if (dir > 0 && np > FINISH) { dir = -1; np = prog - 1; }

      if (np >= 1 && np <= LAST_TRACK) {
        var st = enemyStackAt(g, p, abs(p, np));
        if (st) {
          if (remain === 1) {
            // (a) 正好落在迭子上：撞机，双方全部回机场
            prog = np; steps.push(np); remain--;
            for (var b0 = 0; b0 < st.length; b0++) bumps.push(st[b0]);
            r.selfBack = true;
            halted = true;
            break;
          }
          if (dice === 6) {
            // (b) 6 点：停在迭子上面，下次掷骰必须先走这架
            prog = np; steps.push(np); remain--;
            r.stuck = true;
            halted = true;
            break;
          }
          // (c) 其它点数：走到迭子格，再倒退剩余步数（退不出去就停在出发格）
          prog = np; steps.push(np);
          var back = remain - 1;
          for (var b1 = 0; b1 < back; b1++) {
            prog -= 1;
            if (prog < 1) { prog = 1; steps.push(prog); break; }
            steps.push(prog);
          }
          r.blocked = true;
          halted = true;
          break;
        }
      }

      prog = np;
      steps.push(prog);
      remain--;
    }

    r.to = prog;
    if (halted) return r;                     // 撞迭子 / 卡住 / 被挡：都不再跳格
    if (prog < 1 || prog > LAST_TRACK) return r;   // 进通道或终点，不触发跳格

    // 落点判定：单架吃掉，迭子同归于尽
    var seenBump = {};
    var settle = function (q) {
      if (q < 1 || q > LAST_TRACK) return false;
      var e = enemiesAt(g, p, abs(p, q));
      if (!e.length) return false;
      for (var m = 0; m < e.length; m++) {
        var bk = e[m].join(',');
        if (!seenBump[bk]) { seenBump[bk] = 1; bumps.push(e[m]); }
      }
      if (e.length >= 2) { r.selfBack = true; return true; }
      return false;
    };
    if (settle(prog)) return r;

    // 跳格：落点是自家颜色格才跳。路线（中间格，不含落点）有敌方迭子则失效
    if (!(prog >= JUMP_PHASE && (prog - JUMP_PHASE) % 4 === 0)) return r;

    var routeClear = function (from, to) {
      for (var q = from + 1; q < to; q++) {
        if (q < 1 || q > LAST_TRACK) continue;
        if (enemyStackAt(g, p, abs(p, q))) return false;
      }
      return true;
    };

    if (prog === FLY_FROM) {
      // 捷径（18 → 30）：落点有敌方迭子就不能穿越，改走外圈
      if (enemyStackAt(g, p, abs(p, FLY_TO))) {
        r.flyBlocked = true;
        if (prog + JUMP <= LAST_TRACK && routeClear(prog, prog + JUMP)) {
          prog += JUMP; steps.push(prog); r.jumped = true;
          settle(prog);
        } else {
          r.jumpBlocked = true;
        }
      } else {
        prog = FLY_TO; steps.push(prog); r.flew = true;
        settle(prog);
      }
    } else if (prog + JUMP <= LAST_TRACK) {
      if (routeClear(prog, prog + JUMP)) {
        prog += JUMP; steps.push(prog); r.jumped = true;
        if (!settle(prog) && prog === FLY_FROM) {
          // 跳到捷径入口，照常穿虚线
          if (enemyStackAt(g, p, abs(p, FLY_TO))) { r.flyBlocked = true; }
          else { prog = FLY_TO; steps.push(prog); r.flew = true; settle(prog); }
        }
      } else {
        r.jumpBlocked = true;
      }
    }

    r.to = prog;
    return r;
  }

  function apply(g, p, i, dice) {
    var r = plan(g, p, i, dice);
    // 撞上敌方迭子 → 自己也回机场
    g.pieces[p][i] = r.selfBack ? -1 : r.to;
    for (var b = 0; b < r.bumps.length; b++) {
      g.pieces[r.bumps[b][0]][r.bumps[b][1]] = -1;
    }

    // 卡在敌方迭子上的标记：只有这一架，且本回合只清本家的
    if (!g.stuck) {
      g.stuck = [[false, false, false, false], [false, false, false, false],
                 [false, false, false, false], [false, false, false, false]];
    }
    for (var q = 0; q < g.stuck[p].length; q++) g.stuck[p][q] = false;
    if (r.stuck && g.pieces[p][i] >= 1 && g.pieces[p][i] <= LAST_TRACK) g.stuck[p][i] = true;

    var allHome = true;
    for (var k = 0; k < g.pieces[p].length; k++) {
      if (g.pieces[p][k] !== FINISH) { allHome = false; break; }
    }
    if (allHome && g.rank.indexOf(p) === -1) {
      g.rank.push(p);
      if (g.winner < 0) g.winner = p;
    }
    return r;
  }

  // 掷骰后轮转：6 点可再掷一次（连续三次 6 则结束本轮）
  function nextTurn(g, dice) {
    var active = [];
    for (var i = 0; i < g.seats.length; i++) {
      if (g.seats[i] && g.rank.indexOf(i) === -1) active.push(i);
    }
    if (active.length <= 1) return false;
    if (dice === 6 && g.sixes < 2 && g.rank.indexOf(g.turn) === -1) {
      g.sixes++;
      return true;
    }
    g.sixes = 0;
    var t = g.turn;
    do { t = (t + 1) % 4; } while (!g.seats[t] || g.rank.indexOf(t) !== -1);
    g.turn = t;
    return true;
  }

  // AI：到达 > 撞子 > 起飞 > 跳/飞 > 进终点通道 > 避险 > 前进
  function aiChoose(g, p, dice) {
    var opts = movable(g, p, dice);
    if (!opts.length) return -1;
    var best = opts[0];
    var bestV = -Infinity;
    for (var oi = 0; oi < opts.length; oi++) {
      var i = opts[oi];
      var r = plan(g, p, i, dice);
      var v = 0;
      if (r.to === FINISH) v += 1000;
      v += r.bumps.length * 600;
      // 撞上敌方迭子是同归于尽：吃掉对面 2 架，自己这架也回机场
      if (r.selfBack) v -= 900;
      // 被迭子挡住要倒退，等于白走甚至倒退
      if (r.blocked) v -= 180;
      // 卡在迭子上：位置停住了，下回合还被拴着
      if (r.stuck) v -= 140;
      if (r.flyBlocked) v -= 70;
      if (r.jumpBlocked) v -= 50;
      if (r.from === -1) v += 450;
      if (r.from === LAUNCH) v += 520;   // 待飞区里的飞机优先送出去，否则会一直堆着不走
      if (r.flew) v += 300; else if (r.jumped) v += 150;
      if (r.from >= 1 && r.from <= LAST_TRACK && r.to > LAST_TRACK) v += 250;
      v += (r.to - Math.max(r.from, LAUNCH)) * 3;
      if (r.to >= 1 && r.to <= LAST_TRACK) v -= danger(g, p, r.to) * 120;
      if (r.from >= 1 && r.from <= LAST_TRACK) v += danger(g, p, r.from) * 80;
      v += Math.random() * 5;
      if (v > bestV) { bestV = v; best = i; }
    }
    return best;
  }

  // 有多少敌子在身后 1..6 格内
  function danger(g, p, prog) {
    if (prog < 1 || prog > LAST_TRACK) return 0;
    var a = abs(p, prog);
    var n = 0;
    for (var op = 0; op < g.pieces.length; op++) {
      if (op === p || !g.seats[op]) continue;
      var arr = g.pieces[op];
      for (var j = 0; j < arr.length; j++) {
        var pr = arr[j];
        if (pr >= 1 && pr <= LAST_TRACK) {
          var d = (a - abs(op, pr) + 52) % 52;
          if (d >= 1 && d <= 6) n++;
        }
      }
    }
    return n;
  }

  function finishedCount(g, p) {
    var n = 0;
    for (var i = 0; i < g.pieces[p].length; i++) if (g.pieces[p][i] === FINISH) n++;
    return n;
  }

  root.AirplaneEngine = {
    COLORS: COLORS,
    COLOR_NAMES: COLOR_NAMES,
    TRACK: TRACK,
    FINISH: FINISH,
    LAST_TRACK: LAST_TRACK,
    LAUNCH: LAUNCH,
    FLY_FROM: FLY_FROM,
    FLY_TO: FLY_TO,
    abs: abs,
    cellOf: cellOf,
    trackColor: trackColor,
    isStartCell: isStartCell,
    JUMP_PHASE: JUMP_PHASE,
    newGame: newGame,
    rollDice: rollDice,
    movable: movable,
    plan: plan,
    apply: apply,
    nextTurn: nextTurn,
    aiChoose: aiChoose,
    danger: danger,
    finishedCount: finishedCount
  };
})(typeof GameGlobal !== 'undefined' ? GameGlobal : (typeof globalThis !== 'undefined' ? globalThis : this));
