/**
 * 生态停摆回归测试（无头 Edge + CDP）：
 * 1) 完整度 ≥80%：生态值够高时田 / 屋 / 河 / 火山照常排队生成
 * 2) 完整度 <80%：树不长的同时，田 / 屋 / 河 / 火山也不排新单，未认领的单子撤回
 * 3) 已被小人接走的单子不撤（否则小人走到一半任务引用对不上）
 * 4) 完整度恢复后重新开工，树也恢复生长
 * 5) HUD 只在跨门槛时提示一次“生态停摆 / 恢复生长”
 */
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5468;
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

  const r = await page.evaluate(`(async () => {
    const cfg = await import('/src/core/config.js');
    const g = window.__game;
    const eco = g.ecology;
    const V = g.camera.position.constructor;
    g.orbitPaused = true;

    // 冻结自动循环：小人别把任务接走，生态别自己 update，全部手动推进
    g.minions.update = () => {};
    const origUpdate = eco.update.bind(eco);
    eco.update = () => {};
    const kinds = () => [...new Set(eco.tasks.map((t) => t.kind))].sort();

    // ---------- 1. 完整度正常：四类生态任务都会排 ----------
    eco.measureIntegrity = () => 1;
    eco.integrity = 1;
    eco.value = 100;
    eco.tasks = [];
    eco.farms = [];
    eco.houses = [];
    eco.rivers = [];
    eco.river = null;
    eco.volcano = null;
    eco.grow(); // 先让河排队（rivers 为空时才会排）
    eco.rivers = [{ userData: {} }, { userData: {} }]; // 假的两条河，只为让火山满足条件
    eco.grow();
    const normalKinds = kinds();
    const normalCount = eco.tasks.length;

    // ---------- 2. 低完整度：新单不排 + 未认领撤回 + 已认领保留 ----------
    const claimed = { kind: 'house', dir: new V(0, 1, 0), claimed: true };
    eco.tasks = [claimed, { kind: 'farm', dir: new V(1, 0, 0), claimed: false }];
    eco.measureIntegrity = () => 0.5;
    eco.integrity = 0.5;
    eco.value = 100;
    eco.acc = 99;
    eco.treeTimer = 999;
    const treesBefore = eco.trees.length;
    origUpdate(0.016); // 内部会重新采样（仍 0.5）→ grow 早退 → 不排单
    const stalled = {
      tasks: eco.tasks.map((t) => ({ kind: t.kind, claimed: t.claimed })),
      treesAdded: eco.trees.length - treesBefore,
    };

    // ---------- 3. 恢复：重新排单 + 树恢复 ----------
    eco.measureIntegrity = () => 1;
    eco.integrity = 1;
    eco.value = 100;
    eco.tasks = [];
    eco.rivers = [];
    eco.volcano = null;
    eco.grow();
    eco.rivers = [{ userData: {} }, { userData: {} }];
    eco.grow();
    const resumedKinds = kinds();
    eco.treeTimer = 999;
    origUpdate(0.016);
    const resumedTrees = eco.trees.length - treesBefore;

    // ---------- 4. HUD 边沿提示 ----------
    g._ecoStalled = undefined; // 首次事件只记状态不提示
    g.bus.emit('eco', { value: 100, integrity: 1 });
    const hintStart = document.querySelector('#cursor-hint').textContent;
    g.bus.emit('eco', { value: 100, integrity: 0.5 });
    const hintStall = document.querySelector('#cursor-hint').textContent;
    g.bus.emit('eco', { value: 100, integrity: 0.5 }); // 同状态再来一次不应覆盖提示
    const hintStill = document.querySelector('#cursor-hint').textContent;
    g.bus.emit('eco', { value: 100, integrity: 1 });
    const hintResume = document.querySelector('#cursor-hint').textContent;

    // ---------- 5. 新门槛：低生态值就能排单，且树还很少 ----------
    const gates = {};
    const setup = (value, rivers) => {
      eco.tasks = [];
      eco.farms = [];
      eco.houses = [];
      eco.rivers = rivers ? [{ userData: {} }, { userData: {} }] : [];
      eco.volcano = null;
      eco.value = value;
      eco.integrity = 1;
      eco.grow();
      return eco.tasks.map((t) => t.kind);
    };
    const treeCountWhileGating = eco.trees.length;
    gates.farm = setup(8, false).includes('farm');
    gates.house = setup(16, false).includes('house');
    gates.river1 = setup(24, false).includes('river');
    gates.river2 = setup(38, false).filter((k) => k === 'river').length === 2;
    gates.volcano = setup(42, true).includes('volcano');
    // 门槛前一档不该生成
    gates.belowFarm = setup(7.9, false).includes('farm');
    gates.belowHouse = setup(15.9, false).includes('house');

    return {
      cfg: { gate: cfg.ECO_TREE_INTEGRITY, tick: cfg.ECO_TICK, volcanoFrom: cfg.VOLCANO.from },
      gates, treeCountWhileGating,
      normalKinds, normalCount, stalled, resumedKinds, resumedTrees,
      hints: [hintStart, hintStall, hintStill, hintResume],
      warnText: document.querySelector('#integrity-warn').textContent.trim(),
    };
  })()`);
  console.log(JSON.stringify(r));

  ok('门槛常量 = 0.8', r.cfg.gate === 0.8, String(r.cfg.gate));
  ok('田在生态值 8 就能排单（树还少时）', r.gates.farm === true, JSON.stringify(r.gates));
  ok('屋在生态值 16 就能排单', r.gates.house === true);
  ok('第一条河 24 / 第二条 38', r.gates.river1 === true && r.gates.river2 === true);
  ok('火山在生态值 42 就能排单', r.gates.volcano === true);
  ok('门槛前一档不生成', r.gates.belowFarm === false && r.gates.belowHouse === false, JSON.stringify(r.gates));
  ok('触发生成时树远没到 100 棵', r.treeCountWhileGating < 10, String(r.treeCountWhileGating));
  ok('完整度正常时田/屋/河/火山都排单',
    ['farm', 'house', 'river', 'volcano'].every((k) => r.normalKinds.includes(k)),
    r.normalKinds.join(','));
  ok('正常时排单数量 > 0', r.normalCount > 0, String(r.normalCount));

  ok('停摆时无未认领任务', r.stalled.tasks.every((t) => t.claimed), JSON.stringify(r.stalled.tasks));
  ok('停摆时已认领任务保留', r.stalled.tasks.some((t) => t.kind === 'house' && t.claimed));
  ok('停摆时不长树', r.stalled.treesAdded === 0, String(r.stalled.treesAdded));

  ok('恢复后田/屋/河/火山重新排单',
    ['farm', 'house', 'river', 'volcano'].every((k) => r.resumedKinds.includes(k)),
    r.resumedKinds.join(','));
  ok('恢复后树继续长', r.resumedTrees > 0, String(r.resumedTrees));

  ok('跨门槛提示一次：停摆', r.hints[1].includes('生态停摆'), r.hints[1]);
  ok('同状态重复事件不刷屏', r.hints[2] === r.hints[1], `${r.hints[1]} / ${r.hints[2]}`);
  ok('跨门槛提示一次：恢复', r.hints[3].includes('生态继续生长'), r.hints[3]);
  ok('面板警告文案已改为生态停摆', r.warnText.includes('生态已停摆'), r.warnText);

  ok('无运行时异常', page.exceptions.length === 0,
    JSON.stringify(page.exceptions.map((e) => (e.exception?.description || e.text || '').slice(0, 120))));
  exitCode = fail ? 1 : 0;
} finally {
  await edge.close();
  server.kill();
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(exitCode);
