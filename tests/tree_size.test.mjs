/**
 * 体型定尺回归测试（无头 Edge + CDP）：
 * 1) 小人身高 = config.MINION_HEIGHT（模型归一化 0.132 × rig 2）
 * 2) 树离地总高 = config.TREE_HEIGHT = 小人 × 1.5（用户要求"树比人大 1.5 倍"）
 * 3) 树的树干底边贴地（不悬空、不深埋）
 * 4) 树冠直径 ≤ TREE_MIN_SEP 对应的弧长（相邻两棵树不会插在一起）
 */
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5455;
let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) {
    pass += 1;
    console.log(`  PASS ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name} ${extra}`);
  }
};

const server = spawn('node', ['tests/serve_static.mjs', '.', String(PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('静态服务器启动超时')), 8000);
  server.stdout.on('data', (d) => String(d).includes('SERVE_OK') && (clearTimeout(t), res()));
});
const edge = await launchEdge();
const page = await edge.newPage('about:blank');
let exitCode = 1;
try {
  await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
  await delay(6000);

  const res = await page.evaluate(`(async () => {
    const THREE = await import('/vendor/three.module.js');
    const cfg = await import('/src/core/config.js');
    const g = window.__game;
    g.orbitPaused = true;

    // 在对象自身坐标系里累加几何包围盒 → "设计身高"，不受世界朝向与相机影响
    const localBox = (root) => {
      const box = new THREE.Box3();
      const tmp = new THREE.Box3();
      root.updateMatrixWorld(true);
      const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
      root.traverse((o) => {
        if (!o.isMesh) return;
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        tmp.copy(o.geometry.boundingBox);
        tmp.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
        box.union(tmp);
      });
      const s = new THREE.Vector3();
      box.getSize(s);
      return { h: s.y, w: s.x, minY: box.min.y, maxY: box.max.y };
    };

    const minion = g.minions.minions[0];
    const mBox = localBox(minion.group);
    const minionWorldH = mBox.h * minion.group.scale.x;

    g.ecology.integrity = 1;
    const mDir = g.camera.position.clone().normalize();
    const spot = g.toLocal(mDir);
    const origPick = g.ecology.pickFlatDir.bind(g.ecology);
    g.ecology.pickFlatDir = () => spot.clone();
    g.ecology.addTree();
    g.ecology.pickFlatDir = origPick;
    const tree = g.ecology.trees[g.ecology.trees.length - 1];
    tree.userData.targetScale = 1;
    tree.scale.setScalar(1);
    tree.updateMatrixWorld(true);

    const tBox = localBox(tree);
    // 树的 lift：position 距地表的余量（attach 里是 +TREE_LIFT）
    const groundR = g.planet.surfaceRadius(tree.userData.dir);
    const lift = tree.position.length() - groundR;

    // 屋子：总高 = 小人 × 1.5（离地算到屋顶尖）
    const house = g.ecology.createHouse();
    const HOUSE_LIFT = 0.002 * cfg.WORLD_SCALE;
    house.position.set(0, 0, 0);
    house.updateMatrixWorld(true);
    const hBox = localBox(house);

    // 田：边长 = 原始 0.15 的 4 倍
    const farm = g.ecology.createFarm();
    farm.position.set(0, 0, 0);
    farm.updateMatrixWorld(true);
    const fBox = localBox(farm);

    return {
      minionWorldH,
      treeGeomH: tBox.h,
      treeTopAboveGround: lift + tBox.maxY,
      treeBottomAboveGround: lift + tBox.minY,
      canopyDiameter: tBox.w,
      lift,
      houseTopAboveGround: HOUSE_LIFT + hBox.maxY,
      houseBottom: HOUSE_LIFT + hBox.minY,
      houseWallW: 0.66 * cfg.HOUSE_HEIGHT,
      farmW: fBox.w,
      farmCrops: farm.children.length - 1,
      cfgMinion: cfg.MINION_HEIGHT,
      cfgTree: cfg.TREE_HEIGHT,
      cfgRatio: cfg.TREE_HEIGHT_RATIO,
      cfgHouse: cfg.HOUSE_HEIGHT,
      cfgFarm: cfg.FARM_SIZE,
      minSep: 0.08,
      planetR: cfg.PLANET_RADIUS,
      targetsHit: g.ecology.trees.length,
    };
  })()`);

  const near = (a, b, tol) => Math.abs(a - b) <= tol;

  // 小人是蒙皮动画：站立呼吸 / 屈膝会让包围盒有 ±10% 浮动，所以这里放宽到 0.21~0.30，
  // 「树 / 屋 = 小人 ×1.5」这种定尺比例一律用 config.MINION_HEIGHT 作为分母，不受姿态影响
  ok('小人身高 ≈ MINION_HEIGHT(0.264，允许姿态浮动)',
    res.minionWorldH > 0.21 && res.minionWorldH < 0.30,
    `实测 ${res.minionWorldH.toFixed(4)}`);
  ok('树离地总高 = TREE_HEIGHT(0.396)', near(res.treeTopAboveGround, res.cfgTree, 0.006),
    `实测 ${res.treeTopAboveGround.toFixed(4)} vs 配置 ${res.cfgTree.toFixed(4)}`);
  ok('树高 / 小人高 = 1.5', near(res.treeTopAboveGround / res.cfgMinion, 1.5, 0.04),
    `实测 ${(res.treeTopAboveGround / res.cfgMinion).toFixed(3)}`);
  ok('树干底边贴地（0 ~ +0.01，不悬空不深埋）',
    res.treeBottomAboveGround > -0.004 && res.treeBottomAboveGround < 0.012,
    `底边离地 ${res.treeBottomAboveGround.toFixed(4)}`);
  const sepArc = res.minSep * res.planetR;
  ok('树冠直径 < 最小间距弧长（相邻树不互相穿模）', res.canopyDiameter < sepArc,
    `冠径 ${res.canopyDiameter.toFixed(3)} vs 弧长 ${sepArc.toFixed(3)}`);

  ok('屋子总高 = HOUSE_HEIGHT(0.396)', near(res.houseTopAboveGround, res.cfgHouse, 0.006),
    `实测 ${res.houseTopAboveGround.toFixed(4)} vs 配置 ${res.cfgHouse.toFixed(4)}`);
  ok('屋子高 / 小人高 = 1.5', near(res.houseTopAboveGround / res.cfgMinion, 1.5, 0.04),
    `实测 ${(res.houseTopAboveGround / res.cfgMinion).toFixed(3)}`);
  ok('屋子墙体底边贴地（不悬空不深埋）', Math.abs(res.houseBottom) < 0.008,
    `底边离地 ${res.houseBottom.toFixed(4)}`);
  ok('田边长 = FARM_SIZE(0.6)', near(res.farmW, res.cfgFarm, 0.002),
    `实测 ${res.farmW.toFixed(3)} vs 配置 ${res.cfgFarm.toFixed(3)}`);
  ok('田 = 原来（0.15）的 4 倍', near(res.farmW / (0.05 * 3), 4, 0.05),
    `实测 ${(res.farmW / 0.15).toFixed(2)}×`);
  ok('秧苗 5×5 = 25 株', res.farmCrops === 25, `实测 ${res.farmCrops}`);

  const errs = page.exceptions.map((e) => e.exception?.description || e.text).filter(Boolean);
  ok('全程无运行时报错', errs.length === 0, JSON.stringify(errs.slice(0, 2)));
} catch (err) {
  fail += 1;
  console.log(`  ERROR ${err.message}`);
} finally {
  console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
  exitCode = fail === 0 ? 0 : 1;
  await edge.close();
  server.kill();
}
process.exit(exitCode);
