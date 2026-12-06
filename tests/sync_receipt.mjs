/** 破坏延后后，手机命中回执仍要在命中帧发出且只发一次 */
import { launchEdge } from './cdp.mjs';
import { setTimeout as delay } from 'node:timers/promises';
const b = await launchEdge();
const p = await b.newPage('about:blank');
await p.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await p.send('Page.navigate', { url: 'http://localhost:5173/' });
await delay(2500);
await p.evaluate(`(async()=>{const t0=Date.now(); while(!window.__phone && Date.now()-t0<30000) await new Promise(r=>setTimeout(r,250)); return true;})()`);
await p.evaluate(`(()=>{ try{window.__game.startScreen.start();}catch{} return true; })()`);
await delay(2200);

const out = await p.evaluate(`(async () => {
  const g = window.__game, phone = window.__phone;
  const hits = [], impacts = [];
  const origFetch = window.fetch;
  window.fetch = (url, opts) => {
    if (String(url).includes('/api/hit')) hits.push({ t: +performance.now().toFixed(0), body: JSON.parse(opts.body) });
    return origFetch(url, opts);
  };
  g.bus.on('impact', (e) => impacts.push({ t: +performance.now().toFixed(0), skill: e.skill, phoneId: e.phoneId }));
  const t0 = performance.now();
  phone.dispatch('receipt-test', { kind: 'punch', power: 0.82, force: 0.8, grade: 'SS' });
  const early = hits.length;
  await new Promise(r => setTimeout(r, 3800));
  window.fetch = origFetch;
  return { early, hits, impacts, elapsed: +(performance.now() - t0).toFixed(0) };
})()`);
console.log(JSON.stringify(out, null, 1));
const ok = out.early === 0 && out.hits.length === 1 && out.impacts.length === 1
  && out.hits[0].body.phoneId === 'receipt-test' && out.hits[0].body.grade === 'SS'
  && Math.abs(out.hits[0].t - out.impacts[0].t) < 60;
console.log(ok ? 'PASS 回执随命中帧发出且只发一次' : 'FAIL');
await b.close();
if (!ok) process.exit(1);
