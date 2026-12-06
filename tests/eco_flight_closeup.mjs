// 近景对准飞行中的树/小屋，确认“裂开”和翻滚姿势
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5344;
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
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1240, height: 820, deviceScaleFactor: 2, mobile: false });

  await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    const V = g.planet.group.position.constructor;
    e.reset();
    e.time = 80;
    const A = g.planet.viewDir.clone().normalize();
    const t1 = new V(0, 1, 0).cross(A).normalize();
    for (let i = 0; i < 4; i++) {
      const a = 0.01 + i * 0.018;
      e.addTree(A.clone().multiplyScalar(Math.cos(a)).addScaledVector(t1, Math.sin(a)).normalize());
    }
    const h = e.createHouse();
    e.attach(h, A.clone().multiplyScalar(Math.cos(0.03)).normalize(), 0.002 * 3);
    e.houses.push(h);
    g.fx.root.visible = false;
    if (g.ejecta) g.ejecta.root.visible = false;
    window.__A = A;
    e.onImpact({ dir: A, hitAngle: 0.25, power: 1 });
    return e.flying.length;
  })()`);
  await delay(2400);

  // 镜头对准飞行物群的质心方向
  await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    const V = g.planet.group.position.constructor;
    const c = new V();
    for (const f of e.flying) c.add(f.pos.clone().normalize());
    c.normalize();
    const theta = Math.atan2(c.x, c.z);
    const phi = Math.acos(Math.max(-1, Math.min(1, c.y)));
    g.rig.theta = theta; g.rig.thetaT = theta;
    g.rig.phi = phi; g.rig.phiT = phi;
    g.rig.dist = 9.6; g.rig.distT = 9.6;
    return true;
  })()`);
  await delay(900);
  await page.screenshot('tests/out/eco-closeup.png');
  console.log('EXC', page.exceptions.length);
} finally {
  await edge.close();
  server.kill();
}
