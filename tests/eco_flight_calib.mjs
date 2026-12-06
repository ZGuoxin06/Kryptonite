// 标定：掀飞后能飘多久 / 多高；真实爆炸里有多少是被“陨石”撞碎的、多少是砸回地面的
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5342;
const server = spawn('node', ['tests/serve_static.mjs', '.', String(PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('serve timeout')), 8000);
  server.stdout.on('data', (d) => String(d).includes('SERVE_OK') && (clearTimeout(t), res()));
});
const edge = await launchEdge();
const page = await edge.newPage('about:blank');
try {
  await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
  await delay(7000);
  await page.evaluate(`document.querySelector('#btn-start')?.click()`);
  await delay(400);

  // 1) 无碎块干扰：飞多久、最高多高
  const solo = await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    const A = g.planet.viewDir.clone().normalize();
    const V = g.planet.group.position.constructor;
    const rows = [];
    for (let n = 0; n < 6; n++) {
      const obj = new (e.group.constructor)();
      e.group.add(obj);
      const f = e.launchProp(obj, A.clone().multiplyScalar(g.planet.surfaceRadius(A) + 0.012), A, A, { kind: 'tree', radius: 0.2 });
      const real = e.debris;
      e.debris = null;
      let t = 0, maxH = -9;
      while (t < 40 && e.flying.includes(f)) {
        e.updateFlight(1 / 60);
        t += 1 / 60;
        const h = f.pos.length() - g.planet.surfaceRadius(f.pos.clone().normalize());
        if (h > maxH) maxH = h;
      }
      e.debris = real;
      rows.push({ ttl: +t.toFixed(1), maxH: +maxH.toFixed(2) });
    }
    return JSON.stringify(rows);
  })()`);
  console.log('solo:', solo);

  // 2) 真实爆炸：16 棵树 + 碎石，统计成粉原因
  const hits = await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    const V = g.planet.group.position.constructor;
    e.reset();
    e.time = 80;
    const A = g.planet.viewDir.clone().normalize();
    const t1 = new V(0, 1, 0).cross(A).normalize();
    for (let i = 0; i < 16; i++) {
      const a = i * 0.012;
      e.addTree(A.clone().multiplyScalar(Math.cos(a)).addScaledVector(t1, Math.sin(a)).normalize());
    }
    g.cast('boom', A.clone().applyQuaternion(g.world.quaternion), 1, true);
    const launched = e.flying.length;
    const c0 = { ...e.dustCause };
    let t = 0;
    while (t < 20) {
      e.updateFlight(1 / 60);
      if (g.ejecta) g.ejecta.update(1 / 60);
      t += 1 / 60;
    }
    const c1 = e.dustCause;
    return JSON.stringify({
      launched,
      debris: c1.debris - c0.debris,
      ground: c1.ground - c0.ground,
      ttl: c1.ttl - c0.ttl,
      left: e.flying.length,
    });
  })()`);
  console.log('hits:', hits);
} finally {
  await edge.close();
  server.kill();
}
