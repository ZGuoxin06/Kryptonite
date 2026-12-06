/**
 * 家畜回归测试（无头 Edge + CDP）：
 * 1) 五种动物（猪牛狗羊鸡）都能造出来，尺寸都小于小人（牛最壮、鸡最小）
 * 2) 田建好之后才会出现动物，每块田 2~5 只，且都在田周围活动
 * 3) 动物贴地（不悬空、不陷进地里），并且会走动（位置随时间变化）
 * 4) 数量上限 24；爆炸会把牲口一起掀上天；reset 清空
 */
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5461;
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
    const mod = await import('/src/ecology/Animals.js');
    const g = window.__game;
    const eco = g.ecology;
    g.orbitPaused = true;

    // 在对象自身坐标系量「设计身高」，不受世界朝向影响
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
      return { h: s.y, w: s.x, d: s.z, minY: box.min.y };
    };

    // 每种动物的设计身高（把随机缩放归一成 1 再量）
    const size = {};
    const parts = {};
    for (const k of mod.ANIMAL_KINDS) {
      const a = mod.createAnimal(k);
      a.userData.targetScale = 1;
      a.scale.setScalar(1);
      a.updateMatrixWorld(true);
      const b = localBox(a);
      size[k] = { h: b.h, w: b.w, d: b.d, minY: b.minY, name: a.userData.name };
      parts[k] = a.children.length;
    }

    const clearAnimals = () => {
      for (const a of eco.animals) eco.group.remove(a);
      eco.animals.length = 0;
    };

    // 每块田的牲口数量：清空后 repeated populateFarm，统计非空次数与数量区间
    const counts = [];
    let empty = 0;
    const farmDir = g.toLocal(g.camera.position.clone().normalize());
    for (let i = 0; i < 24; i++) {
      clearAnimals();
      const before = eco.animals.length;
      const added = eco.populateFarm(farmDir);
      if (added === 0) empty += 1;
      else counts.push(eco.animals.length - before);
    }

    // 正式流程：田落成 → complete() 触发 populateFarm
    clearAnimals();
    eco.tasks.length = 0;
    eco.farms.length = 0;
    eco.farms.length = 0;
    const task = { kind: 'farm', dir: farmDir.clone(), claimed: true };
    eco.tasks.push(task);
    eco.complete(task);
    const afterFarm = eco.animals.length;
    const farmCenter = eco.farms[0].userData.dir;

    // 贴地 + 在田附近
    let maxLiftErr = 0;
    let maxHomeAngle = 0;
    for (const a of eco.animals) {
      const dir = a.userData.dir;
      const want = g.planet.surfaceRadius(dir) + 0.003 * cfg.WORLD_SCALE;
      maxLiftErr = Math.max(maxLiftErr, Math.abs(a.position.length() - want));
      maxHomeAngle = Math.max(maxHomeAngle, farmCenter.angleTo(dir));
    }

    const posBefore = eco.animals.map((a) => a.position.clone());
    return {
      kinds: mod.ANIMAL_KINDS,
      names: Object.values(mod.ANIMAL_NAMES),
      size,
      parts,
      counts,
      empty,
      afterFarm,
      maxLiftErr,
      maxHomeAngle,
      posBefore: posBefore.map((p) => p.toArray()),
      cfgMinion: cfg.MINION_HEIGHT,
      planetR: cfg.PLANET_RADIUS,
      animalsNow: eco.animals.length,
    };
  })()`);

  const M = res.cfgMinion;
  const ratio = (k) => res.size[k].h / M;

  // ---- 1. 五种都在，尺寸合理 ----
  ok('五种家畜都能造出来', res.kinds.length === 5 && res.kinds.every((k) => res.size[k].h > 0),
    JSON.stringify(res.kinds));
  ok('中文名齐全（猪/牛/羊/狗/鸡）',
    ['猪', '牛', '羊', '狗', '鸡'].every((n) => res.names.includes(n)), JSON.stringify(res.names));
  ok('每种都由多个部件拼成（>= 6 块）', res.kinds.every((k) => res.parts[k] >= 6),
    JSON.stringify(res.parts));

  const exp = { cow: [0.8, 1.02], sheep: [0.66, 0.92], pig: [0.48, 0.68], dog: [0.52, 0.78], chicken: [0.33, 0.55] };
  for (const k of res.kinds) {
    const [lo, hi] = exp[k];
    ok(`${k}(${res.size[k].name}) 身高 ${ratio(k).toFixed(2)}M 落在 ${lo}~${hi}M`,
      ratio(k) >= lo && ratio(k) <= hi, `实测 ${ratio(k).toFixed(3)}M`);
  }
  ok('牛最高、鸡最矮',
    ratio('cow') > ratio('sheep') && ratio('sheep') > ratio('pig') && ratio('pig') > ratio('chicken'),
    `牛 ${ratio('cow').toFixed(2)} 羊 ${ratio('sheep').toFixed(2)} 猪 ${ratio('pig').toFixed(2)} 鸡 ${ratio('chicken').toFixed(2)}`);
  ok('所有动物都不比小人高（<= 1.1M）', res.kinds.every((k) => ratio(k) <= 1.1),
    JSON.stringify(res.kinds.map((k) => +ratio(k).toFixed(2))));
  ok('动物脚底贴在设计原点（不埋地）',
    res.kinds.every((k) => Math.abs(res.size[k].minY) < 0.02 * M),
    JSON.stringify(res.kinds.map((k) => +res.size[k].minY.toFixed(4))));
  ok('动物体长 < 田块边长 0.6（放得进田里）',
    res.kinds.every((k) => res.size[k].d < 0.6), JSON.stringify(res.kinds.map((k) => +res.size[k].d.toFixed(2))));

  // ---- 2. 田落成后才有动物 ----
  ok('田落成后田边出现家畜（2~5 只）', res.afterFarm >= 2 && res.afterFarm <= 5, `实测 ${res.afterFarm} 只`);
  ok('每块田的数量都在 2~5 之间', res.counts.every((n) => n >= 2 && n <= 5), JSON.stringify(res.counts));
  ok('有概率出现空田（不是每块都一定有）', res.empty >= 1, `空田 ${res.empty}/24`);

  const homeArc = 0.6 * 1.15; // ANIMAL_HOME × R ≈ 活动半径（世界单位）
  ok('家畜都在自家田周围活动（角距 <= 活动半径）',
    res.maxHomeAngle * res.planetR <= homeArc + 0.05,
    `最远 ${(res.maxHomeAngle * res.planetR).toFixed(2)} vs 半径 ${homeArc.toFixed(2)}`);
  ok('家畜贴地（与地表偏差 < 0.01）', res.maxLiftErr < 0.01, `最大偏差 ${res.maxLiftErr.toFixed(4)}`);

  // ---- 3. 会走动 ----（牲口会走走停停吃草，等 4 秒再看）
  await delay(4000);
  const move = await page.evaluate(`(() => {
    const g = window.__game;
    const eco = g.ecology;
    const before = ${JSON.stringify(res.posBefore)};
    let moved = 0;
    let maxErr = 0;
    let tilt = 0;
    const n = Math.min(eco.animals.length, before.length);
    for (let i = 0; i < n; i++) {
      const a = eco.animals[i];
      const p0 = before[i];
      const d = Math.hypot(a.position.x - p0[0], a.position.y - p0[1], a.position.z - p0[2]);
      if (d > 1e-4) moved += 1;
      const want = g.planet.surfaceRadius(a.userData.dir) + 0.003 * 3;
      maxErr = Math.max(maxErr, Math.abs(a.position.length() - want));
      // 动物自身的 up（局部 +Y）应贴着地表法线
      const upv = new (g.camera.position.constructor)(0, 1, 0).applyQuaternion(a.quaternion).normalize();
      const nrm = g.planet.surfaceNormal(a.userData.dir, new (g.camera.position.constructor)());
      tilt = Math.max(tilt, upv.angleTo(nrm));
    }
    // 两两最小角距：牲口之间应该被挤开，不会几只叠在一起
    let minGap = 9;
    for (let i = 0; i < eco.animals.length; i++) {
      for (let j = i + 1; j < eco.animals.length; j++) {
        minGap = Math.min(minGap, eco.animals[i].userData.dir.angleTo(eco.animals[j].userData.dir));
      }
    }
    return { n, moved, maxErr, tilt, minGap, total: eco.animals.length };
  })()`);
  // 有牲口正在吃草（pause）是刻意的表现，所以只要求过半在走
  ok('家畜会自己走动（4 秒内过半离开原位）', move.n > 0 && move.moved >= Math.ceil(move.n * 0.5),
    `动了 ${move.moved}/${move.n}`);
  ok('走动过程中始终贴地（偏差 < 0.01）', move.maxErr < 0.01, `最大偏差 ${move.maxErr.toFixed(4)}`);
  ok('走动过程中身体保持竖直（与地表法线夹角 < 3°）', move.tilt < 0.05,
    `最大 ${(move.tilt * 180 / Math.PI).toFixed(2)}°`);
  ok('牲口之间不叠在一起（最小角距 > 0.03 rad）', move.minGap > 0.03,
    `最小 ${move.minGap.toFixed(3)} rad`);

  // ---- 4. 上限 / 爆炸 / 重置 ----
  const last = await page.evaluate(`(() => {
    const g = window.__game;
    const eco = g.ecology;
    const dir = g.toLocal(g.camera.position.clone().normalize());
    for (let i = 0; i < 30; i++) eco.populateFarm(dir);
    const capped = eco.animals.length;

    const before = { animals: eco.animals.length, flying: eco.flying.length };
    const target = eco.animals[0].userData.dir.clone();
    eco.onImpact({ dir: target, hitAngle: 0.7 });
    const after = { animals: eco.animals.length, flying: eco.flying.length };
    const kinds = eco.flying.map((f) => f.kind);

    eco.reset();
    return { capped, before, after, kinds, afterReset: eco.animals.length };
  })()`);
  ok('家畜数量有上限（<= 24）', last.capped <= 24, `实测 ${last.capped}`);
  ok('爆炸会把牲口掀上天（animals 减少、flying 增加）',
    last.after.flying > last.before.flying && last.after.animals < last.before.animals,
    JSON.stringify(last).slice(0, 160));
  ok('被掀飞的物件里包含动物', last.kinds.includes('animal'), JSON.stringify(last.kinds));
  ok('reset 清空所有家畜', last.afterReset === 0, `实测 ${last.afterReset}`);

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
