import * as THREE from 'three';
import {
  createPhysics,
  stepPhysics,
  jointScale,
  resetPhysics,
} from './MinionPhysics.js';

/**
 * W4 · 小人视觉层：单张蒙皮连体服（SkinnedMesh）。
 *
 * 躯干/头/手臂/腿合并成一张几何，16 根骨骼 + 平滑权重；
 * 膝/肘不再是独立刚性网格，弯折由同一张表面连续变形。
 * 外观：瘦长、无眼、小扁椭圆头、橡胶材质；动作/受击/飞行/搬运逻辑不变。
 */

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/** 整体体型倍率：骨骼、网格、抱块、拖尾统一放大 */
export const MINION_SCALE = 2;

const B = {
  hips: 0, spine: 1, chest: 2, head: 3,
  shL: 4, elL: 5, haL: 6,
  shR: 7, elR: 8, haR: 9,
  hiL: 10, knL: 11, anL: 12,
  hiR: 13, knR: 14, anR: 15,
};

// 骨骼相对父节点的偏移。父链累加后的世界坐标：
//   髋 y=0.056 / 踝 y=0.008（腿长 0.048，占身高约 40%）
//   肩 (±0.024, 0.088) / 肘 (±0.030, 0.062) / 手 (±0.035, 0.037)
//     —— 三点共线外撇；起点移到肩球外侧，腋下留出明显 V 形空隙
//   头 y=0.110（半径 0.019，占身高约 29%）
// 左右腿 x=±0.009~0.015，脚踝间距 0.030 > 两倍腿半径 0.0124，彻底分开。
// 手臂末端 x=±0.035 远离腿 x=±0.014，不粘连。
const BONES = [
  ['hips', new THREE.Vector3(0, 0.056, 0)],
  ['spine', new THREE.Vector3(0, 0.012, 0)],
  ['chest', new THREE.Vector3(0, 0.012, 0)],
  ['head', new THREE.Vector3(0, 0.030, 0)],
  ['shL', new THREE.Vector3(-0.024, 0.008, 0)],
  ['elL', new THREE.Vector3(-0.006, -0.026, 0)],
  ['haL', new THREE.Vector3(-0.005, -0.025, 0)],
  ['shR', new THREE.Vector3(0.024, 0.008, 0)],
  ['elR', new THREE.Vector3(0.006, -0.026, 0)],
  ['haR', new THREE.Vector3(0.005, -0.025, 0)],
  ['hiL', new THREE.Vector3(-0.009, 0, 0)],
  ['knL', new THREE.Vector3(-0.003, -0.024, 0)],
  ['anL', new THREE.Vector3(-0.003, -0.024, 0)],
  ['hiR', new THREE.Vector3(0.009, 0, 0)],
  ['knR', new THREE.Vector3(0.003, -0.024, 0)],
  ['anR', new THREE.Vector3(0.003, -0.024, 0)],
];

// HFF Bob 风格：奶白橡胶，柔和哑光 + 薄薄一层清漆高光，无金属
const bodyMatCache = ['#f4efe8', '#f1ebe1', '#f6f1ea'].map(
  (c) => new THREE.MeshPhysicalMaterial({
    color: c,
    roughness: 0.78,        // HFF 软胶：强哑光，几乎没有塑料高光
    metalness: 0,
    clearcoat: 0.06,        // 极薄柔光，模拟橡胶表面的漫反射
    clearcoatRoughness: 0.9,
    sheen: 0.35,            // 柔和边缘光，收一点避免丝绸感
    sheenColor: new THREE.Color('#fffaf2'),
    sheenRoughness: 1.0,
    specularIntensity: 0.25,
    emissive: new THREE.Color('#201810'),
    emissiveIntensity: 0.03,
  }),
);

function pushSkin(skinIndex, skinWeight, w) {
  const entries = Object.entries(w)
    .filter(([, v]) => v > 0.0001)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4);
  let sum = entries.reduce((n, [, v]) => n + v, 0);
  if (sum <= 0) {
    entries.length = 0;
    sum = 1;
  }
  for (let i = 0; i < 4; i++) {
    const e = entries[i];
    skinIndex.push(e ? Number(e[0]) : 0);
    skinWeight.push(e ? e[1] / sum : 0);
  }
}

