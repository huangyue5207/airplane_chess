// 渲染层：棋盘、棋子、骰子、HUD、匹配页、菜单与结算界面、特效
// 全部绘制在 375x667 设计坐标系内（由 platform 层完成缩放）
(function (root) {
  'use strict';

  var E = root.AirplaneEngine;
  var A = root.AirplaneAudio;

  // 下标与 BASE 对齐：0 左上黄 / 1 右上蓝 / 2 右下绿 / 3 左下红
  var COL = ['#ffc53d', '#4f8cff', '#2ecc71', '#ff4d6d'];
  var COL_DARK = ['#b3861f', '#2f5cab', '#1f8f4e', '#b32b45'];
  var BG = '#0b0d14';
  var BOARD_BG = '#121826';
  var TEXT = '#eef1f8';
  var TEXT_DIM = '#8b93a8';

  var BOARD_X = 12;
  var BOARD_Y = 74;
  var BOARD_SIZE = 351;
  var U = BOARD_SIZE / 15;

  var BASE = [[0, 0], [9, 0], [9, 9], [0, 9]];
  var FIN = [[6.75, 7.5], [7.5, 6.75], [8.25, 7.5], [7.5, 8.25]];

  // 机场在角落 6×6 区块里居中：四周各留 BASE_INSET，机场边长 2*BASE_HALF = 5.4。
  // （曾经试过收小机场、靠外圈让出一格，视觉反而更松散，已改回 5.4 居中。）
  var BASE_INSET = 0.3;
  var BASE_HALF = (6 - 2 * BASE_INSET) / 2;          // 2.7
  var BASE_ORIGIN = BASE_INSET + BASE_HALF;          // 3，机场中心在区块内的坐标

  var LAYOUT = {
    boardX: BOARD_X,
    boardY: BOARD_Y,
    boardSize: BOARD_SIZE,
    u: U,
    dice: { x: 151, y: 458, size: 72 },
    button: { x: 88, y: 550, w: 199, h: 54 },
    strip: { y: 427, h: 25 },
    resultButton: { x: 88, y: 508, w: 199, h: 54 },
    back: { x: 137, y: 596, w: 101, h: 30 },
    backTop: { x: 18, y: 36, w: 82, h: 34 },
    menuPill: { x: 95, y: 256, w: 184, h: 24 },
    menuStartY: 292,
    menuItemH: 86,
    soloStartY: 234,
    soloItemH: 122,
    localStart: { x: 88, y: 430, w: 199, h: 54 },
    sound: { x: 334, y: 53, r: 17 },
    // 对局内的暂停入口与暂停面板
    pause: { x: 16, y: 15, w: 34, h: 34 },
    // 对局内的背景音乐开关（只管 BGM，音效不受影响）
    music: { x: 328, y: 14, w: 34, h: 34 },
    pausePanel: { x: 46, y: 170, w: 283, h: 290, btnX: 82, btnW: 211, btnH: 48, btnTop: 276, btnGap: 60 }
  };

  function rr(ctx, x, y, w, h, r) {
    var rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function alpha(hex, a) {
    var n = Math.round(a * 255).toString(16);
    if (n.length < 2) n = '0' + n;
    return hex + n;
  }

  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
  function easeOut(t) { return 1 - (1 - t) * (1 - t); }
  function easeInOut(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }

  // 第 p 家第 i 架飞机在格坐标（单位：格）
  // 机场内部共用一套"局部坐标"：原点在机场中心，+y 朝外（正对出口）。
  // 四个方向的机场都能用 TAKE_ANGLE 旋转复用同一份布局。
  var BASE_SLOTS = [
    [-1.15, -1.55], [1.15, -1.55],
    [-1.15, -0.20], [1.15, -0.20]
  ];
  // 待飞区：一条竖着的小跑道，主体留在机场边框内（边框是 BASE_HALF = 2.7）。
  // 底边压在边框线中心上，跑道不透明，把框线在跑道宽度内整段盖掉，
  // 看上去是"机场边界与跑道交叉、但不穿过跑道"，机场外沿也不再凸出一块。
  // 局部坐标：原点=机场中心，+y 朝外；出口格恒在 (-1.5, 3.5)。
  var PAD = { x: -1.45, y: 0, w: 0.96, h: 1.36 };
  PAD.y = BASE_HALF - PAD.h / 2;          // 2.02 → 底边正好落在 2.70 的框线上

  function baseToWorld(p, lx, ly) {
    var b = BASE[p];
    var a = TAKE_ANGLE[p];
    var c = Math.cos(a), s = Math.sin(a);
    return [b[0] + BASE_ORIGIN + lx * c - ly * s, b[1] + BASE_ORIGIN + lx * s + ly * c];
  }

  function padCenter(p) {
    return baseToWorld(p, PAD.x, PAD.y - 0.14);
  }

  function pieceAt(p, i, prog) {
    if (prog === -1) return baseToWorld(p, BASE_SLOTS[i][0], BASE_SLOTS[i][1]);
    if (prog === E.LAUNCH) return padCenter(p);
    if (prog === E.FINISH) return FIN[p];
    var c = E.cellOf(p, prog);
    return [c[0] + 0.5, c[1] + 0.5];
  }

  // 棋子半径：停机坪、外圈、终点通道一律 0.42U —— 从外圈到回家一路不变小
  // （通道格子只有 0.64 格宽，棋子会比它宽一点、探出两侧，这是用户要的效果：
  //  宁可压住通道边，也不要进了通道就突然缩一圈）；
  // 只有停在待飞跑道上时取 0.33U（跑道只有 0.96 格宽），
  // 落在中心终点时取 0.36U（对齐那块 0.34U 的落机位白圈，四家各一架不会堆成一坨）。
  function progRadius(prog) {
    if (prog === E.LAUNCH) return 0.33 * U;
    if (prog === E.FINISH) return 0.36 * U;
    return 0.42 * U;
  }

  // 飞机图形，r 为半径
  function plane(ctx, x, y, r, color) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(r / 10, r / 10);
    ctx.fillStyle = color || '#fff';
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(1.6, -3);
    ctx.lineTo(8, 1);
    ctx.lineTo(8, 3);
    ctx.lineTo(1.6, 1);
    ctx.lineTo(1.2, 5);
    ctx.lineTo(3.5, 7);
    ctx.lineTo(3.5, 8.3);
    ctx.lineTo(0, 7.4);
    ctx.lineTo(-3.5, 8.3);
    ctx.lineTo(-3.5, 7);
    ctx.lineTo(-1.2, 5);
    ctx.lineTo(-1.6, 1);
    ctx.lineTo(-8, 3);
    ctx.lineTo(-8, 1);
    ctx.lineTo(-1.6, -3);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawBackground(ctx) {
    var g = ctx.createLinearGradient(0, 0, 0, 667);
    g.addColorStop(0, '#0d1020');
    g.addColorStop(1, '#070910');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 375, 667);
    // 淡淡的星点，避免大面积纯色
    ctx.fillStyle = 'rgba(255,255,255,0.025)';
    for (var i = 0; i < 26; i++) {
      var x = (i * 137.5) % 375;
      var y = (i * 211.7) % 667;
      ctx.fillRect(x, y, 1.6, 1.6);
    }
  }

  // 机场朝向（下标与 BASE/COLORS 对齐：0 黄 / 1 蓝 / 2 绿 / 3 红）：
  // 黄朝下、蓝朝左、绿朝上、红朝右。
  // 四个出口在"以机场中心为原点、朝外为 +y"的局部坐标里都落在 (-1.5, 3.5)，旋转即可复用。
  var TAKE_ANGLE = [0, Math.PI / 2, Math.PI, Math.PI * 1.5];

  // 待飞区：机场内角的一条小跑道。
  // 沥青是不透明深灰，压在机场边框线上，把那一小段边框线盖断 ——
  // 这就是"边界与跑道交叉，但不穿过跑道"，同时机场外沿不会凸出任何东西。
  function drawLaunchPad(ctx, p, on) {
    var b = BASE[p];
    ctx.save();
    ctx.translate(BOARD_X + (b[0] + BASE_ORIGIN) * U, BOARD_Y + (b[1] + BASE_ORIGIN) * U);
    ctx.rotate(TAKE_ANGLE[p]);

    var x0 = PAD.x - PAD.w / 2;
    var y0 = PAD.y - PAD.h / 2;

    // 未参加的座位不画跑道：没有跑道就不用帮它把边框线盖断，
    // 也避免不透明沥青在空机场上留一块纯黑（2 人局里非常抢眼）
    if (!on) { ctx.restore(); return; }

    // 1. 沥青：不透明（要盖住边框线），掺一点本队色，避免四家机场各多一块死黑
    ctx.fillStyle = '#11161f';
    rr(ctx, x0 * U, y0 * U, PAD.w * U, PAD.h * U, U * 0.19);
    ctx.fill();
    ctx.fillStyle = alpha(COL[p], 0.12);
    rr(ctx, x0 * U, y0 * U, PAD.w * U, PAD.h * U, U * 0.19);
    ctx.fill();
    ctx.strokeStyle = alpha(COL[p], 0.46);
    ctx.lineWidth = Math.max(1, U * 0.05);
    ctx.stroke();

    // 2. 入口停止线：跑道上端一条粗白线。1× 下只有约 22×32px，
    //    斑马纹/中线一律挤成"图标"（竖条像文本对齐、横条像列表行），只留这一条
    ctx.fillStyle = alpha('#ffffff', 0.5);
    rr(ctx, (PAD.x - 0.26) * U, (y0 + 0.12) * U, 0.52 * U, 0.062 * U, U * 0.03);
    ctx.fill();

    // 3. 出口 chevron（路面导向标，不是实心三角——实心三角太像按钮）
    var ay = (y0 + PAD.h - 0.24) * U;
    var ty = (y0 + PAD.h - 0.05) * U;
    ctx.strokeStyle = alpha(COL[p], 0.94);
    ctx.lineWidth = U * 0.095;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo((PAD.x - 0.25) * U, ay);
    ctx.lineTo(PAD.x * U, ty);
    ctx.lineTo((PAD.x + 0.25) * U, ay);
    ctx.stroke();

    ctx.restore();
  }

  function drawBoard(ctx, state) {
    var g = state.game;
    // 棋盘底板
    ctx.fillStyle = BOARD_BG;
    rr(ctx, BOARD_X, BOARD_Y, BOARD_SIZE, BOARD_SIZE, 16);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // 机场
    for (var p = 0; p < 4; p++) {
      var on = !!(g && g.seats[p]);
      var bx = BASE[p][0];
      var by = BASE[p][1];

      // 场地底色 + 边框都画在"以机场中心为原点、+y 朝外"的局部坐标里（正方形旋转后不变）。
      // 边框画完整一圈、不开洞：待飞区跑道是不透明的，画在它后面，
      // 自然把跑道宽度内的那段边框线盖断（交叉但不穿过）。
      ctx.save();
      ctx.translate(BOARD_X + (bx + BASE_ORIGIN) * U, BOARD_Y + (by + BASE_ORIGIN) * U);
      ctx.rotate(TAKE_ANGLE[p]);

      ctx.fillStyle = alpha(COL[p], on ? 0.19 : 0.06);
      rr(ctx, -BASE_HALF * U, -BASE_HALF * U, 2 * BASE_HALF * U, 2 * BASE_HALF * U, U * 0.55);
      ctx.fill();

      ctx.strokeStyle = alpha(COL[p], on ? 0.75 : 0.18);
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();

      // 停机位：参考图那种白圈 + 本色飞机剪影
      for (var i = 0; i < 4; i++) {
        var pos = pieceAt(p, i, -1);
        var px = BOARD_X + pos[0] * U;
        var py = BOARD_Y + pos[1] * U;
        ctx.beginPath();
        ctx.arc(px, py, U * 0.56, 0, Math.PI * 2);
        ctx.fillStyle = alpha('#ffffff', on ? 0.16 : 0.05);
        ctx.fill();
        ctx.strokeStyle = alpha('#ffffff', on ? 0.30 : 0.08);
        ctx.lineWidth = 1;
        ctx.stroke();
        if (on) plane(ctx, px, py, U * 0.34, alpha(COL[p], 0.62));
      }

      // 起飞区（待飞位）
      drawLaunchPad(ctx, p, on);
    }

    // 外圈：彩色格子 + 格内白圈（参考图的"圆圈跑道"）
    for (var t = 0; t < E.TRACK.length; t++) {
      var cell = E.TRACK[t];
      var c = E.trackColor(t);
      var isStart = E.isStartCell(t);
      var cx = BOARD_X + (cell[0] + 0.5) * U;
      var cy = BOARD_Y + (cell[1] + 0.5) * U;

      ctx.fillStyle = alpha(COL[c], isStart ? 0.95 : 0.82);
      rr(ctx, cx - U * 0.46, cy - U * 0.46, U * 0.92, U * 0.92, U * 0.26);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(cx, cy, U * 0.32, 0, Math.PI * 2);
      ctx.fillStyle = alpha('#ffffff', isStart ? 0.95 : 0.34);
      ctx.fill();
      ctx.strokeStyle = alpha('#ffffff', isStart ? 0.92 : 0.55);
      ctx.lineWidth = 1;
      ctx.stroke();

      // 出发格：白圈里放本色飞机，机头朝行进方向
      if (isStart) {
        var sp2 = t / 13;
        var nxt = E.TRACK[(t + 1) % E.TRACK.length];
        var ang = Math.atan2(nxt[1] - cell[1], nxt[0] - cell[0]) + Math.PI / 2;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(ang);
        plane(ctx, 0, 0, U * 0.22, alpha(COL[sp2], 0.95));
        ctx.restore();
      }
    }

    // 飞行捷径
    for (var fp = 0; fp < 4; fp++) {
      var a = E.TRACK[E.abs(fp, E.FLY_FROM)];
      var b2 = E.TRACK[E.abs(fp, E.FLY_TO)];
      ctx.save();
      ctx.setLineDash([U * 0.22, U * 0.22]);
      ctx.strokeStyle = 'rgba(255,255,255,0.5)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(BOARD_X + (a[0] + 0.5) * U, BOARD_Y + (a[1] + 0.5) * U);
      ctx.lineTo(BOARD_X + (b2[0] + 0.5) * U, BOARD_Y + (b2[1] + 0.5) * U);
      ctx.stroke();
      ctx.restore();
      plane(ctx, BOARD_X + (a[0] + 0.5) * U, BOARD_Y + (a[1] + 0.5) * U, U * 0.3, 'rgba(255,255,255,0.9)');
    }

    // 终点通道：比外圈格子窄一圈（0.64 格），和外圈之间留出明显的暗色间隔，
    // 读起来是一条独立的回家跑道，而不是和外圈连成一片宽格子。
    // 注意：通道变窄，但**棋子进通道不缩小**（见 progRadius），会略微探出通道两侧，
    // 这是有意的——用户要求"棋子保持原大小"。
    var CH_W = 0.64;
    var CH_OFF = (1 - CH_W) / 2;
    for (var cp = 0; cp < 4; cp++) {
      for (var q = E.LAST_TRACK + 1; q < E.FINISH; q++) {
        var cc = E.cellOf(cp, q);
        var chx = BOARD_X + (cc[0] + 0.5) * U;
        var chy = BOARD_Y + (cc[1] + 0.5) * U;
        ctx.fillStyle = alpha(COL[cp], 0.8);
        rr(ctx, BOARD_X + (cc[0] + CH_OFF) * U, BOARD_Y + (cc[1] + CH_OFF) * U, U * CH_W, U * CH_W, U * 0.18);
        ctx.fill();

        // 通道格里的白圈，和外圈保持同一套画法
        ctx.beginPath();
        ctx.arc(chx, chy, U * 0.19, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,0.10)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.40)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    // 中心：四块三角拼成一个正方形（回到改版前的画法）。
    // 每块三角的底边 = 中心 3×3 的一条边（格线 6→9），顶点汇于正中 (7.5, 7.5)，
    // 四块严丝合缝，靠对角接缝自然分色：黄左 / 蓝上 / 绿右 / 红下。
    // 每块三角上一个白圈，就是到达终点的落机位（FIN 坐标与它重合）。
    var tri = [
      [[6, 6], [6, 9]],
      [[6, 6], [9, 6]],
      [[9, 6], [9, 9]],
      [[6, 9], [9, 9]]
    ];
    for (var tp = 0; tp < 4; tp++) {
      var seg = tri[tp];
      ctx.beginPath();
      ctx.moveTo(BOARD_X + seg[0][0] * U, BOARD_Y + seg[0][1] * U);
      ctx.lineTo(BOARD_X + seg[1][0] * U, BOARD_Y + seg[1][1] * U);
      ctx.lineTo(BOARD_X + 7.5 * U, BOARD_Y + 7.5 * U);
      ctx.closePath();
      ctx.fillStyle = alpha(COL[tp], 0.92);
      ctx.fill();

      // 落机位白圈：和外圈、通道的白圈同一套语言
      var fp = FIN[tp];
      ctx.beginPath();
      ctx.arc(BOARD_X + fp[0] * U, BOARD_Y + fp[1] * U, U * 0.34, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.fill();
      ctx.strokeStyle = alpha(COL_DARK[tp], 0.55);
      ctx.lineWidth = 1;
      ctx.stroke();
    }

  }

  // 玩家昵称标签（画在机场中央，棋子起飞后露出来）
  function drawBaseLabels(ctx, state) {
    var g = state.game;
    if (!g) return;
    for (var p = 0; p < 4; p++) {
      if (!g.seats[p]) continue;

      var pl = state.players && state.players[p];
      var label = pl ? pl.name : (E.COLOR_NAMES[p] + '方');
      if (label.length > 4) label = label.slice(0, 4);

      // 名字放在停机位与跑道之间的那条横带里，水平居中。
      // 不要放到跑道右侧的空档：机场是转 90° 复用的，那块空档在蓝/红两家会变成
      // "竖着的一条"，4 个字的昵称横向必然顶出边框。
      var lp = baseToWorld(p, 0, 0.86);

      ctx.fillStyle = alpha(COL[p], 0.9);
      ctx.font = '600 ' + (U * 0.48).toFixed(1) + 'px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, BOARD_X + lp[0] * U, BOARD_Y + lp[1] * U);
    }
  }

  // 棋子的圆形底座
  function pieceDisc(ctx, x, y, r, p, opts) {
    opts = opts || {};
    var scale = opts.scale || 1;
    var rr2 = r * scale;

    // 阴影（有升空高度时阴影留在地面并缩小变淡，产生离地感）
    var lift = opts.lift || 0;
    var gy = opts.groundY != null ? opts.groundY : y;
    ctx.fillStyle = 'rgba(0,0,0,' + (0.34 - Math.min(0.2, lift * 0.09)).toFixed(2) + ')';
    ctx.beginPath();
    ctx.arc(x + 0.9, gy + 1.8, rr2 * (1 - Math.min(0.35, lift * 0.14)), 0, Math.PI * 2);
    ctx.fill();

    var gr = ctx.createRadialGradient(x - rr2 * 0.38, y - rr2 * 0.38, rr2 * 0.12, x, y, rr2);
    gr.addColorStop(0, '#ffffff');
    gr.addColorStop(0.28, COL[p]);
    gr.addColorStop(1, COL_DARK[p]);
    ctx.fillStyle = gr;
    ctx.beginPath();
    ctx.arc(x, y, rr2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    plane(ctx, x, y - rr2 * 0.06, rr2 * 0.72, 'rgba(255,255,255,0.96)');
  }

  function drawPieces(ctx, state, time) {
    var g = state.game;
    if (!g) return;
    var now = Date.now();
    var anim = state.anim;
    var spots = {};
    var order = [];

    for (var p = 0; p < 4; p++) {
      if (!g.seats[p]) continue;
      for (var i = 0; i < 4; i++) {
        var prog = g.pieces[p][i];
        var key, x, y, lift = 0, scale = 1, flying = false;

        if (anim && anim.p === p && anim.i === i) {
          // 移动插值：从上一格平滑滑到当前格，中途抬升
          var t = clamp01((now - anim.start) / anim.dur);
          var e = anim.ease === 'inout' ? easeInOut(t) : t;
          var a = pieceAt(p, i, anim.prev);
          var b = pieceAt(p, i, anim.prog);
          var px, py, liftT = t;

          if (anim.via) {
            // 途经点动效：先贴地滑到途经点，后半段再拉起
            var split = 0.42;
            if (t < split) {
              var t1 = easeInOut(t / split);
              px = a[0] + (anim.via[0] - a[0]) * t1;
              py = a[1] + (anim.via[1] - a[1]) * t1;
              liftT = 0.2 * t1;
            } else {
              var t2 = easeInOut((t - split) / (1 - split));
              px = anim.via[0] + (b[0] - anim.via[0]) * t2;
              py = anim.via[1] + (b[1] - anim.via[1]) * t2;
              liftT = 0.2 + 0.8 * t2;
            }
          } else {
            px = a[0] + (b[0] - a[0]) * e;
            py = a[1] + (b[1] - a[1]) * e;
          }

          x = BOARD_X + px * U;
          y = BOARD_Y + py * U;
          lift = (anim.lift || 0) * Math.sin(Math.PI * liftT);
          scale = 1 + 0.16 * Math.sin(Math.PI * liftT);
          flying = true;
          key = 'anim';
        } else {
          var pos = pieceAt(p, i, prog);
          key = prog === -1 ? ('b' + p + i)
            : (prog === E.LAUNCH ? ('p' + p) : (pos[0] + ',' + pos[1]));
          x = BOARD_X + pos[0] * U;
          y = BOARD_Y + pos[1] * U;
          if (!spots[key]) { spots[key] = []; order.push(key); }
          spots[key].push({
            p: p, i: i, x: x, y: y, rad: progRadius(prog),
            // 卡在敌方叠子上的飞机：加个虚线圈，说明下一回合必须先走它
            stuck: !!(g.stuck && g.stuck[p] && g.stuck[p][i])
          });
          if (state.pickable && state.pickable[p + ':' + i]) {
            spots[key][spots[key].length - 1].hot = true;
          }
        }

        if (flying) {
          // 动画中的棋子最后单独画，保证在最上层
          // 半径在起点/终点之间插值，进出终点通道时不会突跳
          var r0 = progRadius(anim.prev);
          var r1 = progRadius(anim.prog);
          state._fly = { p: p, i: i, x: x, y: y, lift: lift, scale: scale, rad: r0 + (r1 - r0) * e };
        }
      }
    }

    state.spots = spots;

    // 落在地面上的棋子
    for (var oi = 0; oi < order.length; oi++) {
      var key = order[oi];
      var list = spots[key];
      var isPad = key.charAt(0) === 'p';

      // 待飞区：沿出口方向纵向错位叠放（不是排队，跑道标线要留着看得见）。
      // 出口方向 = 局部 (0,1) 经 TAKE_ANGLE 旋转，四家共用一份逻辑。
      var ex = 0, ey = 0;
      if (isPad) {
        var ang = TAKE_ANGLE[list[0].p];
        ex = -Math.sin(ang);
        ey = Math.cos(ang);
      }

      // 可点的那一架放到最上层，保证"看到的就是能点的"；
      // 卡在叠子上的那架也往上提一层，否则虚线圈会被队友盖住
      var seq = [];
      for (var n0 = 0; n0 < list.length; n0++) seq.push(n0);
      if (list.length > 1) {
        seq.sort(function (a, b) {
          var wa = (list[a].hot ? 2 : 0) + (list[a].stuck ? 1 : 0);
          var wb = (list[b].hot ? 2 : 0) + (list[b].stuck ? 1 : 0);
          return wa !== wb ? wa - wb : a - b;
        });
      }

      for (var q = 0; q < seq.length; q++) {
        var n = seq[q];
        var s = list[n];
        var sx, sy, r = s.rad || U * 0.42;
        var shade = 0;

        if (isPad) {
          var step = U * 0.115;
          var k2 = n - (list.length - 1) / 2;
          sx = s.x + ex * k2 * step;
          sy = s.y + ey * k2 * step;
          shade = Math.max(0, -k2) * 0.045;       // 后层压暗一档，叠放才有层次
        } else {
          var off = list.length > 1 ? (n - (list.length - 1) / 2) * U * 0.24 : 0;
          sx = s.x + off;
          sy = s.y - off * 0.5;
        }
        s.sx = sx;
        s.sy = sy;

        if (s.hot) {
          var pulse = 0.5 + 0.5 * Math.sin(time * 0.006);
          ctx.strokeStyle = 'rgba(255,255,255,' + (0.35 + 0.5 * pulse).toFixed(2) + ')';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.arc(sx, sy, r + 4 + pulse * 2, 0, Math.PI * 2);
          ctx.stroke();
        }
        if (s.stuck) {
          // 卡在敌方叠子上：琥珀色虚线圈，下一回合必须先走这架
          ctx.save();
          ctx.setLineDash([3, 2.4]);
          ctx.strokeStyle = 'rgba(255,209,102,0.92)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(sx, sy, r + 2.6, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
        pieceDisc(ctx, sx, sy, r, s.p, {});
        if (shade > 0.005) {
          ctx.fillStyle = 'rgba(0,0,0,' + shade.toFixed(3) + ')';
          ctx.beginPath();
          ctx.arc(sx, sy, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // 移动中的棋子
    var f = state._fly;
    if (f) {
      if (f.lift > 1.2) {
        ctx.fillStyle = alpha(COL[f.p], 0.2);
        ctx.beginPath();
        ctx.arc(f.x, f.y - f.lift * U, U * (0.42 + f.lift * 0.14), 0, Math.PI * 2);
        ctx.fill();
      }
      pieceDisc(ctx, f.x, f.y - f.lift * U, f.rad || U * 0.42, f.p, { scale: f.scale, lift: f.lift, groundY: f.y });
      state._fly = null;
    }
  }

  function drawDice(ctx, state) {
    var d = LAYOUT.dice;
    var g = state.game;
    var color = g ? COL[g.turn] : COL[0];
    var value = state.dice || 0;

    ctx.fillStyle = 'rgba(255,255,255,0.03)';
    rr(ctx, d.x - 6, d.y - 6, d.size + 12, d.size + 12, 18);
    ctx.fill();

    ctx.fillStyle = '#f6f8fc';
    rr(ctx, d.x, d.y, d.size, d.size, 16);
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.stroke();

    if (!value) {
      ctx.fillStyle = '#9aa3b8';
      ctx.font = '600 30px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('?', d.x + d.size / 2, d.y + d.size / 2 + 1);
      return;
    }

    var PIPS = {
      1: [[2, 2]],
      2: [[1, 1], [3, 3]],
      3: [[1, 1], [2, 2], [3, 3]],
      4: [[1, 1], [3, 1], [1, 3], [3, 3]],
      5: [[1, 1], [3, 1], [2, 2], [1, 3], [3, 3]],
      6: [[1, 1], [3, 1], [1, 2], [3, 2], [1, 3], [3, 3]]
    };
    var step = d.size / 4;
    ctx.fillStyle = (value === 1 || value === 6) ? '#e8394f' : '#1b2030';
    var pips = PIPS[value] || [];
    for (var i = 0; i < pips.length; i++) {
      ctx.beginPath();
      ctx.arc(d.x + pips[i][0] * step, d.y + pips[i][1] * step, d.size * 0.075, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawHUD(ctx, state) {
    var g = state.game;

    // 顶部标题
    ctx.fillStyle = TEXT;
    ctx.font = '600 17px sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('四色飞行队', 62, 32);

    if (!g) return;

    // 有提示文字时，状态条让位给提示
    var tipLive = state.tip && (state.tipUntil - Date.now()) > 0;

    // 当前玩家胶囊
    var p = g.turn;
    var pl = state.players && state.players[p];
    var label = pl ? pl.name : (E.COLOR_NAMES[p] + '方');

    ctx.font = '500 12px sans-serif';
    var pillW = ctx.measureText(label).width + 40;
    // 右边留出音乐开关的位置
    var pillX = 375 - 16 - 38 - pillW;
    ctx.fillStyle = alpha(COL[p], 0.16);
    rr(ctx, pillX, 15, pillW, 30, 15);
    ctx.fill();
    ctx.strokeStyle = alpha(COL[p], 0.6);
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = COL[p];
    ctx.beginPath();
    ctx.arc(pillX + 15, 30, 4.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = TEXT;
    ctx.font = '500 12px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(label, pillX + 26, 31);

    // 四色完成进度（棋盘下方状态条）
    if (tipLive) return;
    var y = LAYOUT.strip.y + LAYOUT.strip.h / 2;
    var act = [];
    for (var q = 0; q < 4; q++) if (g.seats[q]) act.push(q);
    var gap = 48;
    var totalW = (act.length - 1) * gap;
    var startX = 375 / 2 - totalW / 2;

    for (var ai = 0; ai < act.length; ai++) {
      var c2 = act[ai];
      var cx = startX + ai * gap;
      var on2 = g.turn === c2;

      if (on2) {
        ctx.fillStyle = alpha(COL[c2], 0.13);
        rr(ctx, cx - 21, y - 11, 42, 22, 11);
        ctx.fill();
      }

      ctx.fillStyle = alpha(COL[c2], on2 ? 1 : 0.42);
      ctx.beginPath();
      ctx.arc(cx - 10, y, 3.6, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = alpha(COL[c2], on2 ? 1 : 0.55);
      ctx.font = '600 11px sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(E.finishedCount(g, c2) + '/4', cx - 2, y + 0.5);
    }
  }

  function drawButton(ctx, state) {
    var b = LAYOUT.button;
    var g = state.game;
    var enabled = state.phase === 'roll' && g && g.seats[g.turn] === 'human' && state.humans === 1;
    // 同屏多人时任何人类回合都可掷
    if (!enabled && state.phase === 'roll' && g && g.seats[g.turn] === 'human') enabled = true;
    var color = g ? COL[g.turn] : COL[0];

    var grd = ctx.createLinearGradient(b.x, b.y, b.x, b.y + b.h);
    if (enabled) {
      grd.addColorStop(0, color);
      grd.addColorStop(1, COL_DARK[g.turn]);
    } else {
      grd.addColorStop(0, '#2a3042');
      grd.addColorStop(1, '#202536');
    }
    ctx.fillStyle = grd;
    rr(ctx, b.x, b.y, b.w, b.h, 27);
    ctx.fill();

    var txt = enabled ? '掷骰子' : (state.phase === 'over' ? '本局结束' : '等待中');
    ctx.fillStyle = enabled ? '#fff' : '#6b7385';
    ctx.font = '600 17px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(txt, b.x + b.w / 2, b.y + b.h / 2 + 1);
  }

  function drawTip(ctx, state) {
    if (!state.tip) return;
    var a = Math.min(1, (state.tipUntil - Date.now()) / 280);
    if (a <= 0) return;
    ctx.save();
    ctx.globalAlpha = a;
    ctx.font = '500 12.5px sans-serif';
    var w = Math.min(ctx.measureText(state.tip).width + 32, 343);
    var x = (375 - w) / 2;
    var y = LAYOUT.strip.y + 1;
    var h = LAYOUT.strip.h - 2;
    ctx.fillStyle = 'rgba(22,27,42,0.96)';
    rr(ctx, x, y, w, h, h / 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#e9edf7';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(state.tip, 375 / 2, y + h / 2 + 0.5);
    ctx.restore();
  }

  // 大号事件飘字：起飞 / 击落 / 抵达终点
  function drawBanner(ctx, state) {
    var bn = state.banner;
    if (!bn) return;
    var now = Date.now();
    var el = now - bn.start;
    if (el > bn.dur) { state.banner = null; return; }

    var t = el / bn.dur;
    var inT = clamp01(el / 160);
    var outT = clamp01((bn.dur - el) / 260);
    var a = Math.min(inT, outT);
    var pop = 1 + 0.16 * (1 - easeOut(inT));
    var y = 206 - t * 20;

    ctx.save();
    ctx.globalAlpha = a;

    // 柔和暗底，保证压在棋盘格上的字也清晰
    ctx.save();
    ctx.translate(375 / 2, y);
    ctx.scale(1, 0.34);
    var veil = ctx.createRadialGradient(0, 0, 4, 0, 0, 132);
    veil.addColorStop(0, 'rgba(6,8,14,0.78)');
    veil.addColorStop(0.62, 'rgba(6,8,14,0.52)');
    veil.addColorStop(1, 'rgba(6,8,14,0)');
    ctx.fillStyle = veil;
    ctx.beginPath();
    ctx.arc(0, 0, 132, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.translate(375 / 2, y);
    ctx.scale(pop, pop);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 26px sans-serif';
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.strokeText(bn.text, 0, 0);
    ctx.fillStyle = bn.color || '#fff';
    ctx.fillText(bn.text, 0, 0);

    if (bn.sub) {
      ctx.font = '500 12.5px sans-serif';
      ctx.lineWidth = 4.5;
      ctx.strokeStyle = 'rgba(0,0,0,0.72)';
      ctx.strokeText(bn.sub, 0, 24);
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fillText(bn.sub, 0, 24);
    }
    ctx.restore();
  }

  function drawEffects(ctx, state, time) {
    var fx = state.fx || [];
    var i, q;

    for (i = 0; i < fx.length; i++) {
      q = fx[i];
      var k = Math.max(0, q.life / q.max);
      if (q.type === 'ring') {
        var tt = 1 - q.life / q.max;
        ctx.globalAlpha = k * 0.9;
        ctx.strokeStyle = q.color;
        ctx.lineWidth = 3.2 * k + 0.4;
        ctx.beginPath();
        ctx.arc(q.x, q.y, q.r0 + (q.r1 - q.r0) * easeOut(tt), 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.globalAlpha = k;
        ctx.fillStyle = q.color;
        ctx.beginPath();
        ctx.arc(q.x, q.y, q.r * (0.35 + 0.65 * k), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    // 被击落的飞机飞回机场的残影
    var fl = state.flyers || [];
    var now = Date.now();
    for (i = 0; i < fl.length; i++) {
      var f = fl[i];
      var t2 = (now - f.start) / f.dur;
      if (t2 < 0 || t2 > 1) continue;
      var x = f.fromX + (f.toX - f.fromX) * t2;
      var y = f.fromY + (f.toY - f.fromY) * t2 - Math.sin(Math.PI * t2) * 54;
      ctx.globalAlpha = 0.9 * (1 - t2 * 0.45);
      plane(ctx, x, y, U * 0.4 * (1 - 0.25 * t2), COL[f.p]);
      ctx.globalAlpha = 1;
    }
  }

  // 开始页
  function drawMenu(ctx, state, time) {
    drawBackground(ctx);
    drawSound(ctx, state);

    // 装饰性小飞机
    var float = Math.sin(time * 0.0012) * 4;
    plane(ctx, 76, 152 + float, 13, alpha(COL[0], 0.85));
    plane(ctx, 300, 138 - float, 10, alpha(COL[2], 0.8));
    plane(ctx, 310, 200 + float * 0.6, 7, alpha(COL[1], 0.75));
    plane(ctx, 62, 232 - float * 0.5, 8, alpha(COL[3], 0.7));

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.fillStyle = TEXT;
    ctx.font = '600 34px sans-serif';
    ctx.fillText('四色飞行队', 375 / 2, 206);

    ctx.fillStyle = TEXT_DIM;
    ctx.font = '400 13px sans-serif';
    ctx.fillText('四色飞行棋 · 掷骰起飞 · 撞机回营', 375 / 2, 244);

    // 只在"玩家主动关了声音"时提示；音乐本身是开局自动播的，不需要点
    var pillText = null;
    var pillTint = null;
    if (state.muted) {
      pillText = '声音已关闭 · 点右上角开启';
      pillTint = '255,255,255';
    } else if (state.bgmOn === false) {
      pillText = '背景音乐已关闭 · 点这里开启';
      pillTint = '120,200,255';
    }
    if (pillText) {
      var pulse = 0.5 + 0.5 * Math.sin(time * 0.004);
      var mp = LAYOUT.menuPill;
      var pw = mp.w;
      var ph = mp.h;
      var px = mp.x;
      var py = mp.y;

      ctx.save();
      rr(ctx, px, py, pw, ph, ph / 2);
      ctx.fillStyle = 'rgba(' + pillTint + ',' + (0.08 + 0.08 * pulse).toFixed(3) + ')';
      ctx.fill();
      ctx.strokeStyle = 'rgba(' + pillTint + ',' + (0.24 + 0.24 * pulse).toFixed(3) + ')';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.globalAlpha = 0.72 + 0.28 * pulse;
      ctx.fillStyle = 'rgba(226,242,255,0.98)';
      ctx.font = '500 12px sans-serif';
      ctx.fillText(pillText, 375 / 2, py + ph / 2 + 0.5);
      ctx.restore();
    }

    // 两个入口
    var list = state.menu;
    var startY = LAYOUT.menuStartY;
    for (var i = 0; i < list.length; i++) {
      var y = startY + i * LAYOUT.menuItemH;

      var grad = ctx.createLinearGradient(50, y, 50, y + 74);
      if (i === 0) {
        grad.addColorStop(0, '#ff5c78');
        grad.addColorStop(1, '#c92f4c');
      } else {
        grad.addColorStop(0, '#242a3c');
        grad.addColorStop(1, '#1b2030');
      }
      ctx.fillStyle = grad;
      rr(ctx, 50, y, 275, 74, 24);
      ctx.fill();
      ctx.strokeStyle = i === 0 ? 'rgba(255,255,255,0.24)' : 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.fillStyle = i === 0 ? '#fff' : TEXT;
      ctx.font = '600 18px sans-serif';
      ctx.fillText(list[i].label, 375 / 2, y + 28);

      ctx.fillStyle = i === 0 ? 'rgba(255,255,255,0.78)' : TEXT_DIM;
      ctx.font = '400 12px sans-serif';
      ctx.fillText(list[i].hint, 375 / 2, y + 51);
    }

    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.font = '400 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('先让 4 架飞机全部抵达终点者获胜', 375 / 2, 556);
  }

  // 左上角返回按钮
  function drawTopBack(ctx) {
    var b = LAYOUT.backTop;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1;
    rr(ctx, b.x, b.y, b.w, b.h, 17);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.font = '500 13px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('‹ 返回', b.x + b.w / 2, b.y + b.h / 2 + 1);
    ctx.restore();
  }

  // 右上角声音开关
  function drawSound(ctx, state) {
    var c = LAYOUT.sound;
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.045)';
    ctx.beginPath();
    ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.11)';
    ctx.lineWidth = 1;
    ctx.stroke();

    var on = !state.muted;
    var col = on ? 'rgba(255,255,255,0.78)' : 'rgba(255,255,255,0.3)';

    // 喇叭本体
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(c.x - 8, c.y - 3.2);
    ctx.lineTo(c.x - 4.4, c.y - 3.2);
    ctx.lineTo(c.x + 0.6, c.y - 8.2);
    ctx.lineTo(c.x + 0.6, c.y + 8.2);
    ctx.lineTo(c.x - 4.4, c.y + 3.2);
    ctx.lineTo(c.x - 8, c.y + 3.2);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = col;
    ctx.lineWidth = 1.4;
    ctx.lineCap = 'round';
    if (on) {
      ctx.beginPath();
      ctx.arc(c.x + 1.2, c.y, 5.2, -0.75, 0.75);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(c.x + 1.2, c.y, 9.2, -0.7, 0.7);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(c.x + 5.5, c.y - 4.5);
      ctx.lineTo(c.x + 12, c.y + 4.5);
      ctx.moveTo(c.x + 12, c.y - 4.5);
      ctx.lineTo(c.x + 5.5, c.y + 4.5);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 对局内右上角的背景音乐开关（只切 BGM，音效照常）
  function drawMusicBtn(ctx, state) {
    var b = LAYOUT.music;
    var on = state.bgmOn !== false;

    ctx.save();
    ctx.fillStyle = on ? 'rgba(255,255,255,0.055)' : 'rgba(255,255,255,0.03)';
    rr(ctx, b.x, b.y, b.w, b.h, 10);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.13)';
    ctx.lineWidth = 1;
    ctx.stroke();

    var cx = b.x + b.w / 2;
    var cy = b.y + b.h / 2;
    var col = on ? 'rgba(255,255,255,0.8)' : 'rgba(255,255,255,0.32)';

    // 八分音符：符头 + 符干 + 符尾
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(cx - 3.0, cy + 4.4, 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(cx + 0.2, cy - 8.5, 1.9, 13.2);

    ctx.strokeStyle = col;
    ctx.lineWidth = 1.9;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx + 2.1, cy - 8.5);
    ctx.quadraticCurveTo(cx + 7.4, cy - 6.0, cx + 6.0, cy - 0.6);
    ctx.stroke();

    // 关闭时一道斜杠
    if (!on) {
      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(cx - 7.5, cy + 7.5);
      ctx.lineTo(cx + 7.5, cy - 7.5);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 调试浮层：微信控制台执行 GameGlobal.AIRPLANE_DEBUG = 1 打开，浏览器同理
  function drawDebug(ctx, state, info) {
    var d = A && A.debug ? A.debug() : null;
    var lines = [];
    if (d) {
      lines.push('audio ' + d.state + '  buf ' + (d.loaded ? d.loaded.length : 0) +
        '  loop ' + (d.looping ? 'Y' : '-') +
        '  warm ' + (d.warm ? (d.warmUnmuted ? 'ON' : 'mute') : '-') +
        (d.muted ? '  MUTED' : '') + (d.bgmOn === false ? '  BGM-OFF' : ''));
    }
    lines.push('scene ' + state.scene + ' / ' + state.phase +
      ' / turn ' + (state.game ? state.game.turn : '-') +
      '  fps ' + ((info && info.fps) || 0));
    lines.push('canvas ' + ((info && info.w) || 0) + 'x' + ((info && info.h) || 0) +
      '  dpr ' + (((info && info.dpr) || 1)).toFixed(2));

    var pad = 6;
    var lh = 14;
    var w = 0;
    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = '500 10px monospace';
    for (var i = 0; i < lines.length; i++) {
      w = Math.max(w, ctx.measureText(lines[i]).width);
    }
    var bw = w + pad * 2;
    var bh = lines.length * lh + pad * 2 - 2;
    var bx = 8;
    var by = 667 - 8 - bh;
    rr(ctx, bx, by, bw, bh, 6);
    ctx.fillStyle = 'rgba(4,8,16,0.78)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(120,200,255,0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#9fd4ff';
    for (var j = 0; j < lines.length; j++) {
      ctx.fillText(lines[j], bx + pad, by + pad + j * lh);
    }
    ctx.restore();
  }

  // 对局内左上角的暂停按钮
  function drawPauseBtn(ctx, state) {
    var b = LAYOUT.pause;
    ctx.save();
    ctx.fillStyle = state.paused ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.055)';
    rr(ctx, b.x, b.y, b.w, b.h, 10);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.13)';
    ctx.lineWidth = 1;
    ctx.stroke();

    var cx = b.x + b.w / 2;
    var cy = b.y + b.h / 2;
    ctx.fillStyle = state.paused ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.78)';
    rr(ctx, cx - 5.8, cy - 7, 3.8, 14, 1.7);
    ctx.fill();
    rr(ctx, cx + 2.0, cy - 7, 3.8, 14, 1.7);
    ctx.fill();
    ctx.restore();
  }

  // 暂停面板：继续 / 重新开始 / 返回大厅
  function drawPausePanel(ctx, state, time) {
    var p = LAYOUT.pausePanel;

    ctx.save();
    ctx.fillStyle = 'rgba(5,7,13,0.74)';
    ctx.fillRect(0, 0, 375, 667);
    ctx.restore();

    // 卡片
    ctx.save();
    ctx.fillStyle = 'rgba(26,30,43,0.97)';
    rr(ctx, p.x, p.y, p.w, p.h, 22);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.fillStyle = TEXT;
    ctx.font = '600 20px sans-serif';
    ctx.fillText('已暂停', 375 / 2, p.y + 44);

    ctx.fillStyle = TEXT_DIM;
    ctx.font = '400 12px sans-serif';
    ctx.fillText('对局已冻结，随时可以回来', 375 / 2, p.y + 72);

    var labels = ['继续游戏', '重新开始', '结束本局'];
    var sub = ['回到棋盘', '同一批对手重开一局', '结束对局，回到大厅'];
    // 主按钮固定用品牌红：跟着当前玩家变色会让人以为"这不是我的按钮"
    var c = COL[0];

    for (var i = 0; i < labels.length; i++) {
      var y = p.btnTop + i * p.btnGap;
      var main = i === 0;

      if (main) {
        var grad = ctx.createLinearGradient(p.btnX, y, p.btnX, y + p.btnH);
        grad.addColorStop(0, c);
        grad.addColorStop(1, alpha(c, 0.72));
        ctx.fillStyle = grad;
      } else {
        ctx.fillStyle = 'rgba(255,255,255,0.06)';
      }
      rr(ctx, p.btnX, y, p.btnW, p.btnH, 14);
      ctx.fill();
      if (!main) {
        ctx.strokeStyle = 'rgba(255,255,255,0.14)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      ctx.fillStyle = main ? '#14161f' : 'rgba(255,255,255,0.92)';
      ctx.font = '600 15px sans-serif';
      ctx.fillText(labels[i], 375 / 2, y + 20);

      ctx.fillStyle = main ? 'rgba(20,22,31,0.62)' : 'rgba(255,255,255,0.42)';
      ctx.font = '400 11px sans-serif';
      ctx.fillText(sub[i], 375 / 2, y + 35);
    }
  }

  // 单机模式：选 1 对 1 还是 4 人
  function drawSolo(ctx, state, time) {
    drawBackground(ctx);
    drawTopBack(ctx);
    drawSound(ctx, state);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = TEXT;
    ctx.font = '600 22px sans-serif';
    ctx.fillText('单机模式', 375 / 2, 128);

    ctx.fillStyle = TEXT_DIM;
    ctx.font = '400 12px sans-serif';
    ctx.fillText('选择对局人数', 375 / 2, 158);

    var list = state.soloModes;
    var startY = LAYOUT.soloStartY;
    for (var i = 0; i < list.length; i++) {
      var y = startY + i * LAYOUT.soloItemH;

      var grad = ctx.createLinearGradient(46, y, 46, y + 96);
      grad.addColorStop(0, '#1e2434');
      grad.addColorStop(1, '#171c29');
      ctx.fillStyle = grad;
      rr(ctx, 46, y, 283, 96, 20);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.09)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // 左侧色条（与卡片圆角切线对齐，避免压住边框）
      ctx.fillStyle = i === 0 ? COL[0] : COL[3];
      ctx.fillRect(46, y + 20, 4, 56);

      ctx.textAlign = 'left';
      ctx.fillStyle = TEXT;
      ctx.font = '600 19px sans-serif';
      ctx.fillText(list[i].label, 68, y + 37);

      ctx.fillStyle = TEXT_DIM;
      ctx.font = '400 12px sans-serif';
      ctx.fillText(list[i].hint, 68, y + 64);

      // 右侧箭头
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(255,255,255,0.28)';
      ctx.font = '400 20px sans-serif';
      ctx.fillText('›', 46 + 283 - 22, y + 49);
    }

    // 说明卡片
    ctx.fillStyle = 'rgba(255,255,255,0.035)';
    rr(ctx, 46, 486, 283, 78, 16);
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(255,255,255,0.34)';
    ctx.font = '400 12px sans-serif';
    var notes = ['无需联网，随时开局', '每局随机分配对手，昵称各不相同'];
    for (var n = 0; n < notes.length; n++) {
      ctx.fillText('·  ' + notes[n], 68, 512 + n * 26);
    }
  }

  // 同屏对战：填人数（2-4）
  function drawLocal(ctx, state, time) {
    drawBackground(ctx);
    drawTopBack(ctx);
    drawSound(ctx, state);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = TEXT;
    ctx.font = '600 22px sans-serif';
    ctx.fillText('同屏对战', 375 / 2, 128);

    ctx.fillStyle = TEXT_DIM;
    ctx.font = '400 12px sans-serif';
    ctx.fillText('2-4 人共用一台手机，轮流操作', 375 / 2, 158);

    // 人数选择面板
    ctx.fillStyle = '#171c29';
    rr(ctx, 46, 200, 283, 196, 22);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.09)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = TEXT_DIM;
    ctx.font = '500 12px sans-serif';
    ctx.fillText('玩家人数', 375 / 2, 230);

    var n = state.localCount;
    var cy = 300;

    // 减
    var canDec = n > 2;
    ctx.save();
    ctx.globalAlpha = canDec ? 1 : 0.32;
    ctx.fillStyle = '#232a3d';
    ctx.beginPath();
    ctx.arc(105, cy, 29, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = '300 28px sans-serif';
    ctx.fillText('−', 105, cy - 1);
    ctx.restore();

    // 加
    var canInc = n < 4;
    ctx.save();
    ctx.globalAlpha = canInc ? 1 : 0.32;
    ctx.fillStyle = '#232a3d';
    ctx.beginPath();
    ctx.arc(270, cy, 29, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = '300 28px sans-serif';
    ctx.fillText('+', 270, cy - 1);
    ctx.restore();

    // 数字
    ctx.fillStyle = TEXT;
    ctx.font = '700 58px "DIN Alternate", sans-serif';
    ctx.fillText(String(n), 375 / 2, cy - 2);

    // 座位顺序提示
    var order = n <= 2 ? [0, 2] : (n === 3 ? [0, 1, 2] : [0, 1, 2, 3]);
    var dotsW = order.length * 22;
    var sx = 375 / 2 - dotsW / 2 + 11;
    for (var i = 0; i < order.length; i++) {
      ctx.fillStyle = COL[order[i]];
      ctx.beginPath();
      ctx.arc(sx + i * 22, 362, 5, 0, Math.PI * 2);
      ctx.fill();
      if (i < order.length - 1) {
        ctx.strokeStyle = 'rgba(255,255,255,0.18)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(sx + i * 22 + 9, 362);
        ctx.lineTo(sx + i * 22 + 13, 362);
        ctx.stroke();
      }
    }

    // 开始
    var b = LAYOUT.localStart;
    var grad = ctx.createLinearGradient(b.x, b.y, b.x, b.y + b.h);
    grad.addColorStop(0, '#ff5c78');
    grad.addColorStop(1, '#c92f4c');
    ctx.fillStyle = grad;
    rr(ctx, b.x, b.y, b.w, b.h, 27);
    ctx.fill();

    ctx.fillStyle = '#fff';
    ctx.font = '600 17px sans-serif';
    ctx.fillText('开始对局', b.x + b.w / 2, b.y + b.h / 2 + 1);

    ctx.fillStyle = 'rgba(255,255,255,0.3)';
    ctx.font = '400 12px sans-serif';
    ctx.fillText('按颜色顺序轮流点击掷骰', 375 / 2, 520);
  }

  // 匹配 / 准备页
  function drawMatch(ctx, state, time) {
    var mt = state.match;
    drawBackground(ctx);
    drawSound(ctx, state);
    var now = Date.now();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = TEXT;
    ctx.font = '600 22px sans-serif';
    ctx.fillText(mt.title, 375 / 2, 92);

    ctx.fillStyle = TEXT_DIM;
    ctx.font = '400 12px sans-serif';
    ctx.fillText('房间号 ' + mt.room, 375 / 2, 122);

    var x = 46;
    var w = 283;
    var rowH = 58;
    var gap = 14;
    // 整块（座位列表 + 状态）在标题与屏幕底部之间垂直居中
    var groupH = mt.slots.length * rowH + (mt.slots.length - 1) * gap + 86;
    var startY = 148 + (452 - groupH) / 2;

    for (var n = 0; n < mt.slots.length; n++) {
      var s = mt.slots[n];
      var y = startY + n * (rowH + gap);
      var joined = s.joined;
      var el = joined ? (now - s.at) : 0;
      var t = clamp01(el / 280);
      var sc = 1 + 0.06 * (1 - easeOut(t));
      var op = joined ? Math.min(1, 0.25 + easeOut(t)) : 1;

      ctx.save();
      ctx.globalAlpha = op;
      ctx.translate(x + w / 2, y + rowH / 2);
      ctx.scale(sc, sc);
      ctx.translate(-(x + w / 2), -(y + rowH / 2));

      if (joined) {
        ctx.fillStyle = alpha(COL[s.seat], 0.14);
        rr(ctx, x, y, w, rowH, 16);
        ctx.fill();
        ctx.strokeStyle = alpha(COL[s.seat], 0.55);
        ctx.lineWidth = 1.2;
        ctx.stroke();

        // 头像：底色 + 飞机
        var ax = x + 33;
        var ay = y + rowH / 2;
        var grd = ctx.createLinearGradient(ax - 18, ay - 18, ax + 18, ay + 18);
        grd.addColorStop(0, alpha(COL[s.seat], 0.95));
        grd.addColorStop(1, alpha(COL_DARK[s.seat], 0.95));
        ctx.fillStyle = grd;
        ctx.beginPath();
        ctx.arc(ax, ay, 18, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.5)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        plane(ctx, ax, ay - 0.5, 10, 'rgba(255,255,255,0.95)');

        ctx.fillStyle = TEXT;
        ctx.font = '500 15px sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(s.name, x + 62, y + rowH / 2 + 1);

        ctx.fillStyle = alpha(COL[s.seat], 0.9);
        ctx.font = '500 11px sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(s.tag || '已加入', x + w - 18, y + rowH / 2 + 1);
      } else {
        ctx.fillStyle = 'rgba(255,255,255,0.03)';
        rr(ctx, x, y, w, rowH, 16);
        ctx.fill();
        ctx.save();
        ctx.setLineDash([5, 5]);
        ctx.strokeStyle = 'rgba(255,255,255,0.14)';
        ctx.lineWidth = 1.2;
        rr(ctx, x, y, w, rowH, 16);
        ctx.stroke();
        ctx.restore();

        ctx.strokeStyle = 'rgba(255,255,255,0.16)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(x + 33, y + rowH / 2, 17, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = 'rgba(255,255,255,0.3)';
        ctx.font = '500 13px sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText('等待加入', x + 62, y + rowH / 2 + 1);
      }
      ctx.restore();
    }

    // 底部状态
    var joinedN = 0;
    for (var k2 = 0; k2 < mt.slots.length; k2++) if (mt.slots[k2].joined) joinedN++;

    var statusY = startY + mt.slots.length * rowH + (mt.slots.length - 1) * gap + 56;

    if (mt.ready) {
      var pulse = 0.6 + 0.4 * Math.sin(time * 0.008);
      ctx.globalAlpha = pulse;
      ctx.fillStyle = COL[0];
      ctx.font = '600 17px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('对局开始', 375 / 2, statusY);
      ctx.globalAlpha = 1;
    } else {
      var d2 = new Array(1 + Math.floor((time / 380) % 3) + 1).join('.');
      ctx.fillStyle = TEXT_DIM;
      ctx.font = '400 13px sans-serif';
      ctx.textAlign = 'center';
      if (joinedN >= mt.slots.length) ctx.fillText('对手已就位', 375 / 2, statusY);
      else ctx.fillText(mt.status + d2, 375 / 2, statusY);

      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.font = '500 12px sans-serif';
      ctx.fillText(joinedN + ' / ' + mt.slots.length + ' 已就位', 375 / 2, statusY + 28);
    }
  }

  // 结算页
  function drawResult(ctx, state, time) {
    var g = state.game;
    drawBackground(ctx);
    drawSound(ctx, state);

    var win = g.winner >= 0 ? g.winner : (g.turn >= 0 ? g.turn : 0);
    var glow = 0.6 + 0.4 * Math.sin(time * 0.003);

    ctx.save();
    ctx.globalAlpha = 0.16 * glow;
    ctx.fillStyle = COL[win];
    ctx.beginPath();
    ctx.arc(375 / 2, 236, 140, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    plane(ctx, 375 / 2, 188, 36, COL[win]);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    var pl = state.players && state.players[win];
    var who = pl ? pl.name : (E.COLOR_NAMES[win] + '方');
    var isMe = state.humans === 1 && g.seats[win] === 'human';

    ctx.fillStyle = TEXT;
    ctx.font = '600 28px sans-serif';
    ctx.fillText(isMe ? '你赢了' : who + ' 获胜', 375 / 2, 268);

    ctx.fillStyle = TEXT_DIM;
    ctx.font = '400 13px sans-serif';
    var sub = isMe ? '四架飞机全部抵达终点' : (state.humans === 1 ? '差一点，再来一局试试' : '本局结束');
    ctx.fillText(sub, 375 / 2, 300);

    // 名次（竖排，避免一字长条）
    var list = g.rank.length ? g.rank : [win];
    var rowY = 340;
    var medals = ['#ffd166', '#c9d2e3', '#d08b5b', '#7c8398'];

    // 先量出最宽的名字，让整块居中
    ctx.font = '600 13px sans-serif';
    var maxW = 0;
    for (var mi = 0; mi < list.length; mi++) {
      var mn = state.players && state.players[list[mi]] ? state.players[list[mi]].name : (E.COLOR_NAMES[list[mi]] + '方');
      maxW = Math.max(maxW, ctx.measureText(mn).width);
    }
    var blockX = 375 / 2 - (26 + maxW) / 2;

    for (var i = 0; i < list.length; i++) {
      var nm = state.players && state.players[list[i]] ? state.players[list[i]].name : (E.COLOR_NAMES[list[i]] + '方');
      var y = rowY + i * 26;

      ctx.fillStyle = medals[Math.min(i, 3)];
      ctx.font = '600 13px sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(String(i + 1), blockX, y);

      ctx.fillStyle = COL[list[i]];
      ctx.beginPath();
      ctx.arc(blockX + 13, y, 3.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = i === 0 ? TEXT : 'rgba(255,255,255,0.62)';
      ctx.font = (i === 0 ? '600 ' : '400 ') + '13px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(nm, blockX + 25, y);
    }

    var b = LAYOUT.resultButton;
    var grad = ctx.createLinearGradient(b.x, b.y, b.x, b.y + b.h);
    grad.addColorStop(0, COL[win]);
    grad.addColorStop(1, COL_DARK[win]);
    ctx.fillStyle = grad;
    rr(ctx, b.x, b.y, b.w, b.h, 27);
    ctx.fill();

    ctx.fillStyle = '#fff';
    ctx.font = '600 17px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('再来一局', b.x + b.w / 2, b.y + b.h / 2 + 1);

    ctx.fillStyle = 'rgba(255,255,255,0.2)';
    ctx.font = '400 11px sans-serif';
    ctx.fillText('返回大厅', 375 / 2, 612);
  }

  root.AirplaneRender = {
    COL: COL,
    COL_DARK: COL_DARK,
    BG: BG,
    TEXT: TEXT,
    TEXT_DIM: TEXT_DIM,
    LAYOUT: LAYOUT,
    BASE: BASE,
    FIN: FIN,
    drawBackground: drawBackground,
    drawBoard: drawBoard,
    drawBaseLabels: drawBaseLabels,
    drawPieces: drawPieces,
    drawDice: drawDice,
    drawHUD: drawHUD,
    drawButton: drawButton,
    drawTip: drawTip,
    drawBanner: drawBanner,
    drawEffects: drawEffects,
    drawMenu: drawMenu,
    drawSolo: drawSolo,
    drawLocal: drawLocal,
    drawMatch: drawMatch,
    drawResult: drawResult,
    drawPauseBtn: drawPauseBtn,
    drawPausePanel: drawPausePanel,
    drawMusicBtn: drawMusicBtn,
    drawDebug: drawDebug,
    pieceAt: pieceAt,
    padCenter: padCenter,
    baseToWorld: baseToWorld,
    rr: rr,
    alpha: alpha,
    plane: plane
  };
})(typeof GameGlobal !== 'undefined' ? GameGlobal : (typeof globalThis !== 'undefined' ? globalThis : this));
