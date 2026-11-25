#!/usr/bin/env node
// 真机调试 console 抓取器
//
// 微信开发者工具的「真机调试」会在本机开一个 CDP 端口（默认 16822），
// 调试窗口就是通过它和手机上的 AppService 通信的。本脚本直连同一个端口，
// 因此可以读到真机的 console 输出，也能在手机上执行代码取状态。
//
// 用法：
//   node tools/wx-console.js                # 抓 8 秒 console + 打一次状态快照
//   node tools/wx-console.js --watch        # 持续监听，Ctrl+C 退出
//   node tools/wx-console.js --eval '1+1'   # 只在真机上执行一个表达式
//   node tools/wx-console.js --port 16822   # 指定端口
//
// 前提：工具里已点「真机调试」并且手机保持连着（游戏是否在前台都行）。
// 注意：真机调试未开启时端口不存在，脚本会提示。

const fs = require('fs');
const os = require('os');
const path = require('path');

const WS_PATH = (() => {
  const tries = [
    path.join(__dirname, '..', 'node_modules', 'ws'),
    '/tmp/pptr/node_modules/ws'
  ];
  for (const p of tries) {
    try { return require.resolve(p); } catch (e) { /* next */ }
  }
  return null;
})();

const WX_TOOL_DIR = path.join(os.homedir(), 'Library', 'Application Support', '微信开发者工具');

// 从工具的远程调试日志里读出当前 ws 端口：inspectUrl: '...&ws=127.0.0.1:16822'
// 只认最新一个日志文件不够——端口那行往往打在上一个文件里，所以按时间倒序多找几个。
function findPortFromLogs() {
  const files = [];
  try {
    for (const dir of fs.readdirSync(WX_TOOL_DIR)) {
      const logDir = path.join(WX_TOOL_DIR, dir, 'WeappLog', 'logs');
      if (!fs.existsSync(logDir)) continue;
      for (const f of fs.readdirSync(logDir)) {
        if (!f.endsWith('.log')) continue;
        const full = path.join(logDir, f);
        files.push({ full, mtimeMs: fs.statSync(full).mtimeMs });
      }
    }
  } catch (e) {
    return null;
  }
  if (!files.length) return null;
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const item of files.slice(0, 6)) {
    let text;
    try { text = fs.readFileSync(item.full, 'utf8'); } catch (e) { continue; }
    const m = [...text.matchAll(/ws=127\.0\.0\.1:(\d+)/g)];
    if (m.length) {
      return { port: Number(m[m.length - 1][1]), mtime: item.mtimeMs };
    }
  }
  return { port: null, mtime: files[0].mtimeMs };
}

// 日志里没有端口时直接问系统：谁在监听 168xx
function scanByLsof() {
  try {
    const out = require('child_process').execSync(
      'lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null || true',
      { encoding: 'utf8', timeout: 5000 }
    );
    const ports = [];
    for (const line of out.split('\n')) {
      const m = line.match(/:(\d{5})\s+\(LISTEN\)/);
      if (!m) continue;
      const p = Number(m[1]);
      if (p >= 16800 && p <= 16850 && ports.indexOf(p) < 0) ports.push(p);
    }
    return ports.sort();
  } catch (e) {
    return [];
  }
}

function parseArgs(argv) {
  const out = { watch: false, eval: null, port: null, timeout: 8000, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--watch') out.watch = true;
    else if (a === '--eval') out.eval = argv[++i];
    else if (a === '--port') out.port = Number(argv[++i]);
    else if (a === '--timeout') out.timeout = Number(argv[++i]);
    else if (a === '--quiet') out.quiet = true;
    else if (a === '--help' || a === '-h') {
      console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(3, 17).join('\n'));
      process.exit(0);
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));

if (!WS_PATH) {
  console.error('缺少 ws 模块。在项目根目录执行：npm i ws');
  process.exit(1);
}
const WebSocket = require(WS_PATH);

const found = args.port ? { port: args.port } : findPortFromLogs();
let port = found && found.port;

if (!port) {
  // 日志里没有（新开的日志文件、或端口换过），退一步问系统
  const hits = scanByLsof();
  if (hits.length) {
    port = hits[0];
    if (!args.quiet) console.log('日志里没有端口记录，从监听列表里取到 ' + port);
  }
}

