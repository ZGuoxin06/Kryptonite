#!/usr/bin/env node
/**
 * 无头 Edge + CDP 基准采集器（零依赖，Node 22 内置 fetch / WebSocket）。
 *
 * 前置：先在仓库根目录起静态服务器（node server.mjs [port]）
 * 用法：
 *   node tools/bench-cdp.mjs
 *   node tools/bench-cdp.mjs --url "http://127.0.0.1:5173/?bench=stack200" --out bench-out
 *
 * 流程：启动 headless Edge（先尝试 GPU / ANGLE D3D11，失败回退 SwiftShader）→
 * 轮询 window.__benchResult → 截图 → 写 result.json → 关闭浏览器。
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const getArg = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const url = getArg('--url', 'http://127.0.0.1:5173/?bench=stack200');
const outDir = resolve(getArg('--out', 'bench-out'));
const debugPort = Number(getArg('--port', '9333'));
const timeoutMs = Number(getArg('--timeout', '180000'));

const EDGE_CANDIDATES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
];
const edge = EDGE_CANDIDATES.find((p) => existsSync(p));
if (!edge) {
  console.error('[bench] 找不到 msedge.exe，检查 Edge 安装路径');
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitDevtoolsReady(port, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) return await res.json();
    } catch {
      /* not ready */
    }
    await sleep(300);
  }
  throw new Error('DevTools 端口未就绪');
}

function cdpConnect(wsUrl) {
  return new Promise((resolveConn, rejectConn) => {
    const ws = new WebSocket(wsUrl);
    let idc = 0;
    const pending = new Map();
    const events = [];
    ws.onopen = () => {
      const send = (method, params = {}) =>
        new Promise((res) => {
          const id = ++idc;
          pending.set(id, res);
          ws.send(JSON.stringify({ id, method, params }));
        });
      resolveConn({ send, events, close: () => ws.close() });
    };
    ws.onerror = (e) => rejectConn(new Error('WS error: ' + (e.message || 'unknown')));
    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
        return;
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        if (events.length < 50) {
          events.push('console.error: ' + msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
        }
      } else if (msg.method === 'Runtime.exceptionThrown') {
        if (events.length < 50) {
          const d = msg.params.exceptionDetails;
          events.push('exception: ' + (d.exception?.description || d.text));
        }
      } else if (msg.method === 'Log.entryAdded') {
        const e = msg.params.entry;
        // headless 关页时 Edge 会报 CONTEXT_LOST_WEBGL 警告，属采集器自身清理噪音，不计入页面错误
        if (events.length < 50 && !/CONTEXT_LOST_WEBGL/.test(e.text)) {
          events.push(`${e.level}: ${e.text}`);
        }
      }
    };
  });
}

async function collectFromPage(cdp, deadline) {
  const expr = 'window.__benchResult ? JSON.stringify(window.__benchResult) : null';
  while (Date.now() < deadline) {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true });
    const v = r?.result?.result?.value;
    if (typeof v === 'string' && v.length > 1) {
      try {
        return JSON.parse(v);
      } catch {
        /* ignore */
      }
    }
    const st = await cdp.send('Runtime.evaluate', {
      expression: 'JSON.stringify({ title: document.title, overlay: (document.getElementById("bench-overlay")||{}).textContent || "", url: location.href })',
      returnByValue: true,
    });
    const s = st?.result?.result?.value;
    if (typeof s === 'string') process.stdout.write(`\r[bench] 等待中… ${s.slice(0, 140)}`.padEnd(170));
    await sleep(1000);
  }
  return null;
}

