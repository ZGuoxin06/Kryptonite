import * as THREE from 'three';
import { SHEAR } from '../core/config.js';
import { shearProfile } from '../core/shear.js';
import { runMinionsBench } from '../minions/MinionBench.js';

/**
 * 基准模式：打开 `index.html?bench=stack200`（数字可调，默认 200）。
 *
 * 以 60ms 间隔（与 STACK_INTERVAL 一致）自动连续堆土，期间采样：
 *  - 帧间隔（rAF）→ 帧率
 *  - 每个 chunk 重建耗时（Planet.stats）→ p50 / p95 / 最大值 / 超 3ms 次数
 *    其中 POC-1.5 起拆成两段：Worker 内计算（compute）与主线程缓冲应用（apply）
 *  - 点击 → 点击点所在 chunk 重建完成延迟 → p50 / p95 / 超 100ms 次数
 *  - 经度接缝位置差与法线夹角（Planet.checkSeams）
 * 结束后把结果写入 window.__benchResult，顶部 overlay 显示 JSON，
 * 供 tools/bench-cdp.mjs 无头采集。仅基准页生效，不影响正常游戏。
 */
export function maybeStartBench(game) {
  const params = new URLSearchParams(location.search);
  const mode = params.get('bench');
  if (!mode) return null;

  if (mode === 'shear') return runShearBench(game);
  if (mode === 'minions') return runMinionsBench(game, params);

  let count = 200;
  const m = /^stack(\d+)$/.exec(mode);
  if (m) count = Math.max(1, parseInt(m[1], 10));
  return runStackBench(game, count);
}

function percentiles(sorted) {
  return {
    p50: sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(0.5 * (sorted.length - 1)))] : 0,
    p95: sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(0.95 * (sorted.length - 1)))] : 0,
    max: sorted.length ? sorted[sorted.length - 1] : 0,
  };
}

const sortedCopy = (arr) => arr.filter(Number.isFinite).slice().sort((a, b) => a - b);
const round = (x, d = 3) => Number((x || 0).toFixed(d));

/**
 * POC-2 剪切响应基准：?bench=shear
 *  - 慢压 0.05 R/s / 粘弹 0.30 / 快击 2.0，单次形变峰值（高度场 max|Δh|）→ 深度比
 *  - 快击泛白：同步 opacity、下一帧 opacity、归零耗时（≤0.6s）
 */
