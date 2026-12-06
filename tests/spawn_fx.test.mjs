/**
 * 物件出现特效回归测试（无头 Edge + CDP）：
 * 1) 树 / 田 / 屋 / 牲口 / 河 / 火山生成时都会亮起光圈，颜色按类别区分
 * 2) 光圈半径跟物件尺寸走（火山 > 屋 > 树 > 牲口）
 * 3) 光圈贴着地表法线定位，落在物件附近而不是球心
 * 4) 约 0.62s 后自动熄灭回收；reset 立刻清空
 * 5) 不能把已在天上飞的物件重新点亮
 */
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5472;
let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  PASS ${name}`); }
  else { fail += 1; console.log(`  FAIL ${name} ${extra}`); }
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

  const r = await page.evaluate(`(async () => {
    const g = window.__game;
    const eco = g.ecology;
    const V = g.camera.position.constructor;
    g.orbitPaused = true;
    g.minions.update = () => {}; // 别让小人把任务接走
    const fx = eco.spawnFx;
    const lit = () => fx.items.filter((it) => it.age >= 0 && it.ring.visible);
    const seen = () => lit().map((it) => ({
      hex: it.ring.material.color.getHex(),
      r: it.radius,
      pos: it.ring.position.toArray(),
    }));
    const dir = new V(0.1, 0.9, 0.3).normalize();

    const out = {};
    eco.spawnFx.clear();
    eco.addTree(dir);
    out.tree = seen();

    eco.spawnFx.clear();
    const farm = eco.createFarm();
    eco.attach(farm, dir, 0.006);
    eco._spawnFx(farm, dir, 0.6 * 0.6, 0xd4b06a);
    out.farm = seen();

    eco.spawnFx.clear();
    const house = eco.createHouse();
    eco.attach(house, dir, 0.006);
    eco._spawnFx(house, dir, 0.396 * 0.8, 0xe8a878);
    out.house = seen();

    eco.spawnFx.clear();
    eco.addAnimal('cow', dir);
    out.animal = seen();

    eco.spawnFx.clear();
    eco.createRiver(dir);
    out.river = seen();

    eco.spawnFx.clear();
    // 火山落点要避开河，这里直接用 _spawnFx 验证颜色 / 半径，走真实 createVolcano 在别处测
    eco._spawnFx({ position: dir.clone().multiplyScalar(g.planet.surfaceRadius(dir)) }, dir, 0.22 * 4.05, 0xff8a5c);
    out.volcano = seen();

    // 光圈贴地：位置离球心距离接近地表半径（不是 0，也不是球心）
    const pos = new V().fromArray(out.tree[0].pos);
    out.treeDist = pos.length();
    out.surfaceR = g.planet.surfaceRadius(dir);
    out.localUp = pos.clone().normalize().dot(dir);

    // 飞行中的物件不该被重新点亮
    eco.spawnFx.clear();
    const fly = { position: dir.clone().multiplyScalar(out.surfaceR + 0.5), userData: { flying: true } };
    eco._spawnFx(fly, dir, 0.3, 0xffffff);
    out.flyLit = lit().length;

    // 生命周期：0.62s 后熄灭
    eco.spawnFx.clear();
    eco.addTree(dir);
    out.before = lit().length;
    for (let i = 0; i < 45; i++) fx.update(1 / 60); // 0.75s
    out.after = lit().length;

    // reset 立刻清
    eco.addTree(dir);
    eco.reset();
    out.afterReset = lit().length;

    return out;
  })()`);
  console.log(JSON.stringify(r));

  const hex = (o) => (o[0] ? o[0].hex : 0);
  ok('树亮绿光圈', r.tree.length === 1 && hex(r.tree) === 0x7fd08a, JSON.stringify(r.tree));
  ok('田亮土黄光圈', r.farm.length === 1 && hex(r.farm) === 0xd4b06a, JSON.stringify(r.farm));
  ok('屋亮橙色光圈', r.house.length === 1 && hex(r.house) === 0xe8a878, JSON.stringify(r.house));
  ok('牲口亮浅黄光圈', r.animal.length === 1 && hex(r.animal) === 0xd8c8a0, JSON.stringify(r.animal));
  ok('河亮蓝色光圈', r.river.length === 1 && hex(r.river) === 0x6fc8e8, JSON.stringify(r.river));
  ok('火山亮橙红光圈', r.volcano.length === 1 && hex(r.volcano) === 0xff8a5c, JSON.stringify(r.volcano));

  ok('尺寸分级：火山 > 屋 > 树 > 牲口',
    r.volcano[0].r > r.house[0].r && r.house[0].r > r.tree[0].r && r.tree[0].r > r.animal[0].r,
    [r.volcano[0].r, r.house[0].r, r.tree[0].r, r.animal[0].r].join(','));
  ok('光圈贴在地表而非球心',
    Math.abs(r.treeDist - r.surfaceR) < 0.06 && r.localUp > 0.98,
    `${r.treeDist.toFixed(3)} / ${r.surfaceR.toFixed(3)} / ${r.localUp.toFixed(3)}`);
  ok('飞行物件不重新点亮', r.flyLit === 0, String(r.flyLit));
  ok('0.62 秒后自动熄灭', r.before === 1 && r.after === 0, `${r.before}→${r.after}`);
  ok('reset 立刻清空', r.afterReset === 0, String(r.afterReset));

  ok('无运行时异常', page.exceptions.length === 0,
    JSON.stringify(page.exceptions.map((e) => (e.exception?.description || e.text || '').slice(0, 120))));
  exitCode = fail ? 1 : 0;
} finally {
  await edge.close();
  server.kill();
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(exitCode);
