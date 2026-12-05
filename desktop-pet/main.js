const { app, BrowserWindow, ipcMain, screen, protocol } = require('electron');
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
    win.webContents.on('did-finish-load', () => console.log('[pet] renderer loaded'));
    win.webContents.on('did-fail-load', (_event, code, desc) => console.error('[pet] load failed', code, desc));
    win.webContents.on('render-process-gone', (_event, details) => console.error('[pet] renderer gone', details));
    win.loadURL('pet://bundle/desktop-pet/renderer/index.html');

    win.once('ready-to-show', () => {
      win.showInactive();
      win.setIgnoreMouseEvents(true);

      let lastIgnore = true;
      const hoverTimer = setInterval(() => {
        if (!win || dragging) return;
        const cursor = screen.getCursorScreenPoint();
        const b = win.getBounds();
        const inside = Math.hypot(
          cursor.x - (b.x + b.width / 2),
          cursor.y - (b.y + b.height / 2 + 2),
        ) <= Math.min(b.width, b.height) * 0.38;
        const ignore = !inside;
        if (ignore !== lastIgnore) {
          lastIgnore = ignore;
          console.log('[pet] ignore', ignore);
          win.setIgnoreMouseEvents(ignore);
        }
      }, 50);
      win.on('closed', () => clearInterval(hoverTimer));
    });
    win.on('closed', () => {
      win = null;
    });
  }

  ipcMain.on('drag-start', () => {
    if (!win) return;
    console.log('[pet] drag-start');
    dragging = true;
    const cursor = screen.getCursorScreenPoint();
    const [wx, wy] = win.getPosition();
    dragOffset = { x: wx - cursor.x, y: wy - cursor.y };
  });

  ipcMain.on('drag-move', () => {
    if (!win || !dragOffset) return;
    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const area = display.workArea;
    const targetX = cursor.x + dragOffset.x;
    const targetY = cursor.y + dragOffset.y;
    const x = Math.min(Math.max(targetX, area.x - W + 60), area.x + area.width - 60);
    const y = Math.min(Math.max(targetY, area.y), area.y + area.height - 60);
    win.setPosition(Math.round(x), Math.round(y));
  });

  ipcMain.on('drag-end', () => {
    dragging = false;
  });

  ipcMain.on('toggle-top', () => {
    alwaysOnTop = !alwaysOnTop;
    if (win) win.setAlwaysOnTop(alwaysOnTop, 'floating');
  });

  ipcMain.on('quit', () => app.quit());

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