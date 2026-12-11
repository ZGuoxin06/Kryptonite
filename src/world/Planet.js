import * as THREE from 'three';
import { MIN_HEIGHT, PLANET_RADIUS, RINGS, SEGMENTS, SELF_HEAL, SHEAR, SURFACE_CRUST } from '../core/config.js';
import { buildChunk, chunkBlockSize, normalAt } from './chunkMath.js';
import { createClayTexture } from './clayMaterial.js';
import { applyEarthSurface } from './earthSurface.js';

/**
 * 星球：低模球体 + 球面高度场 + 12° chunk 增量重建。
 *
 * 与 docs/game-spec.html 对齐：
 *  - chunk.angle = 12°（30 经度 × 15 纬度 = 450 个 chunk）
 *  - 单 chunk 重建预算 3ms，每帧最多重建 2 个（平均帧率 < 45fps 时降为 1 个/帧）
 *  - 顶点位置与法线全部由高度场推导；形变只标脏受影响 chunk，
 *    按行做 bufferSubData 增量上传（three r170 的 addUpdateRange）
 *  - 法线由同一高度场与共享邻域推导，chunk 边缘与经度接缝两侧完全一致，无可见接缝
 *
 * POC-1.5：单 chunk 的顶点/法线计算迁到 Web Worker（src/world/planet-rebuild.worker.js），
 * 主线程只负责把回传的数据块写入 BufferAttribute 并声明增量上传。
 * 不能建 Worker、Worker 报错或超时挂起时自动降级为主线程重建（行为与结果一致）。
 */
export const CHUNK_ANGLE_DEG = 12;
const CHUNK_X = Math.round(360 / CHUNK_ANGLE_DEG); // 30
const CHUNK_Y = Math.round(180 / CHUNK_ANGLE_DEG); // 15
const COLS = SEGMENTS + 1;
const ROWS = RINGS + 1;
const COLS_PER_CHUNK = SEGMENTS / CHUNK_X; // 6
const ROWS_PER_CHUNK = RINGS / CHUNK_Y; // 8

export const REBUILD_BUDGET_MS = 3;
export const MAX_CHUNKS_PER_FRAME = 2;

// Worker 派发任务后超过该时长未回传，视为挂起，降级主线程（正常计算 <1ms）
const WORKER_TIMEOUT_MS = 2500;

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const TAU = Math.PI * 2;

/**
 * 挖掘剖面：平底 + 连续陡壁（t = 角距 / reach，0 = 坑心，1 = 坑沿）。
 *
 * 坑底是平台（好让坑看起来是"挖出来的"而不是奶油碗），坑壁陡但**连续**。
 * 早期版本把坡度量化成 8 级硬台阶（Math.round(smooth*8)/8）想要"有棱有角"，
 * 但 600×360 的网格上一级台阶只有 2~3 个顶点宽，台阶边界在相邻行落在不同列上，
 * 渲染出来就是满屏的逐顶点锯齿/梳齿纹（挖坑、slash、boom 都会出现）。
 * 现在改成连续的 smoothstep 陡壁：坑壁依旧明显，但每个顶点都在同一条光滑曲线上。
 */
const DIG_FLOOR = 0.52; // 坑底平台占 reach 的比例
function digProfile(t) {
  if (t <= DIG_FLOOR) return 1;
  const s = 1 - (t - DIG_FLOOR) / (1 - DIG_FLOOR); // 1 → 0
  return s * s * (3 - 2 * s);
}

// 复用临时向量，避免每次形变/采样时分配
const _dir = new THREE.Vector3();
const _zAxis = new THREE.Vector3(0, 0, 1);
const _sampleDir = new THREE.Vector3();
const _nDir = new THREE.Vector3();
const _t1 = new THREE.Vector3();
const _t2 = new THREE.Vector3();
const _pA = new THREE.Vector3();
const _pB = new THREE.Vector3();
const _pC = new THREE.Vector3();
const _pD = new THREE.Vector3();
const _e = new THREE.Vector3();
const _s = new THREE.Vector3();

