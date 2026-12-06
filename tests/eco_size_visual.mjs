// 视觉校验：田 / 屋 / 树 / 小人 一字排开、正对面拍，直接比较尺寸
// （田边长 0.6、屋高 0.396、树高 0.396、小人高 0.264）
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5412;
const server = spawn('node', ['tests/serve_static.mjs', '.', String(PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res) => server.stdout.on('data', (d) => String(d).includes('SERVE_OK') && res()));
const edge = await launchEdge();
const page = await edge.newPage('about:blank');
try {
  await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
  await delay(6000);
  await page.evaluate(`document.querySelector('#btn-start').click()`);
  await delay(400);

  const info = await page.evaluate(`(() => {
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

    eco.integrity = 1;
    const origPick = eco.pickFlatDir.bind(eco);
    const treeDir = spot(0.235);
    eco.pickFlatDir = () => treeDir.clone();
    eco.addTree();
    eco.pickFlatDir = origPick;
    const tree = eco.trees[eco.trees.length - 1];
    tree.userData.targetScale = 1;
    tree.scale.setScalar(1);

    const farmDir = spot(-0.15);
    const farm = eco.createFarm();
    eco.attach(farm, farmDir, 0.006);
    eco.farms.push(farm);

    const houseDir = spot(0.10);
    const house = eco.createHouse();
    eco.attach(house, houseDir, 0.006);
    eco.houses.push(house);

    // 小人站到田与屋中间
    const mdir = spot(0.0);
    const m = g.minions.minions[0];
    m.dir = mdir;
    m.targetDir = mdir.clone();
    m.state = 'idle';
    m.wander = 1e9;
    m.radius = g.planet.surfaceRadius(mdir);
    m.group.position.copy(mdir).multiplyScalar(m.radius);
    m.group.quaternion.setFromUnitVectors(new V(0, 1, 0), g.planet.surfaceNormal(mdir, new V()));
    m.rig.group.scale.setScalar(2);

    // 正对整排：相机沿 t1 方向后退，四个物件基本等距，尺寸可直接比
    const look = front;
    const P = look.clone().multiplyScalar(g.planet.surfaceRadius(look));
    const up = g.planet.surfaceNormal(look, new V());
    const camPos = P.clone().addScaledVector(t1, 2.9).addScaledVector(up, 0.72);
    const lookAt = P.clone().addScaledVector(up, 0.16).addScaledVector(t2, -0.02);
    g.cameraHook = () => {
      g.camera.position.copy(camPos);
      g.camera.up.copy(up).lerp(new V(0, 1, 0), 0.2).normalize();
      g.camera.lookAt(lookAt);
      g.camera.updateMatrixWorld(true);
    };
    return { treeDir: treeDir.toArray().map((n) => +n.toFixed(2)) };
  })()`);
  await delay(1600);
  await page.screenshot('tests/out/eco-vs-minion.png');
  console.log('shot ok', JSON.stringify(info), 'exceptions', page.exceptions.length);
} finally {
  await edge.close();
  server.kill();
}
process.exit(0);
