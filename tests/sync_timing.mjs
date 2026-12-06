/**
 * 破坏 / 特效同步验证（页面内逐帧采样，避免 CDP 往返延迟干扰时序判断）。
 *
 * 期望：武器先飞 → 命中帧才出现坑、impact 事件、HUD 读数。
 * 破坏发生的时刻必须 ≥ 首次 impact 事件时刻，且明显晚于起手；
 * 起手到命中之间必须有「武器在飞、坑还没出」的帧。
 * 另外验证超时兜底：特效层故意不回调时，破坏仍放出且只放一次。
 *
 * node tests/sync_timing.mjs
 */
import { launchEdge } from './cdp.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const b = await launchEdge({ extraArgs: [
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
] });
const p = await b.newPage('about:blank');
await p.send('Page.bringToFront'); // 后台标签会被定时器降频，逐帧采样必须置前
await p.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await p.send('Page.navigate', { url: 'http://localhost:5173/' });
await delay(2500);
const ready = await p.evaluate(`(async()=>{const t0=Date.now(); while(!window.__game && Date.now()-t0<30000) await new Promise(r=>setTimeout(r,250)); return !!window.__game;})()`);
if (!ready) throw new Error('game did not boot: ' + JSON.stringify(p.exceptions.slice(0, 3)));
await p.evaluate(`(()=>{ try { window.__game.startScreen.start(); } catch {} return true; })()`);
await delay(2600);

