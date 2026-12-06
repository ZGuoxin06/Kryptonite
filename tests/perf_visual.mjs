#!/usr/bin/env node
/**
 * 画面优化验收：同机位 before/after 截图 + 空闲/连续爆炸 FPS + JS 异常。
 *
 *   node tests/perf_visual.mjs [tag]          # tag 如 baseline / batch1
 *
 * 环境变量：
 *   PERF_URL=http://127.0.0.1:5301/   服务地址
 *   PERF_HEADLESS=1                   无头（默认有头真 GPU；无头仅作兜底）
 *   PERF_OUT=shots/visual             输出目录（相对当前工作目录）
 */
import { launchEdge } from './cdp.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir, writeFile } from 'node:fs/promises';

const TAG = process.argv[2] || 'run';
const URL = process.env.PERF_URL || 'http://127.0.0.1:5301/';
const OUT = process.env.PERF_OUT || 'shots/visual';
const HEADLESS = process.env.PERF_HEADLESS === '1';
const HEADLESS_GPU = process.env.PERF_HEADLESS_GPU === '1';
const W = 1280;
const H = 800;
await mkdir(OUT, { recursive: true });

const edge = await launchEdge({
  headless: HEADLESS,
  headlessGpu: HEADLESS_GPU,
  windowSize: `${W},${H}`,
  extraArgs: [
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling',
    '--autoplay-policy=no-user-gesture-required',
  ],
});
const page = await edge.newPage('about:blank');

const result = { tag: TAG, url: URL, headless: HEADLESS, viewport: { w: W, h: H } };

