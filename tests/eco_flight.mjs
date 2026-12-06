/**
 * 生态物件被炸飞 / 撞碎（无头 Edge + CDP）
 *
 * 覆盖：
 *  1) 爆炸范围内的树被掀飞（从 trees 移进 flying），范围外的树不动
 *  2) 小屋被掀飞时裂成墙 + 屋顶两块（kind='house' 两条）
 *  3) 飞到天上的物件被碎块撞到 → 成粉消失，并喷出土雾（fx.puffs 有活跃粒子）
 *  4) 撞地 / 超时都会收尾，天上不会永远挂着东西
 *  5) 拍照留证
 */
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5340;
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

  // ---------- 0) 造一个可复现的生态场景 ----------
  const scene = await page.evaluate(`(() => {
    const g = window.__game;
    const e = g.ecology;
    const V = g.planet.group.position.constructor;
    e.reset();
    e.time = 50;                    // 落成动画直接算完成
    e.baseHeights = e.snapshotBase();

    const A = new V(0.42, 0.55, 0.72).normalize();
    const B = A.clone().negate();   // 反方向：验证“范围外不动”
    const t1 = new V(0, 1, 0).cross(A);
    if (t1.lengthSq() < 1e-6) t1.set(1, 0, 0);
    t1.normalize();
    const t2 = A.clone().cross(t1).normalize();

    // 炸点周围 3 棵
    for (let i = 0; i < 3; i++) {
      const a = 0.02 + i * 0.035;
      e.addTree(A.clone().multiplyScalar(Math.cos(a)).addScaledVector(t1, Math.sin(a)).normalize());
    }
    // 反方向 2 棵
    e.addTree(B.clone());
    e.addTree(B.clone().multiplyScalar(Math.cos(0.05)).addScaledVector(t2, Math.sin(0.05)).normalize());

    // 炸点旁边一间小屋 + 反方向一间
    const near = e.createHouse();
    e.attach(near, A.clone().multiplyScalar(Math.cos(0.06)).addScaledVector(t2, Math.sin(0.06)).normalize(), 0.002 * 3);
    e.houses.push(near);
    const far = e.createHouse();
    e.attach(far, B.clone().multiplyScalar(Math.cos(0.2)).addScaledVector(t1, Math.sin(0.2)).normalize(), 0.002 * 3);
    e.houses.push(far);

    window.__ecoScene = { A, B };
    return JSON.stringify({ trees: e.trees.length, houses: e.houses.length });
  })()`);
  console.log('scene:', scene);

  // ---------- 1) 在 A 点炸一发 ----------
  const boom = await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    const A = window.__ecoScene.A;
    const before = { trees: e.trees.length, houses: e.houses.length };
    // cast 内部会把世界方向转成本地，所以这里把本地 A 反算成世界方向
    g.cast('boom', A.clone().applyQuaternion(g.world.quaternion), 1, true);
    // 技能破坏已改为「武器命中帧」延后结算（impact 事件在 SkillSystem._resolve 里发，
    // pending TTL 0.95 游戏秒）。这里用 skills.update 触发兜底 resolve —— 与命中回调
    // 等价且只会生效一次，保证同步就能读到掀飞结果，不受无头浏览器特效时序影响。
    g.skills.update(1.2);
    const f0 = e.flying[0];
    return JSON.stringify({
      before,
      after: { trees: e.trees.length, houses: e.houses.length },
      flying: e.flying.length,
      kinds: e.flying.map((f) => f.kind),
      pieces: e.flying.filter((f) => f.kind === 'house').length,
      height: f0 ? +(f0.pos.length() - g.planet.surfaceRadius(A)).toFixed(3) : 0,
      hint: (document.querySelector('#cursor-hint') || {}).textContent || '',
    });
  })()`);
  console.log('boom:', boom);
  const b = JSON.parse(boom);
  ok('爆炸掀飞了 A 点附近的树', b.after.trees < b.before.trees, JSON.stringify(b.after));
  ok('反方向的树没被波及', b.after.trees >= 2, `剩 ${b.after.trees} 棵`);
  ok('近处小屋飞了、远处小屋还在', b.after.houses === 1, `houses=${b.after.houses}`);
  ok('小屋裂成多块（墙体 / 屋顶分开）', b.pieces >= 2, `pieces=${b.pieces}`);
  ok('物件确实离开了地表', b.height > 0, `离地 ${b.height}`);

  // ---------- 2) 飞起来之后仍在飘 ----------
  await delay(3000);
  const moved = await page.evaluate(`(() => {
    const e = window.__game.ecology;
    const f = e.flying[0];
    if (!f) return JSON.stringify({ ok: false });
    return JSON.stringify({
      ok: true,
      speed: +f.vel.length().toFixed(2),
      height: +(f.pos.length() - window.__game.planet.surfaceRadius(f.pos.clone().normalize())).toFixed(2),
      kind: f.kind,
    });
  })()`);
  console.log('flight:', moved);
  const m = JSON.parse(moved);
  ok('飞行的物件仍有速度（在飘）', m.ok && m.speed > 0.5, `v=${m.speed}`);
  ok('起飞后已明显升到地表以上', m.ok && m.height > 0.4, `离地 ${m.height}`);
  ok('HUD 给了被掀飞的提示', /掀飞/.test(b.hint) || /掀上天/.test(b.hint), `hint="${b.hint}"`);

  // ---------- 3) 被碎块撞到 → 成粉 ----------
  const smash = await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    const f = e.flying.find((x) => x.kind === 'tree') || e.flying[0];
    if (!f) return JSON.stringify({ ok: false });
    const before = e.flying.length;
    const dust0 = e.dustCount;
    const puffs0 = g.fx.puffs.filter((p) => p.active).length;
    // 假装一块碎石正好飞到它身上
    const real = e.debris;
    e.debris = { chunks: [{ active: true, pos: f.pos.clone(), sy: 0.05 }] };
    f.grace = 0;
    e.updateFlight(1 / 60);
    e.debris = real;
    return JSON.stringify({
      ok: true,
      before,
      after: e.flying.length,
      dust: e.dustCount - dust0,
      puffs: g.fx.puffs.filter((p) => p.active).length - puffs0,
      stillDrawn: e.group.children.includes(f.obj),
    });
  })()`);
  console.log('smash:', smash);
  const s = JSON.parse(smash);
  ok('被碎块撞到的物件从飞行列表移除', s.ok && s.after === s.before - 1, `${s.before}→${s.after}`);
  ok('成粉后喷了土雾', s.dust === 1 && s.puffs > 0, `dust=${s.dust} puffs=${s.puffs}`);
  ok('成粉后从场景里摘掉', s.stillDrawn === false, String(s.stillDrawn));

  // ---------- 4) 撞地 / 超时收尾 ----------
  const cleanup = await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    const rest = e.flying.length;
    for (const f of e.flying) { f.grace = 0; f.age = 999; }
    e.updateFlight(1 / 60);
    const afterTtl = e.flying.length;
    // 撞地：造一个已经埋进地表的物件，下一次更新应立刻收尾
    const A = window.__ecoScene.A;
    const V = g.planet.group.position.constructor;
    const tree = new (e.group.constructor)();
    e.group.add(tree);
    e.flying.push({
      obj: tree,
      pos: A.clone().multiplyScalar(g.planet.surfaceRadius(A) - 0.1),
      vel: new V(), axis: new V(0, 1, 0), rate: 0,
      radius: 0.2, kind: 'tree', owned: false, age: 1, grace: 0,
    });
    e.updateFlight(1 / 60);
    return JSON.stringify({ rest, afterTtl, afterGround: e.flying.length });
  })()`);
  console.log('cleanup:', cleanup);
  const c = JSON.parse(cleanup);
  ok('超时（ttl）后天上不再留东西', c.afterTtl === 0, `${c.rest}→${c.afterTtl}`);
  ok('撞到地表也会收尾', c.afterGround === 0, `afterGround=${c.afterGround}`);

  // ---------- 5) 拍照（掀飞瞬间） ----------
  await page.evaluate(`(() => {
    const g = window.__game, e = g.ecology;
    const V = g.planet.group.position.constructor;
    e.reset();
    e.time = 60;
    const A = new V(0.42, 0.55, 0.72).normalize();
    const t1 = new V(0, 1, 0).cross(A).normalize();
    for (let i = 0; i < 10; i++) {
      const a = 0.03 + i * 0.022;
      e.addTree(A.clone().multiplyScalar(Math.cos(a)).addScaledVector(t1, Math.sin(a) * 0.9).normalize());
    }
    const house = e.createHouse();
    e.attach(house, A.clone().multiplyScalar(Math.cos(0.05)).normalize(), 0.002 * 3);
    e.houses.push(house);
    g.world.rotation.y = 0;
    g.cast('boom', A.clone().multiplyScalar(10), 1, true);
    g.skills.update(1.2); // 同上：让延后结算当场生效，截图里能看到被掀飞的物件
    return e.flying.length;
  })()`);
  await delay(400);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 780, deviceScaleFactor: 2, mobile: false });
  await page.screenshot('tests/out/eco-flight.png');
  console.log('shot: tests/out/eco-flight.png');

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
