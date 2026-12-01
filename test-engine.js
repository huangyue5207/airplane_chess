// 规则引擎自测
require('./minigame/js/engine.js');
var E = globalThis.AirplaneEngine;

var pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
}

console.log('--- 基础初始化 ---');
var g = E.newGame(['human', 'ai', 'ai', 'ai']);
ok('首位玩家为 0', g.turn === 0);
ok('四家各 4 架飞机在机场', g.pieces.length === 4 && g.pieces[0].every(function (x) { return x === -1; }));

console.log('--- 起飞规则 ---');
ok('掷 3 无法起飞', E.movable(g, 0, 3).length === 0);
ok('掷 6 四架均可起飞', E.movable(g, 0, 6).length === 4);

console.log('--- 起飞区（待飞位）---');
var gp = E.newGame(['human', 'ai', null, null]);
var rp = E.plan(gp, 0, 0, 6);
ok('掷 6 从停机坪滑进起飞区', rp.from === -1 && rp.to === E.LAUNCH, rp);
ok('起飞只产生一步、不消耗点数', rp.steps.length === 1, rp.steps);
E.apply(gp, 0, 0, 6);
ok('落定后停在起飞区', gp.pieces[0][0] === E.LAUNCH, gp.pieces[0]);
ok('起飞区里的飞机任何点数都能走', E.movable(gp, 0, 3).length === 1, E.movable(gp, 0, 3));
var rp2 = E.plan(gp, 0, 0, 4);
ok('从起飞区走 4 步进外圈第 4 格', rp2.from === E.LAUNCH && rp2.to === 4, rp2);
// 起飞区不在外圈，起飞瞬间不会撞到外圈上的敌机
var gt = E.newGame(['human', 'ai', null, null]);
gt.pieces[1][0] = E.LAST_TRACK;                 // 敌机占住红方外圈最后一格
var rt = E.plan(gt, 0, 0, 6);
ok('飞进起飞区不会撞子', rt.bumps.length === 0, rt.bumps);
// 待飞区允许多架同时待飞
gt.pieces[0][1] = E.LAUNCH;
ok('待飞区已有飞机时，其它飞机仍可飞进来', E.movable(gt, 0, 6).length === 4, E.movable(gt, 0, 6));
// 出场口配色：四家都应落在"上一家"的颜色上（左上黄方从红格出发）
var startColors = [0, 1, 2, 3].map(function (q) { return E.trackColor(E.abs(q, 1)); });
ok('四家出发格都不与自家同色', startColors.join() === '3,0,1,2', startColors);

// 跳跃格 / 飞行格必须落在自家颜色上（否则会出现"自家飞机跳到别家格上还能跳"）
var jumpBad = [], flyBad = [];
for (var qq = 0; qq < 4; qq++) {
  for (var pr = E.JUMP_PHASE; pr <= E.LAST_TRACK; pr++) {
    if ((pr - E.JUMP_PHASE) % 4 === 0 && pr !== E.FLY_FROM) {
      if (E.trackColor(E.abs(qq, pr)) !== qq) jumpBad.push(qq + ':' + pr);
    }
  }
  if (E.trackColor(E.abs(qq, E.FLY_FROM)) !== qq) flyBad.push(qq);
  // 跳格必须是自家颜色，反过来自家颜色的格子（出发格除外）也必须是跳格
  for (var pr2 = 2; pr2 <= 51; pr2++) {
    if (E.trackColor(E.abs(qq, pr2)) === qq && (pr2 - E.JUMP_PHASE) % 4 !== 0) jumpBad.push('色/跳不符' + qq + ':' + pr2);
  }
}
ok('四家跳跃格都是自家颜色', jumpBad.length === 0, jumpBad.slice(0, 8));
ok('四家飞行格都是自家颜色', flyBad.length === 0, flyBad);

console.log('--- 前进与同色跳跃 ---');
g.pieces[0][0] = 0;
var r1 = E.plan(g, 0, 0, 3);
ok('0 前进 3 步到 3', r1.to === 3, r1.to);
g.pieces[0][0] = 1;                              // 外圈第 1 格（绿）
var r2 = E.plan(g, 0, 0, 5);
ok('落到 6（自家黄格）触发跳跃到 10', r2.to === 10 && r2.jumped, r2);
// 左上黄方出发后第 1..4 格颜色必须是 红黄蓝绿（与参考图一致）
ok('黄方前四格配色为 红黄蓝绿',
  [1, 2, 3, 4].map(function (q) { return E.trackColor(E.abs(0, q)); }).join() === '3,0,1,2',
  [1, 2, 3, 4].map(function (q) { return E.trackColor(E.abs(0, q)); }));
