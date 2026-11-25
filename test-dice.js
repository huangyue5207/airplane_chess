// 验证「开局防挫败」骰子机制：全在机场时 6 的概率随连续失败次数递增
require('./minigame/js/engine.js');
var E = globalThis.AirplaneEngine;

function sample(missStreak, n) {
  var g = E.newGame(['human', null, null, null]);
  g.missStreak[0] = missStreak;
  var six = 0;
  for (var i = 0; i < n; i++) {
    g.missStreak[0] = missStreak;
    var v = E.rollDice(g, 0);
    if (v === 6) six++;
  }
  return six / n;
}

console.log('=== 全部飞机在机场时，掷出 6 的概率 ===');
var expect = [0.24, 0.24, 0.40, 0.53, 0.66, 0.76, 0.76];
var ok = true;
for (var m = 0; m <= 6; m++) {
  var p = sample(m, 40000);
  var pass = Math.abs(p - expect[m]) < 0.02;
  if (!pass) ok = false;
  console.log((pass ? '  PASS  ' : '  FAIL  ') + '连续失败 ' + m + ' 次 -> 6 的概率 ' + (p * 100).toFixed(1) + '%（期望 ' + (expect[m] * 100).toFixed(0) + '%）');
}

console.log('');
console.log('=== 有飞机在场上时，应保持标准 1/6 ===');
var g2 = E.newGame(['human', null, null, null]);
g2.pieces[0][0] = 5;
var six2 = 0;
for (var k = 0; k < 40000; k++) {
  g2.missStreak[0] = 0;
  g2.pieces[0][0] = 5;
  if (E.rollDice(g2, 0) === 6) six2++;
}
var pr = six2 / 40000;
var pass2 = Math.abs(pr - 1 / 6) < 0.01;
if (!pass2) ok = false;
console.log((pass2 ? '  PASS  ' : '  FAIL  ') + '6 的概率 ' + (pr * 100).toFixed(1) + '%（期望 16.7%）');

console.log('');
console.log('=== 最坏情况：连续多久一定起飞 ===');
var worst = 0;
for (var t = 0; t < 2000; t++) {
  var g3 = E.newGame(['human', null, null, null]);
  var rolls = 0;
  while (rolls < 30) {
    rolls++;
    if (E.rollDice(g3, 0) === 6) break;
  }
  if (rolls > worst) worst = rolls;
}
console.log('  最长连续 ' + worst + ' 次才掷出 6（2000 次试验）');

console.log('');
console.log(ok ? '结果: 全部通过' : '结果: 有失败项');
process.exit(ok ? 0 : 1);