async function attempt(label, flags) {
  const profile = join(outDir, `edge-profile-${label}`);
  await rm(profile, { recursive: true, force: true });
  const args = [
    '--headless=new',
    `--remote-debugging-port=${debugPort}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--hide-scrollbars',
    '--mute-audio',
    '--window-size=1280,800',
    ...flags,
    url,
  ];
  console.log(`[bench] 尝试 ${label}: ${edge}`);
  const child = spawn(edge, args, { stdio: 'ignore' });
  let cdp = null;
  try {
    const deadlineList = Date.now() + 20000;
    let targets = [];
    while (Date.now() < deadlineList) {
      try {
        targets = await waitDevtoolsReady(debugPort, 1500);
        if (targets.length) break;
      } catch {
        /* retry */
      }
    }
    const page = targets.find((t) => t.type === 'page');
    if (!page) throw new Error('没有 page target');
    cdp = await cdpConnect(page.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Page.enable');

    const result = await collectFromPage(cdp, Date.now() + timeoutMs);
    if (!result) throw new Error('等待 __benchResult 超时');

    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const b64 = shot?.result?.data;
    if (b64) await writeFile(join(outDir, 'screenshot.png'), Buffer.from(b64, 'base64'));

    result._meta = {
      attempt: label,
      edge,
      url,
      consoleErrors: cdp.events,
      capturedAt: new Date().toISOString(),
    };
    await writeFile(join(outDir, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
    return result;
  } finally {
    try {
      cdp?.close();
    } catch {
      /* ignore */
    }
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
    await sleep(800);
  }
}

await mkdir(outDir, { recursive: true });
const attempts = [
  ['gpu', ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist']],
  ['swiftshader', ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']],
];

let lastErr = null;
for (const [label, flags] of attempts) {
  try {
    const result = await attempt(label, flags);
    const c = result.chunks || {};
    const f = result.fps || {};
    const k = result.clickLatency || {};
    const w = result.worker || {};
    const wa = w.apply || {};
    console.log('\n[bench] ===== 结果 =====');
    console.log(`renderer      : ${result.renderer}`);

    if (result.shear) {
      const s = result.shear;
      const fl = s.flash;
      console.log(`mode          : shear（POC-2 剪切响应）`);
      console.log(
        `depths        : slow ${s.slowDepth}R  fast ${s.fastDepth}R  ratio ${s.depthRatio}x  pass=${s.depthPass}`,
      );
      console.log(
        `states        : ${s.probes.map((p) => `${p.rate} R/s → ${p.state} (${p.peak}R)`).join('  |  ')}`,
      );
      console.log(
        `flash         : immediate ${fl.immediateOpacity}  after1frame ${fl.after1FrameOpacity}  recover ${fl.recoverMs}ms`,
      );
      console.log(
        `flash pass    : visibleWithin1Frame=${fl.visibleWithin1Frame}  recoveredWithin600ms=${fl.recoveredWithin600ms}`,
      );
      console.log(
        `seams         : ${JSON.stringify(result.seams)}  balanced=${result.balanced}  pendingLeft=${result.pendingLeft ?? 'n/a'}`,
      );
      console.log(`ledger        : ${JSON.stringify(result.ledgerEnd)}`);
      console.log(`errors        : ${result.errors?.length ? result.errors.join(' | ') : 'none'}`);
      console.log(`artifacts     : ${join(outDir, 'result.json')} , ${join(outDir, 'screenshot.png')}`);
      process.exit(0);
    }

    if (result.minions) {
      const m = result.minions;
      console.log(`mode          : minions（W4 小人 / 碎片性能）`);
      console.log(
        `population    : ${m.population}（目标 ${m.populationTarget}） · 碎片 ${m.fragmentsNow}/${m.fragmentsTarget}`,
      );
      console.log(
        `fps           : baseline ${m.baseline.avgFps}  stress ${m.stress.avgFps}  drop ${m.fpsDropPct}%  pass=${m.dropPass} (≤15%)`,
      );
      console.log(
        `frames        : baseline p95 ${m.baseline.p95Ms}ms / stress p95 ${m.stress.p95Ms}ms  p5fps ${m.stress.p5Fps}`,
      );
      console.log(`draw          : ${m.drawCalls} calls  ${m.triangles} tris`);
      console.log(`poses         : ${Object.entries(m.poses).map(([k, v]) => `${k}:${v}`).join('  ')}`);
      console.log(
        `carrying      : pool ${m.carryingPool} / 手中 ${m.carryVisuals}  flying ${m.flying}  orbitPool ${m.orbitPool}  funded ${m.orbitFunded}`,
      );
      console.log(`ledger        : ${JSON.stringify(result.ledgerEnd)}  balanced=${result.balanced}`);
      console.log(`errors        : ${result.errors?.length ? result.errors.join(' | ') : 'none'}`);
      console.log(`artifacts     : ${join(outDir, 'result.json')} , ${join(outDir, 'screenshot.png')}`);
      process.exit(0);
    }

    console.log(`fps           : avg ${f.avg}  p5 ${f.p5}  (frame p50 ${result.frames?.msP50}ms / p95 ${result.frames?.msP95}ms)`);
    console.log(`rebuild mode  : ${w.mode || 'n/a'}  (fallbacks ${w.fallbacks ?? 'n/a'}, pendingLeft ${result.pendingLeft ?? 'n/a'})`);
    console.log(`chunk compute : n=${c.count}  p50 ${c.msP50}ms  p95 ${c.msP95}ms  max ${c.msMax}ms  over3ms=${c.over3ms}`);
    console.log(`main apply    : n=${wa.n}  p50 ${wa.p50}ms  p95 ${wa.p95}ms  max ${wa.max}ms`);
    console.log(`click→visible : p50 ${k.msP50}ms  p95 ${k.msP95}ms  max ${k.msMax}ms  over100ms=${k.over100ms}`);
    console.log(`seams         : ${JSON.stringify(result.seams)}   balanced=${result.balanced}`);
    console.log(`errors        : ${result.errors?.length ? result.errors.join(' | ') : 'none'}`);
    console.log(`artifacts     : ${join(outDir, 'result.json')} , ${join(outDir, 'screenshot.png')}`);
    process.exit(0);
  } catch (err) {
    lastErr = err;
    console.error(`\n[bench] ${label} 失败: ${err.message}`);
  }
}

console.error('[bench] 所有尝试均失败。');
if (lastErr) console.error(lastErr);
process.exit(1);
