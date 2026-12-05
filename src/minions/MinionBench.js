import * as THREE from 'three';

/**
 * W4 小人 / 碎片性能基准：?bench=minions[&n=20&frag=30]
 *  基线：默认人口空场景采样 2.2s
 *  压测：setPopulation(n) + 维持 frag 个轨道碎片（surface→orbit 记账）+ 周期冲击（布偶/爬起），采样 5.2s
 *  判据：fps 降幅 ≤15%；人口默认 20（底线 30，可 &n=30）
 *
 * 本文件属于小人模块，由 bench/Bench.js 仅做入口分发，避免压测逻辑外溢。
 */

const sortedCopy = (arr) => arr.filter(Number.isFinite).slice().sort((a, b) => a - b);
const round = (x, d = 3) => Number((x || 0).toFixed(d));

export function runMinionsBench(game, params) {
  const result = {
    mode: 'minions',
    startedAt: new Date().toISOString(),
    errors: [],
    done: false,
  };

  window.addEventListener('error', (e) => {
    if (result.errors.length < 20) result.errors.push(String(e.message || e));
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    if (result.errors.length < 20) result.errors.push(String((r && r.message) || r));
  });

  try {
    const gl = game.renderer.getContext();
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    result.renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    result.webgl2 = game.renderer.capabilities.isWebGL2;
  } catch {
    result.renderer = 'n/a';
  }
  result.ua = navigator.userAgent;

  const n = Math.max(1, Math.min(30, parseInt(params.get('n') || '20', 10) || 20));
  const fragTarget = Math.max(0, Math.min(60, parseInt(params.get('frag') || '30', 10) || 0));
  result.populationTarget = n;
  result.fragmentsTarget = fragTarget;

  const overlay = document.createElement('div');
  overlay.id = 'bench-overlay';
  overlay.style.cssText =
    'position:fixed;left:8px;top:8px;z-index:9999;max-width:72vw;max-height:82vh;overflow:auto;' +
    'background:rgba(4,10,16,.82);color:#9fe7ff;font:12px/1.5 Consolas,monospace;' +
    'padding:10px 12px;border-radius:8px;white-space:pre-wrap;pointer-events:none';
  document.body.appendChild(overlay);
  const line = (s) => {
    overlay.textContent = s;
  };

  const sample = (ms) =>
    new Promise((resolve) => {
      const deltas = [];
      let last = performance.now();
      const t0 = last;
      const step = (now) => {
        deltas.push(Math.max(0, now - last));
        last = now;
        if (now - t0 < ms) requestAnimationFrame(step);
        else resolve(deltas.slice(2)); // 剔除前 2 帧预热
      };
      requestAnimationFrame(step);
    });

  const stats = (arr) => {
    const s = sortedCopy(arr);
    const avg = s.length ? s.reduce((a, b) => a + b, 0) / s.length : 0;
    const p95 = s.length ? s[Math.min(s.length - 1, Math.floor(0.95 * (s.length - 1)))] : 0;
    return {
      samples: s.length,
      avgMs: round(avg),
      p95Ms: round(p95),
      avgFps: round(avg > 0 ? 1000 / avg : 0, 1),
      p5Fps: round(p95 > 0 ? 1000 / p95 : 0, 1),
    };
  };

  const randomDir = () =>
    new THREE.Vector3(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize();

  // 碎片供款：surface → orbit（基准页专用，五池总量保持 1000）
  let orbitFunded = 0;
  const topUp = () => {
    if (!fragTarget) return;
    const need = fragTarget - game.fragments.items.length;
    if (need <= 0) return;
    let moved = 0;
    for (const pool of ['surface', 'solid', 'core']) {
      if (moved >= need) break;
      const take = Math.min(need - moved, game.ledger.get(pool));
      // 6.5 C：基准供款也走唯一记账入口 transfer
      if (take > 0 && game.ledger.transfer(pool, 'orbit', take)) moved += take;
    }
    orbitFunded += moved;
    let left = moved;
    while (left > 0) {
      const k = Math.min(6, left);
      game.fragments.spawn(randomDir(), k);
      left -= k;
    }
  };

  (async () => {
    line('BENCH minions\n基线采样（默认人口 / 0 碎片）…');
    await new Promise((r) => setTimeout(r, 900));
    const baseline = stats(await sample(2200));

    game.minions.setPopulation(n);
    topUp();
    const topTimer = setInterval(topUp, 600);
    // 对准随机小人的方向触发冲击，保证压测期间确有布偶 / 爬起
    const hitTimer = setInterval(() => {
      const list = game.minions.minions;
      if (!list.length) return;
      const m = list[Math.floor(Math.random() * list.length)];
      game.minions.onImpact(m.dir.clone(), 0.8);
    }, 2400);

    await new Promise((r) => setTimeout(r, 1000)); // 预热
    line(`BENCH minions\n压测 ${n} 小人 + ${fragTarget} 碎片…`);
    const stress = stats(await sample(5200));
    clearInterval(topTimer);
    clearInterval(hitTimer);

    const dropPct = baseline.avgFps > 0 ? (1 - stress.avgFps / baseline.avgFps) * 100 : 0;
    let carryVisuals = 0;
    let flying = 0;
    for (const m of game.minions.minions) {
      if (m.carry) carryVisuals++;
      if (m.air.active) flying++;
    }

    result.minions = {
      population: game.minions.minions.length,
      populationTarget: n,
      fragmentsTarget: fragTarget,
      fragmentsNow: game.fragments.items.length,
      baseline,
      stress,
      fpsDropPct: round(Math.max(0, dropPct), 2),
      dropPass: dropPct <= 15,
      poses: game.minions.poseCounts(),
      carryingPool: game.ledger.get('carrying'),
      carryVisuals,
      flying,
      drawCalls: game.renderer.info.render.calls,
      triangles: game.renderer.info.render.triangles,
      orbitPool: game.ledger.get('orbit'),
      orbitFunded,
    };
    result.ledgerEnd = { ...game.ledger.pools, total: game.ledger.total() };
    result.balanced = Math.abs(result.ledgerEnd.total - 1000) < 0.01;
    result.finishedAt = new Date().toISOString();
    result.done = true;
    window.__benchResult = result;
    document.title = 'BENCH_DONE';
    line(JSON.stringify(result, null, 2));
  })();

  return result;
}
