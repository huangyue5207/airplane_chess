// 音频层：BGM 无缝循环 + 音效，同时兼容微信小游戏与浏览器
//
// 为什么用 WebAudio 而不是 innerAudio / <audio>：
//   两者的 loop 实现都是"播到结尾再把播放头拉回 0"，中间会有一次重开播放流，
//   听感上就是循环点有一段空白。WebAudio 的 AudioBufferSourceNode 设 loop = true
//   是采样级循环，缓冲区首尾直接相接，没有 gap。
//   代价是 BGM 必须是 WAV —— AAC 有编码器前置延迟和尾部 padding，
//   解码后接缝处会露出几十毫秒静音，这也是 m4a 不适合无缝循环的原因。
//
// 素材由 tools/make-audio.py 合成；微信侧读包内文件，预览页读内联 base64。
(function (root) {
  'use strict';

  var P = root.AirplanePlatform;
  var isWX = !!(P && P.isWX);

  // 微信下相对小游戏根目录；预览页可用 AUDIO_BASE 覆盖
  var DIR = root.AUDIO_BASE || 'audio/';
  var FILES = {
    bgm: 'bgm.wav',
    dice: 'dice.wav',
    step: 'step.wav',
    takeoff: 'takeoff.wav',
    bump: 'bump.wav',
    arrive: 'arrive.wav',
    win: 'win.wav',
    tap: 'tap.wav'
  };
  var SFX = ['dice', 'step', 'takeoff', 'bump', 'arrive', 'win', 'tap'];

  // 每类音效的音量（素材本身已归一化，这里做最后配平）
  var VOL = {
    bgm: 0.30,
    dice: 0.50,
    step: 0.34,
    takeoff: 0.46,
    bump: 0.62,
    arrive: 0.48,
    win: 0.55,
    tap: 0.30
  };

  var inline = root.AUDIO_INLINE || null;   // 预览版内联的 base64 数据

  // 通用状态
  var muted = false;        // 总静音（BGM + 音效）
  var bgmOn = true;         // 单独的 BGM 开关：只想安静听音效时可以只关音乐
  var wantBgm = false;      // 业务上"现在应该放 BGM"（与静音互不影响）
  var ready = false;

  function now() {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  }

  // WebAudio 路径
  var ctx = null;
  var webAudio = false;
  var buffers = {};         // name -> AudioBuffer
  var bgmNode = null;       // 当前循环中的 source
  var bgmGain = null;
  var sfxGains = {};
  var decoding = false;

  // 回退路径（WebAudio 不可用时）
  var players = {};

  // ---------------------------------------------------------------- 数据读取

  var B64CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var B64MAP = null;

  // 自己实现 base64 解码：微信小游戏环境不保证有 atob
  function b64ToBuffer(str) {
    if (typeof str !== 'string') return null;
    var comma = str.indexOf(',');
    if (comma >= 0) str = str.slice(comma + 1);          // 去掉 data URI 前缀
    str = str.replace(/[^A-Za-z0-9+/=]/g, '');
    if (!B64MAP) {
      B64MAP = {};
      for (var i = 0; i < B64CHARS.length; i++) B64MAP[B64CHARS.charAt(i)] = i;
    }
    var len = str.length;
    var pad = 0;
    if (len && str.charAt(len - 1) === '=') pad++;
    if (len > 1 && str.charAt(len - 2) === '=') pad++;
    var outLen = Math.floor(len / 4) * 3 - pad;
    if (outLen <= 0) return null;

    var buf = new ArrayBuffer(outLen);
    var u8 = new Uint8Array(buf);
    var p = 0;
    for (var k = 0; k < len; k += 4) {
      var c0 = B64MAP[str.charAt(k)] || 0;
      var c1 = B64MAP[str.charAt(k + 1)] || 0;
      var c2 = B64MAP[str.charAt(k + 2)] || 0;
      var c3 = B64MAP[str.charAt(k + 3)] || 0;
      var v = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
      if (p < outLen) u8[p++] = (v >> 16) & 255;
      if (p < outLen) u8[p++] = (v >> 8) & 255;
      if (p < outLen) u8[p++] = v & 255;
    }
    return buf;
  }

  function readData(name, cb) {
    // 1) 内联 base64（单文件预览 / 分模块预览都走这条，避免 file:// 下的跨域限制）
    if (inline && inline[name]) return cb(b64ToBuffer(inline[name]));

    // 2) 微信：直接读小游戏包内文件（不同基础库对前导斜杠处理不一致，两种都试）
    if (isWX) {
      try {
        var fs = wx.getFileSystemManager();
        var paths = [DIR + FILES[name], '/' + DIR + FILES[name]];
        for (var i = 0; i < paths.length; i++) {
          try {
            var data = fs.readFileSync(paths[i]);
            if (data && data.byteLength !== undefined) return cb(data);
            if (data && data.data) return cb(data.data);
          } catch (e) { /* 试下一个路径 */ }
        }
      } catch (e) { /* 落到下面 */ }
      return cb(null);
    }

    // 3) 浏览器：XHR 读二进制（file:// 下会失败，此时回退到 <audio>）
    try {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', DIR + FILES[name], true);
      xhr.responseType = 'arraybuffer';
      xhr.onload = function () {
        var ok = !!xhr.response && (xhr.status === 200 || xhr.status === 0);
        cb(ok ? xhr.response : null);
      };
      xhr.onerror = function () { cb(null); };
      xhr.send();
    } catch (e) {
      cb(null);
    }
  }

  function decode(name, cb) {
    readData(name, function (ab) {
      if (!ab) return cb(null);
      var done = false;
      var timer = null;
      function fin(b) {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        cb(b || null);
      }
      // 微信部分基础库的 decodeAudioData 可能既不 success 也不 error，
      // 不设超时就会永远卡在"正在解码"，既不响也不回退。
      timer = setTimeout(function () { fin(null); }, 4000);
      try {
        // 微信的 decodeAudioData 是回调式，标准 WebAudio 返回 Promise，两种都接
        var ret = ctx.decodeAudioData(
          ab,
          function (b) { fin(b); },
          function () { fin(null); }
        );
        if (ret && ret.then) ret.then(function (b) { fin(b); }, function () { fin(null); });
      } catch (e) {
        fin(null);
      }
    });
  }

  // ---------------------------------------------------------------- WebAudio

  function createContext() {
    try {
      if (isWX) {
        if (!wx.createWebAudioContext) return null;
        return wx.createWebAudioContext();
      }
      var Ctor = root.AudioContext || root.webkitAudioContext;
      if (!Ctor) return null;
      return new Ctor();
    } catch (e) {
      return null;
    }
  }

  function setupWebAudio() {
    ctx = createContext();
    if (!ctx) return false;
    try {
      bgmGain = ctx.createGain();
      bgmGain.gain.value = muted ? 0 : VOL.bgm;
      bgmGain.connect(ctx.destination);

      for (var i = 0; i < SFX.length; i++) {
        var n = SFX[i];
        var g = ctx.createGain();
        g.gain.value = VOL[n];
        g.connect(ctx.destination);
        sfxGains[n] = g;
      }
    } catch (e) {
      return false;
    }
    return true;
  }

  // BGM 循环：loop 由缓冲区首尾直接相接，采样级无缝
  // 注意只在上下文真正 running 时才 start：在 suspended 上启动，部分浏览器会把 source 丢掉
  var startedAt = 0;        // 启动时刻（用于探测"看起来启动了其实没出声"）
  var startedClock = 0;
  var startFails = 0;       // 连续启动失败次数：微信旧基础库的 createBufferSource 可能直接抛错

  function startBgmNode() {
    if (!webAudio || muted || !bgmOn || bgmNode || !buffers.bgm) return;
    if (ctx && ctx.state && ctx.state !== 'running') return;
    try {
      var src = ctx.createBufferSource();
      src.buffer = buffers.bgm;
      src.loop = true;
      src.loopStart = 0;
      src.loopEnd = buffers.bgm.length / buffers.bgm.sampleRate;
      src.connect(bgmGain);
      if (src.start) src.start(0); else if (src.noteOn) src.noteOn(0);
      bgmNode = src;
      startFails = 0;
      startedAt = now();
      startedClock = ctx.currentTime;
      fadeOutWarm();          // 回到采样级无缝循环，别再和预热元素一起响
    } catch (e) {
      bgmNode = null;
      // 抛错说明这条链路在这个环境根本走不通，尽早切到 innerAudio / <audio>
      if (++startFails >= 2) disableWebAudio();
    }
  }

  function stopBgmNode() {
    if (!bgmNode) return;
    try {
      if (bgmNode.stop) bgmNode.stop(0); else if (bgmNode.noteOff) bgmNode.noteOff(0);
    } catch (e) { /* ignore */ }
    try { bgmNode.disconnect(); } catch (e) { /* ignore */ }
    bgmNode = null;
  }

  function afterResume() {
    if (wantBgm && !muted) startBgmNode();
  }

  function resumeCtx() {
    if (!ctx || !ctx.resume) return;
    try {
      if (ctx.state === 'running') return;
      var p = ctx.resume();
      if (p && p.then) p.then(afterResume, function () { /* 被自动播放策略拦下 */ });
      else setTimeout(afterResume, 50);
    } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------- 静音预热（免点击兜底）
  //
  // 浏览器对「静音自动播放」一律放行，对「有声自动播放」才需要用户手势。
  // 所以先用一个 muted 的 <audio> 把 BGM 跑起来，再解开静音：
  //   · 宿主放行媒体自动播放（Electron 预览、部分 webview）→ 解静音后直接出声，零点击
  //   · 严格策略（Chrome 默认）→ 解静音时元素被 pause，我们退回静音，等首次触碰
  // 一旦 WebAudio 真正跑起来，就把这个元素淡出，回到采样级无缝循环。

  var warmEl = null;
  var warmTried = false;
  var warmFade = null;
  var warmRetry = 0;          // tick 计数：慢速重试的节拍
  var warmUnmixAttempts = 0;  // 解静音尝试过几次（被拦下就别一直撞）

  function warmSrc() {
    if (inline && inline.bgm) return inline.bgm;
    return DIR + FILES.bgm;
  }

  function startWarm() {
    if (isWX || warmEl || muted || !bgmOn || !wantBgm) return;
    try {
      if (typeof Audio === 'undefined') return;
      var el = new Audio(warmSrc());
      el.loop = true;
      el.muted = true;              // 静音起播：不受自动播放策略限制
      el.volume = VOL.bgm;
      el.preload = 'auto';
      if (el.setAttribute) el.setAttribute('playsinline', '');
      if (el.addEventListener) {
        el.addEventListener('error', function () { if (warmEl === el) killWarm(); });
        // 真正开始播（而不是"已调用 play"）才去解静音，否则会被误判成策略拦截。
        // 再压 600ms：WebAudio 通常在 0.7s 内就起来了，先让它有机会，避免两路同播。
        el.addEventListener('playing', function () {
          setTimeout(function () { if (warmEl === el) tryUnmuteWarm(); }, 600);
        });
      }
      var pr = el.play();
      if (pr && pr.catch) pr.catch(function () { /* 连静音都不让播就放弃这条 */ });
      warmEl = el;
      // 兜底：有的宿主不发 playing 事件
      setTimeout(function () { tryUnmuteWarm(); }, 1200);
    } catch (e) { /* ignore */ }
  }

  // force = true 表示这次是用户手势触发的，不计入"被拦次数"
  function tryUnmuteWarm(force) {
    if (!warmEl || warmTried) return;
    if (!wantBgm || muted || !bgmOn) return;
    // WebAudio 已经跑起来了就不需要这条
    if (webAudio && ctx && ctx.state === 'running') { killWarm(); return; }
    if (warmEl.paused) return;              // 还在加载，等 playing 事件再来
    if (!force) {
      if (warmUnmixAttempts >= 3) return;   // 撞三次就够了，之后交给手势
      warmUnmixAttempts++;
    }

    warmTried = true;
    var el = warmEl;
    try {
      el.muted = false;
      el.volume = VOL.bgm;
    } catch (e) { return; }

    setTimeout(function () {
      if (!el || warmEl !== el) return;
      if (el.paused) {
        // 被策略拦下：退回静音待命，等第一次触碰再解
        try {
          el.muted = true;
          var pr = el.play();
          if (pr && pr.catch) pr.catch(function () {});
        } catch (e) { /* ignore */ }
      } else {
        warmUnmixAttempts = 0;
      }
    }, 250);
  }

  function killWarm() {
    var el = warmEl;
    warmEl = null;
    warmTried = false;
    if (warmFade) { clearInterval(warmFade); warmFade = null; }
    if (!el) return;
    try {
      el.muted = true;
      el.pause();
      el.removeAttribute && el.removeAttribute('src');
    } catch (e) { /* ignore */ }
  }

  // WebAudio 接管时淡出，避免两路同播
  function fadeOutWarm() {
    if (!warmEl) return;
    if (warmEl.muted || warmFade) { killWarm(); return; }
    var el = warmEl;
    var v0 = el.volume || VOL.bgm;
    var n = 0;
    warmFade = setInterval(function () {
      n++;
      try { el.volume = Math.max(0, v0 * (1 - n / 5)); } catch (e) { /* ignore */ }
      if (n >= 5) { clearInterval(warmFade); warmFade = null; killWarm(); }
    }, 40);
  }

  // iOS Safari 的音频上下文即使 resume 了，也要先真正播放过一次才出得了声
  var primed = false;
  function prime() {
    if (primed || !ctx) return;
    primed = true;
    try {
      var b = ctx.createBuffer(1, 1, 22050);
      var s = ctx.createBufferSource();
      s.buffer = b;
      s.connect(ctx.destination);
      if (s.start) s.start(0); else if (s.noteOn) s.noteOn(0);
    } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------ 看门狗
  //
  // WebAudio 的启动链路太脆：resume() 的 promise 可能在几百毫秒后才兑现、
  // 也可能在手势结束后才 reject，而缓冲区可能比手势更晚解码完。
  // 任何一环错开，结果就是"点了屏幕也没音乐"，且没有任何回调能补救。
  // 这里用一个低频定时器兜底：只要"该响"而"没响"，就再推一把。

  var ticker = null;
  var resumeTries = 0;

  function disableWebAudio() {
    webAudio = false;
    stopBgmNode();
    killWarm();
    buffers.bgm = null;
    setupFallback();
    if (wantBgm && !muted) playFallbackBgm();
  }

  function tick() {
    if (!wantBgm || muted || !bgmOn) { resumeTries = 0; return; }

    if (!webAudio) {
      // 回退链路：<audio> / innerAudio 被自动播放策略拦下时 paused 会一直是 true
      var p = players.bgm;
      if (!isWX && p && p.paused) playFallbackBgm();
      return;
    }

    if (bgmNode) {
      // 已"启动"但时钟不走 —— 上下文其实没跑起来，或 source 被丢掉
      var t = ctx.currentTime;
      if (typeof t !== 'number' || isNaN(t)) return;    // 取不到时钟就不做死亡判定
      if (t - startedClock > 0.05) { resumeTries = 0; return; }
      if (now() - startedAt > 1500) disableWebAudio();
      return;
    }

    if (!buffers.bgm) return;

    if (ctx.state === 'running') { startBgmNode(); return; }

    // 上下文还挂起：靠静音预热的 <audio> 撑着，至少不是一片安静
    if (!warmEl) {
      startWarm();
    } else if (warmEl.paused) {
      // 被策略拦下后会停在 paused：先保证它以静音状态待命
      try {
        var wp = warmEl.play();
        if (wp && wp.catch) wp.catch(function () {});
      } catch (e) { /* ignore */ }
      // 每 4 秒才试探一次解静音，最多 3 次；之后完全交给手势
      warmRetry++;
      if (warmRetry % 10 === 0 && warmUnmixAttempts < 3) {
        warmUnmixAttempts++;
        warmTried = false;
        tryUnmuteWarm();
      }
    }

    // suspended：开头几秒密集补刀，之后低频重试，避免刷警告
    resumeTries++;
    if (resumeTries <= 6 || resumeTries % 5 === 0) resumeCtx();
  }

  function startTicker() {
    if (ticker) return;
    ticker = setInterval(tick, 400);
  }

  // 加载 BGM；成功后若应该播就立刻播（微信无需手势，浏览器会在首次交互时补上）
  function loadBgm() {
    if (decoding) return;
    decoding = true;
    decode('bgm', function (b) {
      decoding = false;
      if (!b) {
        // 解码失败：退回 innerAudio / <audio>，至少能出声
        webAudio = false;
        setupFallback();
        if (wantBgm) playFallbackBgm();
        return;
      }
      buffers.bgm = b;
      if (wantBgm && !muted) {
        resumeCtx();
        startBgmNode();
        if (!bgmNode) { if (!warmEl) startWarm(); else { warmTried = false; tryUnmuteWarm(true); } }
      }
      loadSfxQueue();
    });
  }

  // 音效逐个解码，用定时器让出主线程，不阻塞首帧
  function loadSfxQueue() {
    if (!webAudio) return;
    var i = 0;
    (function next() {
      if (i >= SFX.length || !webAudio) return;
      var name = SFX[i++];
      decode(name, function (b) {
        if (b) buffers[name] = b;
        setTimeout(next, 10);
      });
    })();
  }

  // ---------------------------------------------------------------- 回退路径

  function createPlayer(name, loop) {
    var vol = VOL[name] || 0.5;
    try {
      if (isWX) {
        var a = wx.createInnerAudioContext();
        a.src = DIR + FILES[name];
        a.loop = !!loop;
        a.volume = vol;
        a.obeyMuteSwitch = false;
        if (a.onError) {
          a.onError(function (e) {
            if (typeof console !== 'undefined' && console.warn) {
              console.warn('[audio] ' + name + ' error', e && e.errMsg);
            }
          });
        }
        return a;
      }
      if (typeof Audio === 'undefined') return null;
      var el = new Audio(DIR + FILES[name]);
      el.loop = !!loop;
      el.volume = vol;
      el.preload = 'auto';
      return el;
    } catch (e) {
      return null;
    }
  }

  function setupFallback() {
    players.bgm = createPlayer('bgm', true);
    for (var i = 0; i < SFX.length; i++) {
      players[SFX[i]] = createPlayer(SFX[i], false);
    }

    // 音频文件就绪前 play() 会直接失败，必须等 canplay 再补一次
    var b = players.bgm;
    if (!b) return;
    if (isWX && b.onCanplay) {
      b.onCanplay(function () {
        if (wantBgm && !muted) playFallbackBgm();
      });
    } else if (!isWX && b.addEventListener) {
      b.addEventListener('canplay', function () {
        if (wantBgm && !muted) playFallbackBgm();
      });
    }
  }

  function playFallbackBgm() {
    if (!players.bgm || muted || !bgmOn) return;
    killWarm();
    try {
      if (isWX) players.bgm.play();
      else {
        var pr = players.bgm.play();
        if (pr && pr.catch) pr.catch(function () { /* 被自动播放策略拦截 */ });
      }
    } catch (e) { /* ignore */ }
  }

  function stopFallbackBgm() {
    if (!players.bgm) return;
    try { players.bgm.pause(); } catch (e) { /* ignore */ }
  }

  function playOne(a, name) {
    if (!a) return;
    try {
      if (isWX) {
        try { a.stop(); } catch (e) { /* ignore */ }
        a.play();
      } else {
        if (a.currentTime > 0.001) a.currentTime = 0;
        var pr = a.play();
        if (pr && pr.catch) pr.catch(function () { /* ignore */ });
      }
    } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------- 生命周期

  // 首次交互解锁。不用"触发一次就卸载"的写法：第一次点击有可能落在缓冲区
  // 还没解码完的窗口里，此时 resume 成功但 startBgmNode 因缺 buffer 直接返回，
  // 之后再没人管。改成一直监听，直到真的响起来才卸。
  function armGestureUnlock() {
    var target = typeof window !== 'undefined' ? window : null;
    if (!target || !target.addEventListener) return;

    var events = ['pointerdown', 'touchstart', 'mousedown', 'keydown'];

    function disarm() {
      for (var i = 0; i < events.length; i++) {
        target.removeEventListener(events[i], onGesture, true);
      }
    }

    function onGesture() {
      if (bgmNode || (!webAudio && players.bgm && !players.bgm.paused)) { disarm(); return; }
      if (warmEl) tryUnmuteWarm(true);
      prime();          // iOS Safari 要求先在手势里放一个静音 buffer 才真正开声
      resumeCtx();
      if (wantBgm && !muted) {
        startBgmNode();
        // 缓冲区还没到、或上下文还没 running：留一次延迟补刀
        setTimeout(function () {
          if (wantBgm && !muted) { resumeCtx(); startBgmNode(); }
        }, 120);
      }
      if (muted) disarm();
    }

    for (var i = 0; i < events.length; i++) {
      target.addEventListener(events[i], onGesture, true);
    }
  }

  function init() {
    if (ready) return;
    ready = true;
    muted = !!P.storage.get('ac_muted', false);
    bgmOn = !P.storage.get('ac_bgm_off', false);

    // 基础库 2.3.0 起 obeyMuteSwitch 需通过此接口统一设置（不跟随系统静音键）
    if (isWX && wx.setInnerAudioOption) {
      try { wx.setInnerAudioOption({ obeyMuteSwitch: false, mixWithOther: true }); } catch (e) { /* ignore */ }
    }

    wantBgm = true;
    webAudio = setupWebAudio();

    if (webAudio) {
      loadBgm();
      if (isWX) resumeCtx();
      else {
        resumeCtx();          // 宿主放行时直接成功
        startWarm();          // 否则先用静音预热把 BGM 跑起来
        armGestureUnlock();   // 再不行就等首次触碰
      }
    } else {
      setupFallback();
      playFallbackBgm();
      if (!isWX) armGestureUnlock();
    }

    startTicker();

    // 切回前台：浏览器可能已把上下文挂起，微信也可能在后台回收
    if (!isWX && typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible' && wantBgm && !muted) {
          resumeCtx();
          startBgmNode();
        }
      });
    }

    if (isWX && wx.onShow) {
      wx.onShow(function () { if (wantBgm && !muted) { resumeCtx(); startBgmNode(); } });
    }
  }

  function startBgm() {
    wantBgm = true;
    if (muted || !bgmOn) return;
    if (webAudio) { startBgmNode(); return; }
    playFallbackBgm();
  }

  function stopBgm() {
    wantBgm = false;
    if (webAudio) stopBgmNode();
    else stopFallbackBgm();
    killWarm();
  }

  // 只关背景音乐，音效照常 —— 嫌 BGM 听腻了但还想要掷骰/击落的反馈时用
  function setBgmOn(v) {
    v = !!v;
    if (bgmOn === v) return bgmOn;
    bgmOn = v;
    P.storage.set('ac_bgm_off', !v);

    if (!v) {
      if (webAudio) stopBgmNode();
      else stopFallbackBgm();
      killWarm();
    } else {
      wantBgm = true;
      if (webAudio) { resumeCtx(); startBgmNode(); if (!bgmNode) { warmTried = false; if (!warmEl) startWarm(); else tryUnmuteWarm(true); } }
      else playFallbackBgm();
    }
    return bgmOn;
  }

  function toggleBgm() {
    return setBgmOn(!bgmOn);
  }

  // 浏览器自动播放策略：首次交互时补一次（app 的点击也会走到这里）
  function unlock() {
    if (warmEl) tryUnmuteWarm(true);
    if (webAudio) {
      prime();
      resumeCtx();
      if (wantBgm) startBgmNode();
    } else if (!isWX && wantBgm) {
      playFallbackBgm();
    }
  }

  function sfx(name) {
    if (muted) return;

    if (webAudio) {
      var buf = buffers[name];
      if (buf) {
        try {
          var src = ctx.createBufferSource();
          src.buffer = buf;
          src.connect(sfxGains[name] || ctx.destination);
          if (src.start) src.start(0); else if (src.noteOn) src.noteOn(0);
          return;
        } catch (e) { /* 落到回退 */ }
      } else if (!players[name]) {
        return;   // WebAudio 在解码这张音效，先不出声，避免两条链路混播
      }
    }

    playOne(players[name], name);
  }

  function setMuted(v) {
    muted = !!v;
    P.storage.set('ac_muted', muted);

    if (warmEl) {
      try { warmEl.muted = muted; } catch (e) { /* ignore */ }
      if (muted) killWarm();
    }

    if (webAudio && bgmGain) {
      // 用增益淡变，避免直接切 0 产生爆音
      try {
        var t = ctx.currentTime;
        var g = bgmGain.gain;
        if (g.setTargetAtTime) g.setTargetAtTime(muted ? 0.0001 : VOL.bgm, t, 0.02);
        else g.value = muted ? 0 : VOL.bgm;
      } catch (e) { /* ignore */ }
      // 静音时直接把循环源停掉，省 CPU；恢复时重建（从头开始）
      if (muted) stopBgmNode();
      else { resumeCtx(); startBgmNode(); }
      return;
    }

    if (muted) stopFallbackBgm();
    else playFallbackBgm();
  }

  function toggle() {
    setMuted(!muted);
    if (!muted) sfx('tap');
    return muted;
  }

  // 当前是否因为浏览器自动播放策略还出不了声（用于首页提示）
  function needsTap() {
    if (isWX || muted || !wantBgm || !bgmOn) return false;
    if (webAudio && ctx) return ctx.state !== 'running';
    var p = players.bgm;
    return !!(p && p.paused);
  }

  root.AirplaneAudio = {
    init: init,
    unlock: unlock,
    sfx: sfx,
    startBgm: startBgm,
    stopBgm: stopBgm,
    setMuted: setMuted,
    toggle: toggle,
    setBgmOn: setBgmOn,
    toggleBgm: toggleBgm,
    needsTap: needsTap,
    get muted() { return muted; },
    get bgmOn() { return bgmOn; },
    debug: function () {
      return {
        players: players,
        webAudio: webAudio,
        state: ctx ? ctx.state : 'none',
        clock: ctx ? +ctx.currentTime.toFixed(3) : -1,
        gain: bgmGain ? +bgmGain.gain.value.toFixed(3) : -1,
        muted: muted,
        bgmOn: bgmOn,
        _ctx: ctx,
        _bgmGain: bgmGain,
        hasBgm: !!buffers.bgm,
        bgmDuration: buffers.bgm ? buffers.bgm.duration : 0,
        bgmSampleRate: buffers.bgm ? buffers.bgm.sampleRate : 0,
        bgmLength: buffers.bgm ? buffers.bgm.length : 0,
        looping: !!bgmNode,
        warm: !!warmEl,
        warmUnmuted: !!(warmEl && !warmEl.muted && !warmEl.paused),
        loaded: Object.keys(buffers),
        started: !!bgmNode
      };
    }
  };
})(typeof GameGlobal !== 'undefined' ? GameGlobal : (typeof globalThis !== 'undefined' ? globalThis : this));
