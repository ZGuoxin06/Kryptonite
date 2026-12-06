// 视觉校验：
// 1) 四种户型一字排开（看轮廓差别、总高是否一致）
// 2) 村落：新房挨着旧房 + 树高矮不一
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5413;
const server = spawn('node', ['tests/serve_static.mjs', '.', String(PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res) => server.stdout.on('data', (d) => String(d).includes('SERVE_OK') && res()));
const edge = await launchEdge();
const page = await edge.newPage('about:blank');

const shoot = async (name) => {
  await delay(1500);
  await page.screenshot(`tests/out/${name}.png`);
  console.log('shot', name);
};

try {
  await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
  await delay(7000);
  await page.evaluate(`document.querySelector('#btn-start').click()`);
  await delay(400);

  // —— 1) 四种户型一字排开 ——
  await page.evaluate(`(() => {
    const g = window.__game;
    const eco = g.ecology;
    g.orbitPaused = true;
    const V = g.camera.position.constructor;
    const front = g.toLocal(g.camera.position.clone().normalize());
    const t1 = new V(0, 1, 0).cross(front);
    if (t1.lengthSq() < 1e-6) t1.set(1, 0, 0).cross(front);
    t1.normalize();
    const t2 = new V().crossVectors(front, t1).normalize();
    const spot = (k) => front.clone().addScaledVector(t2, k).normalize();

    eco.houses.length = 0;
    eco.farms.length = 0;
    const kinds = ['peak', 'gable', 'dome', 'barn'];
    kinds.forEach((k, i) => {
      const dir = spot(-0.21 + i * 0.14);
      const h = eco.createHouse(k);
      if (h.children[0].material === eco.wallMats[2]) h.children[0].material = eco.wallMats[0];
      eco.attach(h, dir, 0.006);
      eco.houses.push(h);
    });
    // 一栋房旁边站个小人当尺子
    const mdir = spot(0.245);
    const m = g.minions.minions[0];
    m.dir = mdir; m.targetDir = mdir.clone(); m.state = 'idle'; m.wander = 1e9;
    m.radius = g.planet.surfaceRadius(mdir);
    m.group.position.copy(mdir).multiplyScalar(m.radius);
    m.group.quaternion.setFromUnitVectors(new V(0, 1, 0), g.planet.surfaceNormal(mdir, new V()));
    m.rig.group.scale.setScalar(2);

    const P = front.clone().multiplyScalar(g.planet.surfaceRadius(front));
    const up = g.planet.surfaceNormal(front, new V());
    const camPos = P.clone().addScaledVector(t1, 2.95).addScaledVector(up, 1.45);
    const lookAt = P.clone().addScaledVector(up, 0.1).addScaledVector(t2, 0.03);
    g.cameraHook = () => {
      g.camera.position.copy(camPos);
      g.camera.up.copy(up).lerp(new V(0, 1, 0), 0.2).normalize();
      g.camera.lookAt(lookAt);
      g.camera.updateMatrixWorld(true);
    };
  })()`);
  await shoot('houses-lineup');

  // —— 2) 村落：一栋老大 + 围着它长出来的新房 + 高矮不一的树 ——
  await page.evaluate(`(() => {
    const g = window.__game;
    const eco = g.ecology;
    const V = g.camera.position.constructor;
    const front = g.toLocal(g.camera.position.clone().normalize());
    const t1 = new V(0, 1, 0).cross(front);
    if (t1.lengthSq() < 1e-6) t1.set(1, 0, 0).cross(front);
    t1.normalize();
    const t2 = new V().crossVectors(front, t1).normalize();
    const spot = (k) => front.clone().addScaledVector(t2, k).normalize();
    const offset = (base, ang, az) => {
      const up = base.clone().normalize();
      const helper = new V(0, 1, 0);
      const a = new V().crossVectors(helper, up).normalize();
      const b = new V().crossVectors(up, a).normalize();
      return up.clone().multiplyScalar(Math.cos(ang))
        .addScaledVector(a, Math.cos(az) * Math.sin(ang))
        .addScaledVector(b, Math.sin(az) * Math.sin(ang)).normalize();
    };

    eco.houses.length = 0;
    eco.trees.length = 0;
    const center = front.clone();
    const hub = eco.createHouse('peak');
    eco.attach(hub, center, 0.006);
    eco.houses.push(hub);

    // 6 栋围着长，方向错开，模拟 pickHouseDir 的成村结果
    for (let i = 0; i < 6; i++) {
      const dir = offset(center, 0.115 + (i % 3) * 0.025, (i / 6) * Math.PI * 2 + 0.3);
      const h = eco.createHouse();
      eco.attach(h, dir, 0.006);
      eco.houses.push(h);
    }

    // 一圈高矮不一的树
    for (let i = 0; i < 14; i++) {
      const dir = offset(center, 0.26 + Math.random() * 0.14, (i / 14) * Math.PI * 2);
      if (!eco.addTree(dir)) continue;
    }

    const mdir = offset(center, 0.07, 0.8);
    const m = g.minions.minions[0];
    m.dir = mdir; m.targetDir = mdir.clone(); m.state = 'idle'; m.wander = 1e9;
    m.radius = g.planet.surfaceRadius(mdir);
    m.group.position.copy(mdir).multiplyScalar(m.radius);
    m.group.quaternion.setFromUnitVectors(new V(0, 1, 0), g.planet.surfaceNormal(mdir, new V()));
    m.rig.group.scale.setScalar(2);

    const P = center.clone().multiplyScalar(g.planet.surfaceRadius(center));
    const up = g.planet.surfaceNormal(center, new V());
    const camPos = P.clone().addScaledVector(t1, 2.6).addScaledVector(up, 1.9);
    const lookAt = P.clone().addScaledVector(up, 0.1);
    g.cameraHook = () => {
      g.camera.position.copy(camPos);
      g.camera.up.copy(up).lerp(new V(0, 1, 0), 0.2).normalize();
      g.camera.lookAt(lookAt);
      g.camera.updateMatrixWorld(true);
    };
  })()`);
  await shoot('village');
  console.log('exceptions', page.exceptions.length);
} finally {
  await edge.close();
  server.kill();
}
process.exit(0);