function blend(a, b, u) {
  const t = clamp(u, 0, 1);
  return { [a]: 1 - t, [b]: t };
}

function torsoWeights(y) {
  if (y < 0.063) return blend(B.hips, B.spine, (y - 0.045) / 0.018);
  if (y < 0.083) return blend(B.spine, B.chest, (y - 0.063) / 0.020);
  return blend(B.chest, B.head, (y - 0.083) / 0.017);
}

function armWeights(t, side) {
  const sh = side < 0 ? B.shL : B.shR;
  const el = side < 0 ? B.elL : B.elR;
  const ha = side < 0 ? B.haL : B.haR;
  if (t < 0.12) return { [B.chest]: 0.4 * (1 - t / 0.12), [sh]: 1 - 0.4 * (1 - t / 0.12) };
  if (t < 0.32) return { [sh]: 1 };
  if (t < 0.50) return blend(sh, el, (t - 0.32) / 0.18);
  if (t < 0.80) return { [el]: 1 };
  if (t < 0.95) return blend(el, ha, (t - 0.80) / 0.15);
  return { [ha]: 1 };
}

function legWeights(t, side) {
  const hi = side < 0 ? B.hiL : B.hiR;
  const kn = side < 0 ? B.knL : B.knR;
  const an = side < 0 ? B.anL : B.anR;
  if (t < 0.10) return { [B.hips]: 0.35 * (1 - t / 0.10), [hi]: 1 - 0.35 * (1 - t / 0.10) };
  if (t < 0.35) return { [hi]: 1 };
  if (t < 0.55) return blend(hi, kn, (t - 0.35) / 0.20);
  if (t < 0.75) return { [kn]: 1 };
  if (t < 0.90) return blend(kn, an, (t - 0.75) / 0.15);
  return { [an]: 1 };
}

function smin(a, b, k) {
  const h = clamp(0.5 + 0.5 * (b - a) / k, 0, 1);
  return b * (1 - h) + a * h - k * h * (1 - h);
}
function sdSphere(x, y, z, cx, cy, cz, r) {
  return Math.hypot(x - cx, y - cy, z - cz) - r;
}
function sdEllipsoid(x, y, z, cx, cy, cz, rx, ry, rz) {
  const qx = (x - cx) / rx, qy = (y - cy) / ry, qz = (z - cz) / rz;
  return (Math.sqrt(qx * qx + qy * qy + qz * qz) - 1) * Math.min(rx, ry, rz);
}
function sdCapsule(x, y, z, ax, ay, az, bx, by, bz, r) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const apx = x - ax, apy = y - ay, apz = z - az;
  const den = abx * abx + aby * aby + abz * abz || 1e-9;
  const t = clamp((apx * abx + apy * aby + apz * abz) / den, 0, 1);
  return Math.hypot(x - (ax + abx * t), y - (ay + aby * t), z - (az + abz * t)) - r;
}
function sdArm(x, y, z, side) {
  // 一根胶囊到末端圆头：不分两段 smin，肘部不会鼓出球状关节。
  // 起点 (±0.024, 0.088) 在肩球外侧；腋下 (x≈±0.020, y≈0.076) 留出空隙。
  return sdCapsule(x, y, z, side * 0.024, 0.088, 0, side * 0.035, 0.037, 0, 0.0044);
}
function sdLeg(x, y, z, side) {
  // 一根胶囊到末端圆头：不分两段 smin，膝部没有球状关节。
  // 髋 (±0.009, 0.056) 埋进髋球内部，踝 (±0.015, 0.008) 左右分开。
  return sdCapsule(x, y, z, side * 0.009, 0.056, 0.001, side * 0.015, 0.008, 0.001, 0.0058);
}
function sdHuman(x, y, z) {
  // HFF Bob 比例：小圆头（占身高~29%）+ 水滴躯干 + 长直腿 + 直臂
  // 躯干：肩胸宽，向下收窄到髋；肩球收窄（rx 0.019→0.015），腋下才不与手臂焊死
  let d = sdSphere(x, y, z, 0, 0.0560, 0, 0.0135); // 髋
  d = smin(d, sdSphere(x, y, z, 0, 0.0680, 0, 0.0150), 0.010); // 腰（胖）
  d = smin(d, sdSphere(x, y, z, 0, 0.0800, 0, 0.0160), 0.009); // 胸
  d = smin(d, sdEllipsoid(x, y, z, 0, 0.0880, 0, 0.0150, 0.0095, 0.0120), 0.008); // 肩（收窄）
  // 短脖子
  d = smin(d, sdSphere(x, y, z, 0, 0.0970, 0, 0.0075), 0.007);
  // 头：小圆球，无脸；中心 y=0.110，半径 0.019 → 头顶 0.129
  d = smin(d, sdSphere(x, y, z, 0, 0.1100, 0, 0.0190), 0.006);
  // 四肢用极小平滑半径接到躯干：肩/髋起点只埋一点点，k=0.001 只留极薄橡胶圆角，
  // 腋下保留清晰 V 形空隙，不再把四肢和身体焊成一整块。
  d = smin(d, sdArm(x, y, z, -1), 0.001);
  d = smin(d, sdArm(x, y, z, 1), 0.001);
  d = smin(d, sdLeg(x, y, z, -1), 0.001);
  d = smin(d, sdLeg(x, y, z, 1), 0.001);
  return d;
}

