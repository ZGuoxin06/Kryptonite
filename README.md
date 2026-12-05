# 捏捏星球 · Kryptonite

一颗捏捏乐质感的地球：可以点、可以堆、可以砸，炸飞的碎片会被小人捡回来补成新的地形。

当前仓库是 **可运行的框架版本**，对应开发规格 [docs/game-spec.html](docs/game-spec.html)。

## 运行

零依赖、零构建，用任意静态服务器打开即可（`type="module"` 不能用 `file://` 直接打开）。

```bash
python -m http.server 5173        # http://localhost:5173
# 或
npm run serve                     # npx serve .
```

three.js 已放在 `vendor/three.module.js`，通过 `index.html` 里的 import map 引入。

## 操作

| 操作 | 行为 |
| --- | --- |
| 左键点击 / 拖动星球 | 堆叠粘土块 |
| 右键点击星球 | 挖走一块，碎片飞向轨道 |
| 拖动空白处 / 右键拖动 | 旋转视角 |
| 滚轮 | 缩放 |
| 1 / 2 / 3 | 拳击 / 斩击 / 爆炸 |

## 已实现

- 球面高度场形变：堆叠、挖掘、技能挖坑，顶点位置与法线实时重建
- 捏捏乐材质：程序化地球贴图、清漆高光、受击压扁回弹
- 粘土账本：core / surface / orbit / carrying / solid 五池守恒
- 三种技能：拳击、斩击（沿切面取样）、爆炸，含冷却、碎片、冲击环、镜头震动、顿帧
- 轨道碎片：飞散 → 入轨 → 公转，等待回收
- 小人：发现碎片 → 搬运 → 找缺口 → 修补 → 欢呼，不可摧毁；空闲时会接下建造任务
- 生态：修补推高生态值；树木自然生长，小人开垦田地、盖小屋，生态高时涌出河流
- HUD：生态值、粘土存量、输入源、技能冷却

## 接口预留

| 模块 | 状态 |
| --- | --- |
| `src/input/GestureProvider.js` | 骨架，待接入 MediaPipe Hands |
| `src/input/MotionProvider.js` | 已实现 WebSocket 接收，等待手机端与 8787 端口服务 |
| 手机端网页 | 未实现 |

## 目录

```
src/
  core/      Game / 事件总线 / 粘土账本 / 参数
  world/     星球 / 相机 / 碎片 / 星空
  input/     指针 / 手势 / 手机体感
  skills/    三种破坏技能
  minions/   小人回收与修补
  ecology/   生态演替
  ui/        HUD
docs/        开发规格
```