if (!port) {
  console.error('找不到真机调试端口：当前没有进程在监听 168xx。');
  console.error('处理：在开发者工具里点一次「真机调试」，让手机重新连上，再跑这个脚本。');
  process.exit(1);
}

const age = found && found.mtime ? Math.round((Date.now() - found.mtime) / 1000) : null;
if (!args.quiet) {
  console.log('调试端口 127.0.0.1:' + port + (age !== null ? '（日志更新于 ' + age + ' 秒前）' : ''));
  if (age !== null && age > 300) {
    console.log('⚠ 日志已经 ' + Math.round(age / 60) + ' 分钟没更新，真机调试可能已断开。');
  }
}

const ws = new WebSocket('ws://127.0.0.1:' + port, { perMessageDeflate: false });
let seq = 0;
const pending = new Map();

function cmd(method, params) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params: params || {} }));
  return new Promise((resolve) => pending.set(id, resolve));
}

function evalOnDevice(expression) {
  return cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    .then((r) => {
      if (!r) return { error: 'no result' };
      if (r.exceptionDetails) {
        return { error: (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text };
      }
      const res = r.result || {};
      return { value: 'value' in res ? res.value : res.description };
    });
}

// 真机调试背后有两个执行上下文：一个是 AppService 底层初始化环境（有 require/define，
// 但没有我们的模块），一个是游戏逻辑层（GameGlobal 上挂着 AirplaneApp）。
// evaluate 会随机落到其中之一，所以先探测、命中游戏层再执行真正的表达式。
const PROBE = '(typeof GameGlobal !== "undefined" && GameGlobal.AirplaneApp) ? 1 : 0';

async function evalOnGame(expression, tries) {
  const max = tries || 12;
  let lastErr = null;
  for (let i = 0; i < max; i++) {
    const p = await evalOnDevice(PROBE);
    if (p.value === 1) {
      const r = await evalOnDevice(expression);
      if (!r.error) return r;
      // 探测命中了游戏层，但真正执行时又飘回底层环境——再试一轮
      lastErr = r;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return lastErr || { error: 'NO_GAME' };
}


// 一次性取真机现场：环境 + 游戏状态 + 音频状态
const SNAPSHOT = `(function () {
  var out = { env: {}, game: {}, audio: {} };
  try {
    var si = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    out.env = {
      sdk: (wx.getAppBaseInfo ? wx.getAppBaseInfo().SDKVersion : si.SDKVersion) || 'n/a',
      win: si.windowWidth + 'x' + si.windowHeight,
      dpr: si.pixelRatio,
      safeTop: si.safeArea ? si.safeArea.top : null,
      model: si.model || si.brand || 'n/a',
      system: si.system || 'n/a'
    };
  } catch (e) { out.env.error = e.message; }

  var g = (typeof GameGlobal !== 'undefined') ? GameGlobal : globalThis;
  out.game.loaded = typeof g.AirplaneApp === 'object' && g.AirplaneApp !== null;
  if (out.game.loaded) {
    var s = g.AirplaneApp.state || {};
    out.game.scene = s.scene;
    out.game.phase = s.phase;
    out.game.turn = s.game ? s.game.turn : null;
    out.game.muted = s.muted;
    out.game.bgmOn = s.bgmOn;
    out.game.paused = s.paused;
    out.game.localCount = s.localCount;
  }

  if (g.AirplaneAudio && g.AirplaneAudio.debug) {
    var d = g.AirplaneAudio.debug();
    out.audio = {
      ctx: d.state,
      clock: d.clock,
      looping: d.looping,
      webAudio: d.webAudio,
      gain: d.gain,
      hasBgm: d.hasBgm,
      bgmSec: Math.round((d.bgmDuration || 0) * 10) / 10,
      bgmRate: d.bgmSampleRate,
      loaded: (d.loaded || []).length,
      warm: d.warm ? (d.warmUnmuted ? 'ON' : 'muted') : null,
      muted: d.muted,
      bgmOn: d.bgmOn
    };
  }
  return JSON.stringify(out);
})()`;

function fmtConsole(p) {
  const args2 = (p.args || []).map((a) => {
    if (a.type === 'string') return a.value;
    if ('value' in a) return typeof a.value === 'object' ? JSON.stringify(a.value) : String(a.value);
    return a.description || a.type;
  });
  const t = p.type && p.type !== 'log' ? 'console.' + p.type : 'console';
  return '[' + t + '] ' + args2.join(' ');
}

const seenErr = [];
ws.on('message', (raw) => {
  let m;
  try { m = JSON.parse(raw.toString()); } catch (e) { return; }
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result || m.error); pending.delete(m.id); return; }
  if (m.method === 'Runtime.consoleAPICalled') {
    const line = fmtConsole(m.params);
    if (!args.quiet || /error|warn|airplane|audio|EXCEPTION/i.test(line)) console.log(line);
  } else if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params.exceptionDetails;
    const txt = '[EXCEPTION] ' + d.text + ' ' + ((d.exception && d.exception.description) || '');
    seenErr.push(txt);
    console.log(txt);
  } else if (m.method === 'Log.entryAdded') {
    const e = m.params.entry;
    if (e.level === 'error' || e.level === 'warning') console.log('[' + e.level + '/' + e.source + '] ' + e.text);
  }
});

