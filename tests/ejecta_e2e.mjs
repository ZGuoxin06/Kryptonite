#!/usr/bin/env node
/**
 * 爆炸碎石 + 质量模型 整页链路验收（headless Edge + CDP，真实 index.html）：
 *
 *  1) 体积 → 质量：两发不同 power 的 boom，Σ碎块质量 ≈ massPerR3 × 实测坑体积，
 *     坑越大 → 块数/质量越大；飞行段用 InstancedMesh，单帧开销可接受
 *  2) 落地不消失：全部转成 Fragments 持久实体（无计时清除），
 *     位置贴合地形（半径 = 地表 + 半高 − 质量下沉）、朝向对齐法线、无 NaN
 *  3) 质量守恒：massConverted ≈ massSpawned；ClayLedger surface 扣除量 = massTotal，
 *     五池总量恒为 1000；HUD #clay-val 与账本同步
 *  4) 小人闭环：真实 collect() → carrying/orbit 按质量转移 → 搬运减速 →
 *     走到缺口 place(mass) → solid 增加、ECO 上升
 *  5) reset 清空、页面无异常
 *
 * 用法：node tests/ejecta_e2e.mjs [url]
 */
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launchEdge } from './cdp.mjs';

const URL_ARG = process.argv[2] || 'http://127.0.0.1:5273/';
const LOCAL = /127\.0\.0\.1|localhost/.test(URL_ARG);
const SHOTS = fileURLToPath(new URL('../shots/', import.meta.url));
await mkdir(SHOTS, { recursive: true });

let pass = 0;
let fail = 0;
function ok(cond, name, extra = '') {
  if (cond) {
    pass += 1;
    console.log(`PASS ${name}${extra ? `（${extra}）` : ''}`);
  } else {
    fail += 1;
    console.log(`FAIL ${name}${extra ? `（${extra}）` : ''}`);
  }
}

let server = null;
async function startServer() {
  if (!LOCAL) return;
  server = spawn(process.execPath, ['tests/serve_static.mjs', '.', '5273'], {
    cwd: new URL('..', import.meta.url),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('静态服务启动超时')), 8000);
    server.stdout.on('data', (d) => {
      if (String(d).includes('SERVE_OK')) {
        clearTimeout(t);
        resolve();
      }
    });
    server.on('exit', () => reject(new Error('静态服务提前退出')));
  });
}

async function waitFor(fn, timeoutMs = 12000, stepMs = 120) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await fn();
    if (last) return last;
    await delay(stepMs);
  }
  return last;
}

const edge = await launchEdge({ profileDir: `${process.env.TEMP}\\krypt_edge_ejecta_${Date.now()}` });
const page = await edge.newPage('about:blank');

