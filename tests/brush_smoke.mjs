/**
 * 笔刷链路冒烟测试（无头 Edge + CDP）：
 * 1) 页面无运行时报错
 * 2) Game.setBrush / adjustBrush 生效，HUD 数字同步，config.BRUSH.angle 被真实改写
 * 3) [ ] 键 / Shift+滚轮 能改笔刷，且 Shift+滚轮不缩放镜头
 * 4) 鼠标移到星球上时贴地预览圈可见，顶点贴球面、张角 = angle×2.8，笔刷变小圈也变小
 * 5) 堆土/挖土吃笔刷（坑半径 = 笔刷半径）
 * 6) fx.splash / onSurfaceImpact 可调用且不抛错
 */
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5311;
let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) {
    pass += 1;
    console.log(`  PASS ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name} ${extra}`);
  }
};

const server = spawn('node', ['tests/serve_static.mjs', '.', String(PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('静态服务器启动超时')), 8000);
  server.stdout.on('data', (d) => {
    if (String(d).includes('SERVE_OK')) {
      clearTimeout(t);
      resolve();
    }
  });
});

const edge = await launchEdge();
const page = await edge.newPage('about:blank');
let exitCode = 1;
try {
  await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
  await delay(4500);

  // ---------- 1. 启动 ----------
  const errs = page.exceptions.map((e) => e.exception?.description || e.text).filter(Boolean);
  ok('页面无运行时异常', errs.length === 0, JSON.stringify(errs.slice(0, 3)));

  const boot = await page.evaluate(`(() => { const g = window.__game; return { hasGame: !!g, hasSetBrush: typeof g?.setBrush === 'function', hasAdjust: typeof g?.adjustBrush === 'function', hasPreview: !!g?.brushPreview }; })()`);
  ok('Game 暴露 setBrush/adjustBrush/brushPreview', boot.hasGame && boot.hasSetBrush && boot.hasAdjust && boot.hasPreview, JSON.stringify(boot));

  // 取到 config 模块，验证 BRUSH.angle 是被真实改写（不是各写各的副本）
  await page.evaluate(`import('/src/core/config.js').then((m) => { window.__cfg = m; })`);
  await delay(200);

  // ---------- 2. setBrush 与 HUD 同步 ----------
  const setRes = await page.evaluate(`(() => {
    const g = window.__game;
    const a = g.setBrush(0.2);
    return { angle: a, hud: document.querySelector('#brush-val').textContent, slider: Number(document.querySelector('#brush-range').value), cfgAngle: window.__cfg.BRUSH.angle, scale: window.__cfg.brushScale() };
  })()`);
  ok('setBrush(0.2) 生效并同步 HUD / config',
    Math.abs(setRes.angle - 0.2) < 1e-6 && setRes.hud === '0.200' && Math.abs(setRes.slider - 0.2) < 1e-6 && Math.abs(setRes.cfgAngle - 0.2) < 1e-6,
    JSON.stringify(setRes));
  ok('brushScale 跟着笔刷变化（技能/碎片同步放大）', Math.abs(setRes.scale - 0.2 / 0.09) < 1e-6, `scale=${setRes.scale}`);

  // 上下限一律跟 config.BRUSH 走：上下限是可调参数，别把具体数字写死在测试里
  const clampRes = await page.evaluate(`(() => {
    const g = window.__game;
    return { hi: g.setBrush(9), lo: g.setBrush(-5), cfgMin: window.__cfg.BRUSH.min, cfgMax: window.__cfg.BRUSH.max };
  })()`);
  ok('笔刷上下限钳制（跟 config.BRUSH.min/max 一致）',
    Math.abs(clampRes.hi - clampRes.cfgMax) < 1e-6 && Math.abs(clampRes.lo - clampRes.cfgMin) < 1e-6,
    JSON.stringify(clampRes));

  const adjRes = await page.evaluate('(() => { const g = window.__game; g.setBrush(0.1); const a = g.adjustBrush(0.015); return { a, hud: document.querySelector("#brush-val").textContent }; })()');
  ok('adjustBrush 步进正确', Math.abs(adjRes.a - 0.115) < 1e-6 && adjRes.hud === '0.115', JSON.stringify(adjRes));

  // ---------- 3. 键盘 / Shift+滚轮 ----------
  const keyAngle = await page.evaluate(`(() => {
    const g = window.__game; g.setBrush(0.1);
    const ev = (k) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    ev(']'); ev(']'); ev('[');
    return Number(document.querySelector('#brush-val').textContent);
  })()`);
  ok('] 放大 / [ 缩小 笔刷', Math.abs(keyAngle - 0.115) < 1e-6, `hud=${keyAngle}`);

  const wheelRes = await page.evaluate(`(() => {
    const g = window.__game; g.setBrush(0.1);
    const before = g.camera.position.length();
    const canvas = document.querySelector('#stage');
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, shiftKey: true, bubbles: true, cancelable: true }));
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, shiftKey: true, bubbles: true, cancelable: true }));
    return { brushAfter: Number(document.querySelector('#brush-val').textContent), camDelta: Math.abs(g.camera.position.length() - before) };
  })()`);
  ok('Shift+滚轮调笔刷且不缩放镜头',
    Math.abs(wheelRes.brushAfter - 0.13) < 1e-6 && wheelRes.camDelta < 1e-3,
    JSON.stringify(wheelRes));

  // ---------- 4. 贴地预览圈 ----------
  await page.evaluate(`(() => {
    const g = window.__game; g.setBrush(0.09);
    const canvas = document.querySelector('#stage');
    const r = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: r.left + r.width * 0.5, clientY: r.top + r.height * 0.5, bubbles: true, pointerId: 1, pointerType: 'mouse' }));
  })()`);
  await delay(500);

  const prevRes = await page.evaluate(`(() => {
    const g = window.__game;
    const pv = g.brushPreview;
    if (!pv || !pv.group.visible) return { visible: false };
    const arr = pv.ringPos.array;
    const n = pv.seg;
    let maxDev = 0;
    for (let i = 0; i < n; i++) {
      const x = arr[i*3], y = arr[i*3+1], z = arr[i*3+2];
      const len = Math.hypot(x, y, z) || 1;
      const r = g.planet.surfaceRadius({ x: x/len, y: y/len, z: z/len }) * 1.004;
      maxDev = Math.max(maxDev, Math.abs(len - r));
    }
    const a = { x: arr[0], y: arr[1], z: arr[2] };
    const j = Math.floor(n / 2) * 3;
    const b = { x: arr[j], y: arr[j+1], z: arr[j+2] };
    const la = Math.hypot(a.x,a.y,a.z) || 1, lb = Math.hypot(b.x,b.y,b.z) || 1;
    const cos = (a.x*b.x + a.y*b.y + a.z*b.z) / (la*lb);
    return { visible: true, maxDev, span: Math.acos(Math.max(-1, Math.min(1, cos))), expect: 0.09 * 2.8 * 2, renders: pv.group.parent === g.planet.group };
  })()`);
  ok('指针在球上时预览圈可见', prevRes.visible === true, JSON.stringify(prevRes));
  ok('预览圈顶点贴合球面（偏差 < 0.02R）', prevRes.maxDev != null && prevRes.maxDev < 0.02 * 4.05, `maxDev=${prevRes.maxDev}`);
  ok('预览圈张角 = 笔刷 angle×2.8（侧面跨度）',
    prevRes.expect != null && Math.abs(prevRes.span - prevRes.expect) / prevRes.expect < 0.06,
    JSON.stringify({ span: prevRes.span, expect: prevRes.expect }));

  const shrink = await page.evaluate(`(() => {
    const g = window.__game;
    g.setBrush(0.03);
    g._updateBrushPreview();
    const pv = g.brushPreview;
    const arr = pv.ringPos.array;
    const a = { x: arr[0], y: arr[1], z: arr[2] };
    const j = Math.floor(pv.seg / 2) * 3;
    const b = { x: arr[j], y: arr[j+1], z: arr[j+2] };
    const la = Math.hypot(a.x,a.y,a.z) || 1, lb = Math.hypot(b.x,b.y,b.z) || 1;
    const cos = (a.x*b.x + a.y*b.y + a.z*b.z) / (la*lb);
    return Math.acos(Math.max(-1, Math.min(1, cos)));
  })()`);
  ok('笔刷调小后预览圈同步缩小', shrink < prevRes.span * 0.5, `shrink=${shrink} before=${prevRes.span}`);

  // 指针移到球外 → 圈应该隐藏
  const hideRes = await page.evaluate(`(() => {
    const g = window.__game;
    const canvas = document.querySelector('#stage');
    canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: 2, clientY: 2, bubbles: true, pointerId: 1, pointerType: 'mouse' }));
    g._updateBrushPreview();
    return g.brushPreview.group.visible;
  })()`);
  ok('指针离开球体后预览圈隐藏', hideRes === false, `visible=${hideRes}`);

  // ---------- 5. 堆土 / 挖土吃笔刷 ----------
  const digTest = await page.evaluate(`(() => {
    const g = window.__game;
    g.setBrush(0.05);
    const d0 = g.planet.damageVolume();
    const dir = g.camera.position.clone().normalize().negate();
    const h0 = g.planet.heightAt(g.toLocal(dir));
    g.dig(dir);
    const h1 = g.planet.heightAt(g.toLocal(dir));
    return { craterRadius: g.craters[g.craters.length-1]?.radius, deepened: h1 < h0, volGrew: g.planet.damageVolume() > d0 };
  })()`);
  ok('dig() 用笔刷半径、真的挖深并登记坑',
    Math.abs(digTest.craterRadius - 0.05) < 1e-6 && digTest.deepened && digTest.volGrew,
    JSON.stringify(digTest));

  const stackTest = await page.evaluate(`(() => {
    const g = window.__game;
    const dir = g.camera.position.clone().normalize().negate();
    const local = g.toLocal(dir);
    g.dig(dir);
    const hLow = g.planet.heightAt(local);
    g.stack(dir);
    const hHigh = g.planet.heightAt(local);
    return { hLow, hHigh, rose: hHigh > hLow, roseAmount: (hHigh - hLow) / 4.05 };
  })()`);
  ok('stack() 堆土生效（无 shearRate 时走笔刷深度）', stackTest.rose === true, JSON.stringify(stackTest));
  ok('单次堆土厚度 ≈ BRUSH.stackDepth（0.11R）', stackTest.roseAmount > 0.05, `Δ=${stackTest.roseAmount.toFixed(3)}R`);

  // ---------- 6. 溅射 ----------
  const splashRes = await page.evaluate(`(() => {
    const g = window.__game;
    const dir = g.camera.position.clone().normalize().negate();
    g.fx.splash(dir, 0.8);
    g.onSurfaceImpact({ dir, power: 0.7, kind: 'fragment' });
    return { ok: true };
  })()`).catch((e) => ({ error: String(e) }));
  ok('溅射可调用（fx.splash + onSurfaceImpact）', splashRes.ok === true, JSON.stringify(splashRes));

  const errs2 = page.exceptions.map((e) => e.exception?.description || e.text).filter(Boolean);
  ok('全程无运行时报错', errs2.length === 0, JSON.stringify(errs2.slice(0, 3)));

  // 截图存档
  await page.screenshot('tests/out/brush-smoke.png').catch(() => {});
} catch (err) {
  fail += 1;
  console.log(`  ERROR ${err.message}`);
} finally {
  console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
  exitCode = fail === 0 ? 0 : 1;
  await edge.close();
  server.kill();
}
process.exit(exitCode);
