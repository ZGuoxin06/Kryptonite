import * as THREE from 'three';
import { MINION_HEIGHT } from '../core/config.js';

/**
 * 家畜：猪 / 牛 / 羊 / 狗 / 鸡。
 *
 * 全部用低面数的盒子 + 二十面体拼出来（和外星小人、树、房子一样不依赖外部模型），
 * 尺寸一律按「小人身高 M」推导 —— 改小人体型时这里自动跟着变，
 * 牛约等于 0.95 个成年人高、鸡只有半个小人高，站在一起不会大小失衡。
 *
 * 每种动物只在第一次用到时建一次「原型」，之后 clone(true) 复用：
 * 几何体和材质是共享的，几十只动物也只有几十份几何体。
 */
const M = MINION_HEIGHT;

export const ANIMAL_KINDS = ['pig', 'cow', 'sheep', 'dog', 'chicken'];

/** 中文名（HUD / 测试用） */
export const ANIMAL_NAMES = { pig: '猪', cow: '牛', sheep: '羊', dog: '狗', chicken: '鸡' };

/** 步态相位速度（rad/s）：鸡碎步快、牛慢悠悠 */
const GAIT = { pig: 8.5, cow: 6.0, sheep: 7.2, dog: 12.0, chicken: 15.0 };

/** 行走线速度（世界单位/秒）：小人步速约 0.74，动物都更慢，看着像在放牧 */
const SPEED = { pig: 0.24, cow: 0.16, sheep: 0.2, dog: 0.34, chicken: 0.22 };

/** 碰撞半径（被炸飞 / 被碎块撞时用），约体长的一半 */
const RADIUS = { pig: 0.11, cow: 0.14, sheep: 0.11, dog: 0.09, chicken: 0.06 };

/* ---------------- 建模小工具 ---------------- */

const mat = (color, opts = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.88, flatShading: true, ...opts });

const box = (w, h, d, m) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);

const cyl = (rt, rb, h, seg, m) => new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), m);

const cone = (r, h, seg, m) => new THREE.Mesh(new THREE.ConeGeometry(r, h, seg), m);

/** 低面数椭球：羊毛、猪/鸡的身子用它，比方盒子柔和 */
const ball = (rx, ry, rz, m) => {
  const mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 0), m);
  mesh.scale.set(rx, ry, rz);
  return mesh;
};

/**
 * 四条腿：圆柱顶面当髋关节（几何体先下移半个长度），
 * 之后绕 x 轴摆动时脚就在地面画弧，不会整条腿平移。
 */
function addLegs(g, m, { h, r, x, zf, zb }) {
  const geo = new THREE.CylinderGeometry(r, r * 1.12, h, 5);
  geo.translate(0, -h / 2, 0);
  const spots = [
    [-x, zf, 'leg0'], // 前左
    [x, zf, 'leg1'], // 前右
    [-x, zb, 'leg2'], // 后左
    [x, zb, 'leg3'], // 后右
  ];
  for (const [lx, lz, name] of spots) {
    const leg = new THREE.Mesh(geo, m);
    leg.name = name;
    leg.position.set(lx, h, lz);
    g.add(leg);
  }
}

/* ---------------- 五种家畜 ---------------- */

/** 牛：奶白身子 + 深色环带 + 犄角，肩膀约到小人胸口 */
function buildCow() {
  const g = new THREE.Group();
  const skin = mat('#efece2');
  const patch = mat('#57432f');
  const pink = mat('#d9a49b');
  const horn = mat('#d9cfa8');
  const hoof = mat('#3a2d24');

  const legH = 0.42 * M;
  const body = box(0.38 * M, 0.4 * M, 1.02 * M, skin);
  body.name = 'body';
  body.position.y = legH + 0.2 * M;
  g.add(body);

  // 花斑做成横跨身子的深色环带：两侧都能看见，也不会像贴片那样浮在表面
  const band1 = box(0.4 * M, 0.2 * M, 0.24 * M, patch);
  band1.position.set(0, legH + 0.24 * M, 0.15 * M);
  const band2 = box(0.4 * M, 0.13 * M, 0.15 * M, patch);
  band2.position.set(0, legH + 0.13 * M, -0.2 * M);
  g.add(band1, band2);

  const head = box(0.28 * M, 0.26 * M, 0.3 * M, skin);
  head.position.set(0, legH + 0.29 * M, 0.62 * M);
  g.add(head);
  const snout = box(0.2 * M, 0.13 * M, 0.12 * M, pink);
  snout.position.set(0, legH + 0.24 * M, 0.79 * M);
  g.add(snout);

  for (const s of [-1, 1]) {
    const ear = box(0.1 * M, 0.05 * M, 0.09 * M, skin);
    ear.position.set(s * 0.19 * M, legH + 0.36 * M, 0.58 * M);
    ear.rotation.z = s * 0.28;
    g.add(ear);
    const h = cone(0.035 * M, 0.16 * M, 4, horn);
    h.position.set(s * 0.1 * M, legH + 0.45 * M, 0.58 * M);
    h.rotation.z = s * 0.5;
    g.add(h);
  }

  const tail = cyl(0.012 * M, 0.012 * M, 0.26 * M, 4, skin);
  tail.position.set(0, legH + 0.3 * M, -0.57 * M);
  tail.rotation.x = -0.25;
  g.add(tail);
  const tuft = ball(0.035 * M, 0.055 * M, 0.035 * M, patch);
  tuft.position.set(0, legH + 0.18 * M, -0.65 * M);
  g.add(tuft);

  addLegs(g, hoof, { h: legH, r: 0.042 * M, x: 0.13 * M, zf: 0.34 * M, zb: -0.34 * M });
  return g;
}

