# 捏捏星球 · Kryptonite

一颗捏捏乐质感的地球沙盒：点它、堆它、砸它，炸飞的碎片会被小人捡回来补成新的地形；生态值涨起来后，星球上会长树、开田、盖屋、流出河流。

## 启动器（推荐）

仓库根目录提供三个 Windows 双击入口：

| 启动器 | 启动内容 | 运行要求 |
| --- | --- | --- |
| `启动游戏.bat` | 网页版（含手机隧道） | 已安装 Node.js 18+ |
| `局域网分享.bat` | 只启动局域网游戏服务（常驻） | 已安装 Node.js 18+ |
| `启动桌面版.bat` | 桌面游戏 | 本地存在 `dist\Kryptonite\Kryptonite.exe` |
| `启动桌宠.bat` | 桌面宠物 | 已安装 Node.js，首次需联网安装依赖 |
| `一键更新.bat` | 更新代码 | 已安装 Git，能访问 GitHub |

### 启动游戏.bat

- 自动检测 `5173`：如果被其他程序占用，会自动改用 `5175`
- 最小化启动本地服务，等待端口就绪后打印电脑端和手机端地址
- 自动建立手机 HTTPS 隧道（`tools/tunnel.mjs`），手机可以直接打开打印出的公网地址
- 会打开「Kryptonite 服务窗口」和「Kryptonite 手机隧道」两个最小化窗口，关闭它们即停止

### 启动桌面版.bat

- 直接打开 `dist\Kryptonite\Kryptonite.exe`
- 如果 `dist\Kryptonite` 不存在，会提示先完成打包
- 桌面版是便携程序，整个 `dist\Kryptonite` 文件夹必须保持完整

### 启动桌宠.bat

- 启动 `desktop-pet` 桌面宠物
- 首次运行会自动执行 `npm install`，需要联网
- 桌宠右键菜单：重置星球 / 切换置顶 / 打开游戏 / 退出

### 一键更新.bat

- 自动拉取 `origin/main` 的最新代码
- 本地已跟踪文件有未提交修改时，会先自动 `git stash`，更新后再恢复
- 如果存在 `dist\Kryptonite`，会把最新源码同步进桌面版
- 更新完成后，重新启动游戏即可

> 首次运行桌面程序时，Windows 可能弹出 SmartScreen 或防火墙提示，选择「仍要运行 / 允许访问」即可。
>
> 如果窗口一闪而过，在命令行里运行对应的 `.bat` 可以看到具体报错。常见原因是未安装 Node.js、`dist\Kryptonite` 不完整、依赖安装失败，或被杀毒软件拦截。
>
> 桌面版程序约 400MB，放在 `dist\Kryptonite`，不随 Git 仓库提交；新克隆仓库后需要先自行打包，`启动桌面版.bat` 才能使用。

## 快速开始（网页版）

需要 Node.js 18+，项目零依赖、零构建：

```bash
node server.mjs 5173
```

浏览器打开 http://localhost:5173 。也可以用 `npm run serve`（等价），或直接双击根目录的 `启动游戏.bat`。

> 不要直接双击 `app/index.html`：`file://` 下 ES Module 和 Worker 无法加载。

## 局域网分享（别人无需下载仓库）

让同局域网的人直接玩：

1. 电脑上启动服务：双击 `局域网分享.bat`（推荐，只起服务、常驻窗口）；也可以用 `启动游戏.bat` 或运行 `node server.mjs 5173`
2. 启动窗口会打印 `局域网：http://192.168.x.x:5173/`（以实际打印的 IP 为准）
3. 把这个地址发给同一 Wi-Fi / 局域网里的人，他们用浏览器打开即可；不需要克隆仓库，也不需要安装 Node.js

注意：

- 提供游戏的电脑必须保持开机、服务窗口不能关闭；所有人要在同一个局域网
- 换 Wi-Fi 或 IP 变化后，重启服务并重新发新地址
- 如果对方打不开，在 Windows 防火墙里允许 `node.exe` 通过**专用网络**，或用管理员命令行放行本地子网（不带 `remoteip=localsubnet` 会对公网敞开，注意安全）：

