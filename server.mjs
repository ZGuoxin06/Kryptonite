#!/usr/bin/env node
/**
 * 捏捏星球 · 零依赖静态服务器
 * 用法：node server.mjs [httpPort] [httpsPort]
 *   默认 http 5173，https = http + 1（手机体感需要 secure context）。
 *   证书缺失时启动阶段用 Git 自带 openssl 自动生成到 certs/（含 SAN: 局域网 IP）。
 * 监听 0.0.0.0；只读服务当前目录。
 */
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

let root = resolve(process.cwd());
let httpPort = 0;
let httpsPort = 0;
let httpsReady = false;

// 公网隧道地址会过期：每次探测并缓存 60s，失效就不再发给手机面板。
const tunnelCache = new Map();
async function tunnelAlive(url) {
  const now = Date.now();
  const hit = tunnelCache.get(url);
  if (hit && now - hit.t < 60000) return hit.ok;
  let ok = false;
  try {
    const res = await fetch(`${url}/phone.html`, { signal: AbortSignal.timeout(3000) });
    ok = res.ok;
  } catch {
    /* 隧道不可达 */
  }
  tunnelCache.set(url, { t: now, ok });
  return ok;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};

const sseClients = new Set();
const MAX_BODY = 16 * 1024;
// 入口页面统一收在 app/，对外 URL 保持不变
const PAGE_FILES = new Map([
  ['/index.html', '/app/index.html'],
  ['/start.html', '/app/start.html'],
  ['/phone.html', '/app/phone.html'],
]);
const PHONE_KINDS = new Set(['hello', 'ping', 'punch', 'slash', 'boom', 'laser', 'stack', 'charge']);
const HIT_SKILLS = new Set(['punch', 'slash', 'boom', 'mold']);

function handleRequest(req, res) {
  return serve(req, res).catch(() => {
    try {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('500 server error');
    } catch {
      /* 已断开 */
    }
  });
}

async function serve(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    rel = PAGE_FILES.get(rel) || rel;
    const file = normalize(join(root, rel));
    if (file !== root && !file.startsWith(root + sep)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('403 forbidden');
      return;
    }
    const info = await stat(file);
    const target = info.isDirectory() ? join(file, 'index.html') : file;
    const body = await readFile(target);
    res.writeHead(200, {
      'content-type': MIME[extname(target).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('404 not found');
  }
}

/* ------------------------------------------------------------------ *
 * HTTPS：手机体感需要 secure context（Chrome 在 http 下不派发 devicemotion）。
 * 证书自动生成：优先调用 PATH 或 Git for Windows 自带的 openssl，
 * 生成 certs/dev-key.pem + certs/dev-cert.pem（SAN 含当前局域网 IPv4）。
 * 生成失败不影响 http 服务，只是手机体感需要用户自备证书。
 * ------------------------------------------------------------------ */
function lanIps() {
  return Object.values(networkInterfaces())
    .flat()
    .filter((info) => info && info.family === 'IPv4' && !info.internal)
    .map((info) => info.address);
}

function findOpenssl() {
  const candidates = [
    process.env.OPENSSL_BIN,
    'openssl',
    'C:/Program Files/Git/usr/bin/openssl.exe',
    'C:/Program Files/Git/bin/openssl.exe',
    'C:/Program Files (x86)/Git/usr/bin/openssl.exe',
    'D:/tools/git/usr/bin/openssl.exe',
    'D:/Program Files/Git/usr/bin/openssl.exe',
  ].filter(Boolean);
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['version'], { stdio: 'pipe', timeout: 8000 });
      return bin;
    } catch {
      /* 试下一个 */
    }
  }
  return null;
}

function ensureCerts(dir) {
  const keyPath = join(dir, 'dev-key.pem');
  const certPath = join(dir, 'dev-cert.pem');
  const sanPath = join(dir, 'dev-san.txt');
  const ips = [...new Set(['127.0.0.1', ...lanIps()])];
  const san = [...ips.map((ip) => `IP:${ip}`), 'DNS:localhost'].join(',');
  const openssl = findOpenssl();

  // 证书存在且 SAN 覆盖当前局域网 IP 才复用；换网络后必须重签，否则手机会报证书不匹配。
  if (existsSync(keyPath) && existsSync(certPath)) {
    try {
      if (existsSync(sanPath) && readFileSync(sanPath, 'utf8').trim() === san) {
        return { key: readFileSync(keyPath), cert: readFileSync(certPath) };
      }
    } catch {
      /* 读不到就重签 */
    }
    if (!openssl) {
      console.warn('[kryptonite] 证书 SAN 不含当前局域网 IP，且未找到 openssl：手机 HTTPS 可能报证书不匹配。');
      return { key: readFileSync(keyPath), cert: readFileSync(certPath) };
    }
  } else if (!openssl) {
    console.warn('[kryptonite] 未找到 openssl：HTTPS 未启动。可把自签证书放到 certs/dev-key.pem & certs/dev-cert.pem 后重启。');
    return null;
  }
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    /* 目录已存在 */
  }
  try {
    execFileSync(
      openssl,
      [
        'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
        '-keyout', keyPath,
        '-out', certPath,
        '-days', '3650',
        '-subj', '/CN=kryptonite-dev',
        '-addext', `subjectAltName=${san}`,
      ],
      { stdio: 'pipe', timeout: 30000 },
    );
    writeFileSync(sanPath, san);
    console.log(`[kryptonite] 已生成自签证书 → certs/dev-cert.pem（SAN: ${san}）`);
    return { key: readFileSync(keyPath), cert: readFileSync(certPath) };
  } catch (err) {
    console.warn('[kryptonite] 自签证书生成失败：', err && err.message);
    return null;
  }
}

