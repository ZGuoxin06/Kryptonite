/**
 * 斩击剑气随笔刷缩放的浏览器端测试：
 * 小笔刷 0.01 vs 大笔刷 0.25，读剑气 mesh 的 scale 对比。
 * node tests/slash_brush.mjs
 */
import { launchEdge } from './cdp.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const browser = await launchEdge();
const page = await browser.newPage('http://localhost:5173/');
let pass = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name} ${extra}`); }
  else console.log(`FAIL ${name} ${extra}`);
};

await delay(800);
const ready = await page.evaluate(`(async()=>{const t0=Date.now();while(!window.__game&&Date.now()-t0<30000)await new Promise(r=>setTimeout(r,250));return !!window.__game;})()`);
if (!ready) throw new Error('game did not boot');
await page.evaluate(`(()=>{try{window.__game.startScreen.start()}catch{}return true})()`);
await delay(2200);

async function castAndMeasure(brush) {
  return page.evaluate(`(async()=>{
    const g = window.__game;
    const mod = await import('/src/core/config.js');
    mod.setBrushAngle(${brush});
    // 清掉活跃剑气，避免读到上一次的
    for (const w of g.fx.attack.waves) { w.active=false; w.mesh.visible=false; }
    if (!window.__slashHooked) {
      window.__slashHooked = true;
      window.__slashQ = { impacts: 0 };
      g.bus.on('impact', (e) => { if (e.skill==='slash') window.__slashQ.impacts++; });
    } else {
      window.__slashQ.impacts = 0;
    }
    g.cast('slash', g.centerAimDir(), 0.9, true, { grade:'SS', force:0.8 });
    await new Promise(r=>setTimeout(r,90));
    const w = g.fx.attack.waves.find(x=>x.active);
    const snap = w ? { size:w.size, sweep:w.sweep, scaleX:w.mesh.scale.x } : null;
    await new Promise(r=>setTimeout(r,1600)); // headless 帧节流会拉长命中间隔，留足窗口
    return { snap, impacts: window.__slashQ.impacts };
  })()`);
}

const small = await castAndMeasure(0.01);
const big = await castAndMeasure(0.25);
check('小笔刷有剑气', !!small.snap, JSON.stringify(small));
check('大笔刷有剑气', !!big.snap, JSON.stringify(big));
check('大笔刷剑气更宽', big.snap && small.snap && big.snap.size > small.snap.size * 2,
  `${small.snap && small.snap.size.toFixed(2)} → ${big.snap && big.snap.size.toFixed(2)}`);
check('大笔刷扫距更长', big.snap && small.snap && big.snap.sweep > small.snap.sweep * 2,
  `${small.snap && small.snap.sweep.toFixed(2)} → ${big.snap && big.snap.sweep.toFixed(2)}`);
check('两次都恰好命中一次', small.impacts === 1 && big.impacts === 1,
  `${small.impacts}/${big.impacts}`);

console.log(`\n${pass}/${pass} PASS`);
await browser.close();
process.exit(pass === 5 ? 0 : 1);
