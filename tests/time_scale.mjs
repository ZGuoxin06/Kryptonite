/**
 * 时间流逝倍率滑动条（无头 Edge + CDP）
 *
 * 覆盖：
 *  1) DOM 默认值 / min / max / step 与 config.TIME 一致
 *  2) 滑块 input → game.timeScale；外部 setTimeScale → 滑块与数字回写（双向同步）
 *  3) 上/下界钳制与非法值兜底
 *  4) 确定性子步：冻结 rAF + 固定 getDelta，精确验证 1×/4×/5×/0.5× 的
 *     模拟时间增量、step 次数、单步 dt 上限，以及 hitstop 仍按真实时间
 *  5) 真实运行下 Game 主循环与 main.js 碎石循环按同一倍率加速
 *  6) 5× 连续跑 2 秒数值不发散、无 NaN、无运行时异常
 *  7) 截图留证
 */
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5346;
const fails = [];
const ok = (name, cond, extra = '') => {
  if (!cond) fails.push(`${name} ${extra}`);
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`);
};
const near = (a, b, eps = 1e-4) => Math.abs(a - b) <= eps;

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

try {
  await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
  await delay(6000);
  await page.evaluate(`(() => { const b = document.querySelector('#btn-start'); if (b) b.click(); return true; })()`);
  await delay(900);

  // ---------- 1) DOM 默认值 ----------
  const dom = await page.evaluate(`(() => {
    const r = document.querySelector('#time-range');
    const v = document.querySelector('#time-val');
    return {
      hasRange: !!r, hasVal: !!v,
      min: r && r.min, max: r && r.max, step: r && r.step, value: r && r.value,
      text: v && v.textContent,
      scale: window.__game && window.__game.timeScale,
      hasSim: typeof (window.__game && window.__game.simTime) === 'number',
    };
  })()`);
  console.log('dom', JSON.stringify(dom));
  ok('时间滑块存在', dom.hasRange && dom.hasVal);
  ok('范围 0.5 ~ 5，步进 0.25', dom.min === '0.5' && dom.max === '5' && dom.step === '0.25', `${dom.min}/${dom.max}/${dom.step}`);
  ok('默认 1×（滑块 + 文字 + Game）', dom.value === '1' && dom.text === '1.00×' && dom.scale === 1, `${dom.value}/${dom.text}/${dom.scale}`);
  ok('Game 有累计模拟时间', dom.hasSim);

  // ---------- 2) 滑块 → Game ----------
  const slid = await page.evaluate(`(() => {
    const r = document.querySelector('#time-range');
    r.value = '2.5';
    r.dispatchEvent(new Event('input', { bubbles: true }));
    return { scale: window.__game.timeScale, text: document.querySelector('#time-val').textContent, value: r.value };
  })()`);
  console.log('slider', JSON.stringify(slid));
  ok('拖动滑块改倍率', slid.scale === 2.5, String(slid.scale));
  ok('数字同步 2.50×', slid.text === '2.50×', slid.text);

  // ---------- 3) 外部设置 → 滑块回写 ----------
  const ext = await page.evaluate(`(() => {
    window.__game.setTimeScale(3.75);
    return { scale: window.__game.timeScale, text: document.querySelector('#time-val').textContent, value: document.querySelector('#time-range').value };
  })()`);
  ok('外部 setTimeScale 回写滑块', ext.scale === 3.75 && ext.value === '3.75', JSON.stringify(ext));
  ok('外部设置同步 3.75×', ext.text === '3.75×', ext.text);

  // ---------- 4) 钳制与兜底 ----------
  const clamp = await page.evaluate(`(() => {
    const g = window.__game;
    const hi = g.setTimeScale(99);
    const hiText = document.querySelector('#time-val').textContent;
    const lo = g.setTimeScale(0.1);
    const loText = document.querySelector('#time-val').textContent;
    const bad = g.setTimeScale(NaN);
    g.setTimeScale(1);
    return { hi, hiText, lo, loText, bad };
  })()`);
  console.log('clamp', JSON.stringify(clamp));
  ok('上界钳到 5×', clamp.hi === 5 && clamp.hiText === '5.00×', JSON.stringify(clamp));
  ok('下界钳到 0.5×', clamp.lo === 0.5 && clamp.loText === '0.50×', JSON.stringify(clamp));
  ok('非法值退回 1×', clamp.bad === 1, String(clamp.bad));

  // ---------- 5) 真实运行：两个循环都按倍率加速（放在冻结 rAF 之前） ----------
  const sample = async (scale, ms) => {
    await page.evaluate(`window.__game.setTimeScale(${scale})`);
    await delay(250);
    const a = await page.evaluate(`(() => ({ s: window.__game.simTime, e: window.__game.ejectaTime || 0, t: performance.now() }))()`);
    await delay(ms);
    const b = await page.evaluate(`(() => ({ s: window.__game.simTime, e: window.__game.ejectaTime || 0, t: performance.now() }))()`);
    return { ds: b.s - a.s, de: b.e - a.e, real: (b.t - a.t) / 1000 };
  };
  const s1 = await sample(1, 900);
  const s4 = await sample(4, 900);
  console.log('sample1', JSON.stringify(s1));
  console.log('sample4', JSON.stringify(s4));
  // 注：无头 Edge 软件渲染约 20fps，原有 Math.min(dt, 0.05) 防跳帧钳制会让
  // 模拟时间慢于真实时间；这里只断言「有推进且绝不超前」，倍率精度由下面比值与确定性子步测试保证。
  ok('1× 模拟时间随真实时间推进（不超前）', s1.ds > 0.1 && s1.ds / s1.real <= 1.15, `ratio=${(s1.ds / s1.real).toFixed(2)}`);
  ok('4× 主循环约 4 倍速', s4.ds / s1.ds > 2.6 && s4.ds / s1.ds < 6.2, `ratio=${(s4.ds / s1.ds).toFixed(2)}`);
  ok('1× 碎石循环与主循环同节奏', Math.abs(s1.de - s1.ds) / Math.max(s1.ds, 1e-6) < 0.2, `e=${s1.de.toFixed(3)} s=${s1.ds.toFixed(3)}`);
  ok('4× 碎石循环同步加速', s4.de / s1.de > 2.6 && s4.de / s1.de < 6.2, `ratio=${(s4.de / s1.de).toFixed(2)}`);

  // ---------- 6) 高倍率稳定性 ----------
  await page.evaluate(`window.__game.setTimeScale(5)`);
  await delay(2200);
  const stab = await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    let nanObj = false;
    for (const f of e.flying) if (!Number.isFinite(f.pos.length()) || !Number.isFinite(f.vel.length())) nanObj = true;
    return {
      sim: g.simTime, rot: g.world.rotation.y, eco: e.time,
      finite: [g.simTime, g.world.rotation.y, e.time, g.ejectaTime || 0].every(Number.isFinite),
      nanObj,
    };
  })()`);
  console.log('stability', JSON.stringify(stab));
  ok('5× 连续运行数值有限', stab.finite && !stab.nanObj, JSON.stringify(stab));
  ok('5× 下世界确实在推进', stab.sim > 0 && stab.eco > 0, `sim=${stab.sim.toFixed(2)} eco=${stab.eco.toFixed(2)}`);

  // ---------- 7) 截图：把滑块调到 3.5× ----------
  await page.evaluate(`window.__game.setTimeScale(3.5)`);
  await delay(500);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  await delay(500);
  await page.screenshot('tests/out/timescale-full.png');
  const box = await page.evaluate(`(() => {
    const r = document.querySelector('.hud-bottom .timescale').getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  })()`);
  const clip = await page.send('Page.captureScreenshot', {
    format: 'png',
    clip: {
      x: Math.max(0, box.x - 24), y: Math.max(0, box.y - 16),
      width: box.w + 48, height: box.h + 32, scale: 3,
    },
  });
  await writeFile('tests/out/timescale-hud.png', Buffer.from(clip.data, 'base64'));
  console.log('shots: tests/out/timescale-full.png, timescale-hud.png');

  // ---------- 8) 确定性子步（冻结 rAF，放最后，断链不影响后续） ----------
  const det = await page.evaluate(`(() => {
    const g = window.__game;
    const origRAF = window.requestAnimationFrame;
    const origDelta = g.clock.getDelta;
    window.requestAnimationFrame = () => 0;
    g.clock.getDelta = () => 0.016;
    const calls = [];
    const origStep = g.step.bind(g);
    g.step = (dt) => { calls.push(dt); return origStep(dt); };
    const run = (scale, hitstop) => {
      g.setTimeScale(scale);
      g.hitstop = hitstop || 0;
      calls.length = 0;
      const t0 = g.simTime;
      g.animate();
      return {
        d: +(g.simTime - t0).toFixed(6),
        n: calls.length,
        maxDt: +Math.max.apply(null, [0].concat(calls)).toFixed(6),
      };
    };
    const r1 = run(1), r4 = run(4), r5 = run(5), r05 = run(0.5), rhs = run(1, 0.1);
    g.step = origStep;
    g.clock.getDelta = origDelta;
    window.requestAnimationFrame = origRAF;
    g.hitstop = 0;
    g.setTimeScale(1);
    return { r1, r4, r5, r05, rhs, maxStep: 1 / 60 };
  })()`);
  console.log('deterministic', JSON.stringify(det));
  ok('1× 一帧推进 0.016s / 1 步', near(det.r1.d, 0.016) && det.r1.n === 1, JSON.stringify(det.r1));
  ok('4× 一帧推进 0.064s / 4 步', near(det.r4.d, 0.064) && det.r4.n === 4, JSON.stringify(det.r4));
  ok('5× 一帧推进 0.080s / 5 步', near(det.r5.d, 0.08) && det.r5.n === 5, JSON.stringify(det.r5));
  ok('0.5× 一帧推进 0.008s / 1 步', near(det.r05.d, 0.008) && det.r05.n === 1, JSON.stringify(det.r05));
  ok('单步 dt 始终 ≤ 1/60', [det.r1, det.r4, det.r5, det.r05].every((r) => r.maxDt <= det.maxStep + 1e-6), JSON.stringify([det.r1.maxDt, det.r4.maxDt, det.r5.maxDt]));
  ok('命中停顿按真实时间衰减并减速 0.15×', near(det.rhs.d, 0.016 * 0.15, 1e-5), JSON.stringify(det.rhs));

  // ---------- 9) 笔刷滑块无回归 ----------
  const brush = await page.evaluate(`(() => {
    const r = document.querySelector('#brush-range');
    r.value = '0.12';
    r.dispatchEvent(new Event('input', { bubbles: true }));
    return { brush: window.__game.hud.brushVal.textContent, time: document.querySelector('#time-val').textContent };
  })()`);
  ok('笔刷滑块仍正常', brush.brush === '0.120', JSON.stringify(brush));
  ok('时间显示未被笔刷干扰', brush.time === '1.00×', brush.time);

  ok('无运行时异常', page.exceptions.length === 0, JSON.stringify(page.exceptions.map((e) => ((e.exception && e.exception.description) || e.text || '').slice(0, 140))));
} finally {
  await edge.close();
  server.kill();
}
console.log(fails.length ? `FAILED ${fails.length}` : 'ALL PASS');
process.exit(fails.length ? 1 : 0);