/* ------------------------------------------------------------------ *
 * 手机手柄链路（零依赖）：SSE 下行 + JSON POST 上行
 *   GET  /api/events?role=desktop|phone&id=...   SSE 订阅
 *   POST /api/phone   { phoneId, action }             手机动作（含 force/grade 力感）→ 桌面
 *   POST /api/hit     { phoneId, skill, power, grade } 技能命中 → 手机
 *   GET  /api/status                             连接概况（调试用）
 *   GET  /api/net                                局域网 IPv4 + HTTPS 端口（二维码用）
 * ------------------------------------------------------------------ */

function sseSend(client, payload) {
  try {
    client.res.write(`data: ${JSON.stringify(payload)}\n\n`);
  } catch {
    /* 断开后由 close 事件清理 */
  }
}

function broadcast(role, payload, id) {
  for (const client of sseClients) {
    if (client.role !== role) continue;
    if (id && client.id !== id) continue;
    sseSend(client, payload);
  }
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
  });
  res.end(JSON.stringify(data));
}

function readJson(req) {
  return new Promise((resolveJson, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolveJson(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

async function handleApi(req, res, url) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
    });
    res.end();
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/events') {
    const role = url.searchParams.get('role') === 'phone' ? 'phone' : 'desktop';
    const id = (url.searchParams.get('id') || 'anon').slice(0, 64);
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'access-control-allow-origin': '*',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 2000\n\n');
    const client = { res, role, id };
    sseClients.add(client);
    sseSend(client, { type: 'hello', role, id, at: Date.now() });
    if (role === 'phone') {
      broadcast('desktop', { type: 'phone-status', phoneId: id, online: true, at: Date.now() });
    }
    const beat = setInterval(() => {
      try {
        res.write(': beat\n\n');
      } catch {
        /* ignore */
      }
    }, 15000);
    req.on('close', () => {
      clearInterval(beat);
      sseClients.delete(client);
      const stillOpen = [...sseClients].some((c) => c.role === 'phone' && c.id === id);
      if (role === 'phone' && !stillOpen) {
        broadcast('desktop', { type: 'phone-status', phoneId: id, online: false, at: Date.now() });
      }
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/status') {
    sendJson(res, 200, {
      ok: true,
      now: Date.now(),
      http: true,
      https: httpsReady,
      httpsPort,
      desktop: [...sseClients].filter((c) => c.role === 'desktop').map((c) => c.id),
      phone: [...sseClients].filter((c) => c.role === 'phone').map((c) => c.id),
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/net') {
    const ips = Object.values(networkInterfaces())
      .flat()
      .filter((info) => info && info.family === 'IPv4' && !info.internal)
      .map((info) => info.address);
    const preferred =
      ips.find((ip) => ip.startsWith('192.168.')) ||
      ips.find((ip) => ip.startsWith('10.')) ||
      ips[0] ||
      '127.0.0.1';
    // 可选公网隧道（tools/tunnel.mjs 写入）：受信任 HTTPS，手机扫码即用，无需信任自签证书
    let publicUrl = '';
    try {
      publicUrl = readFileSync(join(root, '.workbuddy', 'public-url.txt'), 'utf8').trim().replace(/\/$/, '');
    } catch {
      /* 未启用隧道时保持局域网方案 */
    }
    if (publicUrl && !(await tunnelAlive(publicUrl))) publicUrl = '';
    sendJson(res, 200, { ok: true, ips, preferred, https: httpsReady, httpsPort, publicUrl });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/phone') {
    let body;
    try {
      body = await readJson(req);
    } catch {
      sendJson(res, 400, { ok: false, error: 'bad json' });
      return;
    }
    const phoneId = String(body.phoneId || '').slice(0, 64);
    const action = body.action && typeof body.action === 'object' ? body.action : {};
    const kind = String(action.kind || '');
    if (!phoneId || !PHONE_KINDS.has(kind)) {
      sendJson(res, 400, { ok: false, error: 'phoneId and valid kind required' });
      return;
    }
    const power = Math.min(1, Math.max(0, Number(action.power) || 1));
    // 力感评级：手机算好的加速度档位，原样转发给桌面端（脏值退回 C）
    const force = Math.min(1, Math.max(0, Number(action.force) || 0));
    const grade = /^(C|B|A|S|SS|SSS)$/.test(String(action.grade || '')) ? action.grade : 'C';
    const at = Number(action.at) || 0;
    // 蓄力预览：0–1 进度 + 招式名（目前只有斩击）
    const charge = Math.min(1, Math.max(0, Number(action.charge) || 0));
    const skill = String(action.skill || '').slice(0, 16);
    broadcast('desktop', {
      type: 'phone',
      phoneId,
      action: { kind, power, force, grade, charge, skill, at },
      at: Date.now(),
    });
    if (kind === 'hello') {
      broadcast('desktop', {
        type: 'phone-status',
        phoneId,
        online: true,
        label: String(action.label || '').slice(0, 40),
        at: Date.now(),
      });
    }
    sendJson(res, 200, { ok: true, t: Date.now() });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/hit') {
    let body;
    try {
      body = await readJson(req);
    } catch {
      sendJson(res, 400, { ok: false, error: 'bad json' });
      return;
    }
    const phoneId = String(body.phoneId || '').slice(0, 64);
    const skill = String(body.skill || '');
    if (!HIT_SKILLS.has(skill)) {
      sendJson(res, 400, { ok: false, error: 'bad skill' });
      return;
    }
    const power = Math.min(1, Math.max(0, Number(body.power) || 1));
    const grade = /^(C|B|A|S|SS|SSS)$/.test(String(body.grade || '')) ? body.grade : 'C';
    const payload = { type: 'hit', phoneId, skill, power, grade, at: Date.now() };
    let delivered = 0;
    for (const client of sseClients) {
      if (client.role !== 'phone') continue;
      if (phoneId && client.id !== phoneId) continue;
      sseSend(client, payload);
      delivered += 1;
    }
    sendJson(res, 200, { ok: true, delivered });
    return;
  }

  sendJson(res, 404, { ok: false, error: 'unknown api' });
}

/* ------------------------------------------------------------------ *
 * 启动
 * 既支持命令行直接运行，也可被 Electron 主进程 import 复用。
 * ------------------------------------------------------------------ */
export function startServer({
  port = Number(process.env.PORT || 5173),
  httpsPort: preferredHttpsPort = Number(process.env.HTTPS_PORT || 0),
  root: rootDir = process.cwd(),
  host = '0.0.0.0',
  enableHttps = true,
  certsDir = null,
  log = console.log,
} = {}) {
  root = resolve(rootDir);
  httpsReady = false;
  httpsPort = 0;

  return new Promise((resolvePromise, rejectPromise) => {
    let httpsServer = null;
    const httpServer = createServer(handleRequest);

    httpServer.once('error', rejectPromise);
    httpServer.listen(port, host, () => {
      httpServer.removeListener('error', rejectPromise);
      httpPort = httpServer.address().port;
      log(`[kryptonite] http  → http://localhost:${httpPort}  (PC 页面；root: ${root})`);

      const result = {
        get httpPort() {
          return httpPort;
        },
        get httpsPort() {
          return httpsPort;
        },
        get httpsReady() {
          return httpsReady;
        },
        close() {
          for (const client of sseClients) {
            try {
              client.res.end();
            } catch {
              /* 已断开 */
            }
          }
          sseClients.clear();
          if (httpsServer) httpsServer.close();
          httpServer.close();
        },
      };

      if (!enableHttps) {
        resolvePromise(result);
        return;
      }

      const tls = ensureCerts(certsDir || join(root, 'certs'));
      if (!tls) {
        resolvePromise(result);
        return;
      }

      httpsServer = createHttpsServer(tls, handleRequest);
      httpsServer.once('error', (err) => {
        httpsReady = false;
        log('[kryptonite] HTTPS 启动失败：', err && err.message);
        resolvePromise(result);
      });
      httpsServer.listen(preferredHttpsPort, host, () => {
        httpsReady = true;
        httpsPort = httpsServer.address().port;
        const ip = lanIps().find((x) => x.startsWith('192.168.')) || lanIps()[0] || '127.0.0.1';
        log(`[kryptonite] https → 手机手柄 https://${ip}:${httpsPort}/phone.html  (首次需「高级 → 继续前往」)`);
        resolvePromise(result);
      });
    });
  });
}

/* 仅当用 `node server.mjs` 直接运行时才自动启动 */
const entry = process.argv[1] ? resolve(process.argv[1]) : '';
const self = fileURLToPath(import.meta.url);
const isDirectRun =
  process.platform === 'win32'
    ? entry.toLowerCase() === self.toLowerCase()
    : entry === self;

if (isDirectRun) {
  const portArg = Number(process.argv[2] || process.env.PORT || 5173);
  const httpsPortArg = Number(process.env.HTTPS_PORT || process.argv[3] || portArg + 1);
  startServer({ port: portArg, httpsPort: httpsPortArg }).catch((err) => {
    console.error('[kryptonite] 启动失败：', err && err.message);
    process.exitCode = 1;
  });
}