try {
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: W,
    height: H,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.send('Page.navigate', { url: URL });
  // 有头窗口被其他窗口盖住时 Chromium 会暂停 rAF，导致帧采样永远不推进；先置前
  await page.send('Page.bringToFront').catch(() => {});

  let ready = false;
  for (let i = 0; i < 120; i += 1) {
    await delay(250);
    ready = await page.evaluate('!!(window.__game && window.__game.planet && window.__game.rig)');
    if (ready) break;
  }
  if (!ready) throw new Error('页面未就绪');

  result.gpu = await page.evaluate(`(() => {
    const gl = window.__game.renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  })()`);
  result.dpr = await page.evaluate('window.devicePixelRatio');

  // 固定机位 + 输入隔离：停公转、隐藏开屏、固定相机、屏蔽真实鼠标/键盘误触
  const setup = await page.evaluate(`(() => {
    const g = window.__game;
    const s = document.querySelector('#start-screen');
    if (s) s.style.display = 'none';
    const stage = document.querySelector('#stage');
    if (stage) stage.style.pointerEvents = 'none';
    // 只允许测试脚本手动调用 cast；真实鼠标/键盘触发的出招一律忽略
    const origCast = g.cast.bind(g);
    window.__perfAllow = false;
    g.cast = (...args) => (window.__perfAllow ? origCast(...args) : false);
    if (g.pointer) {
      g.pointer.enabled = false;
      try { g.pointer.disable?.(); } catch {}
    }
    g.orbitPaused = true;
    const r = g.rig;
    r.theta = r.thetaT = 0.7;
    r.phi = r.phiT = 1.15;
    r.shake = 0;
    r.apply();
    return { dist: r.dist, theta: r.theta, phi: r.phi, planet: !!g.planet };
  })()`);
  result.camera = setup;

  await delay(2500); // 生态/星球初始化

  // 页面内 FPS 采样：rAF 帧数 + 帧时间分布
  async function measure(ms, explode) {
    return page.evaluate(`(async () => {
      const g = window.__game;
      const V = g.camera.position.constructor;
      const dirs = [[0.22, 0.33, 0.92], [-0.85, 0.18, 0.5], [0.6, -0.4, -0.65]];
      let castCount = 0;
      let timer = null;
      if (${explode}) {
        let ci = 0;
        timer = setInterval(() => {
          try {
            window.__perfAllow = true;
            g.cast('boom', new V(...dirs[ci++ % dirs.length]).normalize(), 1, true);
            castCount += 1;
          } catch (e) { /* 页面异常单独统计 */ }
          finally { window.__perfAllow = false; }
        }, 400);
      }
      const t0 = performance.now();
      const times = [];
      let frames = 0;
      let stalled = false;
      await new Promise((resolve) => {
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        // 兜底：即使 rAF 被浏览器暂停，也不让 CDP evaluate 挂死
        const hard = setTimeout(() => { stalled = true; finish(); }, ${ms} + 4000);
        let last = t0;
        const loop = (now) => {
          frames += 1;
          if (frames > 1) times.push(now - last);
          last = now;
          if (now - t0 < ${ms}) requestAnimationFrame(loop);
          else { clearTimeout(hard); finish(); }
        };
        requestAnimationFrame(loop);
      });
      if (timer) clearInterval(timer);
      const elapsed = (performance.now() - t0) / 1000;
      const sorted = [...times].sort((a, b) => a - b);
      const avg = times.reduce((a, b) => a + b, 0) / Math.max(1, times.length);
      return {
        frames,
        seconds: Number(elapsed.toFixed(2)),
        fps: Number((frames / elapsed).toFixed(1)),
        avgMs: Number(avg.toFixed(2)),
        p95Ms: Number((sorted[Math.floor(sorted.length * 0.95)] || 0).toFixed(2)),
        maxMs: Number((sorted[sorted.length - 1] || 0).toFixed(2)),
        stalled,
        castCount,
      };
    })()`);
  }

  await page.send('Page.bringToFront').catch(() => {});
  result.idle = await measure(4000, false);
  await page.screenshot(`${OUT}/${TAG}_default.png`);

  await page.send('Page.bringToFront').catch(() => {});
  result.stress = await measure(6000, true);
  await page.screenshot(`${OUT}/${TAG}_stress.png`);

  // 复位后固定方向单发，抓空中与落地两个阶段
  await page.evaluate(`(() => {
    const g = window.__game;
    g.reset();
    const V = g.camera.position.constructor;
    window.__perfAllow = true;
    g.cast('boom', new V(0.22, 0.33, 0.92).normalize(), 1, true);
    window.__perfAllow = false;
    return true;
  })()`);
  await delay(320);
  await page.screenshot(`${OUT}/${TAG}_boom_air.png`);
  result.air = await page.evaluate(`(() => {
    const g = window.__game;
    const d = g.ejecta ? g.ejecta.debug() : null;
    return {
      flying: d ? d.flying : 0,
      massConverted: d ? Number(d.massConverted.toFixed(3)) : 0,
      items: g.fragments.items.length,
      crater: g.craters.length,
    };
  })()`);

  // 等落地（轨道块最迟 ~12s 强制落地）；PERF_QUICK=1 时跳过，便于逐项快速迭代
  if (process.env.PERF_QUICK === '1') {
    result.landed = null;
  } else {
    let landed = null;
    for (let i = 0; i < 50; i += 1) {
      await delay(500);
      landed = await page.evaluate(`(() => {
        const g = window.__game;
        const d = g.ejecta ? g.ejecta.debug() : null;
        return { flying: d ? d.flying : 0, items: g.fragments.items.length };
      })()`);
      if (landed.flying === 0) break;
    }
    result.landed = landed;
    await page.screenshot(`${OUT}/${TAG}_boom_settled.png`);
  }

  result.exceptions = page.exceptions.length;
  result.exceptionDetails = page.exceptions.slice(0, 3).map((ex) => {
    const e = ex.exceptionDetails && ex.exceptionDetails.exception;
    return (e && (e.description || e.value)) || (ex.exceptionDetails && ex.exceptionDetails.text) || 'unknown';
  });

  const stamp = new Date().toISOString();
  result.stamp = stamp;
  await writeFile(`${OUT}/${TAG}.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} catch (err) {
  console.error('PERF_ERROR', (err && err.stack) || err);
  process.exitCode = 1;
} finally {
  await edge.close();
}
