// 将 JS 模块 + 音频素材内联进单个 HTML，生成可直接分享/试玩的预览文件
// 音频以 base64 内联，保证 standalone.html 换电脑、发文件也能带声音
const fs = require('fs');
const path = require('path');

const base = __dirname;
const order = ['platform', 'audio', 'engine', 'render', 'app'];
const scripts = order.map(function (n) {
  return fs.readFileSync(path.join(base, 'minigame/js', n + '.js'), 'utf8');
}).join('\n;\n');

const MIME = { m4a: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav' };
const audioDir = path.join(base, 'minigame/audio');
const audioInline = {};
let audioBytes = 0;

if (fs.existsSync(audioDir)) {
  fs.readdirSync(audioDir).forEach(function (f) {
    const ext = f.split('.').pop().toLowerCase();
    if (!MIME[ext]) return;
    const name = f.replace(/\.[^.]+$/, '');
    const buf = fs.readFileSync(path.join(audioDir, f));
    audioBytes += buf.length;
    audioInline[name] = 'data:' + MIME[ext] + ';base64,' + buf.toString('base64');
  });
}

const audioScript = 'window.AUDIO_INLINE = ' + JSON.stringify(audioInline) + ';';

// 分模块预览页也从这份内联数据读音频：
// 用 file:// 打开时 XHR 读不到 audio/*.wav，只能退回 <audio>，而 <audio> 的循环点有缝
fs.writeFileSync(path.join(base, 'web/audio-inline.js'), audioScript);

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<title>四色飞行队</title>
<style>
  html, body { margin: 0; padding: 0; height: 100%; background: #05070d; overflow: hidden; }
  body { display: flex; align-items: center; justify-content: center; }
  #game { display: block; width: 375px; height: 667px; border-radius: 14px; box-shadow: 0 18px 60px rgba(0,0,0,.55); touch-action: none; -webkit-tap-highlight-color: transparent; }
</style>
</head>
<body>
<canvas id="game"></canvas>
<script>${audioScript}</script>
<script>
${scripts}
</script>
<script>
AirplaneApp.boot(document.getElementById('game'));
</script>
</body>
</html>
`;

fs.writeFileSync(path.join(base, 'web/standalone.html'), html);
console.log('generated web/standalone.html',
  (html.length / 1024).toFixed(1) + 'KB',
  '(audio ' + (audioBytes / 1024).toFixed(0) + 'KB → base64)');
