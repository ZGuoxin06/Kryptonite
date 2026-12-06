/**
 * 捏捏星球 · Electron 桌面入口
 * 复用 server.mjs 启动本地 HTTP/HTTPS 服务，再用窗口加载游戏页面，
 * 这样 ES Module、Worker、资源请求和手机手柄链路都与浏览器版一致。
 */
import { app, BrowserWindow, Menu, dialog, session, shell } from 'electron';
import path from 'node:path';
import { startServer } from '../server.mjs';

let win = null;
let server = null;

function shutdown() {
  if (!server) return;
  const current = server;
  server = null;
  current.close();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);

    // 允许摄像头手势使用 getUserMedia，其余权限默认拒绝
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(permission === 'media');
    });
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media');

    try {
      server = await startServer({
        port: 0,
        httpsPort: 0,
        root: app.getAppPath(),
        certsDir: path.join(app.getPath('userData'), 'certs'),
        enableHttps: true,
      });
    } catch (err) {
      dialog.showErrorBox('启动失败', `本地服务启动失败：\n${err && err.message}`);
      app.quit();
      return;
    }

    win = new BrowserWindow({
      width: 1280,
      height: 800,
      minWidth: 960,
      minHeight: 600,
      title: '捏捏星球',
      backgroundColor: '#0a0c16',
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    win.once('ready-to-show', () => win.show());
    win.on('closed', () => {
      win = null;
    });

    win.webContents.setWindowOpenHandler(({ url }) => {
      shell.openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('did-fail-load', (_event, code, description, url) => {
      console.error('[electron] 页面加载失败', code, description, url);
    });
    win.webContents.on('render-process-gone', (_event, details) => {
      console.error('[electron] 渲染进程退出', details && details.reason);
    });

    await win.loadURL(`http://127.0.0.1:${server.httpPort}/`);
    console.log(`[electron] 游戏窗口已加载 → http://127.0.0.1:${server.httpPort}/`);
  });

  app.on('window-all-closed', () => {
    shutdown();
    app.quit();
  });

  app.on('before-quit', shutdown);
}