ws.on('error', (e) => {
  console.error('连接失败：' + e.message);
  console.error('端口 ' + port + ' 不通，多半是真机调试已断开——重新点一次「真机调试」即可。');
  process.exit(1);
});

ws.on('open', async () => {
  await cmd('Runtime.enable');
  await cmd('Log.enable');
  await new Promise((r) => setTimeout(r, 400));

  if (args.eval !== null) {
    const r = await evalOnGame(args.eval);
    if (r.error === 'NO_GAME') {
      console.log('没连到游戏逻辑层：手机上的小游戏没在运行，先在手机上打开它。');
      process.exit(2);
    }
    console.log(r.error ? '执行出错：' + r.error : JSON.stringify(r.value, null, 1));
    process.exit(0);
  }

  let snap = await evalOnGame(SNAPSHOT);
  if (snap.error === 'NO_GAME') {
    // 游戏没跑也把环境信息取回来，方便判断是没运行还是连错了
    snap = await evalOnDevice(SNAPSHOT);
  }
  if (snap.error) {
    console.log('现场快照失败：' + snap.error);
  } else {
    let o;
    try { o = JSON.parse(snap.value); } catch (e) { o = null; }
    if (o) {
      console.log('\n=== 真机环境 ===');
      console.log('  基础库 ' + o.env.sdk + '  ' + o.env.model + ' / ' + o.env.system);
      console.log('  窗口 ' + o.env.win + '  dpr ' + o.env.dpr + '  安全区顶 ' + o.env.safeTop);
      console.log('\n=== 游戏 ===');
      if (!o.game.loaded) {
        console.log('  未运行（AppService 里还没有 AirplaneApp）——请在手机上打开小游戏');
      } else {
        console.log('  场景 ' + o.game.scene + ' / ' + o.game.phase + '  turn ' + o.game.turn +
          '  paused ' + !!o.game.paused + '  muted ' + !!o.game.muted +
          '  bgmOn ' + (o.game.bgmOn !== false));
      }
      console.log('\n=== 音频 ===');
      if (!o.audio || !Object.keys(o.audio).length) {
        console.log('  模块未加载');
      } else {
        console.log('  上下文 ' + o.audio.ctx + '  clock ' + o.audio.clock + '  looping ' + (o.audio.looping ? 'Y' : '-'));
        console.log('  WebAudio ' + (o.audio.webAudio ? 'on' : 'off') + '  gain ' + o.audio.gain +
          '  预热元素 ' + (o.audio.warm || '-'));
        console.log('  BGM ' + (o.audio.hasBgm ? o.audio.bgmSec + 's @' + o.audio.bgmRate + 'Hz' : '未解码') +
          '  已加载 ' + o.audio.loaded + ' 个');
      }
    } else {
      console.log(snap.value);
    }
  }

  console.log('\n=== console 输出 ===');
  if (!args.watch) {
    console.log('（监听 ' + (args.timeout / 1000) + ' 秒，加 --watch 持续监听）');
    setTimeout(() => {
      console.log('\n--- 结束 ---');
      process.exit(0);
    }, args.timeout);
  } else {
    console.log('（持续监听中，Ctrl+C 退出）');
  }
});

process.on('SIGINT', () => {
  console.log('\n已断开。');
  process.exit(0);
});
