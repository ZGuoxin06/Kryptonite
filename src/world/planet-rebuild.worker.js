/**
 * chunk 重建 Worker（module worker）：在后台完成单个 12° chunk 的
 * 顶点位置/法线计算，结果以 Transferable 回传，主线程只做缓冲应用。
 *
 * 协议（主 → Worker）：
 *   init         { P, dirs }                 初始化常量与方向场（一次）
 *   heights      { idx, vals }               增量高度同步（每次 deform 后）
 *   heights-full { heights }                 全量高度重置（reset 后）
 *   rebuild      { id }                      请求重建某个 chunk
 *   recycle      { pos, nor }                归还结果缓冲（ArrayBuffer），避免每帧新分配
 * Worker → 主：
 *   built        { id, ms, pos, nor }        计算完成（pos/nor 为 Float32Array 块）
 *   error        { message }                 单次计算异常（主线程会降级回退）
 */
import { buildChunk, chunkBlockSize } from './chunkMath.js';

let P = null;
let dirs = null;
let heights = null;
let blockSize = 0;
const pool = [];

function take() {
  return pool.pop() || new Float32Array(blockSize);
}

self.onmessage = (ev) => {
  const m = ev.data;
  if (!m) return;

  if (m.type === 'init') {
    P = m.P;
    dirs = m.dirs;
    // 主线程会带上初始高度场；缺失时退回全 0（仅兼容旧协议）
    heights = m.heights || new Float32Array(P.COLS * P.ROWS);
    blockSize = chunkBlockSize(P);
    return;
  }
  if (!P) return;

  if (m.type === 'heights') {
    const idx = m.idx;
    const vals = m.vals;
    for (let k = 0; k < idx.length; k++) heights[idx[k]] = vals[k];
    return;
  }
  if (m.type === 'heights-full') {
    heights = m.heights;
    return;
  }
  if (m.type === 'recycle') {
    pool.push(new Float32Array(m.pos), new Float32Array(m.nor));
    return;
  }
  if (m.type === 'rebuild') {
    const pos = take();
    const nor = take();
    try {
      const t0 = performance.now();
      buildChunk(dirs, heights, P, m.id, pos, nor);
      const ms = performance.now() - t0;
      self.postMessage({ type: 'built', id: m.id, ms, pos, nor }, [pos.buffer, nor.buffer]);
    } catch (err) {
      // 归还半成品缓冲，避免池子被持续抽干
      pool.push(pos, nor);
      self.postMessage({ type: 'error', message: String((err && err.message) || err) });
    }
  }
};
