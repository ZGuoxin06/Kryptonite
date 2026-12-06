/**
 * 房屋户型 / 村落聚集 / 树高离散度回归测试（无头 Edge + CDP）：
 * 1) 四种户型都存在，且每种的总高都等于 HOUSE_HEIGHT（比小人高 1.5 倍，不能有高矮不一）
 * 2) 户型轮廓互不相同（宽度 / 部件数至少有一项不同）
 * 3) pickHouseDir 约 50% 命中「贴着已有房子」，且落点角距落在 HOUSE_NEAR_MIN~MAX
 * 4) 树高有明确离散度（不能都在 1.0 附近）
 */
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5477;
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
    const eco = g.ecology;
    g.orbitPaused = true;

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

    // 1) 四种户型的高度（各自造 3 次，取最大偏差，顺便覆盖随机配色）
    const kinds = ['peak', 'gable', 'dome', 'barn'];
    const heights = {};
    const shapes = {};
    for (const k of kinds) {
      let hMin = Infinity; let hMax = -Infinity; let wMax = -Infinity; let parts = 0;
      for (let i = 0; i < 3; i++) {
        const house = eco.createHouse(k);
        const b = localBox(house);
        hMin = Math.min(hMin, b.h); hMax = Math.max(hMax, b.h);
        wMax = Math.max(wMax, b.w);
        parts = house.children.length;
      }
      heights[k] = { min: hMin, max: hMax };
      shapes[k] = { w: wMax, parts };
    }

    // 2) 随机户型分布
    const seen = {};
    for (let i = 0; i < 300; i++) {
      const v = eco.createHouse().userData.variant;
      seen[v] = (seen[v] || 0) + 1;
    }

    // 3) 村落聚集：先放一栋房，再抽 400 次落点，统计命中率与角距
    eco.houses.length = 0;
    eco.farms.length = 0;
    eco.trees.length = 0;
    eco.tasks.length = 0;
    const baseDir = g.toLocal(g.camera.position.clone().normalize());
    const baseHouse = eco.createHouse('peak');
    eco.attach(baseHouse, baseDir, 0.006);
    eco.houses.push(baseHouse);

    let hit = 0; let minAng = 9; let maxAng = 0; let overlap = 0;
    const DRAWS = 1200;
    for (let i = 0; i < DRAWS; i++) {
      const dir = eco.pickHouseDir();
      if (!dir) continue;
      hit += 1;
      const a = baseDir.angleTo(dir);
      minAng = Math.min(minAng, a);
      maxAng = Math.max(maxAng, a);
      if (a < 0.082) overlap += 1;
    }

    // 4) 树高离散度：种 60 棵，量 targetScale 与树冠粗细
    eco.trees.length = 0;
    const scales = [];
    const crowns = [];
    for (let i = 0; i < 60; i++) {
      if (!eco.addTree()) continue;
      const t = eco.trees[eco.trees.length - 1];
      scales.push(t.userData.targetScale);
      crowns.push(t.children[1].scale.x);
    }
    const mean = scales.reduce((a, b) => a + b, 0) / scales.length;
    const sd = Math.sqrt(scales.reduce((a, b) => a + (b - mean) ** 2, 0) / scales.length);

    return {
      cfgHouse: cfg.HOUSE_HEIGHT,
      cfgMinion: cfg.MINION_HEIGHT,
      heights,
      shapes,
      seen,
      nearChance: hit / DRAWS,
      minAng, maxAng, overlap,
      tree: { n: scales.length, min: Math.min(...scales), max: Math.max(...scales), mean, sd },
      crown: { min: Math.min(...crowns), max: Math.max(...crowns) },
      houseSep: 0.082,
    };
  })()`);

  const near = (a, b, tol) => Math.abs(a - b) <= tol;

  // 1) 高度一致性
  for (const k of Object.keys(res.heights)) {
    const h = res.heights[k];
    ok(`户型 ${k} 高度 = HOUSE_HEIGHT(${res.cfgHouse})`, near(h.min, res.cfgHouse, 0.012) && near(h.max, res.cfgHouse, 0.012),
      `实测 ${h.min.toFixed(4)}~${h.max.toFixed(4)}`);
  }
  ok('四种户型都有（随机抽样覆盖）', Object.keys(res.seen).length === 4, JSON.stringify(res.seen));
  ok('每种户型被抽到的概率接近均匀（>12%）',
    Object.values(res.seen).every((n) => n / 300 > 0.12), JSON.stringify(res.seen));
  const shapeKeys = Object.keys(res.shapes).map((k) => `${res.shapes[k].w.toFixed(2)}|${res.shapes[k].parts}`);
  ok('户型轮廓互不相同（宽度/部件数组合唯一）', new Set(shapeKeys).size === 4, JSON.stringify(res.shapes));

  // 3) 村落聚集
  ok('约 50% 的新房落在已有房子旁（0.42~0.58）', res.nearChance > 0.42 && res.nearChance < 0.58,
    `实测 ${(res.nearChance * 100).toFixed(1)}%`);
  ok('贴邻居的角距落在 0.1~0.17 rad', res.minAng > 0.095 && res.maxAng < 0.175,
    `实测 ${res.minAng.toFixed(3)}~${res.maxAng.toFixed(3)}`);
  ok('贴邻居时不与老房子重叠（角距 > HOUSE_SEP）', res.overlap === 0, `重叠 ${res.overlap} 次`);

  // 4) 树高离散度
  ok('树高有 0.72~1.32 的离散范围', res.tree.min < 0.8 && res.tree.max > 1.2,
    `实测 ${res.tree.min.toFixed(2)}~${res.tree.max.toFixed(2)}`);
  ok('树高标准差 > 0.12（不是一片同样高）', res.tree.sd > 0.12, `实测 sd=${res.tree.sd.toFixed(3)}`);
  ok('树冠粗细也有变化', res.crown.max - res.crown.min > 0.15,
    `实测 ${res.crown.min.toFixed(2)}~${res.crown.max.toFixed(2)}`);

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
