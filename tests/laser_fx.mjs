/**
 * 一阳指端到端：激光先贯穿、命中才在入射/出射两端各留一个孔；
 * 同时验证出招/命中音效事件与音频上下文能起来。
 * node tests/laser_fx.mjs
 */
import { launchEdge } from './cdp.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const b = await launchEdge();
const p = await b.newPage('about:blank');
await p.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await p.send('Page.navigate', { url: 'http://localhost:5173/' });
await delay(2500);
const ready = await p.evaluate(`(async()=>{const t0=Date.now(); while(!window.__game && Date.now()-t0<30000) await new Promise(r=>setTimeout(r,250)); return !!window.__game;})()`);
if (!ready) throw new Error('game did not boot: ' + JSON.stringify(p.exceptions.slice(0, 3)));
await p.evaluate(`(()=>{ try { window.__game.startScreen.start(); } catch {} return true; })()`);
await delay(2600);

let pass = 0;
let total = 0;
const check = (label, cond, extra = '') => {
  total += 1;
  if (cond) pass += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  ' + extra : ''}`);
};

// 起手 + 逐帧采样（采样器挂在页面里，随后分两次读回：飞行中截图 / 命中后读数）
await p.evaluate(`(() => {
  const g = window.__game;
  const dir = g.laserAimDir(); // 与摄像头/手机通道一致：倾斜后光束在画面上可见
  const local = g.toLocal(dir).clone().normalize();
  const exit = local.clone().negate();
  const q = {
    t0: performance.now(), casts: [], impacts: [], samples: [],
    craters0: g.craters.length, hIn0: g.planet.heightAt(local), hOut0: g.planet.heightAt(exit),
    local: local.toArray(), exit: exit.toArray(),
  };
  window.__laserQ = q;
  g.bus.on('cast', (e) => q.casts.push({ t: +(performance.now() - q.t0).toFixed(0), skill: e.skill, grade: e.grade }));
  g.bus.on('impact', (e) => q.impacts.push({ t: +(performance.now() - q.t0).toFixed(0), skill: e.skill, grade: e.grade }));
  q.sampler = setInterval(() => {
    q.samples.push({
      t: +(performance.now() - q.t0).toFixed(0),
      beams: g.fx.attack.lasers.filter((l) => l.active).length,
      craters: g.craters.length - q.craters0,
      hitIn: +(g.planet.heightAt(local) - q.hIn0).toFixed(4),
      hitOut: +(g.planet.heightAt(exit) - q.hOut0).toFixed(4),
      pending: g.skills.pending.length,
    });
  }, 16);
  q.castT = +(performance.now() - q.t0).toFixed(0);
  g.cast('laser', dir, 0.95, true, { grade: 'SS', force: 0.86, tilt: true });
  return q.castT;
})()`);

await delay(180); // 前半段：激光正在贯穿，坑还没出现
await p.screenshot('tests/out/laser-flight.png');
await delay(3600);
await p.screenshot('tests/out/laser-hit.png');

const out = await p.evaluate(`(() => {
  const g = window.__game;
  const q = window.__laserQ;
  clearInterval(q.sampler);
  const V = g.camera.position.constructor;
  const d = new V(...q.local);
  const e = new V(...q.exit);
  return {
    castT: q.castT, casts: q.casts, impacts: q.impacts, samples: q.samples,
    hIn0: q.hIn0, hOut0: q.hOut0,
    hIn1: g.planet.heightAt(d), hOut1: g.planet.heightAt(e),
    audio: !!(window.__attackSound && window.__attackSound.ctx),
  };
})()`);

check('cast 事件发出激光', out.casts.length === 1 && out.casts[0].skill === 'laser', JSON.stringify(out.casts));
check('impact 事件恰好一次', out.impacts.length === 1 && out.impacts[0].skill === 'laser', JSON.stringify(out.impacts));
const firstHit = out.impacts[0]?.t ?? Infinity;
const flying = out.samples.filter((s) => s.t < firstHit - 20 && s.beams > 0 && s.craters === 0);
check('有「激光在飞、还没破坏」的帧', flying.length > 0, `frames=${flying.length}`);
check('起手到命中确有延迟', firstHit - out.castT > 60, `cast=${out.castT} hit=${firstHit}`);
const earlyDamage = out.samples.filter((s) => s.t < firstHit - 20 && (s.hitIn < -0.001 || s.hitOut < -0.001));
check('破坏不早于命中帧', earlyDamage.length === 0, `early=${earlyDamage.length}`);
// 球心下限 = -(PLANET_RADIUS - 0.06) = -3.99；两端都挖到这个下限才算真正贯通
const CORE_FLOOR = -3.99;
check('入射侧被击穿', out.hIn1 < out.hIn0 - 0.05, `${out.hIn0.toFixed(3)} → ${out.hIn1.toFixed(3)}`);
check('背面的出射孔也被击穿', out.hOut1 < out.hOut0 - 0.05, `${out.hOut0.toFixed(3)} → ${out.hOut1.toFixed(3)}`);
check('入射孔挖到球心（真正贯通）', out.hIn1 <= CORE_FLOOR + 0.02, `hIn=${out.hIn1.toFixed(3)} floor=${CORE_FLOOR}`);
check('出射孔挖到球心（两端相接）', out.hOut1 <= CORE_FLOOR + 0.02, `hOut=${out.hOut1.toFixed(3)} floor=${CORE_FLOOR}`);
check('坑在命中帧才出现', out.samples.some((s) => s.t >= firstHit && s.hitIn < -0.05));
check('结算队列清空', out.samples[out.samples.length - 1].pending === 0);
check('音效层已挂载', out.audio);

const errs = p.exceptions.map((e) => (e.exception && (e.exception.description || e.exception.value)) || e.text);
check('无运行时异常', errs.length === 0, errs.slice(0, 2).join(' | '));
await b.close();
console.log(`\n${pass}/${total} PASS`);
if (pass !== total) process.exit(1);
