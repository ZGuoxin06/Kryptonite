const { app, BrowserWindow, ipcMain, screen } = require('electron');
const path = require('path');

const W = 320;
const H = 320;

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
      },
    });

    win.setAlwaysOnTop(true, 'floating');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false });
    win.webContents.on('did-finish-load', () => console.log('[pet] renderer loaded'));
    win.webContents.on('did-fail-load', (_event, code, desc) => console.error('[pet] load failed', code, desc));
    win.webContents.on('render-process-gone', (_event, details) => console.error('[pet] renderer gone', details));
    win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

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
        ) <= Math.min(b.width, b.height) * 0.4;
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

  app.whenReady().then(createWindow);

  app.on('window-all-closed', () => app.quit());
  app.on('activate', () => {
    if (!win) createWindow();
  });
}