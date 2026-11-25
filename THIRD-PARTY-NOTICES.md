# 第三方代码声明

本项目包含改编自以下开源项目的代码：

## PlayBox

- 项目地址：https://github.com/yzfly/playbox
- 使用部分：`games/feixingqi/engine.js`（飞行棋规则引擎）
- 许可证：MIT License
- 版权：Copyright (c) 2026 PlayBox contributors

本项目对原始代码做了以下改动：

1. 重写为独立模块并补充类型注释
2. 增加 `finishedCount` 辅助函数
3. 调整轮转与胜负判定的边界处理
4. 与自研的渲染层、平台适配层、交互逻辑集成

原始 MIT 许可证全文如下：

```
MIT License

Copyright (c) 2026 PlayBox contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 被排除的候选项目

评估过程中还查看了以下仓库，因许可证或技术栈原因未采用：

| 仓库 | 原因 |
|---|---|
| `lili0926/player` | 无许可证，默认保留所有权利，不可安全复用 |
| `fallbort/flychess` | Cocos 项目但无许可证 |
| `ZTMYO/MinimalistAeroplaneChess` | AGPL-3.0，对商业分发有传染性 |
| `GleamSlime/yh-h5-weapp-game-frontend` | 无许可证，且含棋牌与商城模块，不符合类目要求 |
| `redtreeai/super-flying-chess` | Python + pygame，无法用于微信小游戏 |

命名含「情侣」的飞行棋项目均涉及成人内容，不符合休闲类目审核要求，全部排除。