let pass = 0;
let total = 0;
const check = (label, cond, detail = '') => {
  total += 1;
  if (cond) pass += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`);
};

/** 页面内：重置探针、起手、逐帧采样，最后一次性把时间线读回 */
const runOnce = (skill) => p.evaluate(`(async () => {
  const g = window.__game;
  const q = { impacts: [], samples: [], craters0: g.craters.length, t0: performance.now() };
  window.__q = q;
  if (!window.__impactHooked) {
    window.__impactHooked = true;
    g.bus.on('impact', (e) => window.__q.impacts.push({
      t: +(performance.now() - window.__q.t0).toFixed(0), skill: e.skill,
    }));
  }
  const sampler = setInterval(() => {
    const a = g.fx.attack;
    q.samples.push({
      t: +(performance.now() - q.t0).toFixed(0),
      craters: g.craters.length - q.craters0,
      impacts: q.impacts.length,
      weapons: a.missiles.filter(m => m.active).length
        + a.waves.filter(w => w.active).length
        + a.palms.filter(s => s.active).length
        + (a.fists ? a.fists.filter(s => s.active).length : 0)
        + a.lasers.filter(l => l.active).length,
      pending: g.skills.pending.length,
      ttl: g.skills.pending[0] ? +g.skills.pending[0].ttl.toFixed(2) : null,
    });
  }, 16);
  const dir = g.centerAimDir();
  const castT = +(performance.now() - q.t0).toFixed(0);
  g.cast('${skill}', dir, 0.9, true, { grade: 'SS', force: 0.82, charge: 0.7 });
  await new Promise(r => setTimeout(r, 3600));
  clearInterval(sampler);
  return { castT, samples: q.samples, impacts: q.impacts };
})()`);

for (const skill of ['punch', 'slash', 'boom']) {
  const { castT, samples, impacts } = await runOnce(skill);
  const firstHit = impacts.length ? impacts[0].t : null;
  const beforeHit = samples.filter((s) => firstHit === null || s.t < firstHit - 20);
  const afterHit = samples.filter((s) => firstHit !== null && s.t > firstHit + 20);
  const earlyDamage = samples.filter((s) => s.craters > 0 && (firstHit === null || s.t < firstHit - 20));
  const flyingFrames = beforeHit.filter((s) => s.weapons > 0 && s.craters === 0);
  const damageT = samples.find((s) => s.craters > 0)?.t ?? null;

  check(`${skill}: 命中事件恰好一次`, impacts.length === 1, JSON.stringify(impacts));
  check(`${skill}: 有「武器在飞、坑还没出」的帧`, flyingFrames.length > 0, `frames=${flyingFrames.length}`);
  check(`${skill}: 破坏不早于命中`, earlyDamage.length === 0, `early=${earlyDamage.length}`);
  check(`${skill}: 起手到命中确实有延迟`, firstHit !== null && firstHit - castT > 60, `cast=${castT} hit=${firstHit}`);
  check(`${skill}: 命中后坑出现`, afterHit.some((s) => s.craters > 0), `damageT=${damageT}`);
  check(`${skill}: 结算队列清空`, samples[samples.length - 1].pending === 0, '');
  console.log(`      timeline: cast=${castT} firstImpact=${firstHit} damage=${damageT} frames=${samples.length}`);
}

// ---- 兜底：特效层吞掉回调，破坏仍必须放出且只放一次 ----
await p.evaluate(`(() => {
  const g = window.__game;
  window.__origBarrage = g.fx.attack.fist;
  g.fx.attack.fist = () => {}; // 故意不回调 onHit，验证 ttl 兜底
  return true;
})()`);
const fallback = await p.evaluate(`(async () => {
  const g = window.__game;
  const q = { impacts: [], craters0: g.craters.length, t0: performance.now(), ttl: [] };
  // 复用前面已注册的 impact 钩子（它写 window.__q），不要再注册第二个，
  // 否则同一次命中会被记两遍
  window.__q = q;
  const sampler = setInterval(() => {
    if (g.skills.pending[0]) q.ttl.push(+g.skills.pending[0].ttl.toFixed(2));
  }, 25);
  const dir = g.centerAimDir();
  g.cast('punch', dir, 0.8, true, { grade: 'A', force: 0.6 });
  const start = { craters: g.craters.length - q.craters0, pending: g.skills.pending.length };
  // ttl 用游戏 dt 计时；headless 下 rAF 会被节流到 8fps 左右、dt 又被 clamp 到 0.05，
  // 固定等 6.5s 墙钟只推进 ~0.6s 模拟时间，兜底根本走不完。改成轮询队列清空，
  // 墙钟上限 20s 只是防死循环，判定只看 pending 是否真的归零。
  const t0 = performance.now();
  while (g.skills.pending.length > 0 && performance.now() - t0 < 20000) {
    await new Promise(r => setTimeout(r, 50));
  }
  await new Promise(r => setTimeout(r, 100));
  clearInterval(sampler);
  return { start, end: { craters: g.craters.length - q.craters0, pending: g.skills.pending.length },
    impacts: q.impacts, ttlFirst: q.ttl[0], ttlLast: q.ttl[q.ttl.length - 1], tickCount: q.ttl.length };
})()`);
console.log('      fallback', JSON.stringify(fallback));
check('兜底: 起手无破坏', fallback.start.craters === 0 && fallback.start.pending === 1, '');
check('兜底: 计时确实在推进', fallback.ttlLast < fallback.ttlFirst, `ticks=${fallback.tickCount} ${fallback.ttlFirst}→${fallback.ttlLast}`);
check('兜底: 超时后破坏放出', fallback.end.craters > 0, '');
check('兜底: 只结算一次', fallback.impacts.length === 1, '');
check('兜底: 队列清空', fallback.end.pending === 0, '');
await p.evaluate(`(() => { window.__game.fx.attack.fist = window.__origBarrage; return true; })()`);

// ---- 蓄力徽标布局（补完上次未看的调试）----
await p.evaluate(`(()=>{ window.__h = setInterval(()=>window.__game.previewCharge({skill:'slash',progress:0.72}), 60); return true; })()`);
await delay(700);
const hud = await p.evaluate(`(() => {
  const el = document.querySelector('#force-grade'); const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
  return { text: el.textContent, opacity: el.style.opacity, z: cs.zIndex,
    rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] };
})()`);
console.log('      HUD', JSON.stringify(hud));
check('蓄力徽标可见且在右上角', hud.opacity === '1' && hud.rect[0] > 900 && hud.rect[1] < 200 && /蓄力 72%/.test(hud.text), '');
await p.screenshot('tests/out/sync-charge-hud.png');
await p.evaluate(`(()=>{ clearInterval(window.__h); return true; })()`);

const errs = p.exceptions.map((e) => (e.exception && (e.exception.description || e.exception.value)) || e.text);
await b.close();
if (errs.length) {
  console.error('RUNTIME ERRORS:\n' + errs.slice(0, 5).join('\n'));
  process.exit(1);
}
console.log(`\n${pass}/${total} PASS`);
if (pass !== total) process.exit(1);
