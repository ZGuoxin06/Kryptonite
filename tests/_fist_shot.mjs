import { launchEdge } from './cdp.mjs';
import { setTimeout as delay } from 'node:timers/promises';
const browser = await launchEdge();
const page = await browser.newPage('http://localhost:5173/');
await delay(800);
await page.evaluate(`(async()=>{const t0=Date.now();while(!window.__game&&Date.now()-t0<30000)await new Promise(r=>setTimeout(r,250));return true;})()`);
await page.evaluate(`(()=>{window.__game.startScreen.start();return true})()`);
await delay(2200);
// 提前把 dt 调慢，让拳头下落拉长便于抓帧
await page.evaluate(`(()=>{ window.__game.cast('punch', window.__game.centerAimDir(), 1, true, {grade:'SS',force:1,gesture:true}); return true; })()`);
await delay(65);
await page.screenshot('D:/0/Kryptonite/tests/out/rework-fist-flight.png');
await browser.close();
process.exit(0);
