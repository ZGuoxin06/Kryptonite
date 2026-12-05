import * as THREE from 'three';

/**
 * W4 · 小人程序化骨架（视觉层）。
 *
 * Human: Fall Flat 方向：圆头 + 胶囊躯干 + 两段式手臂/腿 + 弹簧-阻尼关节链。
 * 职责：共享几何/材质、骨架创建、关节弹簧积分、squash & stretch、抱块/拖尾。
 * 不涉及 AI 状态、飞行积分、五池记账——那些在 MinionSystem / MinionFlight。
 */

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/** 合并同材质小几何（实心色，不需要 uv），减少 draw call */
function mergeGeos(parts) {
  const positions = [];
  const normals = [];
  const indices = [];
  let base = 0;
  for (const part of parts) {
    const g = part.geo.clone();
    if (part.scale) g.scale(part.scale[0], part.scale[1], part.scale[2]);
    if (part.pos) g.translate(part.pos[0], part.pos[1], part.pos[2]);
    const p = g.attributes.position.array;
    const n = g.attributes.normal.array;
    for (let i = 0; i < p.length; i++) positions.push(p[i]);
    for (let i = 0; i < n.length; i++) normals.push(n[i]);
    const count = g.attributes.position.count;
    if (g.index) {
      const idx = g.index.array;
      for (let i = 0; i < idx.length; i++) indices.push(idx[i] + base);
    } else {
      for (let i = 0; i < count; i++) indices.push(i + base);
    }
    base += count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  out.setIndex(indices);
  out.computeBoundingSphere();
  return out;
}

const SHARED = {
  // 连体服：躯干带颈托，四肢带肩/肘/髋/膝关节球；关节藏在圆润过渡里
  torsoGeo: mergeGeos([
    { geo: new THREE.CapsuleGeometry(0.0165, 0.024, 4, 10) },
    // 颈托 + 肩窝 + 胯部圆润过渡：把四肢接缝藏进连体服的球面里
    { geo: new THREE.SphereGeometry(0.0130, 10, 8), pos: [0, 0.019, 0] },
    { geo: new THREE.SphereGeometry(0.0095, 8, 6), pos: [0.016, 0.017, 0] },
    { geo: new THREE.SphereGeometry(0.0095, 8, 6), pos: [-0.016, 0.017, 0] },
    { geo: new THREE.SphereGeometry(0.0108, 8, 6), pos: [0.009, -0.012, 0] },
    { geo: new THREE.SphereGeometry(0.0108, 8, 6), pos: [-0.009, -0.012, 0] },
  ]),
  // 头略小、略扁偏椭；无眼，保持整件式布偶的干净轮廓
  headGeo: mergeGeos([
    { geo: new THREE.SphereGeometry(0.0178, 16, 12), scale: [1, 0.86, 0.94] },
  ]),
  upperArmGeo: mergeGeos([
    { geo: new THREE.CapsuleGeometry(0.0060, 0.012, 4, 8) },
    { geo: new THREE.SphereGeometry(0.0078, 8, 6) },
  ]),
  // 前臂 + 肘球 + 手、小腿 + 膝球 + 脚 各自合并为一个 mesh
  foreArmGeo: mergeGeos([
    { geo: new THREE.CapsuleGeometry(0.0052, 0.010, 4, 8) },
    { geo: new THREE.SphereGeometry(0.0065, 6, 6), pos: [0, -0.010, 0] },
  ]),
  thighGeo: mergeGeos([
    { geo: new THREE.CapsuleGeometry(0.0070, 0.008, 4, 8) },
    { geo: new THREE.SphereGeometry(0.0095, 8, 6) },
  ]),
  shinGeo: mergeGeos([
    { geo: new THREE.CapsuleGeometry(0.0062, 0.008, 4, 8) },
    { geo: new THREE.SphereGeometry(0.0068, 6, 6), pos: [0, -0.010, 0.003], scale: [1, 0.75, 1.35] },
  ]),
  carryGeo: new THREE.IcosahedronGeometry(0.022, 0),
  carryMat: new THREE.MeshStandardMaterial({ color: '#8b6a4e', roughness: 0.82, flatShading: true }),
  // 橡胶连体服：低清漆 + 柔和高光/缎面 sheen，偏哑光，不塑料
  bodyMats: ['#ece2d1', '#e6dac6', '#f0e7d8'].map(
    (c) => new THREE.MeshPhysicalMaterial({
      color: c,
      roughness: 0.41,
      metalness: 0,
      clearcoat: 0.28,
      clearcoatRoughness: 0.5,
      sheen: 0.45,
      sheenColor: new THREE.Color('#fff1dc'),
      sheenRoughness: 0.8,
      specularIntensity: 0.6,
      emissive: new THREE.Color('#2b1d12'),
      emissiveIntensity: 0.045,
    }),
  ),
  trailGeo: new THREE.ConeGeometry(0.008, 0.06, 6),
  trailMat: new THREE.MeshBasicMaterial({
    color: '#9fd8ff',
    transparent: true,
    opacity: 0.32,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  }),
};const JOINTS = [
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

export function createMinionRig(index) {
  const mat = SHARED.bodyMats[index % SHARED.bodyMats.length];
  const group = new THREE.Group();
  const bodyRig = new THREE.Group();
  group.add(bodyRig);

  const torso = new THREE.Mesh(SHARED.torsoGeo, mat);
  torso.position.y = 0.058;
  bodyRig.add(torso);

  // 头部：小扁椭圆头，无眼；头有独立枢轴，做滞后/点头
  const headPivot = new THREE.Group();
  headPivot.position.y = 0.084;
  bodyRig.add(headPivot);

  const head = new THREE.Mesh(SHARED.headGeo, mat);
  head.position.y = 0.004;
  headPivot.add(head);

  const arms = [];
  for (const sx of [-1, 1]) {
    const root = new THREE.Group();
    root.position.set(sx * 0.016, 0.075, 0);
    bodyRig.add(root);

    const upper = new THREE.Mesh(SHARED.upperArmGeo, mat);
    upper.position.y = -0.0065;
    root.add(upper);

    const elbow = new THREE.Group();
    elbow.position.y = -0.018;
    root.add(elbow);

    const fore = new THREE.Mesh(SHARED.foreArmGeo, mat);
    fore.position.y = -0.008;
    elbow.add(fore);

    arms.push({ root, elbow });
  }

  const legs = [];
  for (const sx of [-1, 1]) {
    const root = new THREE.Group();
    root.position.set(sx * 0.009, 0.046, 0);
    bodyRig.add(root);

    const thigh = new THREE.Mesh(SHARED.thighGeo, mat);
    thigh.position.y = -0.008;
    root.add(thigh);

    const knee = new THREE.Group();
    knee.position.y = -0.019;
    root.add(knee);

    const shin = new THREE.Mesh(SHARED.shinGeo, mat);
    shin.position.y = -0.008;
    knee.add(shin);

    legs.push({ root, knee });
  }

  const trail = new THREE.Mesh(SHARED.trailGeo, SHARED.trailMat);
  trail.position.set(0, 0.05, -0.032);
  trail.rotation.x = -Math.PI / 2;
  trail.visible = false;
  group.add(trail);

  return {
    group,
    bodyRig,
    headPivot,
    arms,
    legs,
    trail,
    carry: null,
    state: makeState(),
  };
}

/**
 * 把姿态目标落到骨架上。
 * targets: 见 MinionPoses.poseFor()；所有关节走弹簧-阻尼积分。
 */
export function applyPose(rig, targets, dt) {
  const s = rig.state;
  const k = Math.min(dt, 0.04);

  // 身体/头/手臂：更软的弹簧，缓入缓出并带松弛过冲
  springTo(s, 'lean', targets.lean, 10, 4.5, k);
  springTo(s, 'roll', targets.roll, 10, 4.5, k);
  springTo(s, 'yaw', targets.yaw || 0, 9, 4.5, k);
  springTo(s, 'headX', targets.headX || 0, 14, 6, k);
  springTo(s, 'headZ', targets.headZ || 0, 14, 6, k);

  springTo(s, 'axl', targets.axl, 20, 6.5, k);
  springTo(s, 'axr', targets.axr, 20, 6.5, k);
  springTo(s, 'azl', targets.azl, 18, 5.5, k);
  springTo(s, 'azr', targets.azr, 18, 5.5, k);
  springTo(s, 'elbL', targets.elbL ?? -0.16, 22, 7, k);
  springTo(s, 'elbR', targets.elbR ?? -0.16, 22, 7, k);

  // 腿在真正行走时用快速低通跟随步态（脚不滑行）；停下后回到软弹簧
  if (targets.walking) {
    const legK = 1 - Math.exp(-14 * k);
    fastTo(s, 'lxl', targets.lxl, legK);
    fastTo(s, 'lxr', targets.lxr, legK);
    fastTo(s, 'lzl', targets.lzl, legK);
    fastTo(s, 'lzr', targets.lzr, legK);
    fastTo(s, 'kneeL', targets.kneeL ?? 0.08, legK);
    fastTo(s, 'kneeR', targets.kneeR ?? 0.08, legK);
  } else {
    springTo(s, 'lxl', targets.lxl, 24, 7.5, k);
    springTo(s, 'lxr', targets.lxr, 24, 7.5, k);
    springTo(s, 'lzl', targets.lzl, 20, 6, k);
    springTo(s, 'lzr', targets.lzr, 20, 6, k);
    springTo(s, 'kneeL', targets.kneeL ?? 0.08, 26, 8, k);
    springTo(s, 'kneeR', targets.kneeR ?? 0.08, 26, 8, k);
  }

  springTo(s, 'squash', targets.squash, 50, 10, k);

  const sq = clamp(s.squash, 0.55, 1.35);
  const inv = 1 / Math.sqrt(sq);
  rig.bodyRig.rotation.set(s.lean, s.yaw, s.roll);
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

export function attachCarry(rig) {
  if (rig.carry) return rig.carry;
  const mesh = new THREE.Mesh(SHARED.carryGeo, SHARED.carryMat);
  mesh.position.set(0, 0.058, 0.034);
  mesh.scale.set(1, 0.92, 0.92);
  rig.bodyRig.add(mesh);
  rig.carry = mesh;
  return mesh;
}

export function detachCarry(rig) {
  if (!rig.carry) return;
  rig.bodyRig.remove(rig.carry);
  rig.carry = null;
}

export function resetRig(rig) {
  Object.assign(rig.state, makeState());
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

/** 一维弹簧-阻尼节点（积分稳定，dt 上限 40ms） */
function springTo(state, key, target, stiff, damp, dt) {
  const vKey = `${key}V`;
  state[vKey] += (target - state[key]) * stiff * dt;
  state[vKey] *= Math.exp(-damp * dt);
  state[key] += state[vKey] * dt;
}
