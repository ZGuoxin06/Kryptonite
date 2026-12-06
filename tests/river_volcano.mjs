/**
 * 河流 + 火山（无头 Edge + CDP）
 *
 * 覆盖：
 *  1) 河是一条蜿蜒的水带：路径有转角、不是一段圆弧，两端有落差
 *  2) 河绕开树 / 田 / 房：路径与已有物件的最近角距大于安全距离
 *  3) 水面贴地：顶点都在地表之上、且不浮空
 *  4) 最多两条河；两条都出现后才会隆起火山
 *  5) 炸到河面 → 掀出水花（水粒子带重力、会落回）；炸远处不会
 *  6) 火山会冒烟、会喷火
 *  7) 拍照留证
 */
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5344;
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
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('静态服务器启动超时')), 8000);
  server.stdout.on('data', (d) => {
    if (String(d).includes('SERVE_OK')) {
      clearTimeout(t);
      resolve();
    }
  });
});

const edge = await launchEdge();
const page = await edge.newPage('about:blank');
let exitCode = 1;

try {
  await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
  await delay(5200);
  await page.evaluate(`(() => { const b = document.querySelector('#btn-start'); if (b) b.click(); return true; })()`);
  await delay(600);

  // ---------- 1) 造一个“村子”：起点周围一圈树 + 一块田 + 一间小屋 ----------
  const scene = await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    const V = g.planet.group.position.constructor;
    e.reset();
    e.time = 200;
    e.baseHeights = e.snapshotBase();

    const A = new V(0, 0, 1).normalize();
    const t1 = new V(1, 0, 0);
    const t2 = new V(0, 1, 0);
    const spot = (ang, az) => A.clone().multiplyScalar(Math.cos(ang))
      .addScaledVector(t1, Math.sin(ang) * Math.cos(az))
      .addScaledVector(t2, Math.sin(ang) * Math.sin(az)).normalize();

    // 树围在水流必经的方向上（0.16~0.32 rad），河必须绕开它们
    for (let i = 0; i < 9; i++) {
      const az = (i / 9) * Math.PI * 2;
      e.addTree(spot(0.17 + (i % 3) * 0.06, az));
    }
    const farm = e.createFarm();
    e.attach(farm, spot(0.3, 0.9), 0.002 * 3);
    e.farms.push(farm);
    const house = e.createHouse();
    e.attach(house, spot(0.26, 3.6), 0.002 * 3);
    e.houses.push(house);

    window.__A = A;
    window.__spot = spot;
    return JSON.stringify({
      trees: e.trees.length, farms: e.farms.length, houses: e.houses.length,
    });
  })()`);
  console.log('scene:', scene);

  // ---------- 2) 第一条河：蜿蜒 + 绕开物件 + 贴地 ----------
  const river = await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    const R = g.planet.group.position.constructor;
    const A = window.__A;
    const river = e.createRiver(A);
    const path = river.userData.path;

    // 每一步的转角（相邻段方向差），用来判断“是不是真的在弯”
    const turns = [];
    for (let i = 2; i < path.length; i++) {
      const d1 = path[i - 1].clone().sub(path[i - 2]);
      const d2 = path[i].clone().sub(path[i - 1]);
      turns.push(d1.angleTo(d2));
    }
    const maxTurn = Math.max(...turns);
    const avgTurn = turns.reduce((a, b) => a + b, 0) / turns.length;
    // 首尾角距：河要走出去，不能原地打转
    const span = path[0].angleTo(path[path.length - 1]);

    // 与已有物件的最近角距
    let nearest = Infinity;
    const obstacles = [...e.trees, ...e.farms, ...e.houses].map((o) => o.userData.dir).filter(Boolean);
    for (const p of path) for (const d of obstacles) nearest = Math.min(nearest, p.angleTo(d));

    // 水面顶点：都在地表之上、且不浮空
    const pos = river.geometry.attributes.position;
    let minLift = Infinity;
    let maxLift = -Infinity;
    const v = new R();
    for (let i = 0; i < pos.count; i++) {
      v.set(pos.getX(i), pos.getY(i), pos.getZ(i));
      const r = v.length();
      const surf = g.planet.surfaceRadius(v.clone().normalize());
      minLift = Math.min(minLift, r - surf);
      maxLift = Math.max(maxLift, r - surf);
    }

    // 中段河宽（一对左右顶点的距离）
    const mid = Math.floor(pos.count / 4) * 2;
    const wl = new R(pos.getX(mid), pos.getY(mid), pos.getZ(mid));
    const wr = new R(pos.getX(mid + 1), pos.getY(mid + 1), pos.getZ(mid + 1));

    return JSON.stringify({
      n: path.length,
      maxTurn: +maxTurn.toFixed(3),
      avgTurn: +avgTurn.toFixed(3),
      span: +span.toFixed(3),
      nearest: +nearest.toFixed(3),
      minLift: +minLift.toFixed(4),
      maxLift: +maxLift.toFixed(4),
      width: +wl.distanceTo(wr).toFixed(3),
      verts: pos.count,
      rivers: e.rivers.length,
    });
  })()`);
  console.log('river:', river);
  const r = JSON.parse(river);
  ok('河流生成（1 条）', r.rivers === 1, `rivers=${r.rivers}`);
  ok('路径段数 = seg + 1', r.n === 35, `n=${r.n}`);
  ok('河道是蜿蜒的（有 S 弯，不是圆弧）', r.maxTurn > 0.05 && r.avgTurn > 0.01, `max=${r.maxTurn} avg=${r.avgTurn}`);
  ok('河道真的走出去了（首尾角距够远）', r.span > 0.35, `span=${r.span}`);
  ok('河绕开树/田/房', r.nearest > 0.07, `最近角距=${r.nearest}`);
  ok('水面贴在地表之上', r.minLift > -0.002 && r.maxLift < 0.06, `lift ${r.minLift}~${r.maxLift}`);
  ok('河宽接近配置值', Math.abs(r.width - 0.34) < 0.12, `width=${r.width}`);
  ok('水面顶点数 = 段数 ×2', r.verts === 70, `verts=${r.verts}`);

  // ---------- 3) 第二条河 / 上限 ----------
  const two = await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    const V = g.planet.group.position.constructor;
    const B = new V(0.85, 0.2, -0.45).normalize();
    e.createRiver(B);
    const afterTwo = e.rivers.length;
    e.createRiver(new V(-0.6, 0.7, 0.3).normalize());
    const afterThree = e.rivers.length;
    return JSON.stringify({ afterTwo, afterThree, firstIsRiver: e.river === e.rivers[0] });
  })()`);
  console.log('two:', two);
  const t2 = JSON.parse(two);
  ok('可以出现第二条河', t2.afterTwo === 2, `afterTwo=${t2.afterTwo}`);
  ok('最多两条河', t2.afterThree === 2, `afterThree=${t2.afterThree}`);
  ok('e.river 指向第一条（旧引用兼容）', t2.firstIsRiver === true, String(t2.firstIsRiver));

  // ---------- 4) 火山：必须等两条河都在 ----------
  const volcano = await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    const V = g.planet.group.position.constructor;
    const out = {};

    // (a) 只有一条河 + 生态值够 → 不该排火山任务
    const second = e.rivers.pop();
    e.river = e.rivers[0];
    e.value = 100; // 生态值拉满，隔离出“河的数量”这唯一变量
    e.tasks = [];
    e.grow();
    out.oneRiverTasks = e.tasks.map((t) => t.kind);

    // (b) 两条河都在 → 应该排火山
    e.rivers.push(second);
    e.tasks = [];
    e.grow();
    out.twoRiverTasks = e.tasks.map((t) => t.kind);
    const task = e.tasks.find((t) => t.kind === 'volcano');
    out.hasTask = !!task;
    if (task) e.complete(task);
    out.volcano = !!e.volcano;

    // 火山位置：离树/田/房/河都够远
    if (e.volcano) {
      const d = e.volcano.userData.dir;
      let nearest = Infinity;
      for (const o of [...e.trees, ...e.farms, ...e.houses]) {
        const od = o.userData && o.userData.dir;
        if (od) nearest = Math.min(nearest, od.angleTo(d));
      }
      for (const rv of e.rivers) for (const p of rv.userData.path) nearest = Math.min(nearest, p.angleTo(d));
      out.nearest = +nearest.toFixed(3);
      // 山高：把落成动画直接推到目标尺寸，量“离球心最远的那点”到地表的距离
      e.volcano.scale.setScalar(1);
      e.volcano.updateMatrixWorld(true);
      const vv = new V();
      let top = -Infinity;
      e.volcano.traverse((o) => {
        if (!o.isMesh) return;
        o.geometry.computeBoundingBox();
        const bb = o.geometry.boundingBox;
        for (let k = 0; k < 8; k++) {
          vv.set(k & 1 ? bb.max.x : bb.min.x, k & 2 ? bb.max.y : bb.min.y, k & 4 ? bb.max.z : bb.min.z);
          vv.applyMatrix4(o.matrixWorld);
          top = Math.max(top, vv.length());
        }
      });
      out.height = +(top - g.planet.surfaceRadius(d)).toFixed(3);
    }
    return JSON.stringify(out);
  })()`);
  console.log('volcano:', volcano);
  const v = JSON.parse(volcano);
  ok('只有一条河时不排火山任务', !v.oneRiverTasks.includes('volcano'), v.oneRiverTasks.join(','));
  ok('两条河都在 → 排火山任务', v.twoRiverTasks.includes('volcano'), v.twoRiverTasks.join(','));
  ok('火山已隆起', v.volcano === true, String(v.volcano));
  ok('火山离村子 / 河都够远', v.nearest > 0.2, `最近角距=${v.nearest}`);
  ok('火山够高（约 0.9 世界单位）', v.height > 0.6 && v.height < 1.3, `height=${v.height}`);

  // ---------- 5) 炸到河 → 水花 ----------
  const splash = await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    const V = g.planet.group.position.constructor;
    window.__log = { water: 0, smoke: 0, erupt: 0 };
    e.bus.on('ecoWater', () => { window.__log.water += 1; });
    e.bus.on('volcanoSmoke', () => { window.__log.smoke += 1; });
    e.bus.on('volcanoErupt', () => { window.__log.erupt += 1; });

    const path = e.rivers[0].userData.path;
    const onWater = path[Math.floor(path.length * 0.55)].clone();
    // 炸在河面上
    const puffs0 = g.fx.puffs.filter((p) => p.active).length;
    e.onImpact({ dir: onWater, hitAngle: 0.12 });
    const active = g.fx.puffs.filter((p) => p.active);
    const water = active.filter((p) => p.grav > 0);
    const sample = water[0] ? { grav: +water[0].grav.toFixed(2), blue: water[0].mat.color.b > water[0].mat.color.r } : null;

    // 炸在离所有河道都很远的点：不该出水花
    let far = null;
    for (let i = 0; i < 400 && !far; i++) {
      const c = new V(0, 1, 0);
      // 均匀撒点：用两个随机角构造，避免直接 randomDir 反复踩同一条河
      const u = Math.random() * 2 - 1;
      const th = Math.random() * Math.PI * 2;
      const rr = Math.sqrt(Math.max(0, 1 - u * u));
      c.set(Math.cos(th) * rr, u, Math.sin(th) * rr);
      if (!e.riverHitAt(c, 0.25)) far = c;
    }
    const before = window.__log.water;
    if (far) e.onImpact({ dir: far, hitAngle: 0.02 });
    const afterFar = window.__log.water;

    return JSON.stringify({
      waterEvents: window.__log.water,
      particles: water.length,
      sample,
      puffs0,
      afterFar,
      before,
    });
  })()`);
  console.log('splash:', splash);
  const s = JSON.parse(splash);
  ok('炸到河面会触发水花事件', s.waterEvents >= 1, `events=${s.waterEvents}`);
  ok('水花是一把带重力的水粒子', s.particles > 10, `particles=${s.particles}`);
  ok('水粒子是蓝色的、会往下落', s.sample && s.sample.blue === true && s.sample.grav > 1,
    JSON.stringify(s.sample));
  ok('炸在远处不会凭空出水', s.afterFar === s.before, `${s.before}→${s.afterFar}`);

  // ---------- 6) 火山冒烟 / 喷火 ----------
  const erupt = await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    e.time = e.volcano.userData.born + 3;
    e.volcanoSmoke = 99;
    e.updateVolcano(0.1);
    const smoke = window.__log.smoke;
    const smokePuff = g.fx.puffs.some((p) => p.active && p.grav < 0);
    e.volcanoErupt = 99;
    e.updateVolcano(0.1);
    const erupts = window.__log.erupt;
    const fire = g.fx.fire.filter((f) => f.active).length;
    const embers = g.fx.embers.filter((m) => m.active).length;
    return JSON.stringify({ smoke, smokePuff, erupts, fire, embers });
  })()`);
  console.log('erupt:', erupt);
  const er = JSON.parse(erupt);
  ok('火山会冒烟（向上飘的烟）', er.smoke > 0 && er.smokePuff === true, `smoke=${er.smoke} puff=${er.smokePuff}`);
  ok('火山会喷火 / 火星', er.erupts > 0 && er.fire > 0 && er.embers > 0,
    `erupts=${er.erupts} fire=${er.fire} embers=${er.embers}`);

  // ---------- 7) 拍照 ----------
  const aim = async (dirExpr, dist, phiFixed = null, thetaShift = 0) => {
    await page.evaluate(`(() => {
      const g = window.__game;
      const e = g.ecology;
      const d = ${dirExpr};
      const rig = g.rig;
      rig.theta = rig.thetaT = Math.atan2(d.x, d.z) + ${thetaShift};
      rig.phi = rig.phiT = ${phiFixed === null ? 'Math.acos(Math.max(-1, Math.min(1, d.y)))' : phiFixed};
      rig.dist = rig.distT = ${dist};
      g.world.rotation.y = 0;
      return true;
    })()`);
    await delay(700);
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 2, mobile: false });
  };

  const riverMid = 'e.rivers[0].userData.path[Math.floor(e.rivers[0].userData.path.length * 0.5)]';
  await aim(riverMid, 9.5);
  await page.screenshot('tests/out/river.png');
  console.log('shot: tests/out/river.png');

  // 在河面正中炸一发，抓水花腾空的那一帧
  await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    const path = e.rivers[0].userData.path;
    const d = path[Math.floor(path.length * 0.55)].clone();
    e.onImpact({ dir: d, hitAngle: 0.14 });
    e.onImpact({ dir: path[Math.floor(path.length * 0.62)].clone(), hitAngle: 0.1 });
    if (g.fx) g.fx.splash(d, 1.1);
    return true;
  })()`);
  await delay(380);
  await page.screenshot('tests/out/river-splash.png');
  console.log('shot: tests/out/river-splash.png');
  await delay(1200);

  await aim('e.volcano.userData.dir', 10.4, null, 0.55);
  await page.screenshot('tests/out/volcano.png');
  console.log('shot: tests/out/volcano.png');

  if (page.exceptions.length) {
    console.log('PAGE EXCEPTIONS:');
    for (const ex of page.exceptions.slice(0, 5)) {
      console.log('  ', ex.exceptionDetails?.exception?.description?.split('\n')[0] || ex.text);
    }
  }
  ok('页面无运行时报错', page.exceptions.length === 0, `${page.exceptions.length} 个异常`);

  exitCode = fail === 0 ? 0 : 1;
} catch (err) {
  console.error('TEST ERROR', err);
  exitCode = 1;
} finally {
  console.log(`\n${pass} passed, ${fail} failed`);
  await edge.close();
  server.kill();
  process.exit(exitCode);
}