try {
  await startServer();
  await page.send('Page.navigate', { url: URL_ARG });

  let ready = false;
  for (let i = 0; i < 120; i += 1) {
    await delay(250);
    ready = await page.evaluate('!!(window.__game && window.__ejecta && window.__game.planet)');
    if (ready) break;
  }
  ok(ready, '页面启动（游戏 + ejecta 就绪）');
  if (!ready) throw new Error('页面未就绪');

  // 固定场景：停公转、隐藏开屏、只留 1 个小人并冻结 AI（后面手动驱动搬运闭环）
  await page.evaluate(`(() => {
    __game.orbitPaused = true;
    const s = document.querySelector('#start-screen');
    if (s) s.style.display = 'none';
    __game.minions.setPopulation(1);
    for (const mm of __game.minions.minions) { mm.state = 'cheer'; mm.timer = 99999; }
    return true;
  })()`);
  await delay(400); // 让 trimPopulation 生效

  const inst = await page.evaluate('__ejecta.debug()');
  ok(inst.instanced === true, '飞行碎石用 InstancedMesh');
  ok(inst.chunkPool === 320, '实例池固定（不建 DOM 节点）', String(inst.chunkPool));
  const minionsLeft = await page.evaluate('__game.minions.minions.length');
  ok(minionsLeft === 1, '测试场景只有 1 个小人', String(minionsLeft));
  const maxFrag = await page.evaluate('__game.fragments.max');
  ok(maxFrag === 160, '持久实体池上限 = MAX_FRAGMENTS', String(maxFrag));

  const clay0 = await page.evaluate(`(() => ({
    surface: __game.ledger.get('surface'),
    text: document.querySelector('#clay-val').textContent,
    total: __game.ledger.total(),
  }))()`);
  ok(clay0.text === String(Math.round(clay0.surface)), 'HUD clay 与账本同步（初始）', `${clay0.text}=${clay0.surface}`);

  /* ---------- 第一发：power 0.45 ---------- */
  const a = await page.evaluate(`(() => {
    const d = __game.camera.position.clone().set(0.22, 0.33, 0.92).normalize();
    __game.cast('boom', d, 0.45, true);
    return { burst: __ejecta.lastBurst, surface: __game.ledger.get('surface'), text: document.querySelector('#clay-val').textContent };
  })()`);
  const ba = a.burst;
  ok(!!ba && ba.count > 0, 'power0.45 产生碎石', ba ? `count=${ba.count}` : '无');
  ok(ba.craterVolume > 0.5, '按高度场实测坑体积', `V=${ba.craterVolume.toFixed(2)} R³`);
  ok(ba.massTotal > 0 && Math.abs(ba.massSpawned - ba.massTotal) < 1e-6, '碎块总质量 = 计划质量', `${ba.massSpawned.toFixed(3)} 粘土`);
  ok(
    Math.abs(ba.massTotal - ba.targetMass) < ba.targetMass * 0.05,
    '质量守恒：Σ质量 ≈ 1.6 × 坑体积（±5%）',
    `${ba.massTotal.toFixed(2)} / ${ba.targetMass.toFixed(2)}`,
  );
  const clayDropA = clay0.surface - a.surface;
  ok(Math.abs(clayDropA - ba.massTotal) < 0.02, '账本扣除 = 本次碎块总质量（surface→orbit）', `${clayDropA.toFixed(3)} vs ${ba.massTotal.toFixed(3)}`);
  ok(a.text === String(Math.round(a.surface)), 'HUD clay 实时同步（cast 后）', `${a.text}=${a.surface}`);

  await delay(350);
  const air = await page.evaluate('__ejecta.debug()');
  ok(air.flying > 0, '碎石在空中飞', `flying=${air.flying}`);
  ok(air.updateMs < 6, '单帧更新开销可接受', `${air.updateMs.toFixed(2)}ms`);
  await page.screenshot(`${SHOTS}e2e_mass_air_p045.png`);

  // 等第一轮全部落地：轨道块先绕行、渐进衰减，最迟 age>12s 强制落地
  const landedA = await waitFor(async () => {
    const d = await page.evaluate('__ejecta.debug()');
    return d.flying === 0 ? d : null;
  }, 20000);
  ok(!!landedA && landedA.flying === 0, '首轮碎石全部落地', landedA ? `converted=${landedA.converted}` : '超时');
  ok(Math.abs(landedA.massConverted - ba.massSpawned) < 1e-6, '落地质量 = 放出质量（质量守恒）', `${landedA.massConverted.toFixed(3)} / ${ba.massSpawned.toFixed(3)}`);

  /* ---------- 持久实体：贴地/姿态/无 NaN/不消失 ---------- */
  const fitA = await page.evaluate(`(() => {
    const items = __game.fragments.items;
    const planet = __game.planet;
    const R = 4.05; // PLANET_RADIUS；placeAt/groundAt 统一抬高 0.006R 防止 z-fighting
    const out = { count: items.length, bad: 0, maxErr: 0, minDot: 1, massSum: 0, resting: 0, massMin: Infinity, massMax: 0, sinkBad: 0, sinkMin: 1, sinkMax: 0 };
    for (const f of items) {
      const surf = planet.surfaceRadius(f.dir);
      const expectR = surf + R * 0.006 + f.restOffset;
      const err = Math.abs(f.mesh.position.length() - expectR);
      out.maxErr = Math.max(out.maxErr, err);
      const nn = planet.surfaceNormal(f.dir);
      const yAxis = f.mesh.quaternion.clone();
      const ny = { x: 0, y: 1, z: 0 };
      const v = new f.mesh.position.constructor(ny.x, ny.y, ny.z).applyQuaternion(yAxis);
      out.minDot = Math.min(out.minDot, v.dot(nn));
      if (!Number.isFinite(f.mesh.position.length())) out.bad += 1;
      // 质量决定下沉深度：sinkFrac = min(0.5, 0.1 + 0.08·mass)，且 restOffset = 半高·(0.9 − sinkFrac)
      const sinkFrac = Math.min(0.5, 0.1 + 0.08 * (f.mass || 0));
      const expectSink = f.mesh.scale.y * sinkFrac;
      if (Math.abs((f.sink || 0) - expectSink) > 1e-9) out.sinkBad += 1;
      out.sinkMin = Math.min(out.sinkMin, sinkFrac);
      out.sinkMax = Math.max(out.sinkMax, sinkFrac);
      out.massSum += f.mass || 0;
      out.massMin = Math.min(out.massMin, f.mass || 0);
      out.massMax = Math.max(out.massMax, f.mass || 0);
      if (f.resting) out.resting += 1;
    }
    return out;
  })()`);
  ok(fitA.count === ba.count && fitA.count > 0, '每块碎石都变成持久实体（数量一致）', `${fitA.count}/${ba.count}`);
  ok(fitA.bad === 0, '实体位置无 NaN', `bad=${fitA.bad}`);
  ok(fitA.maxErr < 1e-3, '贴地误差可忽略（不悬空/不陷地）', `maxErr=${fitA.maxErr.toExponential(2)}`);
  ok(fitA.minDot > 0.995, '静止姿态对齐地表法线（斜坡贴合）', `minDot=${fitA.minDot.toFixed(4)}`);
  ok(fitA.resting === fitA.count, '全部进入休眠（resting，逐帧不积算物理）', `${fitA.resting}/${fitA.count}`);
  ok(fitA.sinkBad === 0, '质量→下沉：sink = 半高×min(0.5,0.1+0.08m)', `${fitA.sinkMin.toFixed(2)}–${fitA.sinkMax.toFixed(2)} 半高`);
  ok(Math.abs(fitA.massSum - landedA.massConverted) < 1e-6, '实体质量总和 = 落地质量', `${fitA.massSum.toFixed(3)}`);
  ok(fitA.massMax > fitA.massMin * 3, '碎块质量有分布（大小不一致）', `${fitA.massMin.toFixed(3)}–${fitA.massMax.toFixed(3)} 粘土`);

  const persist = await page.evaluate(`(async () => {
    const before = __game.fragments.items.length;
    await new Promise((r) => setTimeout(r, 2500));
    return { before, after: __game.fragments.items.length };
  })()`);
  ok(persist.after === persist.before, '2.5s 后实体数量不变（无计时消失）', `${persist.before} → ${persist.after}`);
  await page.screenshot(`${SHOTS}e2e_mass_landed.png`);

  /* ---------- 两发之间 reset：单发即占满 160 实体池 ---------- */
  const cleared = await page.evaluate(`(() => {
    __game.reset();
    return {
      items: __game.fragments.items.length,
      flying: __ejecta.debug().flying,
      surface: __game.ledger.get('surface'),
    };
  })()`);
  ok(cleared.items === 0 && cleared.flying === 0, 'reset 清空实体与飞行段（池满后需清场再炸）', `items=${cleared.items}`);
  ok(cleared.surface === 800, 'reset 后账本归位（surface=800）', String(cleared.surface));

  /* ---------- 第二发：power 1（坑更大 → 质量更多） ---------- */
  const b = await page.evaluate(`(() => {
    const d = __game.camera.position.clone().set(-0.85, 0.18, 0.5).normalize();
    __game.cast('boom', d, 1, true);
    return __ejecta.lastBurst;
  })()`);
  ok(b.craterVolume > ba.craterVolume * 1.5, 'power1 坑体积明显更大', `${ba.craterVolume.toFixed(1)} → ${b.craterVolume.toFixed(1)} R³`);
  ok(b.count === ba.count && b.count === 160, '两发都达块数上限（MAX_FRAGMENTS=160），坑越大靠尺寸补质量', `${ba.count} → ${b.count}`);
  ok(b.massTotal > ba.massTotal * 1.5, '坑更大 → 碎块总质量更多', `${ba.massTotal.toFixed(1)} → ${b.massTotal.toFixed(1)} 粘土`);
  ok(
    Math.abs(b.massTotal - b.targetMass) < b.targetMass * 0.05,
    '第二发质量仍守恒（Σ质量 ≈ 1.6 × 坑体积）',
    `${b.massTotal.toFixed(2)} / ${b.targetMass.toFixed(2)}`,
  );
  const ratioA = ba.massTotal / ba.craterVolume;
  const ratioB = b.massTotal / b.craterVolume;
  ok(Math.abs(ratioA - ratioB) / ratioA < 0.06, '两发「质量/坑体积」比值一致（同一物理规则）', `${ratioA.toFixed(3)} vs ${ratioB.toFixed(3)} 粘土/R³`);

  const landedB = await waitFor(async () => {
    const d = await page.evaluate('__ejecta.debug()');
    return d.flying === 0 ? d : null;
  }, 20000);
  ok(!!landedB && landedB.flying === 0, '第二轮碎石全部落地', landedB ? `converted=${landedB.converted}` : '超时');
  ok(
    Math.abs(landedB.massConverted - b.massSpawned) < 1e-6,
    '第二轮落地质量 = 本发放出质量（reset 后质量守恒）',
    `${landedB.massConverted.toFixed(2)} / ${b.massSpawned.toFixed(2)}`,
  );
  const totalItems = await page.evaluate('__game.fragments.items.length');
  ok(totalItems === b.count, '第二轮实体常驻（未合并/未消失）', `${totalItems} 块`);

  /* ---------- 搬运负载：质量越大走得越慢 ---------- */
  const load = await page.evaluate(`(() => {
    const mm = __game.minions.minions[0];
    const stepOf = (mass) => {
      mm.dir.set(0, 1, 0);
      mm.targetDir.set(0.5, 1, 0).normalize();
      mm.carryItem = mass == null ? null : { mass };
      mm.dirBefore = mm.dir.clone();
      __game.minions.move(mm, 1);
      return mm.dirBefore.angleTo(mm.dir);
    };
    const light = stepOf(0.2);
    const empty = stepOf(null);
    const heavy = stepOf(5);
    mm.carryItem = null;
    return { empty, light, heavy };
  })()`);
  ok(load.heavy < load.light && load.light <= load.empty + 1e-9, '负载越重搬得越慢（质量→速度）', `空=${load.empty.toFixed(4)} 轻=${load.light.toFixed(4)} 重=${load.heavy.toFixed(4)} rad/s`);
  ok(load.heavy < load.empty * 0.45, '5 单位重块明显减速（<45% 速度）', `${(load.heavy / load.empty).toFixed(3)}×`);

  /* ---------- 小人真实闭环：拾取 → 记账 → 修补 ---------- */
  const pick0 = await page.evaluate(`(() => {
    const mm = __game.minions.minions[0];
    const f = __game.fragments.claimable().find((x) => x.resting);
    if (!f) return null;
    mm.dir.copy(f.dir).normalize();
    mm.radius = __game.planet.surfaceRadius(mm.dir);
    mm.target = f;
    f.claimed = true;
    mm.air.active = false;
    mm.state = 'fetch';
    mm.timer = 0;
    return {
      mass: f.mass,
      orbit: __game.ledger.get('orbit'),
      carrying: __game.ledger.get('carrying'),
      items: __game.fragments.items.length,
    };
  })()`);
  ok(!!pick0 && pick0.mass > 0, '挑到一块可搬运的碎石', pick0 ? `mass=${pick0.mass.toFixed(3)}` : '无');

  const collected = await waitFor(async () => {
    const st = await page.evaluate(`(() => {
      const mm = __game.minions.minions[0];
      return {
        carrying: __game.ledger.get('carrying'),
        orbit: __game.ledger.get('orbit'),
        state: mm.state,
        carryMass: mm.carryItem ? mm.carryItem.mass : null,
        items: __game.fragments.items.length,
      };
    })()`);
    return st.carryMass != null ? st : null;
  }, 8000);
  ok(!!collected, '小人拾起碎石（collect）', collected ? `state=${collected.state}` : '超时');
  if (collected) {
    ok(Math.abs(collected.carryMass - pick0.mass) < 1e-9, '携带质量 = 实体质量（原样保存）', `${collected.carryMass.toFixed(3)}`);
    ok(
      Math.abs(pick0.orbit - collected.orbit - pick0.mass) < 1e-6 && Math.abs(collected.carrying - pick0.carrying - pick0.mass) < 1e-6,
      'orbit → carrying 按质量转移（pick(mass)）',
      `orbit -${(pick0.orbit - collected.orbit).toFixed(3)} / carrying +${(collected.carrying - pick0.carrying).toFixed(3)}`,
    );
    const afterRemove = await waitFor(async () => {
      const n = await page.evaluate('__game.fragments.items.length');
      return n === pick0.items - 1 ? n : null;
    }, 3000);
    ok(afterRemove === pick0.items - 1, '被拾取的实体从地面移除', `${pick0.items} → ${afterRemove}`);
  }

  const deposit0 = await page.evaluate(`(() => {
    const mm = __game.minions.minions[0];
    const c = __game.minions.nearestCrater(mm, __game.craters);
    if (!c || !mm.carryItem) return null;
    window.__testCrater = c; // 坑可能被填平移除，保留引用读最终深度
    mm.dir.copy(c.dir).normalize();
    mm.radius = __game.planet.surfaceRadius(mm.dir);
    mm.repairSpot = __game.minions._repairSpot(c);
    mm.targetDir.copy(mm.repairSpot);
    mm.state = 'carry';
    return {
      mass: mm.carryItem.mass,
      carrying: __game.ledger.get('carrying'),
      solid: __game.ledger.get('solid'),
      eco: document.querySelector('#eco-val') ? Number(document.querySelector('#eco-val').textContent) : 0,
      craters: __game.craters.length,
      depth: c.depth,
      items: __game.fragments.items.length,
    };
  })()`);
  ok(!!deposit0, '找到待修补的缺口（走 carry → 修补路径）');

  if (deposit0) {
    const repaired = await waitFor(async () => {
      const st = await page.evaluate(`(() => {
        const mm = __game.minions.minions[0];
        return {
          carrying: __game.ledger.get('carrying'),
          solid: __game.ledger.get('solid'),
          state: mm.state,
          ecoText: Number(document.querySelector('#eco-val').textContent),
          craters: __game.craters.length,
          total: __game.ledger.total(),
          depth: window.__testCrater ? window.__testCrater.depth : null,
          items: __game.fragments.items.length,
        };
      })()`);
      return st.carrying < 1e-6 && st.state === 'cheer' ? st : null;
    }, 10000);
    ok(!!repaired, '小人把土块补进缺口（place(mass)）', repaired ? `state=${repaired.state}` : '超时');
    if (repaired) {
      ok(Math.abs(repaired.solid - deposit0.solid - deposit0.mass) < 1e-6, 'carrying → solid 按质量转移', `+${(repaired.solid - deposit0.solid).toFixed(3)} 粘土`);
      ok(
        repaired.depth < deposit0.depth - 1e-9,
        '缺口深度下降（一块土只填一部分，深坑要多趟）',
        `${deposit0.depth.toFixed(4)} → ${repaired.depth.toFixed(4)}（Δ=${(deposit0.depth - repaired.depth).toExponential(2)}）`,
      );
      ok(repaired.craters === deposit0.craters || repaired.craters === deposit0.craters - 1, '坑填平才移除（未平则保留）', `${deposit0.craters} → ${repaired.craters}`);
      ok(repaired.items === deposit0.items + 1, '实体数：搬起 −1、补坑留下修复块 +1（总数回到搬起前）', `${deposit0.items} → ${repaired.items}`);
      ok(repaired.ecoText > 0, 'ECO 上升（修补反馈）', String(repaired.ecoText));
      ok(Math.abs(repaired.total - 1000) < 0.01, '五池总量守恒（=1000）', repaired.total.toFixed(4));
    }
  }

  const hudNow = await page.evaluate(`(() => ({
    surface: __game.ledger.get('surface'),
    text: document.querySelector('#clay-val').textContent,
  }))()`);
  ok(hudNow.text === String(Math.round(hudNow.surface)), 'HUD clay 全程与账本同步', `${hudNow.text}=${hudNow.surface}`);

  /* ---------- reset ---------- */
  const reset = await page.evaluate(`(() => {
    __game.reset();
    return {
      ...__ejecta.debug(),
      items: __game.fragments.items.length,
      surface: __game.ledger.get('surface'),
      total: __game.ledger.total(),
    };
  })()`);
  ok(reset.flying === 0 && reset.massConverted === 0, 'reset 后飞行段清空');
  ok(reset.items === 0, 'reset 后持久实体清空');
  ok(reset.surface === 800 && Math.abs(reset.total - 1000) < 0.01, 'reset 后账本归位', `surface=${reset.surface} total=${reset.total}`);

  ok(page.exceptions.length === 0, '页面无未捕获异常', String(page.exceptions.length));

  console.log(`EJECTA_E2E_${fail ? 'FAIL' : 'OK'} pass=${pass} fail=${fail}`);
} catch (err) {
  console.error('EJECTA_E2E_ERROR', (err && err.stack) || err);
  fail += 1;
} finally {
  try {
    await edge.close();
  } catch {
    /* ignore */
  }
  if (server) server.kill();
}

process.exit(fail ? 1 : 0);