// 落到 5（红格，别家色）不该跳
var r2b = E.plan(g, 0, 0, 4);                    // 1 + 4 = 5，红格（别家色）
ok('落到 5（红格）不跳', r2b.to === 5 && !r2b.jumped, r2b);

console.log('--- 飞行捷径 ---');
g.pieces[0][0] = 14;
var r3 = E.plan(g, 0, 0, 4);
ok('落到 18 触发飞行捷径到 30', r3.to === 30 && r3.flew, r3);

console.log('--- 撞子 ---');
g.pieces[0][0] = 5;
// 红方第 7 格绝对位 = (0 + 7 - 1) = 6；蓝方要落到 6：(26 + prog - 1) % 52 = 6 → prog = 33
g.pieces[2][1] = 33;
g.seats[2] = 'ai';
var r4 = E.plan(g, 0, 0, 2);
ok('落到 7 应撞掉蓝方棋子', r4.bumps.length >= 1, r4.bumps);
E.apply(g, 0, 0, 2);
ok('被撞棋子回到机场', g.pieces[2][1] === -1);

console.log('--- 迭子（叠子）规则 ---');
// 迭子 = 同一家的 2 架飞机停在同一格
function progOf(seat, targetAbs) {
  for (var q = 1; q <= E.LAST_TRACK; q++) if (E.abs(seat, q) === targetAbs) return q;
  return -1;
}
function stackOn(gg, seat, prog) {           // 让 seat 的两架叠在 prog 上
  gg.pieces[seat][0] = prog;
  gg.pieces[seat][1] = prog;
}

// 1) 正好落在迭子上 → 撞机，迭子全部 + 自己 一起回机场
var gd = E.newGame(['human', 'ai', null, 'ai']);
gd.pieces[0][0] = 5;                          // 黄 prog 5 掷 2 → prog 7
stackOn(gd, 3, progOf(3, E.abs(0, 7)));
var rd = E.plan(gd, 0, 0, 2);
ok('落到敌方迭子上触发同归于尽', rd.to === 7 && rd.selfBack && rd.bumps.length === 2, rd);
E.apply(gd, 0, 0, 2);
ok('撞迭子后自己回机场', gd.pieces[0][0] === -1, gd.pieces[0]);
ok('撞迭子后敌方两架都回机场', gd.pieces[3][0] === -1 && gd.pieces[3][1] === -1, gd.pieces[3]);

// 2) 非 6 点越过迭子 → 走到迭子格后倒退剩余步数（距离 3 掷 5，退 2 格到起点 +1）
var gb = E.newGame(['human', 'ai', null, 'ai']);
gb.pieces[0][0] = 5;
stackOn(gb, 3, progOf(3, E.abs(0, 8)));
var rb = E.plan(gb, 0, 0, 5);
ok('被迭子挡住：走 3 步到迭子格、倒退 2 步停在起点 +1', rb.to === 6 && rb.blocked && !rb.selfBack, rb);
ok('被挡时路径含回退', rb.steps.join() === '6,7,8,7,6', rb.steps);

// 3) 掷 6 → 停在迭子上面，不撞机；下次掷骰必须先走这架
var gs = E.newGame(['human', 'ai', null, 'ai']);
gs.pieces[0][0] = 5;
gs.pieces[0][1] = 20;                         // 另一架可走的飞机，用来验证"只能选卡住的"
stackOn(gs, 3, progOf(3, E.abs(0, 8)));
var rs = E.plan(gs, 0, 0, 6);
ok('掷 6 停在迭子上、不撞机', rs.to === 8 && rs.stuck && !rs.selfBack && rs.bumps.length === 0, rs);
E.apply(gs, 0, 0, 6);
ok('卡住后被标记', gs.stuck[0][0] === true, gs.stuck[0]);
ok('卡住时只能走这一架', E.movable(gs, 0, 3).join() === '0', E.movable(gs, 0, 3));
E.apply(gs, 0, 0, 3);
ok('走完之后卡住标记解除', gs.stuck[0][0] === false, gs.stuck[0]);