```bat
netsh advfirewall firewall add rule name="Kryptonite LAN HTTP 5173" dir=in action=allow protocol=TCP localport=5173 remoteip=localsubnet profile=private,public
netsh advfirewall firewall add rule name="Kryptonite LAN HTTPS 5174" dir=in action=allow protocol=TCP localport=5174 remoteip=localsubnet profile=private,public
```

- 上面是 HTTP 地址，打开游戏网页够用；手机体感手柄和摄像头体感需要 HTTPS，用启动器打印的 `https://...:5174/phone.html` 或公网隧道地址

## 操作

| 操作 | 行为 |
| --- | --- |
| 左键点击 / 拖动星球 | 堆叠粘土块 |
| 右键点击星球 | 挖走一块，碎片飞向轨道 |
| 拖动空白处 / 右键拖动 | 旋转视角 |
| 滚轮 | 缩放 |
| 1 / 2 / 3 / 4 | 拳击 / 斩击 / 爆炸 / 一阳指 |
| `[` / `]` | 缩小 / 放大笔刷 |

## 手机手柄

手机和电脑连同一 Wi-Fi：

1. 电脑打开游戏，点右下角「手机手柄」展开二维码
2. 手机扫码，或直接用手机浏览器打开 `https://<电脑局域网 IP>:5174/phone.html`

体感：向电脑方向推 = 拳击；横挥 / 竖劈 = 斩击；拉回自己 = 爆炸；长按 = 蓄力。

触摸兜底：点按 = 捏土；横滑 = 斩击；长按 = 蓄力爆炸；底部按钮手动出招。

> 体感需要 HTTPS。`server.mjs` 会自动生成自签证书，首次打开按提示继续访问即可；换网络或 IP 变化后，删除 `certs/` 目录重启会重新生成。桌面版直接在游戏内扫码即可，端口会自动分配。
>
> 如果通过 `启动游戏.bat` 启动，会自动建立公网 HTTPS 隧道，并在窗口里打印「手机端：https://.../phone.html」，手机可以直接打开，不需要连接同一 Wi-Fi。

## 摄像头体感

用电脑摄像头识别手部动作：

1. 用 **HTTPS** 打开电脑页面：`https://<电脑局域网 IP>:5174/`
2. 点左下角「摄像头体感」→ 开启摄像头并允许权限
3. 握拳保持约 0.2 秒 = 爆炸；张掌或握拳朝镜头推近 = 拳击

手部模型放在 `vendor/mediapipe/`，本地离线运行，无 CDN 依赖。

## 桌面版

### 桌面游戏

- 已有构建：双击 `dist\Kryptonite\Kryptonite.exe`，或直接双击根目录的 `启动桌面版.bat`
- 从源码运行：先 `cd desktop-pet && npm install`，回到根目录执行 `npm run desktop`
- 重新打包：`npm run dist`（需要 electron-builder）

`dist/` 是本地构建产物，不随 Git 仓库提交。

### 桌面宠物

```bash
cd desktop-pet
npm install
npm start
```

也可以直接双击根目录的 `启动桌宠.bat`（首次会自动安装依赖）。

桌宠会显示日期、时间和当地天气；右键菜单可以重置星球、切换置顶、打开桌面游戏或退出。

## 目录

```
app/           入口页面（index / start / phone）与 Electron 主进程
src/
  core/     Game / 事件总线 / 粘土账本 / 参数
  world/    星球 / 相机 / 碎片 / 星空
  input/    指针 / 摄像头手势 / 手机体感
  skills/   攻击技能
  minions/  小人回收与修补
  ecology/  生态演替、动物
  ui/       HUD / NPC 对话 / 开始页
desktop-pet/  桌面宠物
docs/         开发规格
```

## 开发文档

- [开发规格](docs/game-spec.html)
