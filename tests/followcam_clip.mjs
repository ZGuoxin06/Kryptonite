/** 端到端：点击小人进入第三人称 → ESC 退出；同时量化坑边脚踝穿模是否改善 */
import { launchEdge } from './cdp.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const browser = await launchEdge();
const page = await browser.newPage('about:blank');
await page.send('Emulation.setDeviceMetricsOverride', {
  width: 1280, height: 800, deviceScaleFactor: 1, mobile: false,
});
let errors = [];
try {
  await page.send('Page.navigate', { url: 'http://localhost:5173/' });
  await delay(3000);
  await page.evaluate(`(async () => {
    const t0 = Date.now();
    while (!window.__game && Date.now() - t0 < 12000) await new Promise(r => setTimeout(r, 200));
    return !!window.__game;
  })()`);
  await page.evaluate(`(() => { window.__game.startScreen.start(); })()`);
  await delay(600);

  // 找一个朝向相机、屏幕上可见的小人，返回其屏幕坐标
  const target = await page.evaluate(`(() => {
    const g = window.__game;
    const V = g.camera.position.constructor;
    const cam = g.camera.position.clone().normalize();
    let best = null, bestDot = -1;
    for (const m of g.minions.minions) {
      if (!m.group || m.group.visible === false) continue;
      const d = m.dir.clone().applyQuaternion(g.world.quaternion);
      const dot = d.dot(cam);
      if (dot > bestDot) { bestDot = dot; best = m; }
    }
    if (!best) return null;
    const p = new V(); best.group.getWorldPosition(p);
    const q = p.clone().project(g.camera);
    return {
      x: Math.round((q.x * 0.5 + 0.5) * window.innerWidth),
      y: Math.round((-q.y * 0.5 + 0.5) * window.innerHeight),
      dot: +bestDot.toFixed(3),
    };
  })()`);
  console.log('TARGET', JSON.stringify(target));

  // 真实鼠标点击
  if (target) {
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: target.x, y: target.y, button: 'left', clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: target.x, y: target.y, button: 'left', clickCount: 1 });
  }
  await delay(500);
  const entered = await page.evaluate(`(() => {
    const g = window.__game, f = window.__followCam;
    return { active: f.active, hasTarget: !!f.target, hook: g.cameraHook === f._hook,
      fov: g.camera.fov, clay: g.ledger && g.ledger.stored !== undefined ? g.ledger.stored : null };
  })()`);
  console.log('ENTERED', JSON.stringify(entered));

  // 相机是否贴着目标小人：相机与目标距离应远小于轨道半径
  const follow = await page.evaluate(`(() => {
    const g = window.__game, f = window.__followCam;
    const V = g.camera.position.constructor;
    if (!f.target) return null;
    const p = new V(); f.target.group.getWorldPosition(p);
    return { dist: +g.camera.position.distanceTo(p).toFixed(3),
      upDotDir: +g.camera.up.dot(f.target.dir.clone().applyQuaternion(g.world.quaternion)).toFixed(3) };
  })()`);
  console.log('FOLLOW', JSON.stringify(follow));

  // ESC 退出
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await delay(300);
  const exited = await page.evaluate(`(() => {
    const g = window.__game, f = window.__followCam;
    return { active: f.active, hookNull: g.cameraHook === null, fov: g.camera.fov };
  })()`);
  console.log('EXITED', JSON.stringify(exited));

  // 穿模量化：手工挖坑 + 摆小人，检查脚踝负值比例
  const clip = await page.evaluate(`(() => {
    const g = window.__game;
    const V = g.camera.position.constructor;
    const dir = g.camera.position.clone().normalize();
    g.planet.deform(dir, 0.44, -0.95);
    g.craters.push({ dir: dir.clone(), radius: 0.44, depth: 0.95 });
    const t1 = new V(0, 1, 0).cross(dir); if (t1.lengthSq() < 1e-6) t1.set(1, 0, 0); t1.normalize();
    const t2 = dir.clone().cross(t1).normalize();
    const list = g.minions.minions;
    for (let i = 0; i < 14 && i < list.length; i++) {
      const m = list[i];
      const ring = i < 9 ? 1.02 : (i < 12 ? 0.78 : 0.55);
      const a = (i / 14) * Math.PI * 2;
      m.dir.copy(dir).multiplyScalar(Math.cos(0.44 * ring))
        .addScaledVector(t1, Math.sin(a) * Math.sin(0.44 * ring))
        .addScaledVector(t2, Math.cos(a) * Math.sin(0.44 * ring)).normalize();
      m.targetDir.copy(m.dir);
      m.radius = g.planet.surfaceRadius(m.dir);
      m.ground = m.radius;
      m.state = 'idle'; m.air.active = false; m.squashHold = 0;
    }
    g.minions.update(1 / 60, g.fragments, g.planet, g.craters, g.ledger, g.bus, null);
    g.minions.group.updateMatrixWorld(true);
    const wp = new V();
    let worst = 0, below = 0, total = 0;
    for (const m of list) {
      if (!m.rig || !m.rig.legs) continue;
      for (const leg of m.rig.legs) {
        let node = leg.root;
        while (node.children.length) node = node.children[0];
        node.getWorldPosition(wp);
        const h = wp.length() - g.planet.surfaceRadius(wp.clone().normalize());
        worst = Math.min(worst, h);
        if (h < -0.005) below++;
        total++;
      }
    }
    return { worst: +worst.toFixed(4), below, total };
  })()`);
  console.log('CLIP', JSON.stringify(clip));

  const ex = await page.evaluate(`(() => window.__game && window.__game.__errors || [])()`);
  console.log('ERRS', JSON.stringify(ex.slice(0, 3)));
} finally {
  await browser.close();
}