// 4) 捷径落点有敌方迭子 → 不能穿越虚线，绕行走外圈
var gf = E.newGame(['human', 'ai', null, 'ai']);
gf.pieces[0][0] = 14;                         // 掷 4 落到 18（捷径入口）
stackOn(gf, 3, progOf(3, E.abs(0, E.FLY_TO)));
var rf = E.plan(gf, 0, 0, 4);
ok('捷径被迭子堵住时不飞、改跳 4 格绕行', rf.to === 22 && rf.flyBlocked && !rf.flew, rf);

// 5) 捷径落点只有 1 架 → 正常穿越并撞掉
var gf2 = E.newGame(['human', 'ai', null, 'ai']);
gf2.pieces[0][0] = 14;
gf2.pieces[3][0] = progOf(3, E.abs(0, E.FLY_TO));
var rf2 = E.plan(gf2, 0, 0, 4);
ok('捷径落点单架可穿越并撞掉', rf2.to === E.FLY_TO && rf2.flew && rf2.bumps.length === 1, rf2);

// 6) 跳跃路线（中间格，不含落点）有敌方迭子 → 跳跃失效
var gj = E.newGame(['human', 'ai', null, 'ai']);
gj.pieces[0][0] = 1;                          // 掷 5 落到 6（跳格），本应跳到 10
stackOn(gj, 3, progOf(3, E.abs(0, 8)));
var rj = E.plan(gj, 0, 0, 5);
ok('跳跃路线上有敌方迭子则跳跃失效', rj.to === 6 && rj.jumpBlocked && !rj.jumped, rj);

// 7) 跳跃落点有敌方迭子（不在路线上）→ 照跳，落地同归于尽
var gj2 = E.newGame(['human', 'ai', null, 'ai']);
gj2.pieces[0][0] = 1;
stackOn(gj2, 3, progOf(3, E.abs(0, 10)));
var rj2 = E.plan(gj2, 0, 0, 5);
ok('跳跃落点是敌方迭子时照跳并同归于尽', rj2.jumped && rj2.to === 10 && rj2.selfBack, rj2);

// 8) 自己的迭子不阻挡
var go = E.newGame(['human', 'ai', null, 'ai']);
go.pieces[0][0] = 5; go.pieces[0][1] = 8; go.pieces[0][2] = 8;
var ro = E.plan(go, 0, 0, 5);
ok('自己的迭子不阻挡，正常通过并跳格', ro.to === 14 && ro.jumped && !ro.blocked, ro);

// 9) 敌方单架不阻挡
var ge2 = E.newGame(['human', 'ai', null, 'ai']);
ge2.pieces[0][0] = 5;
ge2.pieces[3][0] = progOf(3, E.abs(0, 8));
var re2 = E.plan(ge2, 0, 0, 5);
ok('敌方单架不阻挡，可正常穿过', re2.to === 14 && !re2.blocked, re2);

console.log('--- 终点反弹 ---');
g.pieces[0][0] = 55;
var r5 = E.plan(g, 0, 0, 3);
ok('55 掷 3 超出终点后反弹到 56', r5.to === 56, r5.to);
var r6 = E.plan(g, 0, 0, 2);
ok('55 掷 2 正好到 57', r6.to === E.FINISH, r6.to);

console.log('--- 胜利判定 ---');
var g2 = E.newGame(['human', 'ai', null, null]);
g2.pieces[0] = [E.FINISH, E.FINISH, E.FINISH, 56];
E.apply(g2, 0, 3, 1);
ok('四架全部到达即获胜', g2.winner === 0 && g2.pieces[0][3] === E.FINISH, g2.pieces[0]);

console.log('--- 轮转与连掷 6 ---');
var g3 = E.newGame(['human', 'ai', null, null]);
g3.turn = 0; g3.sixes = 0;
E.nextTurn(g3, 6);
ok('掷 6 保留回合', g3.turn === 0);
E.nextTurn(g3, 6);
E.nextTurn(g3, 6);
ok('连续三次 6 后换人', g3.turn === 1, g3.turn);

console.log('--- AI 可选出合法走法 ---');
var g4 = E.newGame(['human', 'ai', null, null]);
g4.pieces[1][0] = 0;
g4.turn = 1;
var ai = E.aiChoose(g4, 1, 3);
ok('AI 返回合法棋子下标', ai >= 0 && ai < 4, ai);

console.log('');
console.log('结果: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
