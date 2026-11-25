// 整局模拟：四名 AI 互相对战，验证对局能正常结束
require('./minigame/js/engine.js');
var E = globalThis.AirplaneEngine;

function simulate(seats, maxTurns) {
  var g = E.newGame(seats);
  var turns = 0;
  var guard = 0;
  while (g.winner < 0 && turns < maxTurns && guard < maxTurns * 4) {
    guard++;
    var p = g.turn;
    var dice = E.rollDice(g, p);
    var opts = E.movable(g, p, dice);
    if (opts.length) {
      var i = E.aiChoose(g, p, dice);
      E.apply(g, p, i, dice);
    }
    if (g.winner >= 0) break;
    E.nextTurn(g, dice);
    turns++;
  }
  return { winner: g.winner, turns: turns, rank: g.rank.slice() };
}

var finished = 0;
var totalTurns = 0;
var runs = 200;
var seatSets = [
  ['ai', 'ai', 'ai', 'ai'],
  ['ai', 'ai', null, null],
  ['ai', 'ai', 'ai', null]
];

for (var r = 0; r < runs; r++) {
  var seats = seatSets[r % seatSets.length];
  var res = simulate(seats, 20000);
  if (res.winner >= 0) { finished++; totalTurns += res.turns; }
  else { console.log('未结束的一局:', seats, 'turns=', res.turns); }
}

var active = seatSets.reduce(function (n, s) { return n + s.filter(Boolean).length; }, 0) / seatSets.length;

console.log('模拟局数:', runs);
console.log('正常结束:', finished, '(' + (finished / runs * 100).toFixed(1) + '%)');
console.log('平均回合数:', (totalTurns / Math.max(1, finished)).toFixed(0));
process.exit(finished === runs ? 0 : 1);
