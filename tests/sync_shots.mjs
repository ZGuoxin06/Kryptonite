/** 飞行段 vs 命中段视觉对照：验证「武器先飞、命中才有坑与火光」 */
import { launchEdge } from './cdp.mjs';
import { setTimeout as delay } from 'node:timers/promises';
const b = await launchEdge();
const p = await b.newPage('about:blank');
await p.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await p.send('Page.navigate', { url: 'http://localhost:5173/' });
await delay(2500);
await p.evaluate(`(async()=>{const t0=Date.now(); while(!window.__game && Date.now()-t0<30000) await new Promise(r=>setTimeout(r,250)); return true;})()`);
await p.evaluate(`(()=>{ try{window.__game.startScreen.start();}catch{} return true; })()`);
await delay(3000);
for (const skill of ['punch', 'slash', 'boom']) {
  await p.evaluate(`(()=>{const g=window.__game; const d=g.centerAimDir(); g.cast('${skill}',d,0.92,true,{grade:'SS',force:0.86,charge:0.9}); return true;})()`);
  await p.screenshot(`tests/out/sync2-${skill}-flight.png`);
  await delay(2600);
  const st = await p.evaluate(`(()=>{const g=window.__game; return {craters:g.craters.length, pending:g.skills.pending.length, decals:g.fx.decals.filter(d=>d.shown).length};})()`);
  console.log(skill, 'after hit', JSON.stringify(st));
  await p.screenshot(`tests/out/sync2-${skill}-hit.png`);
  await delay(1400);
}
await b.close();
