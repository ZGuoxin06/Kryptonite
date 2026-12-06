/**
 * 本轮改造端到端验证（正式测试）：
 *  ① 拳击改成拳头（fists 池有实体，不再走导弹）
 *  ② 斩击挖出深沟
 *  ③ 手势固定正面 + 不跟随笔刷
 *  ④ 连击提速（连打 4 拳都命中）
 * node tests/rework_verify.mjs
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
await page.evaluate(`(async()=>{const t0=Date.now();while(!window.__game&&Date.now()-t0<30000)await new Promise(r=>setTimeout(r,250));return !!window.__game;})()`);
await page.evaluate(`(()=>{ try { window.__game.startScreen.start(); } catch {} return true; })()`);
await delay(2200);

// ① 拳击 → 拳头实体
const fist = await page.evaluate(`(async()=>{
  const g = window.__game, a = g.fx.attack;
  g.cast('punch', g.centerAimDir(), 0.9, true, { grade:'A', force:0.6, gesture:true });
  await new Promise(r=>setTimeout(r,90));
  return { fists: a.fists.filter(s=>s.active).length,
    missiles: a.missiles.filter(m=>m.active).length, hasFistTex: !!a.fistTex };
})()`);
check('拳击生成拳头实体', fist.fists > 0 && fist.hasFistTex, JSON.stringify(fist));
check('拳击不再发射导弹', fist.missiles === 0, `missiles=${fist.missiles}`);
await page.screenshot('D:/0/Kryptonite/tests/out/rework-fist.png');

// ③ 固定笔刷
const brush = await page.evaluate(`(async()=>{
  const mod = await import('/src/core/config.js');
  const gesture = mod.gestureBrushScale('punch');
  mod.setBrushAngle(0.01); const small = mod.skillBrushScale('punch');
  mod.setBrushAngle(0.30); const big = mod.skillBrushScale('punch');
  mod.setBrushAngle(0.09);
  return { gesture, small, big };
})()`);
check('手势笔刷不随滑块变', brush.gesture === 1, JSON.stringify(brush));
check('键鼠笔刷仍随滑块变', brush.small < 0.5 && brush.big > 2, JSON.stringify(brush));

// ② 斩击深沟
const trench = await page.evaluate(`(async()=>{
  const g = window.__game, dir = g.centerAimDir();
  if (!dir) return { err:'no aim' };
  const dirs = g.planet.dirs, count = g.planet.count;
  let center = -1, bestDot = -2;
  for (let i=0;i<count;i++){
    const dot = dir.x*dirs[i*3]+dir.y*dirs[i*3+1]+dir.z*dirs[i*3+2];
    if (dot>bestDot){bestDot=dot;center=i;}
  }
  const before = g.planet.heights[center], craters0 = g.craters.length;
  g.cast('slash', dir, 1, true, { grade:'SSS', force:1, gesture:true });
  // headless 帧节流会拉长武器飞行 + 命中帧，留足窗口避免误判成「没挖出沟」
  await new Promise(r=>setTimeout(r,2400));
  return { dug: before-g.planet.heights[center], newCraters: g.craters.length-craters0 };
})()`);
check('斩击挖出深沟', trench.dug > 0.4, JSON.stringify(trench));
check('斩击留下多个沟壑坑', trench.newCraters >= 10, `newCraters=${trench.newCraters}`);
await page.screenshot('D:/0/Kryptonite/tests/out/rework-trench.png');

// ④ 连击速度
const combo = await page.evaluate(`(async()=>{
  const g = window.__game;
  window.__comboHits = [];
  if (!window.__comboHooked) {
    window.__comboHooked = true;
    g.bus.on('impact', (e)=>{ if(e.skill==='punch') window.__comboHits.push(Date.now()); });
  }
  const dir = g.centerAimDir();
  for(let i=0;i<4;i++){
    g.cast('punch', dir, 0.8, true, { grade:'A', force:0.6, gesture:true });
    await new Promise(r=>setTimeout(r,120));
  }
  await new Promise(r=>setTimeout(r,2200)); // headless 帧节流会拉长命中间隔，留足窗口
  return { hits: window.__comboHits.length };
})()`);
check('连击 4 拳都命中', combo.hits === 4, JSON.stringify(combo));
check('无运行时异常', page.exceptions.length === 0, `exceptions=${page.exceptions.length}`);
if (page.exceptions.length) console.log(JSON.stringify(page.exceptions.slice(0,2)));

console.log(`\n${pass}/8 PASS`);
await browser.close();
process.exit(pass === 8 ? 0 : 1);
