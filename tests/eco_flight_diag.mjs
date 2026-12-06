// 诊断用近景：只留生态物件，隐藏爆炸特效与碎石，确认树/房子的飞行姿势
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5343;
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

  const info = await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    const V = g.planet.group.position.constructor;
    e.reset();
    e.time = 80;
    const A = g.planet.viewDir.clone().normalize();
    const t1 = new V(0, 1, 0).cross(A).normalize();
    const t2 = A.clone().cross(t1).normalize();
    for (let i = 0; i < 6; i++) {
      const a = 0.02 + i * 0.02;
      e.addTree(A.clone().multiplyScalar(Math.cos(a)).addScaledVector(t1, Math.sin(a)).normalize());
    }
    for (let i = 0; i < 3; i++) {
      const a = 0.02 + i * 0.03;
      e.addTree(A.clone().multiplyScalar(Math.cos(a)).addScaledVector(t2, Math.sin(a)).normalize());
    }
    const h = e.createHouse();
    e.attach(h, A.clone().multiplyScalar(Math.cos(0.04)).addScaledVector(t2, Math.sin(0.04)).normalize(), 0.002 * 3);
    e.houses.push(h);
    window.__A = A;
    // 隐藏爆炸特效 / 碎石，只留生态物件 + 小人
    g.fx.root.visible = false;
    if (g.ejecta) g.ejecta.root.visible = false;
    g.rig.dist = 13.2; g.rig.distT = 13.2; g.rig.phi = 1.45; g.rig.phiT = 1.45;
    // 只掀飞，不真的炸（避免变形改变地形）
    e.onImpact({ dir: A, hitAngle: 0.3, power: 1 });
    return JSON.stringify({ flying: e.flying.length, kinds: e.flying.map((f) => f.kind) });
  })()`);
  console.log(info);

  await delay(700);
  await page.screenshot('tests/out/eco-diag-1.png');
  await delay(1500);
  await page.screenshot('tests/out/eco-diag-2.png');
  await delay(2500);
  await page.screenshot('tests/out/eco-diag-3.png');
  await delay(2500);
  await page.screenshot('tests/out/eco-diag-4.png');

  const st = await page.evaluate(`(() => {
    const e = window.__game.ecology;
    return JSON.stringify({
      flying: e.flying.length,
      h: e.flying.map((f) => +(f.pos.length() - 4.05).toFixed(2)),
      cause: e.dustCause,
    });
  })()`);
  console.log(st, 'EXC', page.exceptions.length);
} finally {
  await edge.close();
  server.kill();
}
