/**
 * 高度场 → 顶点位置 / 法线的纯数学实现（无 three 依赖、无 DOM 依赖）。
 *
 * 主线程 Planet 的本地回退路径与 Web Worker 重建路径共用这一份实现，
 * 保证两条路径算出的位置/法线逐位一致，接缝自检结果不受执行位置影响。
 *
 * 邻域约定与 POC-1 相同：
 *  - 法线 = 南差 × 东差（外法线），极点/退化处回退径向；
 *  - 经度接缝两侧是重复顶点：col 0 与 col SEGMENTS 共用 (row,1)/(row,SEGMENTS-1) 的高度；
 *  - 邻域高度全部现取自高度场，与 chunk 重建先后顺序无关。
 */

/**
 * 计算 (row, col) 顶点法线，写入 out[o..o+2]。
 * @param {Float32Array} dirs   单位方向场（每顶点 3 个 float）
 * @param {Float32Array} heights 高度场（每顶点 1 个 float）
 * @param {{SEGMENTS:number,RINGS:number,COLS:number,ROWS:number,RADIUS:number}} P
 * @param {ArrayLike<number>} out 输出（长度 ≥ o+3）
 */
export function normalAt(dirs, heights, P, row, col, out, o) {
  const SEG = P.SEGMENTS;
  const RINGS = P.RINGS;
  const COLS = P.COLS;
  const R = P.RADIUS;

  const cR = col === SEG ? 1 : col + 1;
  const cL = col === 0 ? SEG - 1 : col - 1;
  const rU = row === 0 ? 1 : row - 1;
  const rD = row === RINGS ? RINGS - 1 : row + 1;

  const iR = row * COLS + cR;
  const iL = row * COLS + cL;
  const iU = rU * COLS + col;
  const iD = rD * COLS + col;

  const rR = R + heights[iR];
  const rL = R + heights[iL];
  const rUu = R + heights[iU];
  const rDd = R + heights[iD];

  // 东差 E = P(东) - P(西)（包经线接缝）
  const ex = dirs[iR * 3] * rR - dirs[iL * 3] * rL;
  const ey = dirs[iR * 3 + 1] * rR - dirs[iL * 3 + 1] * rL;
  const ez = dirs[iR * 3 + 2] * rR - dirs[iL * 3 + 2] * rL;
  // 南差 S = P(南) - P(北)（极点行单侧取样）
  const sx = dirs[iD * 3] * rDd - dirs[iU * 3] * rUu;
  const sy = dirs[iD * 3 + 1] * rDd - dirs[iU * 3 + 1] * rUu;
  const sz = dirs[iD * 3 + 2] * rDd - dirs[iU * 3 + 2] * rUu;

  // out = S × E（与 three 的 crossVectors(_pc, _pa) 运算顺序一致）
  let x = sy * ez - sz * ey;
  let y = sz * ex - sx * ez;
  let z = sx * ey - sy * ex;

  const i = row * COLS + col;
  const lenSq = x * x + y * y + z * z;
  if (lenSq < 1e-16) {
    out[o] = dirs[i * 3]; // 极点/退化：径向
    out[o + 1] = dirs[i * 3 + 1];
    out[o + 2] = dirs[i * 3 + 2];
    return;
  }
  const inv = 1 / Math.sqrt(lenSq);
  x *= inv;
  y *= inv;
  z *= inv;
  if (x * dirs[i * 3] + y * dirs[i * 3 + 1] + z * dirs[i * 3 + 2] < 0) {
    x = -x;
    y = -y;
    z = -z;
  }
  out[o] = x;
  out[o + 1] = y;
  out[o + 2] = z;
}

/** 单 chunk 数据块长度（float 数）：(ROWS_PER_CHUNK+1) × (COLS_PER_CHUNK+1) × 3 */
export function chunkBlockSize(P) {
  return (P.ROWS_PER_CHUNK + 1) * (P.COLS_PER_CHUNK + 1) * 3;
}

/**
 * 生成单个 12° chunk 的位置块与法线块（行主序，含与相邻 chunk 共享的边界行列）。
 * 输出为紧凑块（每行 COLS_PER_CHUNK+1 个顶点），由调用方写入几何缓冲。
 */
export function buildChunk(dirs, heights, P, chunkId, outPos, outNor) {
  const iy = (chunkId / P.CHUNK_X) | 0;
  const ix = chunkId - iy * P.CHUNK_X;
  const r0 = iy * P.ROWS_PER_CHUNK;
  const c0 = ix * P.COLS_PER_CHUNK;
  const rowEnd = r0 + P.ROWS_PER_CHUNK;
  const colEnd = c0 + P.COLS_PER_CHUNK;
  let o = 0;
  for (let row = r0; row <= rowEnd; row++) {
    for (let col = c0; col <= colEnd; col++) {
      const i = row * P.COLS + col;
      const r = P.RADIUS + heights[i];
      outPos[o] = dirs[i * 3] * r;
      outPos[o + 1] = dirs[i * 3 + 1] * r;
      outPos[o + 2] = dirs[i * 3 + 2] * r;
      normalAt(dirs, heights, P, row, col, outNor, o);
      o += 3;
    }
  }
}
