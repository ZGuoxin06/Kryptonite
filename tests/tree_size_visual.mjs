// 视觉校验：树与小人并排，从斜侧方拍（避免正上方俯视把树压成圆盘），看高度比是否≈1.5
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5411;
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
    g.orbitPaused = true;
    const V = g.camera.position.constructor;
    const front = g.toLocal(g.camera.position.clone().normalize());
    const t1 = new V(0, 1, 0).cross(front);
    if (t1.lengthSq() < 1e-6) t1.set(1, 0, 0).cross(front);
    t1.normalize();
    const t2 = new V().crossVectors(front, t1).normalize();

    // 让这两个东西偏到 0.62 rad 外：既在画面里，又不是正对相机（能看到树的侧影）
    const spot = front.clone();

    g.ecology.integrity = 1;
    const origPick = g.ecology.pickFlatDir.bind(g.ecology);
    g.ecology.pickFlatDir = () => spot.clone();
    g.ecology.addTree();
    g.ecology.pickFlatDir = origPick;
    const tree = g.ecology.trees[g.ecology.trees.length - 1];
    tree.userData.targetScale = 1;
    tree.scale.setScalar(1);

    const mdir = spot.clone().addScaledVector(t2, 0.115).normalize();
    const m = g.minions.minions[0];
    m.dir = mdir;
    m.targetDir = mdir.clone();
    m.state = 'idle';
    m.wander = 1e9;
    m.radius = g.planet.surfaceRadius(mdir);
    m.group.position.copy(mdir).multiplyScalar(m.radius);
    m.group.quaternion.setFromUnitVectors(new V(0, 1, 0), g.planet.surfaceNormal(mdir, new V()));
    m.rig.group.scale.setScalar(2);

    // 侧面机位：相机停在树旁边、沿切线看过去，树和人都是完整侧影（正面俯视会把树压成圆盘）
    const r = g.planet.surfaceRadius(spot);
    const P = spot.clone().multiplyScalar(r);
    const up = g.planet.surfaceNormal(spot, new V());
    const camPos = P.clone().addScaledVector(t1, 1.55).addScaledVector(up, 1.05);
    const lookAt = P.clone().addScaledVector(up, 0.2).addScaledVector(t1, 0.07);
    g.cameraHook = () => {
      g.camera.position.copy(camPos);
      // 用局部法线当"上"，否则远处的地表法线在世界 Y 里是斜的，树在画面上看起来是躺着的
      g.camera.up.copy(up).lerp(new V(0, 1, 0), 0.25).normalize();
      g.camera.lookAt(lookAt);
      g.camera.updateMatrixWorld(true);
    };
    return { treeH: tree.children[1].position.y * 2 };
  })()`);
  await delay(1500);
  await page.screenshot('tests/out/tree-vs-minion.png');
  console.log('shot ok', JSON.stringify(info));
} finally {
  await edge.close();
  server.kill();
}
process.exit(0);
