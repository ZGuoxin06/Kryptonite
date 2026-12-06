import { launchEdge } from './cdp.mjs';
import { setTimeout as delay } from 'node:timers/promises';
const browser = await launchEdge();
const page = await browser.newPage('http://localhost:5173/');
await delay(800);
await page.evaluate(`(async()=>{const t0=Date.now();while(!window.__game&&Date.now()-t0<30000)await new Promise(r=>setTimeout(r,250));return true;})()`);
await page.evaluate(`(()=>{window.__game.startScreen.start();return true})()`);
await delay(2200);
// 挖沟后清掉碎石，让沟本身露出来
const r = await page.evaluate(`(async()=>{
  const g = window.__game;
  const dir = g.centerAimDir();
  g.cast('slash', dir, 0.9, true, {grade:'A', force:0.5, gesture:true, charge:0});
  await new Promise(r=>setTimeout(r,700));
  // 清掉碎石与碎片，暴露地表
  try { g.fragments.items.length = 0; } catch {}
  try { g.ejecta.items.length = 0; g.ejecta.flying.length = 0; } catch {}
  await new Promise(r=>setTimeout(r,200));
  return { crater: g.craters.length };
})()`);
console.log('craters', r.crater);
await page.screenshot('D:/0/Kryptonite/tests/out/rework-trench-clean.png');
await browser.close();
process.exit(0);