/** 羊：一团低面数羊毛 + 深色脸，腿细 */
function buildSheep() {
  const g = new THREE.Group();
  const wool = mat('#f3f0e3');
  // 脸别用近黑：站在远处时整只羊会和穿白色宇航服的小人混淆
  const face = mat('#7a6350');
  const legM = mat('#39302a');

  const legH = 0.3 * M;
  const body = ball(0.3 * M, 0.23 * M, 0.4 * M, wool);
  body.name = 'body';
  body.position.y = legH + 0.23 * M;
  g.add(body);

  // 背上叠几颗羊毛团，低面数棱角正好充当蓬松的羊毛
  const tufts = [
    [0.17, 0.14, 0.13, 0.15],
    [-0.16, 0.13, -0.09, 0.14],
    [0.05, 0.19, -0.19, 0.13],
    [-0.09, 0.17, 0.23, 0.12],
  ];
  for (const [x, y, z, s] of tufts) {
    const tuft = ball(s * M, s * 0.8 * M, s * M, wool);
    tuft.position.set(x * M, legH + (0.23 + y) * M, z * M);
    g.add(tuft);
  }

  const head = ball(0.13 * M, 0.14 * M, 0.17 * M, face);
  head.position.set(0, legH + 0.33 * M, 0.44 * M);
  g.add(head);
  for (const s of [-1, 1]) {
    const ear = box(0.09 * M, 0.04 * M, 0.07 * M, face);
    ear.position.set(s * 0.14 * M, legH + 0.37 * M, 0.4 * M);
    ear.rotation.z = s * 0.4;
    g.add(ear);
  }

  const tail = ball(0.05 * M, 0.06 * M, 0.05 * M, wool);
  tail.position.set(0, legH + 0.28 * M, -0.42 * M);
  g.add(tail);

  addLegs(g, legM, { h: legH, r: 0.032 * M, x: 0.13 * M, zf: 0.22 * M, zb: -0.22 * M });
  return g;
}

/** 猪：粉身子 + 大鼻头 + 卷尾巴，四条短腿 */
function buildPig() {
  const g = new THREE.Group();
  const skin = mat('#e5a1a6');
  const snoutM = mat('#d68b92');
  const hoof = mat('#8f5f63');

  const legH = 0.22 * M;
  const body = box(0.34 * M, 0.32 * M, 0.86 * M, skin);
  body.name = 'body';
  body.position.y = legH + 0.16 * M;
  g.add(body);

  const head = box(0.26 * M, 0.24 * M, 0.26 * M, skin);
  head.position.set(0, legH + 0.2 * M, 0.5 * M);
  g.add(head);
  const snout = box(0.14 * M, 0.11 * M, 0.1 * M, snoutM);
  snout.position.set(0, legH + 0.18 * M, 0.65 * M);
  g.add(snout);

  for (const s of [-1, 1]) {
    const ear = cone(0.07 * M, 0.11 * M, 3, skin);
    ear.position.set(s * 0.09 * M, legH + 0.34 * M, 0.44 * M);
    ear.rotation.set(-0.35, 0, s * 0.3);
    g.add(ear);
  }

  // 卷尾巴：一个小圆环，最省事的「猪」信号
  const tail = new THREE.Mesh(new THREE.TorusGeometry(0.035 * M, 0.009 * M, 4, 8), skin);
  tail.position.set(0, legH + 0.28 * M, -0.45 * M);
  tail.rotation.y = Math.PI / 2;
  g.add(tail);

  addLegs(g, hoof, { h: legH, r: 0.036 * M, x: 0.11 * M, zf: 0.28 * M, zb: -0.28 * M });
  return g;
}

