/**
 * 手机体感入口隧道：把本地 5173 映射成受信任的 HTTPS 公网地址。
 *
 *   node tools/tunnel.mjs [本地端口]
 *
 * 两种模式自动选择：
 *   1) cloudflared —— tools/cloudflared.exe 存在时优先使用（地址 *.trycloudflare.com，无时长限制）；
 *   2) pinggy     —— 没装 cloudflared 时用系统 ssh 建反向隧道（地址 *.pinggy.net，免费 60 分钟，
 *                    脚本会在断开后自动重连并更新地址）。
 *
 * 地址写入 .workbuddy/public-url.txt，桌面端「手机手柄」二维码会自动改用该地址：
 * iPhone / Android 都无需信任自签证书，也不要求手机与电脑同一 Wi-Fi。
 * 按 Ctrl+C 停止并清理。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const port = Number(process.argv[2] || process.env.PORT || 5173);
const urlFile = join(root, '.workbuddy', 'public-url.txt');

let child = null;
let published = '';
let stopping = false;

function writeUrl(url) {
  if (!url || url === published) return;
  published = url;
  mkdirSync(dirname(urlFile), { recursive: true });
  writeFileSync(urlFile, url, 'utf8');
  console.log(`\n[tunnel] 已就绪：${url}/phone.html`);
  console.log('[tunnel] 桌面端二维码会自动切换；iPhone / Android 扫码即用，无需信任证书。');
  console.log('[tunnel] 手机端首次进入点「开启体感」并允许权限，握稳半秒完成校准。\n');
}

function clearUrl() {
  published = '';
  try {
    unlinkSync(urlFile);
  } catch {
    /* 不存在时忽略 */
  }
}

function findCloudflared() {
  const local = join(here, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
  if (existsSync(local)) return local;
  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['cloudflared'], { encoding: 'utf8' });
  if (probe.status === 0 && probe.stdout.trim()) return probe.stdout.trim().split(/\r?\n/)[0];
  return '';
}

function hasSsh() {
  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['ssh'], { encoding: 'utf8' });
  return probe.status === 0;
}

function scan(chunk, pattern) {
  const text = chunk.toString();
  process.stdout.write(text);
  if (published) return;
  const m = text.match(pattern);
  if (m) writeUrl(m[0].replace(/\/$/, ''));
}

function runCloudflared(bin) {
  console.log(`[tunnel] 模式：cloudflared → http://127.0.0.1:${port}`);
  child = spawn(bin, ['tunnel', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  const pattern = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
  child.stdout.on('data', (c) => scan(c, pattern));
  child.stderr.on('data', (c) => scan(c, pattern));
  child.on('exit', (code) => {
    if (stopping) return;
    console.log(`[tunnel] cloudflared 退出（${code}），5 秒后重启`);
    clearUrl();
    setTimeout(() => runCloudflared(bin), 5000);
  });
}

function runPinggy() {
  console.log(`[tunnel] 模式：pinggy（ssh 反向隧道，免费 60 分钟，断线自动续）→ http://127.0.0.1:${port}`);
  child = spawn(
    'ssh',
    [
      '-p', '443',
      '-o', 'StrictHostKeyChecking=no',
      '-o', 'ServerAliveInterval=25',
      '-o', 'ExitOnForwardFailure=yes',
      '-R0:localhost:' + port,
      'a.pinggy.io',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const pattern = /https:\/\/[a-z0-9-]+\.(?:run\.pinggy-free\.link|free\.pinggy\.net)/i;
  child.stdout.on('data', (c) => scan(c, pattern));
  child.stderr.on('data', (c) => scan(c, pattern));
  child.on('exit', (code) => {
    if (stopping) return;
    console.log(`[tunnel] pinggy 断开（${code}），5 秒后重连并更新地址`);
    clearUrl();
    setTimeout(runPinggy, 5000);
  });
}

function stop() {
  stopping = true;
  clearUrl();
  if (child) {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }
}

process.on('exit', () => {
  try {
    unlinkSync(urlFile);
  } catch {
    /* ignore */
  }
});
process.on('SIGINT', () => {
  stop();
  process.exit(0);
});

function main() {
  clearUrl(); // 清掉上次异常退出残留的旧地址，避免启动器误判隧道还在
  const bin = findCloudflared();
  if (bin) {
    runCloudflared(bin);
    return;
  }
  if (hasSsh()) {
    console.log('[tunnel] 未找到 cloudflared，改用 pinggy（无需下载）。');
    runPinggy();
    return;
  }
  console.error('[tunnel] 既没有 cloudflared 也没有 ssh。请安装其中之一后重试。');
  console.error('[tunnel] cloudflared: https://github.com/cloudflare/cloudflared/releases');
  process.exitCode = 1;
}

main();
