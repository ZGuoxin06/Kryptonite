// 视觉验收：掀飞瞬间 / 飘在轨道上 / 被碎块撞成粉
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5341;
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

  await page.send('Emulation.setDeviceMetricsOverride', { width: 1240, height: 800, deviceScaleFactor: 2, mobile: false });

  const prep = await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    const V = g.planet.group.position.constructor;
    e.reset();
    e.time = 80;
    const A = g.planet.viewDir.clone().normalize();
    const t1 = new V(0, 1, 0).cross(A).normalize();
    const t2 = A.clone().cross(t1).normalize();
    for (let i = 0; i < 8; i++) {
      const a = 0.03 + i * 0.02;
      e.addTree(A.clone().multiplyScalar(Math.cos(a)).addScaledVector(t1, Math.sin(a)).normalize());
    }
    for (let i = 0; i < 4; i++) {
      const a = 0.03 + i * 0.03;
      e.addTree(A.clone().multiplyScalar(Math.cos(a)).addScaledVector(t2, Math.sin(a)).normalize());
    }
    const h1 = e.createHouse();
    e.attach(h1, A.clone().multiplyScalar(Math.cos(0.05)).addScaledVector(t1, Math.sin(0.05)).normalize(), 0.002 * 3);
    e.houses.push(h1);
    const h2 = e.createHouse();
    e.attach(h2, A.clone().multiplyScalar(Math.cos(0.05)).addScaledVector(t2, Math.sin(0.05)).normalize(), 0.002 * 3);
    e.houses.push(h2);
    window.__A = A;
    g.rig.dist = 15; g.rig.distT = 15; g.rig.phi = 1.2; g.rig.phiT = 1.2;
    return JSON.stringify({ trees: e.trees.length, houses: e.houses.length });
  })()`);
  console.log('prep', prep);
  await delay(400);

  const atBoom = await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    const before = { trees: e.trees.length, houses: e.houses.length, flying: e.flying.length };
    g.cast('boom', window.__A.clone().applyQuaternion(g.world.quaternion), 1, true);
    return JSON.stringify({ before, after: { trees: e.trees.length, houses: e.houses.length, flying: e.flying.length }, kinds: e.flying.map((f) => f.kind) });
  })()`);
  console.log('boom', atBoom);
  await delay(950);
  await page.screenshot('tests/out/eco-1-launch.png');
  await delay(2600);
  await page.screenshot('tests/out/eco-2-orbit.png');

  const mid = await page.evaluate(`(() => {
    const e = window.__game.ecology;
    return JSON.stringify({
      flying: e.flying.length,
      cause: e.dustCause,
      h: e.flying.slice(0, 4).map((f) => +(f.pos.length() - 4.05).toFixed(2)),
    });
  })()`);
  console.log('mid', mid);

  // 把最后的几件东西强制撞一次，拍成粉那一下
  await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    const f = e.flying[0];
    if (!f) return false;
    const real = e.debris;
    e.debris = { chunks: [{ active: true, pos: f.pos.clone(), sy: 0.05 }] };
    f.grace = 0;
    e.updateFlight(1 / 60);
    e.debris = real;
    return true;
  })()`);
  await delay(120);
  await page.screenshot('tests/out/eco-3-puff.png');

  console.log('EXC', page.exceptions.length);
} finally {
  await edge.close();
  server.kill();
}