/** 狗：瘦长身子 + 立耳 + 上翘的尾巴 */
function buildDog() {
  const g = new THREE.Group();
  const fur = mat('#a9743f');
  const muzzleM = mat('#e8dcc8');
  const paw = mat('#6f4a26');

  const legH = 0.3 * M;
  const body = box(0.24 * M, 0.22 * M, 0.62 * M, fur);
  body.name = 'body';
  body.position.y = legH + 0.11 * M;
  g.add(body);

  const head = box(0.22 * M, 0.2 * M, 0.24 * M, fur);
  head.position.set(0, legH + 0.25 * M, 0.36 * M);
  g.add(head);
  const muzzle = box(0.12 * M, 0.09 * M, 0.14 * M, muzzleM);
  muzzle.position.set(0, legH + 0.21 * M, 0.5 * M);
  g.add(muzzle);

  for (const s of [-1, 1]) {
    const ear = cone(0.048 * M, 0.1 * M, 3, fur);
    ear.position.set(s * 0.08 * M, legH + 0.36 * M, 0.33 * M);
    ear.rotation.z = s * 0.18;
    g.add(ear);
  }

  const tail = cyl(0.018 * M, 0.03 * M, 0.24 * M, 4, fur);
  tail.position.set(0, legH + 0.24 * M, -0.36 * M);
  tail.rotation.x = 0.6;
  g.add(tail);

  addLegs(g, paw, { h: legH, r: 0.032 * M, x: 0.09 * M, zf: 0.2 * M, zb: -0.2 * M });
  return g;
}

/** 鸡：蛋形身子 + 鸡冠 + 尖喙 + 尾羽，两条细腿 */
function buildChicken() {
  const g = new THREE.Group();
  const feather = mat('#f6f2e6');
  const comb = mat('#cf4640');
  const beakM = mat('#e0a83c');
  const legM = mat('#c98a35');

  const legH = 0.15 * M;
  const body = ball(0.15 * M, 0.17 * M, 0.2 * M, feather);
  body.name = 'body';
  body.position.y = legH + 0.13 * M;
  g.add(body);

  const head = ball(0.09 * M, 0.09 * M, 0.09 * M, feather);
  head.position.set(0, legH + 0.27 * M, 0.15 * M);
  g.add(head);

  const beak = cone(0.035 * M, 0.08 * M, 4, beakM);
  beak.position.set(0, legH + 0.26 * M, 0.24 * M);
  beak.rotation.x = Math.PI / 2;
  g.add(beak);

  // 鸡冠：两片红方块立在头顶
  for (const [dz, s] of [[0.02, 0.045], [-0.03, 0.035]]) {
    const c = box(0.02 * M, 0.06 * M, s * M, comb);
    c.position.set(0, legH + 0.35 * M, (0.15 + dz) * M);
    g.add(c);
  }

  // 尾羽：两片向后上方翘起的薄板
  for (const s of [-1, 1]) {
    const f = box(0.02 * M, 0.13 * M, 0.1 * M, feather);
    f.position.set(s * 0.03 * M, legH + 0.22 * M, -0.19 * M);
    f.rotation.set(-0.7, 0, s * 0.25);
    g.add(f);
  }

  const legGeo = new THREE.CylinderGeometry(0.016 * M, 0.018 * M, legH, 4);
  legGeo.translate(0, -legH / 2, 0);
  [[-0.05, 'leg0'], [0.05, 'leg1']].forEach(([x, name]) => {
    const leg = new THREE.Mesh(legGeo, legM);
    leg.name = name;
    leg.position.set(x * M, legH, 0);
    g.add(leg);
  });

  return g;
}

const BUILDERS = {
  cow: buildCow,
  sheep: buildSheep,
  pig: buildPig,
  dog: buildDog,
  chicken: buildChicken,
};

/** 每种只建一次原型，之后 clone(true) 复用几何体与材质 */
const PROTOS = new Map();

function protoOf(kind) {
  let p = PROTOS.get(kind);
  if (!p) {
    p = BUILDERS[kind]();
    PROTOS.set(kind, p);
  }
  return p;
}

/**
 * 造一只动物。返回的 Group 上带好行走动画需要的引用：
 *   userData.dir       当前站的方向（Ecology 负责贴地摆放）
 *   userData.legs      四条腿（鸡两条），按 [0, π, π, 0] 相位摆动
 *   userData.body      身子网格，走路时上下起伏
 *   userData.phase     步态相位
 *   userData.speed     线速度（世界单位/秒）
 *   userData.gait      相位角速度
 *   userData.radius    碰撞半径（被炸飞时用）
 */
export function createAnimal(kind) {
  const k = BUILDERS[kind] ? kind : 'pig';
  const g = protoOf(k).clone(true);
  const body = g.getObjectByName('body');
  const legs = ['leg0', 'leg1', 'leg2', 'leg3']
    .map((n) => g.getObjectByName(n))
    .filter(Boolean);

  g.userData.kind = k;
  g.userData.name = ANIMAL_NAMES[k];
  g.userData.body = body;
  g.userData.baseY = body ? body.position.y : 0;
  g.userData.legs = legs;
  g.userData.phase = Math.random() * Math.PI * 2;
  // 同种的个体也有快慢 / 大小差别，一群鸡不会像复制粘贴
  g.userData.gait = GAIT[k] * (0.9 + Math.random() * 0.25);
  g.userData.speed = SPEED[k] * (0.85 + Math.random() * 0.3);
  g.userData.radius = RADIUS[k];
  g.userData.targetScale = 0.9 + Math.random() * 0.2;
  return g;
}