export class Planet {
  constructor() {
    this.group = new THREE.Group();

    this.geometry = new THREE.SphereGeometry(PLANET_RADIUS, SEGMENTS, RINGS);
    const pos = this.geometry.attributes.position;
    this.count = pos.count;
    this.heights = new Float32Array(this.count);
    this.dirs = new Float32Array(this.count * 3);
    this.rowTheta = new Float32Array(ROWS);
    this.vertexChunk = new Uint16Array(this.count);
    this.chunkCenter = new Float32Array(CHUNK_X * CHUNK_Y * 3);

    // 主线程与 Worker 共用的几何参数
    this.P = {
      SEGMENTS,
      RINGS,
      COLS,
      ROWS,
      RADIUS: PLANET_RADIUS,
      CHUNK_X,
      CHUNK_Y,
      COLS_PER_CHUNK,
      ROWS_PER_CHUNK,
    };

    if (!Number.isInteger(COLS_PER_CHUNK) || !Number.isInteger(ROWS_PER_CHUNK)) {
      console.warn('[planet] SEGMENTS/RINGS 与 12° chunk 网格不对齐：', SEGMENTS, RINGS);
    }

    const v = new THREE.Vector3();
    for (let i = 0; i < this.count; i++) {
      v.fromBufferAttribute(pos, i).normalize();
      this.dirs[i * 3] = v.x;
      this.dirs[i * 3 + 1] = v.y;
      this.dirs[i * 3 + 2] = v.z;
      const row = (i / COLS) | 0;
      const col = i - row * COLS;
      const cy = Math.min(CHUNK_Y - 1, Math.floor(row / ROWS_PER_CHUNK));
      const cx = Math.min(CHUNK_X - 1, Math.floor(col / COLS_PER_CHUNK));
      this.vertexChunk[i] = cy * CHUNK_X + cx;
    }

    // 每行极角（纬度方向裁剪用）
    for (let row = 0; row < ROWS; row++) {
      const probe = row * COLS + Math.min(1, SEGMENTS);
      v.fromBufferAttribute(pos, probe).normalize();
      this.rowTheta[row] = Math.acos(clamp(v.y, -1, 1));
    }

    // 每个 chunk 的中心方向（低帧率时按可见性优先重建）
    for (let cy = 0; cy < CHUNK_Y; cy++) {
      for (let cx = 0; cx < CHUNK_X; cx++) {
        const row = Math.min(ROWS - 1, Math.round(cy * ROWS_PER_CHUNK + ROWS_PER_CHUNK / 2));
        const col = Math.min(COLS - 1, Math.round(cx * COLS_PER_CHUNK + COLS_PER_CHUNK / 2));
        const i = row * COLS + col;
        const id = cy * CHUNK_X + cx;
        this.chunkCenter[id * 3] = this.dirs[i * 3];
        this.chunkCenter[id * 3 + 1] = this.dirs[i * 3 + 1];
        this.chunkCenter[id * 3 + 2] = this.dirs[i * 3 + 2];
      }
    }

    // 粘土球不是完美球：低频起伏作为基底高度（reset 时恢复），手团出来的质感
    this.baseHeights = new Float32Array(this.count);
    for (let i = 0; i < this.count; i++) {
      const x = this.dirs[i * 3];
      const y = this.dirs[i * 3 + 1];
      const z = this.dirs[i * 3 + 2];
      const n =
        Math.sin(x * 6.1) * Math.sin(y * 5.3) * Math.sin(z * 6.7) * 0.034 +
        Math.sin(x * 2.3 + z * 1.7) * 0.02 +
        Math.sin(y * 3.1 + x * 1.3) * 0.013;
      const hh = Math.max(MIN_HEIGHT, n);
      this.baseHeights[i] = hh;
      this.heights[i] = hh;
    }

    // 逐顶点「被挖开多少」= 基准高度 - 当前高度，随 chunk 重建一起更新。
    // 坑壁层理用它驱动，而不是拿「到球心的距离」去猜：基底本身有 ±0.07 的起伏，
    // 按距离判会把低洼的完好地表也染成土色，按真实挖深判则只在挖开的地方上色。
    this.dug = new THREE.BufferAttribute(new Float32Array(this.count), 1);
    this.geometry.setAttribute('dug', this.dug);

    // 粘土材质：哑光陶土，程序化贴图 + 凹凸，不加载外部纹理
    const clayMap = createClayTexture();
    const material = new THREE.MeshStandardMaterial({
      map: clayMap,
      bumpMap: clayMap,
      bumpScale: 0.42, // 加强指压/砂砾的明暗起伏，让近景地表更有"捏过"的手感
      roughness: 0.9,
      metalness: 0,
      dithering: true,
    });

    // 挖开的地表按半径画沉积层理：越深越暗、越偏岩灰。
    // 球面贴图只有一个经纬度 UV，坑壁越陡，贴图沿径向被拉伸得越厉害（一道道竖条纹）。
    // 层理是逐片元按「到球心的距离」算的，与 UV 无关，陡壁上依然清晰，
    // 于是把拉伸的条纹盖掉，同时让「挖开了能看进地里」这件事读得出来。
    material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float dug;\nvarying vec3 vObjPos;\nvarying float vDug;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObjPos = position;\nvDug = dug;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vObjPos;
          varying float vDug;
          // 三维值噪声：按物体空间位置取样，坑壁再陡也不会被拉伸
          float krHash(vec3 p) {
            p = fract(p * 0.3183099 + 0.1);
            p *= 17.0;
            return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
          }
          float krNoise(vec3 x) {
            vec3 i = floor(x);
            vec3 f = fract(x);
            f = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(mix(krHash(i), krHash(i + vec3(1, 0, 0)), f.x),
                  mix(krHash(i + vec3(0, 1, 0)), krHash(i + vec3(1, 1, 0)), f.x), f.y),
              mix(mix(krHash(i + vec3(0, 0, 1)), krHash(i + vec3(1, 0, 1)), f.x),
                  mix(krHash(i + vec3(0, 1, 1)), krHash(i + vec3(1, 1, 1)), f.x), f.y),
              f.z);
          }`,
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          {
            // 真实挖深（基准 - 当前），逐片元插值；低于 0.012 视作没动过
            float depth = max(vDug, 0.0);
            float k = smoothstep(0.012, 0.085, depth);
            if (k > 0.0) {
              vec3 nd = normalize(vObjPos);
              // 层带随方位扭曲：两档低频扰动，把同心圆打散成跟着地形走的岩层
              float wob = sin(nd.x * 9.0 + nd.y * 7.0) * 0.6 + sin(nd.z * 11.0 - nd.y * 5.0) * 0.4;
              float wob2 = sin(nd.x * 23.0 - nd.z * 17.0) * 0.5 + sin(nd.y * 29.0 + nd.x * 13.0) * 0.5;
              float dd = depth + wob * 0.045 + wob2 * 0.016;
              float band = sin(dd * 24.0);
              float fine = sin(dd * 67.0 + wob * 2.7);
              // 砂砾颗粒：位置噪声，避免层带光滑得像塑料
              float grain = krNoise(vObjPos * 30.0) - 0.5;
              float lump = krNoise(vObjPos * 7.0) - 0.5;
              vec3 soil = mix(vec3(0.46, 0.36, 0.26), vec3(0.23, 0.21, 0.21), smoothstep(0.05, 2.8, depth));
              vec3 col = soil * (0.88 + 0.10 * band + 0.05 * fine + 0.16 * grain + 0.12 * lump);
              diffuseColor.rgb = mix(diffuseColor.rgb, col, k * 0.94);
            }
          }`,
        );
    };
    material.customProgramCacheKey = () => 'planet-strata';

    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.receiveShadow = true; // 接收碎石在地表投下的影子
    this.mesh.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), PLANET_RADIUS + 1);

    // 大气边缘：菲涅尔渐变（背光面看过去最亮），替代原来一圈均匀的灰雾。
    // 两层薄壳：内层暖橘（接光方向），外层冷蓝（高空散射），加色叠在星球边缘。
    const makeAtmosphere = (radius, color, intensity, power) =>
      new THREE.Mesh(
        new THREE.SphereGeometry(PLANET_RADIUS * radius, 64, 48),
        new THREE.ShaderMaterial({
          uniforms: {
            glowColor: { value: new THREE.Color(color) },
            intensity: { value: intensity },
            power: { value: power },
            // 星球半径 / 本壳半径：把「最亮处」对齐到星球边缘，并让辉光在壳的外沿归零
            inner: { value: 1 / radius },
          },
          vertexShader: `
            varying vec3 vNormal;
            varying vec3 vView;
            void main() {
              vec4 mv = modelViewMatrix * vec4(position, 1.0);
              vNormal = normalize(normalMatrix * normal);
              vView = normalize(-mv.xyz);
              gl_Position = projectionMatrix * mv;
            }
          `,
          fragmentShader: `
            uniform vec3 glowColor;
            uniform float intensity;
            uniform float power;
            uniform float inner;
            varying vec3 vNormal;
            varying vec3 vView;
            void main() {
              // 背面包壳上 |N·V| 在壳的外轮廓处为 0、越往里越大。
              // 旧写法 pow(1-|N·V|, power) 恰好反过来：辉光在壳的外沿最亮，
              // 于是大气渲染成一张带硬边的灰蓝色圆盘（比星球大一圈）。
              // 按「星球边缘处的 |N·V|」归一化：星球边缘 = 1，壳外沿 = 0，边缘自然消隐。
              float d = abs(dot(normalize(vNormal), normalize(vView)));
              float dLimb = sqrt(max(1e-4, 1.0 - inner * inner));
              float f = pow(clamp(d / dLimb, 0.0, 1.0), power);
              gl_FragColor = vec4(glowColor, f * intensity);
              #include <tonemapping_fragment>
              #include <colorspace_fragment>
            }
          `,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.BackSide,
        }),
      );
    const halo = makeAtmosphere(1.035, '#ffb377', 0.6, 1.7);
    const haloOuter = makeAtmosphere(1.09, '#6fb8ff', 0.42, 1.9);

    this.squash = 0;
    this.squashVel = 0;

    // POC-2 打击泛白：单片白色加色圆片，贴在最近顶点上方；立即可见，life 秒内衰减归零
    this.flash = {
      mesh: new THREE.Mesh(
        new THREE.CircleGeometry(0.055, 28),
        new THREE.MeshBasicMaterial({
          color: 0xffffff,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
          toneMapped: false,
        }),
      ),
      t: 0,
      life: SHEAR.flashDecay,
      strength: 0,
      opacity: 0,
    };
    this.flash.mesh.visible = false;
    this.flash.mesh.renderOrder = 4;

    this.dirty = new Set();
    // 星球自愈：被挖过的顶点集合 + 节流计时。只追踪扰动过的顶点，
    // 每帧最多扫 maxPerTick 个，避免 21 万顶点全量遍历和 chunk 队列积压。
    this._heal = {
      pending: new Set(),
      queue: [],
      timer: 0,
      sinceDig: 0,
    };
    this.viewDir = new THREE.Vector3(0, 0, 1);
    this.fpsEma = 60;
    this.stats = {
      chunksRebuilt: 0,
      chunkMs: [], // 单 chunk 计算耗时（Worker 内或主线程回退路径）
      applyMs: [], // 主线程把结果块写入 BufferAttribute 的耗时
      overBudget: 0,
      uploadSegments: 0,
      clickLatencyMs: [],
      degradedFrames: 0,
      workerFallbacks: 0,
    };
    this._latency = null;

    // Worker 结果缓冲的暂存（主线程侧）
    this._scratchPos = new Float32Array(chunkBlockSize(this.P));
    this._scratchNor = new Float32Array(chunkBlockSize(this.P));
    this._norm3 = new Float64Array(3);
    this._worker = null;
    this._workerMode = 'main'; // 'worker' | 'main'
    this._inflight = new Map(); // chunkId -> 派发时间
    this._ready = []; // { id, pos, nor } 已算出、待应用

    this.group.add(this.mesh, halo, haloOuter, this.flash.mesh);
    // 真实地球表面外观：Blue Marble 昼面 + 城市灯光夜面 + 程序化云层。
    // 纯视觉层：几何、高度场、deform/自愈/Worker 等物理路径一概不动。
    this.clouds = applyEarthSurface(this);
    this.rebuildAll(); // 初始全量构建（一次性，主线程）
    this._initWorker(); // 之后的增量重建走 Worker（不可用则保持主线程模式）
  }

  /** 当前重建路径：'worker' | 'main'（基准页会读） */
  get rebuildMode() {
    return this._workerMode;
  }

  /** 尚未完成的 chunk 总数（dirty + 在途 + 待应用），用于基准页确认全部结算 */
  pendingCount() {
    return this.dirty.size + this._inflight.size + this._ready.length;
  }

  /** 尝试启动重建 Worker；任何失败都静默留在主线程模式 */
  _initWorker() {
    try {
      const params = new URLSearchParams(location.search);
      if (params.has('noworker')) return; // 手动回退开关（对照验证用）
    } catch {
      return; // 非浏览器环境：直接主线程
    }
    let worker;
    try {
      worker = new Worker(new URL('./planet-rebuild.worker.js', import.meta.url), { type: 'module' });
    } catch (err) {
      console.warn('[planet] Worker 不可用，回退主线程重建：', err);
      return;
    }
    worker.onmessage = (ev) => this._onWorkerMessage(ev.data);
    worker.onerror = (ev) => {
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      this._disableWorker('worker error');
    };
    worker.onmessageerror = () => this._disableWorker('message decode error');
    const dirs = this.dirs.slice(); // 一次性拷贝；之后只同步高度增量
    // 初始高度必须一起下发，否则 Worker 侧高度镜像全是 0，
    // 任何一次增量重建都会把没被 deform 过的顶点算成“基准球面”，看起来像被抹平重置。
    const heights = this.heights.slice();
    worker.postMessage(
      { type: 'init', P: this.P, dirs, heights },
      [dirs.buffer, heights.buffer],
    );
    this._worker = worker;
    this._workerMode = 'worker';
  }

  _onWorkerMessage(m) {
    if (!m) return;
    if (m.type === 'built') {
      if (!this._inflight.has(m.id)) {
        // 迟到/作废的结果（例如 reset 之后）：只回收缓冲
        this._recyclePayload(m.pos, m.nor);
        return;
      }
      this._inflight.delete(m.id);
      const st = this.stats;
      st.chunksRebuilt++;
      if (st.chunkMs.length < 6000) st.chunkMs.push(m.ms);
      if (m.ms > REBUILD_BUDGET_MS) st.overBudget++;
      this._ready.push({ id: m.id, pos: m.pos, nor: m.nor });
    } else if (m.type === 'error') {
      this._disableWorker('worker rebuild error: ' + m.message);
    }
  }

  /** Worker 故障：切回主线程重建，把在途/待应用的 chunk 全部重新标脏，保证不丢更新 */
  _disableWorker(reason) {
    if (this._workerMode !== 'worker') return;
    this.stats.workerFallbacks++;
    console.warn('[planet] Worker 停用，回退主线程重建：' + reason);
    const w = this._worker;
    this._worker = null;
    this._workerMode = 'main';
    for (const id of this._inflight.keys()) this.dirty.add(id);
    for (let k = 0; k < this._ready.length; k++) this.dirty.add(this._ready[k].id);
    this._inflight.clear();
    this._ready.length = 0;
    if (w) {
      try {
        w.terminate();
      } catch {
        /* 忽略 */
      }
    }
  }

  /** 把用完的结果缓冲还给 Worker 复用，避免每帧新分配 */
  _recyclePayload(pos, nor) {
    const w = this._worker;
    if (!w || !pos || !nor) return;
    try {
      w.postMessage({ type: 'recycle', pos: pos.buffer, nor: nor.buffer }, [pos.buffer, nor.buffer]);
    } catch {
      /* Worker 已不可用：交给 GC */
    }
  }

  /**
   * 在 dir 方向堆 / 挖一块粘土。amount 为负即挖走。
   * 只遍历纬度窗口内的候选顶点；dot 预筛后再算角度，形变后仅标记脏 chunk。
   */
  deform(dir, angle, amount, capField = null) {
    const t0 = performance.now();
    const d = _dir.copy(dir).normalize();
    const reach = angle * 2.8;
    const thetaP = Math.acos(clamp(d.y, -1, 1));
    const cosReach = Math.cos(reach);

    const h = this.heights;
    const dirs = this.dirs;
    const touched = new Set();
    const changedIdx = [];
    const changedVals = [];
    let bestDot = -2;
    let bestI = -1;

    for (let row = 0; row < ROWS; row++) {
      // 纬度先行裁剪：角距 ≥ |Δθ|，跳过窗口外的行是安全的
      if (Math.abs(this.rowTheta[row] - thetaP) > reach) continue;
      const base = row * COLS;
      for (let col = 0; col < COLS; col++) {
        const i = base + col;
        const dot = d.x * dirs[i * 3] + d.y * dirs[i * 3 + 1] + d.z * dirs[i * 3 + 2];
        if (dot < cosReach) continue;
        const ang = Math.acos(clamp(dot, -1, 1));
        const t = ang / reach;
        const smooth = Math.cos(t * Math.PI * 0.5) ** 2;
        // 挖掘走「平底 + 连续陡壁」剖面；堆叠/捏压仍走连续平滑的余弦钟形。
        const falloff = amount < -0.02 ? digProfile(t) : smooth;
        // 高度无上限：土可以一直堆高；只保留球心下限防止穿过星球中心。
        // capField 只给「补坑回填」用：土只填到未破坏基准为止，坑边原本完好的顶点
        // 绝不被抬高，否则点状坑（半径 < 网格间距）会把整趟土堆到相邻一两个顶点上，
        // 渲染出来就是坑边一圈鼓包/放射状尖刺。挖坑和玩家手动堆土不传，行为不变。
        let next = Math.max(MIN_HEIGHT, h[i] + amount * falloff);
        if (capField) {
          const cap = capField[i];
          const deficit = cap - h[i]; // 离基准面还差多少（坑里为正）
          if (deficit > 0) {
            // 软上限：抬升量按 1-exp(-u/缺口) 饱和，永不越过基准面。
            // 旧的硬夹紧 min(next, cap) 会把整趟土压成一块「与基准面齐平的平顶圆盘」，
            // 圆盘边界就是一圈硬边；多个落点叠在一起就是坑里一串锯齿状的「刺」。
            // 指数饱和在缺口趋近 0 时抬升量也平滑趋近 0，圆盘边缘自然融进坑壁。
            const u = amount * falloff;
            next = u > 0 ? h[i] + deficit * (1 - Math.exp(-u / deficit)) : h[i];
          } else if (next > cap) {
            next = cap; // 已高于基准（玩家堆的土）：保持原有行为，压回基准
          }
        }
        if (next === h[i]) continue;
        h[i] = next;
        // 只有挖坑（负增量）才登记自愈：玩家手动堆土是创作，不自动抹平。
        // 小人回填走的是同一顶点的正向增量，届时自愈会把它收敛回基准。
        if (amount < 0) this._heal.pending.add(i);
        changedIdx.push(i);
        changedVals.push(next);
        if (dot > bestDot) {
          bestDot = dot;
          bestI = i;
        }
        this._touchChunk(this.vertexChunk[i], touched);
        // 该顶点的法线被上下左右四个邻居读取；高度变了，邻居所在 chunk 的法线也要重建
        this._markNeighborChunks(row, col, touched);
      }
    }

    // 高度增量同步给 Worker（消息有序：先于后续 rebuild 派发到达）
    if (changedIdx.length > 0 && this._workerMode === 'worker' && this._worker) {
      try {
        const idx = new Int32Array(changedIdx);
        const vals = new Float32Array(changedVals);
        this._worker.postMessage({ type: 'heights', idx, vals }, [idx.buffer, vals.buffer]);
      } catch {
        this._disableWorker('postMessage failed');
      }
    }

    if (touched.size > 0) {
      if (this._latency) this._finishLatency(); // 上一笔还没重建完就来了新点击，先结账
      // 点击手感只看“点击点所在 chunk”何时重建完成（其余波及的 chunk 由调度器随后补完，
      // 极点附近一次点击可能波及几十个 chunk，若按“全部完成”计会算进不可见的背面排队时间）
      this._latency = { t0, remaining: new Set([this.vertexChunk[bestI]]) };
    }
  }

  /** 主线程就地重建单个 chunk（Worker 不可用 / 降级路径；不对外暴露） */
  _rebuildLocal(chunkId) {
    const t0 = performance.now();
    buildChunk(this.dirs, this.heights, this.P, chunkId, this._scratchPos, this._scratchNor);
    const ms = performance.now() - t0;
    const st = this.stats;
    st.chunksRebuilt++;
    if (st.chunkMs.length < 6000) st.chunkMs.push(ms);
    if (ms > REBUILD_BUDGET_MS) st.overBudget++;
    this._applyChunk(chunkId, this._scratchPos, this._scratchNor);
  }

  /** 把某个 chunk 的位置/法线块写进 BufferAttribute，并按行声明增量上传 */
  _applyChunk(chunkId, posArr, norArr) {
    const t0 = performance.now();
    const pos = this.geometry.attributes.position;
    const nor = this.geometry.attributes.normal;
    const pa = pos.array;
    const na = nor.array;
    const dug = this.dug.array;
    const bh = this.baseHeights;
    const hh = this.heights;
    const iy = (chunkId / CHUNK_X) | 0;
    const ix = chunkId - iy * CHUNK_X;
    const r0 = iy * ROWS_PER_CHUNK;
    const c0 = ix * COLS_PER_CHUNK;
    const rowFloats = (COLS_PER_CHUNK + 1) * 3;
    let src = 0;
    for (let row = r0; row <= r0 + ROWS_PER_CHUNK; row++) {
      const dst = (row * COLS + c0) * 3;
      for (let k = 0; k < rowFloats; k++) {
        pa[dst + k] = posArr[src + k];
        na[dst + k] = norArr[src + k];
      }
      pos.addUpdateRange(dst, rowFloats);
      nor.addUpdateRange(dst, rowFloats);
      src += rowFloats;
      // 挖深属性同步（着色器按它画层理），与位置同一批顶点
      const i0 = row * COLS + c0;
      for (let k = 0; k <= COLS_PER_CHUNK; k++) dug[i0 + k] = bh[i0 + k] - hh[i0 + k];
      this.dug.addUpdateRange(i0, COLS_PER_CHUNK + 1);
    }
    pos.needsUpdate = true;
    nor.needsUpdate = true;
    this.dug.needsUpdate = true;

    const ms = performance.now() - t0;
    const st = this.stats;
    if (st.applyMs.length < 6000) st.applyMs.push(ms);
    st.uploadSegments += (ROWS_PER_CHUNK + 1) * 2;

    const latency = this._latency;
    // 该 chunk 若又因新点击变脏，这次应用的是旧高度，不能算“点击已可见”
    if (latency && !this.dirty.has(chunkId) && latency.remaining.delete(chunkId) && latency.remaining.size === 0) {
      this._finishLatency();
    }
  }

  /** 全量重建（初始化 / 重置用） */
  rebuildAll() {
    const pos = this.geometry.attributes.position;
    const nor = this.geometry.attributes.normal;
    const pa = pos.array;
    const na = nor.array;
    const dug = this.dug.array;
    const out = this._norm3;
    for (let row = 0; row < ROWS; row++) {
      for (let col = 0; col < COLS; col++) {
        const i = row * COLS + col;
        const r = PLANET_RADIUS + this.heights[i];
        pa[i * 3] = this.dirs[i * 3] * r;
        pa[i * 3 + 1] = this.dirs[i * 3 + 1] * r;
        pa[i * 3 + 2] = this.dirs[i * 3 + 2] * r;
        normalAt(this.dirs, this.heights, this.P, row, col, out, 0);
        na[i * 3] = out[0];
        na[i * 3 + 1] = out[1];
        na[i * 3 + 2] = out[2];
        dug[i] = this.baseHeights[i] - this.heights[i];
      }
    }
    pos.clearUpdateRanges();
    nor.clearUpdateRanges();
    this.dug.clearUpdateRanges();
    pos.needsUpdate = true;
    nor.needsUpdate = true;
    this.dug.needsUpdate = true;
  }

  /** 开发期自检：经度接缝两侧位置/法线是否一致（基准页会调用） */
  checkSeams() {
    const pos = this.geometry.attributes.position.array;
    const nor = this.geometry.attributes.normal.array;
    let maxPosDelta = 0;
    let minNormalDot = 1;
    let maxNormalComponentDelta = 0;
    for (let row = 1; row < RINGS; row++) {
      const i0 = row * COLS;
      const i1 = row * COLS + SEGMENTS;
      const dx = pos[i0 * 3] - pos[i1 * 3];
      const dy = pos[i0 * 3 + 1] - pos[i1 * 3 + 1];
      const dz = pos[i0 * 3 + 2] - pos[i1 * 3 + 2];
      const dp = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dp > maxPosDelta) maxPosDelta = dp;
      const dot =
        nor[i0 * 3] * nor[i1 * 3] +
        nor[i0 * 3 + 1] * nor[i1 * 3 + 1] +
        nor[i0 * 3 + 2] * nor[i1 * 3 + 2];
      if (dot < minNormalDot) minNormalDot = dot;
      for (let k = 0; k < 3; k++) {
        const nd = Math.abs(nor[i0 * 3 + k] - nor[i1 * 3 + k]);
        if (nd > maxNormalComponentDelta) maxNormalComponentDelta = nd;
      }
    }
    // minNormalDot 略小于 1 属于 Float32 存储的量化误差（单位向量存为 f32 后长度≈1±6e-8）；
    // maxNormalComponentDelta === 0 表示接缝两侧法线逐位一致，不存在陈旧法线。
    return { maxPosDelta, minNormalDot, maxNormalComponentDelta };
  }

  _touchChunk(id, touched) {
    this.dirty.add(id);
    touched.add(id);
  }

  /** 顶点高度变化后，把上/下/左/右邻居所在的 chunk 一并标脏（它们的法线依赖该顶点） */
  _markNeighborChunks(row, col, touched) {
    const cR = col === SEGMENTS ? 1 : col + 1;
    const cL = col === 0 ? SEGMENTS - 1 : col - 1;
    const rU = row === 0 ? 1 : row - 1;
    const rD = row === RINGS ? RINGS - 1 : row + 1;
    this._touchChunk(this.vertexChunk[rU * COLS + col], touched);
    this._touchChunk(this.vertexChunk[rD * COLS + col], touched);
    this._touchChunk(this.vertexChunk[row * COLS + cL], touched);
    this._touchChunk(this.vertexChunk[row * COLS + cR], touched);

    // 经度接缝两侧是重复顶点：(row,0) 与 (row,SEGMENTS) 的法线都取 (row,1)/(row,SEGMENTS-1) 的高度。
    // 这些重复顶点在网格里不是相邻元素、分属首尾两个 chunk，所以改到紧贴接缝的列时要跨缝补脏。
    if (col === 1) this._touchChunk(this.vertexChunk[row * COLS + SEGMENTS], touched);
    if (col === SEGMENTS - 1) this._touchChunk(this.vertexChunk[row * COLS], touched);
  }

  _finishLatency() {
    if (!this._latency) return;
    const ms = performance.now() - this._latency.t0;
    if (this.stats.clickLatencyMs.length < 2000) this.stats.clickLatencyMs.push(ms);
    this._latency = null;
  }

  /** 挑选下一个要派发的 chunk：点击命中的插队；低帧率时优先朝向相机的 */
  _pickChunk(degraded) {
    const inflight = this._inflight;
    const lat = this._latency;
    if (lat && lat.remaining.size > 0) {
      for (const id of lat.remaining) {
        if (this.dirty.has(id) && !inflight.has(id)) return id;
      }
    }
    if (!degraded) {
      for (const id of this.dirty) {
        if (!inflight.has(id)) return id;
      }
      return -1;
    }
    let best = -Infinity;
    let bestId = -1;
    const vx = this.viewDir.x;
    const vy = this.viewDir.y;
    const vz = this.viewDir.z;
    for (const id of this.dirty) {
      if (inflight.has(id)) continue;
      const d = this.chunkCenter[id * 3] * vx + this.chunkCenter[id * 3 + 1] * vy + this.chunkCenter[id * 3 + 2] * vz;
      if (d > best) {
        best = d;
        bestId = id;
      }
    }
    return bestId;
  }

  /** Worker 派发超时看门狗：挂起即降级，避免脏队列卡死 */
  _watchdog() {
    if (this._inflight.size === 0) return;
    const now = performance.now();
    for (const t of this._inflight.values()) {
      if (now - t > WORKER_TIMEOUT_MS) {
        this._disableWorker('timeout');
        return;
      }
    }
  }

  /** Worker 模式调度：每帧应用 ≤N 个已完成结果、派发 ≤N 个新任务（N=2，降级 1） */
  _pumpWorker(maxPerFrame, degraded) {
    const w = this._worker;
    if (!w) return;

    // 1) 应用已完成结果（主线程只做缓冲写入 + 增量上传）
    let applied = 0;
    while (applied < maxPerFrame && this._ready.length > 0) {
      const r = this._ready.shift();
      if (this.dirty.has(r.id)) {
        // 该 chunk 已有更新高度待重算，旧结果直接丢弃（新结果会覆盖）
        this._recyclePayload(r.pos, r.nor);
        continue;
      }
      this._applyChunk(r.id, r.pos, r.nor);
      this._recyclePayload(r.pos, r.nor);
      applied++;
    }

    // 2) 派发新任务：在途最多 2 个，保持“每帧 ≤2 chunk”的吞吐语义
    let dispatched = 0;
    while (dispatched < maxPerFrame && this._inflight.size < MAX_CHUNKS_PER_FRAME && this.dirty.size > 0) {
      const id = this._pickChunk(degraded);
      if (id < 0) break;
      this.dirty.delete(id);
      this._inflight.set(id, performance.now());
      try {
        w.postMessage({ type: 'rebuild', id });
      } catch {
        this._disableWorker('postMessage failed');
        break;
      }
      dispatched++;
    }
  }

  /**
   * POC-2 打击泛白：在 dir（星球本地）放一片贴面白色圆片。
   * 调用即把 opacity 置为 strength（当帧可见），update 中按 life 线性衰减到 0。
   */
  flashAt(dir, strength) {
    const d = _dir.copy(dir).normalize();
    const dirs = this.dirs;
    const h = this.heights;
    let bestDot = -2;
    let bestH = 0;
    for (let i = 0; i < this.count; i++) {
      const dot = d.x * dirs[i * 3] + d.y * dirs[i * 3 + 1] + d.z * dirs[i * 3 + 2];
      if (dot > bestDot) {
        bestDot = dot;
        bestH = h[i];
      }
    }

    const f = this.flash;
    f.t = 0;
    f.strength = clamp(strength, 0, 1);
    f.opacity = f.strength;
    f.mesh.material.opacity = f.opacity;
    f.mesh.visible = true;
    f.mesh.position.copy(d).multiplyScalar(PLANET_RADIUS + bestH + 0.006);
    f.mesh.quaternion.setFromUnitVectors(_zAxis, d);
    f.mesh.scale.setScalar(0.9 + f.strength * 0.5);
  }

  /** Q 弹：受击压扁回弹 */
  bounce(strength) {
    this.squashVel += strength;
  }

  /**
   * 高度场双线性采样（星球本地方向）。dir 不必归一化。
   * 网格与 SphereGeometry 一致：row = θ/π·RINGS，col = φ/2π·SEGMENTS，φ = atan2(z, -x)。
   */
  heightAt(dir, field = this.heights) {
    const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
    const theta = Math.acos(clamp(dir.y / len, -1, 1));
    const phi = Math.atan2(dir.z, -dir.x);
    const rowF = clamp((theta / Math.PI) * RINGS, 0, RINGS - 1e-6);
    const colF = ((phi < 0 ? phi + TAU : phi) / TAU) * SEGMENTS;
    const r0 = Math.floor(rowF);
    const c0 = Math.min(SEGMENTS - 1, Math.floor(colF));
    const u = rowF - r0;
    const v = colF - c0;
    const h = field;
    const i00 = r0 * COLS + c0;
    const i01 = i00 + 1;
    const i10 = (r0 + 1) * COLS + c0;
    const i11 = i10 + 1;
    const top = h[i00] * (1 - v) + h[i01] * v;
    const bottom = h[i10] * (1 - v) + h[i11] * v;
    return top * (1 - u) + bottom * u;
  }

  /** 基准（未破坏）地表高度采样：用来判断某个方向被挖掉了多深 */
  baseHeightAt(dir) {
    return this.heightAt(dir, this.baseHeights);
  }

  /** 从星球贴图取某方向的土色：草地→绿、海洋→蓝、极地→白；越深越混入岩灰。 */
  surfaceColorAt(dir, depth = 0) {
    const img = this._colorCanvas || this.mesh?.material?.map?.image;
    if (!img?.width || !img?.height) return new THREE.Color(0xb98a63);
    const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
    const theta = Math.acos(clamp(dir.y / len, -1, 1));
    const phi = Math.atan2(dir.z, -dir.x);
    const u = ((phi < 0 ? phi + TAU : phi) / TAU) * img.width;
    const v = (theta / Math.PI) * img.height;
    const px = Math.min(img.width - 1, Math.max(0, Math.floor(u)));
    const py = Math.min(img.height - 1, Math.max(0, Math.floor(v)));
    if (!this._surfacePixels) {
      try {
        this._surfacePixels = img.getContext('2d').getImageData(0, 0, img.width, img.height).data;
      } catch {
        return new THREE.Color(0xb98a63);
      }
    }
    const i = (py * img.width + px) * 4;
    const hex = (this._surfacePixels[i] << 16) | (this._surfacePixels[i + 1] << 8) | this._surfacePixels[i + 2];
    const color = new THREE.Color(hex);
    const mix = clamp(depth / (PLANET_RADIUS * 0.75), 0, 1) * SURFACE_CRUST.deepRockMix;
    if (mix > 0) color.lerp(new THREE.Color(0x8a8175), mix);
    return color;
  }

  /**
   * 当前星球缺失土方（R³）：Σ max(0, baseHeight − height) × 面积元。
   * 供 Ejecta 判断"星球被破坏得有多空"——越空，天上环绕的碎石越多。
   * 按 2° 步长抽样经纬网格，避免每帧遍历全部顶点；小人补坑后会自动下降。
   */
  damageVolume() {
    const h = this.heights;
    const b = this.baseHeights;
    const d = this.dirs;
    const dTheta = Math.PI / Math.max(1, RINGS - 1);
    const dPhi = (Math.PI * 2) / Math.max(1, COLS - 1);
    const stepTheta = Math.max(1, Math.round((Math.PI / 90) / dTheta)); // ≈2°
    const stepPhi = Math.max(1, Math.round((Math.PI / 90) / dPhi));
    let vol = 0;
    for (let row = 0; row < ROWS; row += stepTheta) {
      const sinT = Math.sin((row / Math.max(1, RINGS - 1)) * Math.PI);
      for (let col = 0; col < COLS; col += stepPhi) {
        const i = row * COLS + col;
        const deficit = b[i] - h[i];
        if (deficit > 0) vol += deficit * Math.max(0, sinT);
      }
    }
    return vol * dTheta * dPhi * PLANET_RADIUS * PLANET_RADIUS * stepTheta * stepPhi;
  }

  /**
   * 沿 dir 的可视表面半径（世界坐标）。把 squash 造成的 mesh.scale 一起算进去，
   * 这样星球被砸扁/拉长时小人也跟着贴面，而不是悬空或陷进去。
   */
  surfaceRadius(dir) {
    const sx = this.mesh ? this.mesh.scale.x : 1;
    const sy = this.mesh ? this.mesh.scale.y : 1;
    const sz = this.mesh ? this.mesh.scale.z : sx;
    const qx = dir.x / sx;
    const qy = dir.y / sy;
    const qz = dir.z / sz;
    const qlen = Math.hypot(qx, qy, qz);
    if (qlen < 1e-8) return PLANET_RADIUS;
    _sampleDir.set(qx / qlen, qy / qlen, qz / qlen);
    return (PLANET_RADIUS + this.heightAt(_sampleDir)) / qlen;
  }

  /** 世界空间表面法线（高度场 + squash 的有限差分），供小人站立姿态对齐 */
  surfaceNormal(dir, out = new THREE.Vector3()) {
    const d = _nDir.copy(dir).normalize();
    _t1.set(0, 1, 0).cross(d);
    if (_t1.lengthSq() < 1e-8) _t1.set(1, 0, 0).cross(d);
    if (_t1.lengthSq() < 1e-8) _t1.set(1, 0, 0);
    _t1.normalize();
    _t2.crossVectors(d, _t1).normalize();

    const eps = 0.012;
    _pA.copy(d).addScaledVector(_t1, eps).normalize();
    _pA.multiplyScalar(this.surfaceRadius(_pA));
    _pB.copy(d).addScaledVector(_t1, -eps).normalize();
    _pB.multiplyScalar(this.surfaceRadius(_pB));
    _pC.copy(d).addScaledVector(_t2, eps).normalize();
    _pC.multiplyScalar(this.surfaceRadius(_pC));
    _pD.copy(d).addScaledVector(_t2, -eps).normalize();
    _pD.multiplyScalar(this.surfaceRadius(_pD));

    _e.subVectors(_pA, _pB);
    _s.subVectors(_pC, _pD);
    out.crossVectors(_s, _e);
    if (out.dot(d) < 0) out.negate();
    return out.normalize();
  }

  /**
   * 星球自愈：把被挖过的顶点朝未破坏基准指数逼近，保证坑洞/撕裂最终补圆。
   * 小人搬土仍会局部加速，但不再是恢复的必要条件。
   * 只在破坏发生后 delay 秒启动；按 interval 节流，每批限流顶点数，
   * 复用 deform 的 worker 高度同步与 dirty chunk 重建路径。
   */
  _selfHeal(dt) {
    const H = this._heal;
    if (H.pending.size === 0 && H.queue.length === 0) return;

    // pending → queue：一次性快照，之后按游标批扫，避免 Set 迭代成本与重复
    if (H.pending.size) {
      for (const i of H.pending) H.queue.push(i);
      H.pending.clear();
    }

    H.sinceDig += dt;
    if (H.sinceDig < SELF_HEAL.delay) return;
    H.timer += dt;
    if (H.timer < SELF_HEAL.interval) return;
    const step = H.timer;
    H.timer = 0;

    const h = this.heights;
    const b = this.baseHeights;
    // 尾部加速：差值小于 0.003R（约 0.012 世界单位，视觉上不可见）时直接吸附到基准，
    // 否则指数逼近的尾巴会拖几十秒，完整度永远差一点点回不到 1。
    const snap = 0.003 * PLANET_RADIUS;
    const k = 1 - Math.exp(-step / SELF_HEAL.tau);
    const touched = new Set();
    const changedIdx = [];
    const changedVals = [];
    const remain = [];
    let processed = 0;
    const queued = H.queue;

    for (let n = 0; n < queued.length; n++) {
      const i = queued[n];
      // 超出本批预算的顶点必须留在队列里，否则大范围破坏（slash 8000+ 顶点）
      // 会有几千个永远不再被处理，星球就补不圆。
      if (processed >= SELF_HEAL.maxPerTick) {
        remain.push(i);
        continue;
      }
      const diff = b[i] - h[i];
      if (Math.abs(diff) <= snap) {
        h[i] = b[i];
      } else {
        h[i] += diff * k;
        if (Math.abs(b[i] - h[i]) <= snap) h[i] = b[i];
        else remain.push(i);
      }
      changedIdx.push(i);
      changedVals.push(h[i]);
      const row = (i / COLS) | 0;
      const col = i % COLS;
      this._touchChunk(this.vertexChunk[i], touched);
      this._markNeighborChunks(row, col, touched);
      processed++;
    }
    H.queue = remain;

    if (changedIdx.length > 0 && this._workerMode === 'worker' && this._worker) {
      try {
        const idx = new Int32Array(changedIdx);
        const vals = new Float32Array(changedVals);
        this._worker.postMessage({ type: 'heights', idx, vals }, [idx.buffer, vals.buffer]);
      } catch {
        this._disableWorker('postMessage failed');
      }
    }
  }

  update(dt) {
    this._selfHeal(dt);
    // POC-2 泛白衰减：即使没有 chunk 待重建也要逐帧推进
    const f = this.flash;
    if (f.mesh.visible) {
      f.t += dt;
      const k = f.t / f.life;
      f.opacity = k >= 1 ? 0 : f.strength * (1 - k);
      f.mesh.material.opacity = f.opacity;
      if (f.opacity <= 0) f.mesh.visible = false;
    }

    this.squashVel += -this.squash * 120 * dt;
    this.squashVel *= Math.exp(-7 * dt);
    this.squash += this.squashVel * dt;

    const s = clamp(this.squash, -0.25, 0.25);
    this.mesh.scale.set(1 - s * 0.5, 1 + s, 1 - s * 0.5);

    // 云层缓慢漂移（纯视觉，不参与任何物理/拾取）
    if (this.clouds) this.clouds.rotation.y += dt * 0.01;

    if (dt > 0.0005) {
      const inst = Math.min(1 / dt, 240);
      this.fpsEma = this.fpsEma * 0.92 + inst * 0.08;
    }

    if (this._workerMode === 'worker') {
      this._watchdog();
      if (this.dirty.size === 0 && this._ready.length === 0) return;
      const degraded = this.fpsEma < 45;
      if (degraded) this.stats.degradedFrames++;
      this._pumpWorker(degraded ? 1 : MAX_CHUNKS_PER_FRAME, degraded);
    } else {
      if (this.dirty.size === 0) return;
      const degraded = this.fpsEma < 45;
      if (degraded) this.stats.degradedFrames++;
      const maxPerFrame = degraded ? 1 : MAX_CHUNKS_PER_FRAME;
      for (let n = 0; n < maxPerFrame && this.dirty.size > 0; n++) {
        const id = this._pickChunk(degraded);
        if (id < 0) break;
        this.dirty.delete(id);
        this._rebuildLocal(id);
      }
    }
  }

  reset() {
    this.heights.set(this.baseHeights);
    this.dirty.clear();
    this._heal.pending.clear();
    this._heal.queue.length = 0;
    this._heal.timer = 0;
    this._heal.sinceDig = 0;
    this._latency = null;
    this.squash = 0;
    this.squashVel = 0;
    this.mesh.scale.set(1, 1, 1);

    const f = this.flash;
    f.t = 0;
    f.strength = 0;
    f.opacity = 0;
    f.mesh.material.opacity = 0;
    f.mesh.visible = false;

    if (this._worker) {
      // 全量重置高度镜像；旧高度的在途/待应用结果全部作废（迟到结果会被丢弃）
      const copy = this.heights.slice();
      this._worker.postMessage({ type: 'heights-full', heights: copy }, [copy.buffer]);
      this._inflight.clear();
      this._ready.length = 0;
    }
    this.rebuildAll();
  }
}
