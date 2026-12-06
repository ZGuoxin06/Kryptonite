const { app, BrowserWindow, ipcMain, screen, protocol, shell } = require('electron');
const { spawn } = require('node:child_process');
const path = require('path');
const fs = require('fs');

const W = 280;
const H = 280;

// 桌宠页面通过自定义协议加载：file:// 下 ES Module 会被 CORS 拦截，
// 用 pet://bundle/... 指向项目根目录，才能直接 import 游戏里的 Planet / three。
const ROOT = path.resolve(__dirname, '..');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'pet', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let win = null;
let alwaysOnTop = true;
let dragging = false;
let dragOffset = null;
let dragTimer = null;
let lastIgnore = true;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    win.showInactive();
    win.setAlwaysOnTop(alwaysOnTop, 'floating');
  });

  function createWindow() {
    const { workArea } = screen.getPrimaryDisplay();

    win = new BrowserWindow({
      width: W,
      height: H,
      x: Math.round(workArea.x + workArea.width - W - 28),
      y: Math.round(workArea.y + workArea.height - H - 24),
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: false,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false,
      },
    });

    win.setAlwaysOnTop(true, 'floating');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false });

    // 拖动时松开鼠标：即使渲染层没收到 pointerup，也能结束跟随
    if (process.platform === 'win32') {
      win.hookWindowMessage(0x0202, () => {
        if (!dragging) return;
        dragging = false;
        if (dragTimer) {
          clearInterval(dragTimer);
          dragTimer = null;
        }
        updateIgnore();
      });
    }
    win.webContents.on('did-finish-load', () => console.log('[pet] renderer loaded'));
    win.webContents.on('did-fail-load', (_event, code, desc) => console.error('[pet] load failed', code, desc));
    win.webContents.on('render-process-gone', (_event, details) => console.error('[pet] renderer gone', details));
    win.loadURL('pet://bundle/desktop-pet/renderer/index.html');

    win.once('ready-to-show', () => {
      win.showInactive();
      win.setIgnoreMouseEvents(true);
      lastIgnore = true;
      const hoverTimer = setInterval(updateIgnore, 50);
      win.on('closed', () => clearInterval(hoverTimer));
    });
    win.on('closed', () => {
      if (dragTimer) {
        clearInterval(dragTimer);
        dragTimer = null;
      }
      win = null;
    });
  }

  /** 根据光标是否在球体热区内切换鼠标穿透 */
  function updateIgnore() {
    if (!win || dragging) return;
    const cursor = screen.getCursorScreenPoint();
    const b = win.getBounds();
    const inside = Math.hypot(
      cursor.x - (b.x + b.width / 2),
      cursor.y - (b.y + b.height / 2 + 2),
    ) <= Math.min(b.width, b.height) * 0.29;
    const ignore = !inside;
    if (ignore !== lastIgnore) {
      lastIgnore = ignore;
      console.log('[pet] ignore', ignore);
      win.setIgnoreMouseEvents(ignore, { forward: true });
    }
  }

  /** 让窗口跟随系统光标：窗口移动后渲染层可能收不到 pointermove，交给主进程轮询更稳 */
  function moveWindowToCursor() {
    if (!win || !dragOffset) return;
    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const area = display.workArea;
    const targetX = cursor.x + dragOffset.x;
    const targetY = cursor.y + dragOffset.y;
    const x = Math.min(Math.max(targetX, area.x - W + 60), area.x + area.width - 60);
    const y = Math.min(Math.max(targetY, area.y), area.y + area.height - 60);
    win.setPosition(Math.round(x), Math.round(y));
  }

  ipcMain.on('drag-start', (_event, sx, sy) => {
    if (!win) return;
    console.log('[pet] drag-start');
    dragging = true;
    // 用按下时的屏幕坐标做锚点：快速拖动时光标可能已经离开窗口，
    // 再用当前光标会算出“原地不动”的偏移。
    const fallback = screen.getCursorScreenPoint();
    const cursor =
      Number.isFinite(sx) && Number.isFinite(sy) ? { x: sx, y: sy } : fallback;
    const [wx, wy] = win.getPosition();
    dragOffset = { x: wx - cursor.x, y: wy - cursor.y };
    if (dragTimer) clearInterval(dragTimer);
    dragTimer = setInterval(moveWindowToCursor, 16);
    moveWindowToCursor();
  });

  ipcMain.on('drag-move', moveWindowToCursor);

  ipcMain.on('drag-end', () => {
    dragging = false;
    if (dragTimer) {
      clearInterval(dragTimer);
      dragTimer = null;
    }
    updateIgnore();
  });

  ipcMain.on('toggle-top', () => {
    alwaysOnTop = !alwaysOnTop;
    if (win) win.setAlwaysOnTop(alwaysOnTop, 'floating');
  });

  ipcMain.on('quit', () => app.quit());

  /** 菜单「打开游戏」：启动打包好的桌面版；找不到时退回浏览器版 */
  ipcMain.on('open-game', () => {
    const exe = path.join(ROOT, 'dist', 'Kryptonite', 'Kryptonite.exe');
    if (fs.existsSync(exe)) {
      const child = spawn(exe, [], {
        detached: true,
        stdio: 'ignore',
        cwd: path.dirname(exe),
      });
      child.on('error', () => shell.openExternal('http://localhost:5173'));
      child.unref();
      return;
    }
    shell.openExternal('http://localhost:5173');
  });

  /* ---------------- 天气：主进程请求，避免渲染层 CSP / 跨域限制 ---------------- */
  const WEATHER_TTL = 10 * 60 * 1000;
  let weatherCache = { at: 0, data: null };

  async function getWeather() {
    if (weatherCache.data && Date.now() - weatherCache.at < WEATHER_TTL) {
      return weatherCache.data;
    }
    try {
      const geoRes = await fetch('https://ipwho.is/', { signal: AbortSignal.timeout(8000) });
      const geo = await geoRes.json();
      if (!geo || geo.success === false) throw new Error('ip geolocation failed');
      const lat = Number(geo.latitude);
      const lon = Number(geo.longitude);
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
        '&current=temperature_2m,weather_code&timezone=auto';
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      const w = await res.json();
      const cur = w.current || {};
      const data = {
        ok: true,
        city: String(geo.city || ''),
        temp: Math.round(Number(cur.temperature_2m)),
        code: Number(cur.weather_code),
        at: Date.now(),
      };
      weatherCache = { at: Date.now(), data };
      return data;
    } catch (err) {
      return { ok: false, message: err && err.message };
    }
  }

  ipcMain.handle('pet:weather', getWeather);

  app.whenReady().then(() => {
    protocol.handle('pet', async (request) => {
      try {
        const { pathname } = new URL(request.url);
        const rel = decodeURIComponent(pathname).replace(/^\/+/, '');
        const filePath = path.resolve(ROOT, rel);
        if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
          return new Response('forbidden', { status: 403 });
        }
        const data = await fs.promises.readFile(filePath);
        const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
        // 不让 Chromium 缓存自定义协议下的脚本/css，避免改了 renderer 仍加载旧版本
        return new Response(data, {
          headers: { 'content-type': type, 'cache-control': 'no-store' },
        });
      } catch (err) {
        return new Response('not found: ' + err.message, { status: 404 });
      }
    });
    createWindow();
  });

  app.on('window-all-closed', () => app.quit());
  app.on('activate', () => {
    if (!win) createWindow();
  });
}