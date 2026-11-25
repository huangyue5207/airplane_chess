// 微信小游戏入口
require('./js/platform.js');
require('./js/audio.js');
require('./js/engine.js');
require('./js/render.js');
require('./js/app.js');

var G = typeof GameGlobal !== 'undefined' ? GameGlobal : globalThis;
G.AirplaneApp.boot();