function runShearBench(game) {
  const result = {
    mode: 'shear',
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

  const planet = game.planet;

  // 选一个正对相机的顶点，保证泛白贴片落在可见面
  const camLocal = game.camera.position.clone().applyQuaternion(game.world.quaternion.clone().invert()).normalize();
  let bestDot = -2;
  let bestI = 0;
  for (let i = 0; i < planet.count; i++) {
    const dot =
      camLocal.x * planet.dirs[i * 3] + camLocal.y * planet.dirs[i * 3 + 1] + camLocal.z * planet.dirs[i * 3 + 2];
    if (dot > bestDot) {
      bestDot = dot;
      bestI = i;
    }
  }
  const localDir = new THREE.Vector3().fromArray(planet.dirs, bestI * 3).normalize();
  const worldDir = () => localDir.clone().applyQuaternion(game.world.quaternion);

  function measure(rate) {
    game.reset();
    const at = performance.now();
    game.stack(worldDir(), rate);
    let peak = 0;
    const h = planet.heights;
    for (let i = 0; i < planet.count; i++) {
      const v = Math.abs(h[i]);
      if (v > peak) peak = v;
    }
    const prof = shearProfile(rate);
    return {
      rate,
      state: prof.state,
      peak: round(peak, 4),
      center: round(Math.abs(h[bestI]), 4),
      at,
    };
  }

  line('BENCH shear\n慢压 → 快击…');
  const slowProbe = measure(0.05);
  const midProbe = measure(0.3);
  const fastProbe = measure(2.0);
  const fastAt = fastProbe.at;

  // 快击后同步读取：应为当帧可见
  const flash = planet.flash;
  const immediate = { opacity: round(flash.opacity, 3), visible: flash.mesh.visible };
  const ratio = fastProbe.peak > 0 ? slowProbe.peak / fastProbe.peak : 0;

  const waitFlash = new Promise((resolve) => {
    let frames = 0;
    let after1 = null;
    const step = () => {
      const op = planet.flash.opacity;
      if (frames === 0) after1 = op;
      if (op <= 0) {
        resolve({ after1, recoverAt: performance.now() });
        return;
      }
      if (performance.now() - fastAt > 1200) {
        resolve({ after1, recoverAt: null });
        return;
      }
      frames++;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });

  waitFlash.then(({ after1, recoverAt }) => {
    const settle = () => {
      if (planet.pendingCount() > 0 && performance.now() - fastAt < 3000) {
        setTimeout(settle, 100);
        return;
      }
      const recoverMs = recoverAt == null ? null : round(recoverAt - fastAt, 1);
      result.shear = {
        params: {
          low: SHEAR.low,
          high: SHEAR.high,
          slowDepth: SHEAR.slowDepth,
          fastDepth: SHEAR.fastDepth,
          decay: SHEAR.flashDecay,
        },
        probes: [slowProbe, midProbe, fastProbe].map((p) => ({
          rate: p.rate,
          state: p.state,
          peak: p.peak,
          center: p.center,
        })),
        slowDepth: slowProbe.peak,
        fastDepth: fastProbe.peak,
        depthRatio: round(ratio, 2),
        depthPass: ratio >= 4,
        flash: {
          immediateOpacity: immediate.opacity,
          visibleImmediately: immediate.visible && immediate.opacity > 0,
          after1FrameOpacity: after1 == null ? null : round(after1, 3),
          visibleWithin1Frame: after1 != null && after1 > 0,
          recoverMs,
          recoveredWithin600ms: recoverMs != null && recoverMs <= 600,
        },
      };
      result.ledgerEnd = { ...game.ledger.pools, total: game.ledger.total() };
      result.balanced = Math.abs(result.ledgerEnd.total - 1000) < 0.01;
      result.pendingLeft = planet.pendingCount();
      result.seams = planet.checkSeams();
      result.finishedAt = new Date().toISOString();
      result.done = true;
      window.__benchResult = result;
      document.title = 'BENCH_DONE';
      line(JSON.stringify(result, null, 2));
    };
    settle();
  });

  return result;
}

function runStackBench(game, count) {
  const result = {
    mode: `stack${count}`,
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

  // 基准专用：从 surface 划转一部分到 core，保证连续堆土不被初始土核（140）打断。
  // 五池总量仍守恒（1000），只在本基准页生效。
  const deficit = count + 10 - game.ledger.get('core');
  if (deficit > 0) {
    // 6.5 C：基准也只能走唯一记账入口 transfer，不直接改 pools
    const moved = Math.min(deficit, game.ledger.get('surface'));
    if (moved > 0) game.ledger.transfer('surface', 'core', moved);
  }
  result.ledgerStart = { ...game.ledger.pools, total: game.ledger.total() };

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

  // 帧间隔采样
  let sampling = true;
  let lastT = performance.now();
  const frames = result.frames = [];
  const tick = (now) => {
    if (!sampling) return;
    if (frames.length < 20000) frames.push(Math.max(0, now - lastT));
    lastT = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  let stacked = 0;
  const local = new THREE.Vector3();
  const worldDir = new THREE.Vector3();
  const golden = Math.PI * (3 - Math.sqrt(5));

  line(`BENCH ${result.mode}\n渲染器: ${result.renderer}\n准备堆土…`);

  const timer = setInterval(() => {
    // 黄金角螺旋均匀铺开，避免全堆在同一点早早撞上 MAX_HEIGHT，堆土分布更接近真实游玩
    const y = 1 - (2 * (stacked + 0.5)) / count;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = golden * stacked;
    local.set(Math.cos(a) * r, y, Math.sin(a) * r).normalize();
    worldDir.copy(local).applyQuaternion(game.world.quaternion);
    game.stack(worldDir);
    stacked++;
    if (stacked < count) {
      line(`BENCH ${result.mode}\n渲染器: ${result.renderer}\n堆土 ${stacked}/${count}  采样帧 ${frames.length}`);
    }
    if (stacked >= count) {
      clearInterval(timer);
      finish();
    }
  }, 60);

  function finish() {
    line(`BENCH ${result.mode}\n堆土完成 ${stacked}/${count}，等待 1.2s 稳定…`);
    setTimeout(() => {
      sampling = false;
      const planet = game.planet;
      const st = planet.stats;

      const frameSorted = sortedCopy(frames.slice(10));
      const frameStats = percentiles(frameSorted);
      const avgMs = frameSorted.length
        ? frameSorted.reduce((s, x) => s + x, 0) / frameSorted.length
        : 0;

      const chunkSorted = sortedCopy(st.chunkMs);
      const chunkStats = percentiles(chunkSorted);
      const applySorted = sortedCopy(st.applyMs || []);
      const applyStats = percentiles(applySorted);

      // 按时间顺序剔除前 2 次预热采样（启动期 shader 编译 / 首帧 GC 干扰，不代表稳态手感）。
      // 注意不能先排序再 slice：那会剔掉最快的两个样本，而真正该剔的是最先发生的。
      const clickRaw = st.clickLatencyMs.slice();
      const warmupMs = clickRaw.splice(0, 2);
      const clickSorted = sortedCopy(clickRaw);
      const clickStats = percentiles(clickSorted);

      result.frames = {
        sampled: frameSorted.length,
        msP50: round(frameStats.p50),
        msP95: round(frameStats.p95),
        msMax: round(frameStats.max),
      };
      result.fps = {
        avg: round(avgMs > 0 ? 1000 / avgMs : 0, 1),
        p5: round(frameStats.p95 > 0 ? 1000 / frameStats.p95 : 0, 1),
      };
      result.chunks = {
        count: st.chunksRebuilt,
        msP50: round(chunkStats.p50, 4),
        msP95: round(chunkStats.p95, 4),
        msMax: round(chunkStats.max, 4),
        over3ms: st.overBudget,
        uploadSegments: st.uploadSegments,
      };
      // POC-1.5：重建路径与两段耗时（Worker 内计算 / 主线程缓冲应用）
      result.worker = {
        mode: planet.rebuildMode, // 'worker' | 'main'
        fallbacks: st.workerFallbacks || 0,
        compute: {
          p50: round(chunkStats.p50, 4),
          p95: round(chunkStats.p95, 4),
          max: round(chunkStats.max, 4),
          over3ms: st.overBudget,
        },
        apply: {
          n: applySorted.length,
          p50: round(applyStats.p50, 4),
          p95: round(applyStats.p95, 4),
          max: round(applyStats.max, 4),
        },
      };
      result.pendingLeft = planet.pendingCount();
      result.clickLatency = {
        samples: clickSorted.length,
        warmupExcluded: 2,
        warmupMs: warmupMs.map((x) => round(x, 1)),
        firstSamplesMs: st.clickLatencyMs.slice(0, 6).map((x) => round(x, 1)),
        msP50: round(clickStats.p50),
        msP95: round(clickStats.p95),
        msMax: round(clickStats.max),
        over100ms: clickSorted.filter((x) => x > 100).length,
      };
      result.seams = planet.checkSeams();
      result.dirtyLeft = planet.dirty.size;
      result.ledgerEnd = { ...game.ledger.pools, total: game.ledger.total() };
      result.balanced = Math.abs(result.ledgerEnd.total - 1000) < 0.01;
      result.degradedFrames = st.degradedFrames;
      result.finishedAt = new Date().toISOString();
      result.done = true;

      window.__benchResult = result;
      document.title = 'BENCH_DONE';
      line(JSON.stringify(result, null, 2));
    }, 1200);
  }

  return result;
}
