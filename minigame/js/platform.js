// 平台适配层：同一套代码同时运行在浏览器预览与微信小游戏环境
// 设计分辨率 375x667（竖屏），等比缩放并居中留边
(function (root) {
  'use strict';

  var DW = 375;
  var DH = 667;

  var isWX = typeof wx !== 'undefined' && typeof wx.createCanvas === 'function';

  var canvas = null;
  var ctx = null;
  var W = DW;
  var H = DH;
  var dpr = 1;
  var scale = 1;
  var offsetX = 0;
  var offsetY = 0;
  var safeTop = 0;
  var inited = false;

  function layout() {
    if (isWX) {
      var info;
      try {
        info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      } catch (e) {
        info = { windowWidth: DW, windowHeight: DH, pixelRatio: 2 };
      }
      W = info.windowWidth || DW;
      H = info.windowHeight || DH;
      dpr = info.pixelRatio || 1;
    } else {
      var rect = canvas.getBoundingClientRect();
      W = Math.max(1, Math.round(rect.width || window.innerWidth));
      H = Math.max(1, Math.round(rect.height || window.innerHeight));
      dpr = window.devicePixelRatio || 1;
    }

    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);

    scale = Math.min(W / DW, H / DH);
    offsetX = (W - DW * scale) / 2;
    offsetY = (H - DH * scale) / 2;

    // 刘海屏安全区：换算到设计坐标，供顶部按钮避让
    safeTop = 0;
    if (isWX) {
      try {
        var sa = info.safeArea;
        if (sa && sa.top) safeTop = Math.max(0, (sa.top - offsetY) / scale);
      } catch (e) { safeTop = 0; }
    }

    ctx = canvas.getContext('2d');
    applyTransform();
  }

  function applyTransform() {
    if (!ctx) return;
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * offsetX, dpr * offsetY);
  }

  // 清屏：先用物理像素铺满整屏背景，再恢复设计坐标系
  function clear(bg) {
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = bg || '#0b0d14';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
    applyTransform();
  }

  function init(customCanvas) {
    if (inited) return;
    canvas = customCanvas || (isWX ? wx.createCanvas() : null);
    if (!canvas) throw new Error('canvas not found');
    layout();
    inited = true;

    if (isWX && wx.onWindowResize) {
      wx.onWindowResize(function () { layout(); });
    } else if (!isWX) {
      window.addEventListener('resize', function () { layout(); });
    }
  }

  // 触摸/点击：回传设计坐标系下的坐标
  function onTap(fn) {
    function handle(clientX, clientY) {
      var lx = (clientX - offsetX) / scale;
      var ly = (clientY - offsetY) / scale;
      fn(lx, ly);
    }

    if (isWX) {
      wx.onTouchStart(function (e) {
        var t = e.touches && e.touches[0];
        if (t) handle(t.clientX, t.clientY);
      });
    } else {
      canvas.addEventListener('pointerdown', function (e) {
        var rect = canvas.getBoundingClientRect();
        handle(e.clientX - rect.left, e.clientY - rect.top);
      });
    }
  }

  var raf = typeof requestAnimationFrame === 'function'
    ? function (fn) { return requestAnimationFrame(fn); }
    : function (fn) { return setTimeout(function () { fn(Date.now()); }, 16); };

  var storage = {
    get: function (k, d) {
      try {
        if (isWX) {
          var v = wx.getStorageSync(k);
          return (v === '' || v === null || v === undefined) ? d : v;
        }
        var raw = window.localStorage.getItem(k);
        return raw == null ? d : JSON.parse(raw);
      } catch (e) { return d; }
    },
    set: function (k, v) {
      try {
        if (isWX) { wx.setStorageSync(k, v); }
        else { window.localStorage.setItem(k, JSON.stringify(v)); }
      } catch (e) { /* ignore */ }
    }
  };

  function vibrate(short) {
    try {
      if (isWX && wx.vibrateShort) wx.vibrateShort({ type: short ? 'light' : 'medium' });
      else if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(short ? 12 : 30);
    } catch (e) { /* ignore */ }
  }

  root.AirplanePlatform = {
    DW: DW,
    DH: DH,
    isWX: isWX,
    init: init,
    clear: clear,
    onTap: onTap,
    raf: raf,
    storage: storage,
    vibrate: vibrate,
    get canvas() { return canvas; },
    get ctx() { return ctx; },
    get W() { return W; },
    get H() { return H; },
    get scale() { return scale; },
    get safeTop() { return safeTop; }
  };
})(typeof GameGlobal !== 'undefined' ? GameGlobal : (typeof globalThis !== 'undefined' ? globalThis : this));
