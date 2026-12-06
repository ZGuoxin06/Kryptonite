/**
 * 极简 CDP 客户端：无第三方依赖（Node 22+ 自带 WebSocket）。
 * launchEdge() 启动 headless Edge，返回 { page, close }。
 * page.send(method, params) / page.evaluate(expr) / page.screenshot(path)
 * page.events 里累积 Runtime.exceptionThrown / console 消息。
 */
import { spawn } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

async function waitJson(url, ms = 20000) {
  const t0 = Date.now();
  let last = '';
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
      last = `HTTP ${r.status}`;
    } catch (err) {
      last = String(err);
    }
    await delay(200);
  }
  throw new Error(`CDP endpoint not ready: ${url} (${last})`);
}

class Page {
  constructor(ws, info) {
    this.ws = ws;
    this.info = info;
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    this.exceptions = [];
    this.console = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} ${JSON.stringify(msg.error.data || '')}`));
        else resolve(msg.result);
        return;
      }
      this.events.push(msg);
      if (msg.method === 'Runtime.exceptionThrown') this.exceptions.push(msg.params);
      if (msg.method === 'Runtime.consoleAPICalled') this.console.push(msg.params);
    });
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 120000);
    });
  }

  async evaluate(expression, { awaitPromise = true, timeoutMs } = {}) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true,
      ...(timeoutMs ? { timeout: timeoutMs } : {}),
    });
    if (result.exceptionDetails) {
      const ex = result.exceptionDetails;
      throw new Error(`evaluate threw: ${ex.text} ${ex.exception && (ex.exception.description || ex.exception.value) || ''}`);
    }
    return result.result && result.result.value;
  }

  async screenshot(path) {
    const shot = await this.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(path, Buffer.from(shot.data, 'base64'));
  }
}

/** Windows + SSH 场景：直接 CreateProcess 的 Edge 无法创建消息窗口（0x5），
 *  改由 PowerShell Start-Process 拉起（独立 shell 上下文），返回进程号。 */
function startEdgeViaPowerShell(args) {
  return new Promise((resolve, reject) => {
    const list = args.map((a) => `'${a.replace(/'/g, "''")}'`).join(',');
    const script = `$p = Start-Process -FilePath '${EDGE.replace(/'/g, "''")}' -ArgumentList @(${list}) -PassThru -WindowStyle Hidden; Write-Output $p.Id`;
    const ps = spawn('powershell.exe', ['-NoProfile', '-Command', script], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    ps.stdout.on('data', (d) => (out += String(d)));
    ps.on('error', reject);
    ps.on('exit', () => {
      const pid = Number(out.trim().split(/\s+/).pop());
      if (Number.isFinite(pid) && pid > 0) resolve(pid);
      else reject(new Error(`PowerShell Edge 启动失败: ${out.trim()}`));
    });
  });
}

export async function launchEdge({
  port = 9222 + Math.floor(Math.random() * 500),
  profileDir,
  extraArgs = [],
  headless = true,
  headlessGpu = false,
  windowSize = null,
} = {}) {
  const autoProfile = !profileDir;
  const profile = profileDir || `${process.env.TEMP}\\krypt_edge_${Date.now()}`;
  const args = [
    ...(headless
      ? ['--headless=new', ...(headlessGpu ? [] : ['--disable-gpu', '--enable-unsafe-swiftshader'])]
      : [`--window-size=${windowSize || '1280,800'}`, '--window-position=40,40']),
    '--ignore-certificate-errors',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    ...extraArgs,
    'about:blank',
  ];
  let proc = null;
  let psPid = 0;
  if (process.platform === 'win32' && process.env.E2E_EDGE_VIA_PS === '1') {
    psPid = await startEdgeViaPowerShell(args);
  } else {
    proc = spawn(EDGE, args, { stdio: 'ignore', windowsHide: true });
  }
  await waitJson(`http://127.0.0.1:${port}/json/version`);

  async function newPage(url = 'about:blank') {
    const r = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
    if (!r.ok) throw new Error(`/json/new HTTP ${r.status}`);
    const info = await r.json();
    const ws = new WebSocket(info.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    const page = new Page(ws, info);
    await page.send('Runtime.enable');
    await page.send('Page.enable');
    return page;
  }

  async function close() {
    // Edge 会派生一堆子进程，只 kill 启动器会留下孤儿进程 + 几十 MB 的临时 profile，
    // Windows 上按进程树强杀（都是本机测试进程，安全）。
    const pid = psPid || (proc && proc.pid) || 0;
    if (pid && process.platform === 'win32') {
      try { spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignore */ }
    } else if (proc) {
      try { proc.kill('SIGKILL'); } catch { /* ignore */ }
    }
    await delay(600);
    // 自己建的临时 profile 顺手删掉：单次跑能留几十 MB，攒几次就是几百 MB
    if (autoProfile) {
      try {
        await rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
      } catch (err) {
        console.warn(`[cdp] 临时 profile 未删净: ${profile} (${err.code || err.message})`);
      }
    }
  }

  return { proc, psPid, port, newPage, close };
}
