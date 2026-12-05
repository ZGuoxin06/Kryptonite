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

## 手机手柄

手机和电脑连同一 Wi-Fi，手机浏览器用 **HTTPS** 打开 `https://<电脑局域网 IP>:5174/phone.html`
（桌面页右下角「手机手柄」面板可展开二维码直接扫）。PC 页面仍走 `http://<电脑局域网 IP>:5173`。

- 体感必须 HTTPS（secure context）：`server.mjs` 同时监听 http 5173（PC）与 https 5174（手机）；首次启动自动用 Git 自带 openssl 在 `certs/` 生成自签证书（SAN 含当前局域网 IPv4，10 年有效）
- 首次手机打开会提示证书不受信任：Android Chrome 点「高级 → 继续前往」；iOS Safari 点「显示详细信息 → 访问此网站」
- 换网络 / IP 变化后：删掉 `certs/` 目录重启服务会自动重新生成
- 体感招式按「速度 + 方向」识别：向电脑方向推出 = 拳击；横挥 / 竖劈 = 斩击；拉回自己 = 爆破
- 力度跟随挥速：峰值速度归一化为 power（0.35–1），桌面端破坏深度与碎片量按 power 缩放，手机端命中提示也带百分比
- 触摸兜底：点按 = 捏土；横滑 = 斩击；长按 = 蓄力爆炸；底部三个按钮手动出招
- 命中时手机震动（Android）、闪技能色、累计命中数；手机 HUD 显示最近一招与力度条；桌面端右下角显示连接状态
- 链路：`server.mjs` 内置 SSE + POST（`/api/events`、`/api/phone`、`/api/hit`），零依赖
- 识别参数集中在 `src/phone/swing.js` 的 `SWING_DEFAULTS`（起挥阈值、速度→力度区间、冷却、方向主导比）
- 体感打不开时页面分级提示：非 HTTPS →「需要 HTTPS 打开」（顶部横幅一键切到 5174）；HTTPS 下仍没有 DeviceMotionEvent →「此浏览器无运动传感器接口，请换 Chrome」；授权被拒或超时 →「权限被拒绝，检查设置」。http 下触摸和按钮照常可用

## 摄像头体感（桌面摄像头）

用电脑摄像头识别**手部**动作，出招与手机/键鼠共用同一条技能管线（`Game.cast` → `SkillSystem`：拳 / 爆，速度决定力度）。

- 必须用 **HTTPS** 打开 PC 页面：`https://<电脑局域网 IP>:5174/`（自签证书首次访问点「高级 → 继续前往」）；http 页面上点开关会提示改用 HTTPS 并给出链接
- 左下角「摄像头体感」胶囊 → 开启摄像头 → 浏览器允许权限；把手伸进画面即可
- 招式只有两招：**握拳保持约 0.2 秒 = 爆炸**（自然握 0.5~1 秒同样触发，一次握拳只炸一下）；**张掌或握拳朝镜头推近 = 拳击（打裂星球）**，推得越快破坏越强；面板显示最近一招与力度
- 面板内有一行**可见诊断**（cam-v3）：模型/代理（CPU/GPU）、检测 FPS、当前检出几只手、握拳候选与推近指标；模型加载或推理异常直接显示在这里，不再只进 console
- 手部模型 MediaPipe Hand Landmarker，资源在 `vendor/mediapipe/`（`vision_bundle.mjs` + wasm + `hand_landmarker.task`），本地离线运行，无 CDN 运行时依赖
- 识别参数集中在 `src/input/camera-gesture.js` 的 `HAND_DEFAULTS`（握拳判定阈值、保持时长、推近阈值、力度区间、冷却）；默认 CPU 推理最稳，GPU 可用 `?gpucam=1` 尝试（失败自动回退 CPU）
- 模型加载失败 / 无摄像头 / 权限被拒都会在面板内给出对应提示；手机手柄与键鼠输入不受影响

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
| 手机端网页 | 已实现（`phone.html`，SSE + POST 链路） |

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
