// 视觉校验：五种家畜排一排（侧影）+ 一块田里的牲口群
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5418;
const server = spawn('node', ['tests/serve_static.mjs', '.', String(PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res) => server.stdout.on('data', (d) => String(d).includes('SERVE_OK') && res()));
const edge = await launchEdge();
const page = await edge.newPage('about:blank');
try {
  await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
  await delay(6000);
  await page.evaluate(`document.querySelector('#btn-start').click()`);
  await delay(400);

  console.log(JSON.stringify(await page.evaluate(`(async () => {
    const mod = await import('/src/ecology/Animals.js');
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

    // 五种动物沿 t2 一字排开，朝向 t1 → 侧影（能看到体长）
    const order = ['cow', 'sheep', 'pig', 'dog', 'chicken'];
    order.forEach((kind, i) => {
      const dir = spot((i - 2) * 0.082);
      const a = eco.addAnimal(kind, dir);
      // addAnimal 会在田块外沿随机撒点；这里要一字排开，覆盖成精确站位
      a.userData.dir = dir.clone();
      a.userData.homeDir = dir.clone();
      a.position.copy(dir).multiplyScalar(g.planet.surfaceRadius(dir) + 0.009);
      // 固定站位、固定朝向（朝屏幕右方），方便比较尺寸
      a.userData.speed = 0;
      a.userData.pause = 1e9;
      a.userData.goal = dir.clone().addScaledVector(t2, 0.05).normalize();
      const nrm = g.planet.surfaceNormal(dir, new V());
      a.userData.heading = t2.clone().addScaledVector(nrm, -t2.dot(nrm)).normalize();
    });

    // 小人站在最右侧做参照
    for (const other of g.minions.minions) other.group.visible = false;
    const mdir = spot(0.245);
    const m = g.minions.minions[0];
    m.group.visible = true;
    m.dir = mdir;
    m.targetDir = mdir.clone();
    m.state = 'idle';
    m.wander = 1e9;
    m.radius = g.planet.surfaceRadius(mdir);
    m.group.position.copy(mdir).multiplyScalar(m.radius);
    m.group.quaternion.setFromUnitVectors(new V(0, 1, 0), g.planet.surfaceNormal(mdir, new V()));
    m.rig.group.scale.setScalar(2);

    const P = front.clone().multiplyScalar(g.planet.surfaceRadius(front));
    const up = g.planet.surfaceNormal(front, new V());
    const camPos = P.clone().addScaledVector(t1, 2.45).addScaledVector(up, 0.46);
    const lookAt = P.clone().addScaledVector(up, 0.06);
    g.cameraHook = () => {
      g.camera.position.copy(camPos);
      g.camera.up.copy(up).lerp(new V(0, 1, 0), 0.2).normalize();
      g.camera.lookAt(lookAt);
      g.camera.updateMatrixWorld(true);
    };
    return { order, animals: eco.animals.length };
  })()`)));
  await delay(1200);
  // 小人是每帧重设 group.visible 的，只能把它们的子网格藏起来；等角色网格建好再藏
  await page.evaluate(`(() => {
    const g = window.__game;
    g.minions.minions.forEach((mm, i) => {
      mm.group.traverse((o) => { if (o !== mm.group) o.visible = (i === 0); });
    });
    g.minions.minions[0].group.traverse((o) => { o.visible = true; });
  })()`);
  await delay(900);
  await page.screenshot('tests/out/animals-lineup.png');

  // ---- 第二张：一块田 + 一群牲口 + 小人（模拟真实长出来的样子） ----
  console.log(JSON.stringify(await page.evaluate(`(async () => {
    const g = window.__game;
    const eco = g.ecology;
    const V = g.camera.position.constructor;
    const front = g.toLocal(g.camera.position.clone().normalize());
    const t1 = new V(0, 1, 0).cross(front);
    if (t1.lengthSq() < 1e-6) t1.set(1, 0, 0).cross(front);
    t1.normalize();
    const t2 = new V().crossVectors(front, t1).normalize();
    const spot = (k) => front.clone().addScaledVector(t2, k).normalize();

    for (const a of eco.animals) eco.group.remove(a);
    eco.animals.length = 0;

    const farmDir = spot(0);
    const farm = eco.createFarm();
    eco.attach(farm, farmDir, 0.006);
    eco.farms.push(farm);

    // 田周围放一群（真跑起来就是 populateFarm 干的事）
    const ring = [
      ['cow', -0.18, 0.04],
      ['cow', 0.16, -0.12],
      ['sheep', -0.06, 0.20],
      ['sheep', 0.22, 0.14],
      ['pig', -0.20, -0.10],
      ['dog', 0.16, 0.02],
      ['chicken', -0.03, -0.20],
      ['chicken', 0.06, 0.24],
    ];
    for (const [kind, dx, dz] of ring) {
      const dir = farmDir.clone().addScaledVector(t2, dx).addScaledVector(t1, dz).normalize();
      eco.addAnimal(kind, dir);
    }

    const mdir = spot(-0.1);
    const m = g.minions.minions[0];
    m.dir = mdir;
    m.targetDir = mdir.clone();
    m.state = 'idle';
    m.wander = 1e9;
    m.radius = g.planet.surfaceRadius(mdir);
    m.group.position.copy(mdir).multiplyScalar(m.radius);
    m.group.quaternion.setFromUnitVectors(new V(0, 1, 0), g.planet.surfaceNormal(mdir, new V()));
    m.rig.group.scale.setScalar(2);

    const P = farmDir.clone().multiplyScalar(g.planet.surfaceRadius(farmDir));
    const up = g.planet.surfaceNormal(farmDir, new V());
    const camPos = P.clone().addScaledVector(t1, 2.2).addScaledVector(up, 1.1);
    const lookAt = P.clone().addScaledVector(up, 0.08);
    g.cameraHook = () => {
      g.camera.position.copy(camPos);
      g.camera.up.copy(up).lerp(new V(0, 1, 0), 0.2).normalize();
      g.camera.lookAt(lookAt);
      g.camera.updateMatrixWorld(true);
    };
    return { animals: eco.animals.length, kinds: [...new Set(eco.animals.map((a) => a.userData.kind))] };
  })()`)));
  await delay(2200);
  await page.screenshot('tests/out/farm-animals.png');
  console.log('exceptions', page.exceptions.length, JSON.stringify(page.exceptions.map((e) => (e.exception?.description || e.text || '').slice(0, 200))));
} finally {
  await edge.close();
  server.kill();
}
process.exit(0);