function buildOnesieGeometry() {
  const minX = -0.040, maxX = 0.040;
  const minY = -0.004, maxY = 0.132;
  const minZ = -0.032, maxZ = 0.032;
  const nx = 48, ny = 120, nz = 30;
  const sx = (maxX - minX) / nx;
  const sy = (maxY - minY) / ny;
  const sz = (maxZ - minZ) / nz;
  const gx = nx + 1, gy = ny + 1, gz = nz + 1;
  const vals = new Float32Array(gx * gy * gz);
  const gidx = (i, j, k) => (i * gy + j) * gz + k;

  for (let i = 0; i < gx; i++) {
    const x = minX + i * sx;
    for (let j = 0; j < gy; j++) {
      const y = minY + j * sy;
      for (let k = 0; k < gz; k++) {
        const z = minZ + k * sz;
        vals[gidx(i, j, k)] = sdHuman(x, y, z);
      }
    }
  }

  const cellVert = new Int32Array(nx * ny * nz).fill(-1);
  const cidx = (i, j, k) => (i * ny + j) * nz + k;
  const pos = [];
  const idx = [];

  const corners = [
    [0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0],
    [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1],
  ];
  const edges = [
    [0, 1], [1, 3], [3, 2], [2, 0],
    [4, 5], [5, 7], [7, 6], [6, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];

  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      for (let k = 0; k < nz; k++) {
        const v = [];
        let neg = false, posv = false;
        for (let c = 0; c < 8; c++) {
          const cc = corners[c];
          const value = vals[gidx(i + cc[0], j + cc[1], k + cc[2])];
          v.push(value);
          if (value < 0) neg = true; else posv = true;
        }
        if (!neg || !posv) continue;

        let ax = 0, ay = 0, az = 0, n = 0;
        for (const [a, b] of edges) {
          const va = v[a], vb = v[b];
          if ((va < 0) === (vb < 0)) continue;
          const t = va / (va - vb);
          const ca = corners[a], cb = corners[b];
          ax += (ca[0] + (cb[0] - ca[0]) * t) * sx + i * sx + minX;
          ay += (ca[1] + (cb[1] - ca[1]) * t) * sy + j * sy + minY;
          az += (ca[2] + (cb[2] - ca[2]) * t) * sz + k * sz + minZ;
          n++;
        }
        if (!n) continue;
        cellVert[cidx(i, j, k)] = pos.length / 3;
        pos.push(ax / n, ay / n, az / n);
      }
    }
  }

  const addQuad = (a, b, c, d, flip) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) { const t = b; b = d; d = t; }
    idx.push(a, b, c, a, c, d);
  };

  for (let i = 0; i < nx; i++) {
    for (let j = 1; j < ny; j++) {
      for (let k = 1; k < nz; k++) {
        const v0 = vals[gidx(i, j, k)];
        const v1 = vals[gidx(i + 1, j, k)];
        if ((v0 < 0) === (v1 < 0)) continue;
        addQuad(
          cellVert[cidx(i, j - 1, k - 1)],
          cellVert[cidx(i, j, k - 1)],
          cellVert[cidx(i, j, k)],
          cellVert[cidx(i, j - 1, k)],
          v0 > 0,
        );
      }
    }
  }
  for (let i = 1; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      for (let k = 1; k < nz; k++) {
        const v0 = vals[gidx(i, j, k)];
        const v1 = vals[gidx(i, j + 1, k)];
        if ((v0 < 0) === (v1 < 0)) continue;
        addQuad(
          cellVert[cidx(i - 1, j, k - 1)],
          cellVert[cidx(i - 1, j, k)],
          cellVert[cidx(i, j, k)],
          cellVert[cidx(i, j, k - 1)],
          v0 > 0,
        );
      }
    }
  }
  for (let i = 1; i < nx; i++) {
    for (let j = 1; j < ny; j++) {
      for (let k = 0; k < nz; k++) {
        const v0 = vals[gidx(i, j, k)];
        const v1 = vals[gidx(i, j, k + 1)];
        if ((v0 < 0) === (v1 < 0)) continue;
        addQuad(
          cellVert[cidx(i - 1, j - 1, k)],
          cellVert[cidx(i, j - 1, k)],
          cellVert[cidx(i, j, k)],
          cellVert[cidx(i - 1, j, k)],
          v0 > 0,
        );
      }
    }
  }

  // 轻度 Laplacian 平滑：削掉 Surface Nets 的台阶感
  const vertCount = pos.length / 3;
  const adj = Array.from({ length: vertCount }, () => []);
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2];
    adj[a].push(b, c); adj[b].push(a, c); adj[c].push(a, b);
  }
  for (let it = 0; it < 2; it++) {
    const next = new Float32Array(pos.length);
    for (let v = 0; v < vertCount; v++) {
      const nb = adj[v];
      if (!nb.length) { next[v * 3] = pos[v * 3]; next[v * 3 + 1] = pos[v * 3 + 1]; next[v * 3 + 2] = pos[v * 3 + 2]; continue; }
      let sx = pos[v * 3] * 0.45, sy = pos[v * 3 + 1] * 0.45, sz = pos[v * 3 + 2] * 0.45;
      for (const j of nb) { sx += pos[j * 3] * 0.55 / nb.length; sy += pos[j * 3 + 1] * 0.55 / nb.length; sz += pos[j * 3 + 2] * 0.55 / nb.length; }
      next[v * 3] = sx; next[v * 3 + 1] = sy; next[v * 3 + 2] = sz;
    }
    pos.length = 0;
    for (let i = 0; i < next.length; i++) pos.push(next[i]);
  }

  // 【修复】BONES 里是相对父骨骼的 local 坐标，而网格顶点是世界坐标。
  // 权重线段必须用世界坐标，否则四肢顶点会被错误地分给 head/hips，
  // 导致旋转手臂/腿骨骼时网格纹丝不动。这里按父子链累加得到世界坐标。
  const PARENT = {
    hips: null, spine: 'hips', chest: 'spine', head: 'chest',
    shL: 'chest', elL: 'shL', haL: 'elL',
    shR: 'chest', elR: 'shR', haR: 'elR',
    hiL: 'hips', knL: 'hiL', anL: 'knL',
    hiR: 'hips', knR: 'hiR', anR: 'knR',
  };
  const localOf = Object.fromEntries(BONES.map(([n, v]) => [n, v]));
  const rest = {};
  for (const [name] of BONES) {
    let x = 0, y = 0, z = 0, cur = name;
    while (cur) {
      const l = localOf[cur];
      x += l.x; y += l.y; z += l.z;
      cur = PARENT[cur];
    }
    rest[name] = new THREE.Vector3(x, y, z);
  }
  const segs = [
    [B.hips, rest.hips, rest.spine],
    [B.spine, rest.spine, rest.chest],
    [B.chest, rest.chest, rest.head],
    [B.head, rest.head, new THREE.Vector3(0, 0.129, 0)],
    [B.chest, rest.chest, rest.shL],
    [B.shL, rest.shL, rest.elL],
    [B.elL, rest.elL, rest.haL],
    [B.chest, rest.chest, rest.shR],
    [B.shR, rest.shR, rest.elR],
    [B.elR, rest.elR, rest.haR],
    [B.hips, rest.hips, rest.hiL],
    [B.hiL, rest.hiL, rest.knL],
    [B.knL, rest.knL, rest.anL],
    [B.hips, rest.hips, rest.hiR],
    [B.hiR, rest.hiR, rest.knR],
    [B.knR, rest.knR, rest.anR],
  ];
  const skinIndex = [];
  const skinWeight = [];
  for (let v = 0; v < vertCount; v++) {
    const px = pos[v * 3], py = pos[v * 3 + 1], pz = pos[v * 3 + 2];
    const ws = [];
    for (const [bone, a, b] of segs) {
      const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
      const apx = px - a.x, apy = py - a.y, apz = pz - a.z;
      const den = abx * abx + aby * aby + abz * abz || 1e-9;
      const t = clamp((apx * abx + apy * aby + apz * abz) / den, 0, 1);
      const dx = px - (a.x + abx * t);
      const dy = py - (a.y + aby * t);
      const dz = pz - (a.z + abz * t);
      const d = Math.hypot(dx, dy, dz);
      ws.push([bone, 1 / Math.pow(d + 0.0025, 4)]);
    }
    ws.sort((a, b) => b[1] - a[1]);
    const top = ws.slice(0, 3);
    let sum = top.reduce((n, [, w]) => n + w, 0) || 1;
    for (let q = 0; q < 4; q++) {
      const e = top[q];
      skinIndex.push(e ? e[0] : 0);
      skinWeight.push(e ? e[1] / sum : 0);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

const ONESIE_GEO = buildOnesieGeometry();

const JOINTS = [
  'lean', 'roll', 'yaw', 'headX', 'headZ',
  'axl', 'axr', 'azl', 'azr', 'elbL', 'elbR',
  'lxl', 'lxr', 'lzl', 'lzr', 'kneeL', 'kneeR',
  'squash',
];

function makeState() {
  const s = {};
  for (const k of JOINTS) {
    s[k] = 0;
    s[k + 'V'] = 0;
  }
  s.azl = -0.28;
  s.azr = 0.28;
  s.lzl = -0.055;
  s.lzr = 0.055;
  s.elbL = -0.16;
  s.elbR = -0.16;
  s.kneeL = 0.08;
  s.kneeR = 0.08;
  s.squash = 1;
  return s;
}

function makeBones() {
  const map = {};
  const list = [];
  for (const [name, local] of BONES) {
    const b = new THREE.Bone();
    b.name = name;
    b.position.copy(local);
    map[name] = b;
    list.push(b);
  }
  list[B.hips].add(list[B.spine]);
  list[B.spine].add(list[B.chest]);
  list[B.chest].add(list[B.head]);
  list[B.chest].add(list[B.shL], list[B.shR]);
  list[B.shL].add(list[B.elL]);
  list[B.elL].add(list[B.haL]);
  list[B.shR].add(list[B.elR]);
  list[B.elR].add(list[B.haR]);
  list[B.hips].add(list[B.hiL], list[B.hiR]);
  list[B.hiL].add(list[B.knL]);
  list[B.knL].add(list[B.anL]);
  list[B.hiR].add(list[B.knR]);
  list[B.knR].add(list[B.anR]);
  return { map, list };
}

export function createMinionRig(index) {
  const mat = bodyMatCache[index % bodyMatCache.length];
  const group = new THREE.Group();
  group.scale.setScalar(MINION_SCALE);
  const bodyRig = new THREE.Group();
  group.add(bodyRig);

  const { map, list } = makeBones();
  const mesh = new THREE.SkinnedMesh(ONESIE_GEO, mat);
  mesh.frustumCulled = false;
  bodyRig.add(mesh, list[B.hips]);
  // 先更新骨骼世界矩阵（含 root 缩放），再计算 inverse bind（Skeleton 构造时读取 matrixWorld）
  group.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(list);
  mesh.bind(skeleton);

  const trail = new THREE.Mesh(
    new THREE.ConeGeometry(0.008, 0.06, 6),
    new THREE.MeshBasicMaterial({
      color: '#9fd8ff',
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    }),
  );
  trail.position.set(0, 0.075, -0.038);
  trail.rotation.x = -Math.PI / 2;
  trail.visible = false;
  group.add(trail);

  return {
    group,
    bodyRig,
    mesh,
    skeleton,
    bones: map,
    headPivot: map.head,
    arms: [
      { root: map.shL, elbow: map.elL, hand: map.haL },
      { root: map.shR, elbow: map.elR, hand: map.haR },
    ],
    legs: [
      { root: map.hiL, knee: map.knL, ankle: map.anL },
      { root: map.hiR, knee: map.knR, ankle: map.anR },
    ],
    trail,
    carry: null,
    state: makeState(),
    physics: createPhysics(),
  };
}

export function applyPose(rig, targets, dt) {
  const s = rig.state;
  const k = Math.min(dt, 0.04);

  // 活动布娃娃：步进物理，拿到身体真翻滚角 + 张力调制后的关节倍率
  const phys = stepPhysics(rig.physics, targets, k);
  s._joint = jointScale(phys, targets.soft || 0);

  springTo(s, 'lean', targets.lean, 10, 4.5, k);
  springTo(s, 'roll', targets.roll, 10, 4.5, k);
  springTo(s, 'yaw', targets.yaw || 0, 9, 4.5, k);
  springTo(s, 'headX', targets.headX || 0, 14, 6, k);
  springTo(s, 'headZ', targets.headZ || 0, 14, 6, k);

  // 四肢重力摆：空闲时摆角接管手臂/腿的朝向（软胶自然垂下 + 惯性甩动）
  const b = phys.limbBlend || 0;
  const L = phys.limbs;
  const aim = (base, swing) => base * (1 - b) + swing * b;
  springTo(s, 'axl', aim(targets.axl, L.al.x), 20, 6.5, k);
  springTo(s, 'axr', aim(targets.axr, L.ar.x), 20, 6.5, k);
  springTo(s, 'azl', aim(targets.azl, L.al.z), 18, 5.5, k);
  springTo(s, 'azr', aim(targets.azr, L.ar.z), 18, 5.5, k);
  springTo(s, 'elbL', targets.elbL ?? -0.16, 22, 7, k);
  springTo(s, 'elbR', targets.elbR ?? -0.16, 22, 7, k);

  if (targets.walking) {
    const legK = 1 - Math.exp(-14 * k);
    fastTo(s, 'lxl', targets.lxl, legK);
    fastTo(s, 'lxr', targets.lxr, legK);
    fastTo(s, 'lzl', targets.lzl, legK);
    fastTo(s, 'lzr', targets.lzr, legK);
    fastTo(s, 'kneeL', targets.kneeL ?? 0.08, legK);
    fastTo(s, 'kneeR', targets.kneeR ?? 0.08, legK);
  } else {
    springTo(s, 'lxl', aim(targets.lxl, L.ll.x), 24, 7.5, k);
    springTo(s, 'lxr', aim(targets.lxr, L.lr.x), 24, 7.5, k);
    springTo(s, 'lzl', aim(targets.lzl, L.ll.z), 20, 6, k);
    springTo(s, 'lzr', aim(targets.lzr, L.lr.z), 20, 6, k);
    springTo(s, 'kneeL', targets.kneeL ?? 0.08, 26, 8, k);
    springTo(s, 'kneeR', targets.kneeR ?? 0.08, 26, 8, k);
  }
  springTo(s, 'squash', targets.squash, 50, 10, k);

  const sq = clamp(s.squash, 0.55, 1.35);
  const inv = 1 / Math.sqrt(sq);
  if (phys.rolling) {
    // 真翻滚：物理角速度积分出的角度接管身体，可连续转多圈
    rig.bodyRig.rotation.set(phys.lean, phys.yaw, phys.roll);
  } else {
    rig.bodyRig.rotation.set(s.lean, s.yaw, s.roll);
  }
  rig.bodyRig.position.y = targets.bob || 0;
  rig.bodyRig.scale.set(inv, sq, inv);

  rig.headPivot.rotation.set(s.headX, 0, s.headZ);

  rig.arms[0].root.rotation.set(s.axl, 0, s.azl);
  rig.arms[1].root.rotation.set(s.axr, 0, s.azr);
  rig.arms[0].elbow.rotation.x = s.elbL;
  rig.arms[1].elbow.rotation.x = s.elbR;

  rig.legs[0].root.rotation.set(s.lxl, 0, s.lzl);
  rig.legs[1].root.rotation.set(s.lxr, 0, s.lzr);
  rig.legs[0].knee.rotation.x = s.kneeL;
  rig.legs[1].knee.rotation.x = s.kneeR;

  if (targets.flying) {
    rig.trail.visible = targets.speed > 0.22;
    rig.trail.scale.set(0.9, clamp(targets.speed * 0.65, 0.35, 1.7), 0.9);
  } else if (rig.trail.visible) {
    rig.trail.visible = false;
  }
}

/**
 * 把被抓到的那颗陨石本体挂到小人手上——保留原来的尺寸、颜色、几何。
 * 不再创建一个固定 0.021 的假石头（那会让所有陨石抱着时变成一样大）。
 * @param {object} rig
 * @param {object} fragment Fragments 的 item：{ mesh, size }
 */
export function attachCarry(rig, fragment = null) {
  if (rig.carry) return rig.carry;
  let mesh;
  if (fragment && fragment.mesh) {
    // 直接复用原 mesh 的几何和材质（clone 出独立的，避免放下时 dispose 掉共享资源）
    mesh = new THREE.Mesh(fragment.mesh.geometry, fragment.mesh.material);
    if (fragment.mesh.scale) mesh.scale.copy(fragment.mesh.scale);
    if (fragment.mesh.rotation) mesh.rotation.copy(fragment.mesh.rotation);
  } else {
    // 兜底：无碎片信息时用中等尺寸
    mesh = new THREE.Mesh(
      new THREE.IcosahedronGeometry(1, 1),
      new THREE.MeshStandardMaterial({ color: '#b98a63', roughness: 0.9, flatShading: true }),
    );
    mesh.scale.set(0.035, 0.03, 0.032);
  }
  // 抱在胸前：小人总高 0.13，手在 y≈0.037。按石头实际半径外移，
  // 大块往前下方挪、小块贴胸，避免大石头直接插进身体里（看起来像穿模的贴图）。
  const cr = Math.max(mesh.scale.x, mesh.scale.y, mesh.scale.z);
  mesh.position.set(0, 0.05 + cr * 0.6, 0.026 + cr * 0.75);
  rig.bodyRig.add(mesh);
  rig.carry = mesh;
  return mesh;
}

export function detachCarry(rig) {
  if (!rig.carry) return;
  rig.bodyRig.remove(rig.carry);
  // 几何/材质是复用 Fragments 的共享资源，不在这里 dispose（会破坏其它碎片）
  rig.carry = null;
}

export function resetRig(rig) {
  Object.assign(rig.state, makeState());
  resetPhysics(rig.physics);
  rig.bodyRig.rotation.set(0, 0, 0);
  rig.bodyRig.position.y = 0;
  rig.bodyRig.scale.set(1, 1, 1);
  rig.headPivot.rotation.set(0, 0, 0);
  rig.trail.visible = false;
  for (const arm of rig.arms) {
    arm.root.rotation.set(0, 0, 0);
    arm.elbow.rotation.set(0, 0, 0);
  }
  for (const leg of rig.legs) {
    leg.root.rotation.set(0, 0, 0);
    leg.knee.rotation.set(0, 0, 0);
  }
}

function fastTo(state, key, target, k) {
  state[key] += (target - state[key]) * k;
  state[key + 'V'] = 0;
}

function springTo(state, key, target, stiff, damp, dt) {
  const vKey = `${key}V`;
  const j = state._joint;
  const kStiff = j ? stiff * j.stiff : stiff;
  const kDamp = j ? damp * j.damp : damp;
  state[vKey] += (target - state[key]) * kStiff * dt;
  state[vKey] *= Math.exp(-kDamp * dt);
  // 力矩伺服限幅：关节追不上目标就滞后，橡胶感来源
  if (j && j.limit) {
    state[vKey] = clamp(state[vKey], -j.maxVel * dt, j.maxVel * dt);
  }
  state[key] += state[vKey] * dt;
}
