/**
 * 具象化攻击层 —— 三种招式各有一套“真的在打”的实体，而不是只在地上留个坑。
 *
 *   拳击 punch：一记具象拳头从上方砸下 → 落点炸开（可连发，拳越快打得越密）
 *   斩击 slash：一道半月剑气贴着地表横扫，蓄力越满波越宽越亮
 *   掌击 boom ：如来神掌从天而降拍在星球上（可连发）
 *   一阳指 laser：一根手指点到哪，一束激光贯穿星球，前后各留一个孔
 *   蓄力 charge：斩击摇手机时，脚下聚起旋转光环 + 光柱，进度越高越亮
 *
 * 只依赖 three 与 config；贴图用 canvas 程序化生成，不引外部资源。
 * 所有实体池化，update(dt) 由 ImpactFx 统一驱动。
 */
import * as THREE from 'three';
import { PLANET_RADIUS, WORLD_SCALE } from '../core/config.js';

const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const UP = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

const MISSILE_POOL = 30;
const WAVE_POOL = 8;
const PALM_POOL = 6;
// 连击很快（100ms 一拳、单拳飞行 0.3s），池必须大于「同时飞着的拳数」，
// 否则会复用还没落地的槽位、把 onHit 覆盖掉，破坏只能等 0.95s 兜底 → 手感断档。
const FIST_POOL = 12;
const LASER_POOL = 3;

function canvas2d(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')];
}

function toTexture(canvas) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** 圆形柔光：导弹尾焰 / 掌心光晕共用 */
function glowTexture() {
  const [c, ctx] = canvas2d(128, 128);
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.28, 'rgba(255,226,170,0.85)');
  g.addColorStop(0.62, 'rgba(255,140,60,0.28)');
  g.addColorStop(1, 'rgba(255,120,40,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return toTexture(c);
}

/** 剑气：一道上挑的月牙刀光，两端淡出 */
function waveTexture() {
  const [c, ctx] = canvas2d(512, 256);
  ctx.translate(256, 170);
  ctx.lineCap = 'round';
  const layers = [
    [52, 'rgba(90,190,255,0.20)', 30],
    [30, 'rgba(150,225,255,0.40)', 22],
    [15, 'rgba(215,245,255,0.72)', 12],
    [6, 'rgba(255,255,255,0.98)', 6],
  ];
  for (const [w, color, blur] of layers) {
    ctx.beginPath();
    ctx.arc(0, 150, 230, Math.PI * 1.15, Math.PI * 1.85);
    ctx.lineWidth = w;
    ctx.strokeStyle = color;
    ctx.shadowBlur = blur;
    ctx.shadowColor = color;
    ctx.stroke();
  }
  // 两端削掉，避免方片边缘露馅
  ctx.globalCompositeOperation = 'destination-in';
  // 注意：这里已经 translate 过，渐变要按“当前用户坐标”写（-256..256），
  // 写成 0..512 会让左半边落到渐变起点之前，被整块擦成透明。
  const fade = ctx.createLinearGradient(-256, 0, 256, 0);
  fade.addColorStop(0, 'rgba(0,0,0,0)');
  fade.addColorStop(0.22, 'rgba(0,0,0,1)');
  fade.addColorStop(0.78, 'rgba(0,0,0,1)');
  fade.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = fade;
  ctx.fillRect(-256, -170, 512, 256);
  return toTexture(c);
}

/** 柔光圆点：蓄力环绕粒子用，避免默认硬方块 */
function dotTexture() {
  const [c, ctx] = canvas2d(64, 64);
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.4, 'rgba(255,255,255,0.75)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return toTexture(c);
}

/**
 * 激光能量流：沿光束长度滚动的亮纹，贴在 core 外层做出“能量在流动”的感觉。
 * 横向为周向、纵向为轴向；透明区域让底下的光柱透出来。
 */
function beamTexture() {
  const [c, ctx] = canvas2d(64, 256);
  ctx.clearRect(0, 0, 64, 256);
  // 一条条斜向的能量结，重复度高一点
  for (let i = -1; i < 14; i += 1) {
    const y = i * 22;
    const g = ctx.createLinearGradient(0, y, 0, y + 22);
    g.addColorStop(0, 'rgba(190,240,255,0)');
    g.addColorStop(0.42, 'rgba(220,250,255,0.85)');
    g.addColorStop(0.5, 'rgba(255,255,255,1)');
    g.addColorStop(0.58, 'rgba(220,250,255,0.85)');
    g.addColorStop(1, 'rgba(190,240,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, y, 64, 22);
  }
  // 周向两端淡出，避免圆柱接缝处出现硬边
  const side = ctx.createLinearGradient(0, 0, 64, 0);
  side.addColorStop(0, 'rgba(0,0,0,1)');
  side.addColorStop(0.15, 'rgba(0,0,0,0)');
  side.addColorStop(0.85, 'rgba(0,0,0,0)');
  side.addColorStop(1, 'rgba(0,0,0,1)');
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = side;
  ctx.fillRect(0, 0, 64, 256);
  const t = toTexture(c);
  t.wrapT = THREE.RepeatWrapping;
  return t;
}

/**
 * 如来神掌贴图：一张正面张开的金色手掌。
 * 先画白色手形到离屏层，再用 source-in 上色，最后叠三层描边 + 掌纹 + 掌心法印。
 * 这样五指之间是分开的、边缘有金线，不再是一块扁平橙色。
 */
function palmTexture() {
  const S = 512;
  const [c, ctx] = canvas2d(S, S);

  // 1) 白色手形（作为alpha模板）
  const [shape, sctx] = canvas2d(S, S);
  sctx.fillStyle = '#fff';
  sctx.strokeStyle = '#fff';
  sctx.lineCap = 'round';
  sctx.lineJoin = 'round';
  sctx.beginPath();
  sctx.ellipse(256, 326, 120, 106, 0, 0, TAU); // 掌心
  sctx.fill();
  sctx.beginPath();
  sctx.ellipse(256, 432, 76, 56, 0, 0, TAU); // 手腕
  sctx.fill();
  // 四指：圆头粗线直接得到胶囊，轻微外张
  const fingers = [
    [172, 168, 30, 182, -0.10],
    [230, 140, 31, 214, -0.03],
    [292, 142, 30, 208, 0.03],
    [348, 174, 27, 172, 0.11],
  ];
  for (const [x, y, r, len, rot] of fingers) {
    const dx = Math.sin(rot) * len * 0.5;
    sctx.lineWidth = r * 2;
    sctx.beginPath();
    sctx.moveTo(x + dx, y + len * 0.5);
    sctx.lineTo(x - dx, y - len * 0.5);
    sctx.stroke();
  }
  // 拇指：从左掌根斜伸出去
  sctx.lineWidth = 54;
  sctx.beginPath();
  sctx.moveTo(156, 344);
  sctx.lineTo(92, 256);
  sctx.stroke();

  // 2) 给手形上色：深橙→亮金的径向渐变
  const tint = (color) => {
    const [tc, tctx] = canvas2d(S, S);
    tctx.drawImage(shape, 0, 0);
    tctx.globalCompositeOperation = 'source-in';
    if (typeof color === 'string') {
      tctx.fillStyle = color;
    } else {
      const g = tctx.createRadialGradient(250, 316, 16, 256, 320, 236);
      g.addColorStop(0, '#fff6d2');
      g.addColorStop(0.34, '#ffd777');
      g.addColorStop(0.7, '#ff9c3c');
      g.addColorStop(1, '#bd4d18');
      tctx.fillStyle = g;
    }
    tctx.fillRect(0, 0, S, S);
    return tc;
  };
  const body = tint(null);

  // 3) 掌纹 + 掌心法印（画在上色层上）
  {
    const bctx = body.getContext('2d');
    bctx.lineCap = 'round';
    bctx.strokeStyle = 'rgba(255,248,214,0.42)';
    bctx.lineWidth = 5;
    // 感情线 / 智慧线 / 生命线
    bctx.beginPath();
    bctx.moveTo(150, 300); bctx.quadraticCurveTo(256, 250, 368, 296); bctx.stroke();
    bctx.beginPath();
    bctx.moveTo(152, 340); bctx.quadraticCurveTo(250, 312, 360, 344); bctx.stroke();
    bctx.beginPath();
    bctx.moveTo(190, 268); bctx.quadraticCurveTo(158, 348, 214, 410); bctx.stroke();
    // 掌心法印：同心圆 + 八道放射
    const cx = 256, cy = 330;
    bctx.strokeStyle = 'rgba(255,252,224,0.62)';
    bctx.lineWidth = 4;
    bctx.beginPath(); bctx.arc(cx, cy, 58, 0, TAU); bctx.stroke();
    bctx.beginPath(); bctx.arc(cx, cy, 42, 0, TAU); bctx.stroke();
    bctx.lineWidth = 3;
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * TAU;
      bctx.beginPath();
      bctx.moveTo(cx + Math.cos(a) * 62, cy + Math.sin(a) * 62);
      bctx.lineTo(cx + Math.cos(a) * 86, cy + Math.sin(a) * 86);
      bctx.stroke();
    }
    bctx.fillStyle = 'rgba(255,252,224,0.72)';
    bctx.beginPath(); bctx.arc(cx, cy, 10, 0, TAU); bctx.fill();
  }

  // 4) 三层描边：外深褐 → 金 → 上色本体（放大绘制形成连贯轮廓）
  const dark = tint('#7d2d0a');
  const gold = tint('#ffd884');
  const ring = (img, scale) => {
    const s = S * scale;
    ctx.drawImage(img, (S - s) * 0.5, (S - s) * 0.5, s, s);
  };
  ring(dark, 1.052);
  ring(gold, 1.026);
  ctx.drawImage(body, 0, 0);
  return toTexture(c);
}

/**
 * 拳头贴图：正面握拳——四个指节 + 横压的拇指 + 拳峰高光，金边。
 * 和手掌复用同一套「白色模板 → source-in 上色 → 三层描边」手法。
 */
function fistTexture() {
  const S = 512;
  const [c, ctx] = canvas2d(S, S);

  // 1) 白色拳头轮廓（alpha 模板）
  const [shape, sctx] = canvas2d(S, S);
  sctx.fillStyle = '#fff';
  sctx.strokeStyle = '#fff';
  sctx.lineJoin = 'round';
  sctx.lineCap = 'round';
  // 手腕：从拳底伸出
  sctx.beginPath();
  sctx.ellipse(258, 452, 58, 46, 0, 0, TAU);
  sctx.fill();
  // 拳身：蜷起的手指 + 掌根，略收窄的圆角块
  sctx.beginPath();
  sctx.moveTo(158, 258);
  sctx.quadraticCurveTo(158, 176, 252, 174);
  sctx.quadraticCurveTo(352, 174, 356, 258);
  sctx.lineTo(356, 386);
  sctx.quadraticCurveTo(356, 428, 314, 432);
  sctx.lineTo(204, 432);
  sctx.quadraticCurveTo(158, 428, 158, 386);
  sctx.closePath();
  sctx.fill();
  // 四个指节：明显凸出拳身上沿的圆丘，半径依次变化
  for (const [x, y, rx, ry] of [
    [190, 176, 46, 52], [252, 158, 49, 58], [314, 166, 47, 54], [364, 190, 40, 46],
  ]) {
    sctx.beginPath();
    sctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    sctx.fill();
  }
  // 拇指：从左下斜压过拳面，末端圆头搭在指节上
  sctx.lineWidth = 60;
  sctx.beginPath();
  sctx.moveTo(196, 330);
  sctx.lineTo(228, 300);
  sctx.stroke();
  sctx.beginPath();
  sctx.arc(232, 296, 30, 0, TAU);
  sctx.fill();

  // 2) 上色：斜向金属渐变
  const tint = (color) => {
    const [tc, tctx] = canvas2d(S, S);
    tctx.drawImage(shape, 0, 0);
    tctx.globalCompositeOperation = 'source-in';
    if (typeof color === 'string') {
      tctx.fillStyle = color;
    } else {
      const g = tctx.createLinearGradient(150, 150, 380, 460);
      g.addColorStop(0, '#fff4d4');
      g.addColorStop(0.32, '#ffc45c');
      g.addColorStop(0.72, '#ef8a2c');
      g.addColorStop(1, '#a34510');
      tctx.fillStyle = g;
    }
    tctx.fillRect(0, 0, S, S);
    return tc;
  };
  const body = tint(null);

  // 3) 指节分隔线 + 拳峰高光 + 拇指关节
  {
    const bctx = body.getContext('2d');
    bctx.lineCap = 'round';
    // 指节分隔：四条深沟从指缝往下延伸，让"四根手指"读得出来
    bctx.strokeStyle = 'rgba(110,42,6,0.55)';
    bctx.lineWidth = 7;
    for (const [x, y0] of [[222, 208], [284, 192], [341, 200]]) {
      bctx.beginPath();
      bctx.moveTo(x, y0);
      bctx.lineTo(x + 4, y0 + 62);
      bctx.stroke();
    }
    // 每个指节上一道弧形高光
    bctx.strokeStyle = 'rgba(255,250,226,0.68)';
    bctx.lineWidth = 9;
    for (const [x, y, rx, ry] of [
      [190, 168, 30, 34], [252, 150, 32, 38], [314, 158, 30, 35], [364, 182, 26, 30],
    ]) {
      bctx.beginPath();
      bctx.ellipse(x, y, rx, ry, 0, Math.PI * 1.12, Math.PI * 1.88);
      bctx.stroke();
    }
    // 拇指关节褶皱
    bctx.strokeStyle = 'rgba(110,42,6,0.4)';
    bctx.lineWidth = 5;
    bctx.beginPath();
    bctx.moveTo(214, 322);
    bctx.lineTo(238, 306);
    bctx.stroke();
  }

  // 4) 三层描边：外深褐 → 金 → 本体
  const dark = tint('#7d2d0a');
  const gold = tint('#ffd884');
  const ring = (img, scale) => {
    const s = S * scale;
    ctx.drawImage(img, (S - s) * 0.5, (S - s) * 0.5, s, s);
  };
  ring(dark, 1.075);
  ring(gold, 1.036);
  ctx.drawImage(body, 0, 0);
  return toTexture(c);
}

/**
 * 立体刀身：一段带厚度的月牙，正反面与斜切边由 ExtrudeGeometry 生成法线，
 * 交给场景灯光打出真实的明暗，而不是一张平面贴图假装发光。
 */
function bladeGeometry(halfWidth = 0.11, innerRatio = 0.62, depth = 0.075) {
  const R = 0.58;
  const cy = -0.3;
  const a0 = Math.PI * 0.12;
  const a1 = Math.PI * 0.88;
  const segs = 28;
  const shape = new THREE.Shape();
  const point = (a, r) => [Math.cos(a) * r, cy + Math.sin(a) * r];
  for (let i = 0; i <= segs; i += 1) {
    const t = i / segs;
    const a = a0 + (a1 - a0) * t;
    const w = halfWidth * Math.pow(Math.sin(Math.PI * t), 0.55);
    const [x, y] = point(a, R + w);
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  for (let i = segs; i >= 0; i -= 1) {
    const t = i / segs;
    const a = a0 + (a1 - a0) * t;
    const w = halfWidth * Math.pow(Math.sin(Math.PI * t), 0.55);
    const [x, y] = point(a, R - w * innerRatio);
    shape.lineTo(x, y);
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    steps: 1,
    bevelEnabled: true,
    bevelSegments: 2,
    bevelSize: Math.min(0.03, halfWidth * 0.5),
    bevelThickness: Math.min(0.026, depth * 0.4),
    curveSegments: 6,
  });
  geo.translate(0, 0, -depth * 0.5);
  geo.computeVertexNormals();
  return geo;
}

/**
 * 立体拳头：掌根 + 四根指节 + 拇指 + 手腕护圈都做成实体网格。
 * 局部 +Z 朝镜头（出拳方向仍是 -Z 扎向地表），让指节的高光和侧面的暗部
 * 随着星球/镜头角度变化，读得出体积。
 */
function solidFistModel() {
  const group = new THREE.Group();
  const mats = [];
  const metal = (color, emissive = 0x3a1702, shininess = 74) => {
    const m = new THREE.MeshPhongMaterial({
      color,
      emissive,
      specular: 0xfff1c8,
      shininess,
      transparent: true,
      opacity: 1,
      depthWrite: false,
      toneMapped: false,
    });
    mats.push(m);
    return m;
  };
  const add = (geo, mat, pos, scale, rot) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(...pos);
    if (scale) mesh.scale.set(...scale);
    if (rot) mesh.rotation.set(...rot);
    mesh.renderOrder = 8;
    group.add(mesh);
    return mesh;
  };

  const palmMat = metal(0xdb9846);
  const fingerMat = metal(0xf0b55f, 0x482006);
  const knuckleMat = metal(0xffd280, 0x5d2a06, 92);
  const thumbMat = metal(0xefb15b, 0x462006);
  const cuffMat = metal(0xa86228, 0x2a1002, 56);
  const grooveMat = metal(0x8c4a17, 0x180800, 40);

  // 掌根：压扁的球体，四周是圆的，不像方块贴图
  add(new THREE.SphereGeometry(1, 22, 16), palmMat, [0, -0.05, 0], [0.43, 0.37, 0.3]);
  // 四指：胶囊沿掌面向前卷起，末端鼓成指节
  const xs = [-0.285, -0.095, 0.095, 0.285];
  for (let i = 0; i < xs.length; i += 1) {
    add(new THREE.CapsuleGeometry(0.105, 0.2, 5, 12), fingerMat,
      [xs[i], 0.16 + (i === 0 || i === 3 ? -0.02 : 0.02), 0.13],
      null, [Math.PI * 0.46, 0, 0]);
    add(new THREE.SphereGeometry(1, 16, 12), knuckleMat,
      [xs[i], 0.27 + (i === 0 || i === 3 ? -0.025 : 0.015), 0.235],
      [0.135, 0.12, 0.115]);
    // 指缝暗线：让四根手指在镜头里分得开
    if (i < 3) {
      add(new THREE.CapsuleGeometry(0.018, 0.2, 3, 8), grooveMat,
        [(xs[i] + xs[i + 1]) * 0.5, 0.19, 0.29], null, [Math.PI * 0.5, 0, 0]);
    }
  }
  // 拇指斜压在拳面上
  add(new THREE.CapsuleGeometry(0.115, 0.28, 5, 12), thumbMat,
    [-0.3, -0.13, 0.28], [1, 1, 0.85], [0.55, 0, -0.85]);
  add(new THREE.SphereGeometry(0.12, 14, 10), thumbMat, [-0.4, -0.32, 0.33]);
  // 手腕 + 护圈：给出拳一个明显的“手臂来向”
  add(new THREE.CylinderGeometry(0.24, 0.27, 0.42, 18), palmMat,
    [0, -0.1, -0.38], null, [Math.PI * 0.5, 0, 0]);
  add(new THREE.TorusGeometry(0.27, 0.045, 8, 24), cuffMat,
    [0, -0.1, -0.47]);

  return { group, mats };
}

export class AttackFx {
  constructor(parent, opts = {}) {
    this.root = new THREE.Group();
    this.root.name = 'attack-fx';
    parent.add(this.root);

    this.sampleH = opts.sampleH || (() => 0);
    this.onBurst = typeof opts.onBurst === 'function' ? opts.onBurst : null;
    this.rng = opts.rng || Math.random;

    this._v = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    this._tangent = new THREE.Vector3();
    this._bitangent = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    this._q2 = new THREE.Quaternion();

    this.glowTex = glowTexture();
    this.waveTex = waveTexture();
    this.beamTex = beamTexture();
    this.dotTex = dotTexture();
    this.fistTex = fistTexture();

    this._buildMissiles();
    this._buildWaves();
    this._buildPalms();
    this._buildFists();
    this._buildLasers();
    this._buildAura();
  }

  /* ---------------- 导弹 ---------------- */

  _buildMissiles() {
    // 弹体结构：尖锥弹头 + 圆柱弹身 + 四片尾翼；+Y 指向飞行方向。
    // 弹体用普通混合（只有尾焰用加法），避免整枚弹被烧成白色大三角。
    const noseGeo = new THREE.ConeGeometry(0.052, 0.17, 10);
    const bodyGeo = new THREE.CylinderGeometry(0.05, 0.044, 0.3, 10);
    const finGeo = new THREE.ConeGeometry(0.085, 0.16, 3);
    this.missiles = [];
    for (let i = 0; i < MISSILE_POOL; i += 1) {
      const group = new THREE.Group();

      const noseMat = new THREE.MeshBasicMaterial({
        color: 0xfff1d6, transparent: true, opacity: 0.95,
        depthWrite: false, toneMapped: false,
      });
      const mesh = new THREE.Mesh(noseGeo, noseMat);
      mesh.position.y = 0.19;
      mesh.frustumCulled = false;
      group.add(mesh);

      const bodyMat = new THREE.MeshBasicMaterial({
        color: 0xffa250, transparent: true, opacity: 0.92,
        depthWrite: false, toneMapped: false,
      });
      const body = new THREE.Mesh(bodyGeo, bodyMat);
      body.position.y = 0.02;
      group.add(body);

      // 尾翼：三棱锥压扁，十字排布
      const finMat = new THREE.MeshBasicMaterial({
        color: 0xff7d33, transparent: true, opacity: 0.9,
        depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
      });
      for (let f = 0; f < 4; f += 1) {
        const fin = new THREE.Mesh(finGeo, finMat);
        fin.position.y = -0.13;
        fin.rotation.z = (f / 4) * TAU;
        fin.scale.set(1, 1, 0.28);
        group.add(fin);
      }

      // 尾焰：外层暖橙光晕 + 内层亮焰，沿 -Y 拉出
      const trail = new THREE.Sprite(new THREE.SpriteMaterial({
        map: this.glowTex, color: 0xff8a38, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
      }));
      trail.scale.set(0.16 * WORLD_SCALE, 0.42 * WORLD_SCALE, 1);
      trail.position.y = -0.34;
      group.add(trail);

      const flame = new THREE.Sprite(new THREE.SpriteMaterial({
        map: this.glowTex, color: 0xfff0c4, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
      }));
      flame.scale.set(0.09 * WORLD_SCALE, 0.26 * WORLD_SCALE, 1);
      flame.position.y = -0.22;
      group.add(flame);

      group.visible = false;
      this.root.add(group);
      this.missiles.push({
        group,
        mesh,
        mat: noseMat,
        bodyMat,
        finMat,
        trail,
        trailMat: trail.material,
        flame,
        flameMat: flame.material,
        active: false,
        age: 0,
        life: 0.4,
        from: new THREE.Vector3(),
        to: new THREE.Vector3(),
        land: new THREE.Vector3(),
        power: 0.6,
        onHit: null,
        hitFired: false,
      });
    }
  }

  /**
   * 一次拳击 → 一批导弹。
   * 导弹从落点上空沿法线外侧砸下来，落点在该方向附近散开。
   */
  barrage({ dir, power = 0.6, count = 4, boost = 1, spread = 0.16, onHit = null }) {
    const d = dir.clone().normalize();
    const p = clamp(power, 0.25, 1);
    const n = Math.max(1, Math.round(count));
    for (let i = 0; i < n; i += 1) {
      const slot = this.missiles.find((m) => !m.active) || this.missiles[i % this.missiles.length];
      const m = slot;

      // 落点：绕法线偏移一点，别全砸同一个点
      const land = this._scatter(d, spread * (0.25 + this.rng() * 0.9));
      const h = Math.max(this.sampleH(land), 0);
      m.land.copy(land);
      m.to.copy(land).multiplyScalar(PLANET_RADIUS + h + 0.02 * WORLD_SCALE);

      // 起点：从落点侧面 40°–70° 的轨道高度俯冲进来。
      // 不能沿法线正上方生成 —— 当法线朝向镜头时，导弹会正好出现在相机与星球之间，
      // 变成糊满屏幕的白色大三角。
      const axis = this._scatter(d, Math.PI / 2);
      const away = 0.7 + this.rng() * 0.55;
      m.from.copy(d).applyAxisAngle(axis, away).normalize()
        .multiplyScalar(PLANET_RADIUS * (1.28 + this.rng() * 0.26));
      m.from.lerp(m.to, 0.08);

      m.age = 0;
      m.life = 0.3 + this.rng() * 0.16 + i * 0.028;
      m.power = clamp(p * (0.75 + 0.35 * this.rng()) * clamp(boost, 0.8, 2), 0.3, 1.2);
      m.mat.opacity = 0.95;
      m.bodyMat.opacity = 0.92;
      m.finMat.opacity = 0.9;
      m.trailMat.opacity = 0.85;
      m.flameMat.opacity = 0.75;
      m.spin = (this.rng() - 0.5) * 2.4; // 每枚弹自转不同，飞行中轻微翻滚
      // 一批导弹只结算一次破坏：挂在最先落地的第一枚上，后面几枚继续补炸点
      m.onHit = i === 0 ? onHit : null;
      m.hitFired = false;
      m.group.scale.setScalar(0.8 + 0.5 * p);
      m.group.visible = true;
      m.active = true;

      // 朝向：+Y 指向飞行方向
      this._v.copy(m.to).sub(m.from).normalize();
      m.group.quaternion.setFromUnitVectors(UP, this._v);
    }
  }

  _updateMissiles(dt) {
    for (const m of this.missiles) {
      if (!m.active) continue;
      m.age += dt;
      const k = m.age / m.life;
      if (k >= 1) {
        m.active = false;
        m.group.visible = false;
        m.trailMat.opacity = 0;
        m.flameMat.opacity = 0;
        // 先结算破坏（改高度场），再铺落点小爆点，两者同一帧
        if (m.onHit && !m.hitFired) {
          m.hitFired = true;
          const cb = m.onHit;
          m.onHit = null;
          cb();
        }
        if (this.onBurst) this.onBurst(m.land, m.power);
        continue;
      }
      const e = k ** 1.55; // 加速下落
      m.group.position.copy(m.from).lerp(m.to, e);
      // 沿飞行轴自转（quaternion 在 barrage 里已设好朝向，这里叠局部 Y 旋转）
      m.group.rotateY((m.spin || 0) * dt);
      const flare = 0.35 + 0.65 * k;
      m.trailMat.opacity = 0.85 * flare;
      m.flameMat.opacity = 0.8 * flare;
      const s = (0.8 + 0.5 * k) * WORLD_SCALE * (0.8 + 0.4 * m.power);
      m.trail.scale.set(0.16 * s, 0.42 * s, 1);
      m.flame.scale.set(0.09 * s, 0.26 * s, 1);
      m.mat.opacity = 0.95;
      m.bodyMat.opacity = 0.92;
      m.finMat.opacity = 0.9;
    }
  }

  /* ---------------- 剑气 ---------------- */

  _buildWaves() {
    const bladeGeo = bladeGeometry();
    const coreGeo = bladeGeometry(0.028, 0.34, 0.02);
    const glowGeo = new THREE.PlaneGeometry(1, 1);
    this.waves = [];
    for (let i = 0; i < WAVE_POOL; i += 1) {
      const group = new THREE.Group();
      group.visible = false;
      group.renderOrder = 8;
      this.root.add(group);

      // 刀身：带斜切边的厚月牙，用法线吃场景灯光 → 有正面、侧面和暗部
      const mat = new THREE.MeshPhongMaterial({
        color: 0x2478ad,
        emissive: 0x061f33,
        specular: 0x9fd8ff,
        shininess: 72,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
        // 场景主光很强，关掉 tone mapping 会把刀身整片烧白；交给 ACES 压回层次
        toneMapped: true,
      });
      // 侧面单独用深蓝材质：厚度方向立刻有暗面，不再是一张白色亮带
      const sideMat = mat.clone();
      sideMat.color.setHex(0x16486b);
      sideMat.emissive.setHex(0x04121d);
      sideMat.shininess = 48;
      const blade = new THREE.Mesh(bladeGeo, [mat, sideMat]);
      blade.renderOrder = 8;
      blade.frustumCulled = false;
      group.add(blade);

      // 刀锋：更薄更亮的一条实体边，贴在刀身朝镜头的一面
      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xcdefff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      const core = new THREE.Mesh(coreGeo, coreMat);
      core.position.z = 0.07;
      core.renderOrder = 9;
      group.add(core);

      // 柔光只做外层辉光，不再充当刀身本体
      const glowMat = new THREE.MeshBasicMaterial({
        map: this.waveTex,
        color: 0x3f9bd8,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const glow = new THREE.Mesh(glowGeo, glowMat);
      glow.position.set(0, 0.02, -0.12);
      glow.renderOrder = 7;
      group.add(glow);

      // 拖尾残影：同一把立体刀的暗色副本，滞后、更淡，只做视觉
      const ghosts = [];
      for (let g = 0; g < 2; g += 1) {
        const gm = mat.clone();
        gm.color.setHex(g === 0 ? 0x347aa8 : 0x20567d);
        gm.emissive.setHex(g === 0 ? 0x0a2b42 : 0x061a29);
        gm.opacity = 0;
        const gs = sideMat.clone();
        gs.color.setHex(g === 0 ? 0x183f5c : 0x102c43);
        gs.emissive.setHex(0x04121d);
        gs.opacity = 0;
        const ghost = new THREE.Mesh(bladeGeo, [gm, gs]);
        ghost.visible = false;
        ghost.frustumCulled = false;
        ghost.renderOrder = 7;
        this.root.add(ghost);
        ghosts.push({ mesh: ghost, mat: gm, sideMat: gs });
      }

      this.waves.push({
        mesh: group,
        mat,
        sideMat,
        coreMat,
        glowMat,
        ghosts,
        active: false,
        age: 0,
        life: 0.34,
        size: 1,
        center: new THREE.Vector3(),
        tangent: new THREE.Vector3(),
        sweep: 1,
        strength: 1,
        onHit: null,
        hitFired: false,
      });
    }
  }

  /**
   * 一道剑气横扫。axis 为刀痕方向（与 SkillSystem 的扇形一致），
   * 不给就按“上 × 法线”自动取。
   */
  swordWave({ dir, power = 0.6, size = 1, boost = 1, axis = null, charge = 0, onHit = null }) {
    const d = dir.clone().normalize();
    const p = clamp(power, 0.25, 1);
    const b = clamp(boost, 0.8, 2.4);
    // 笔刷倍率：剑气宽度与扫距都跟着笔刷缩放，和真实刀痕/坑口对齐；限幅避免铺满整球
    const z = clamp(size, 0.35, 2.6);
    const slot = this.waves.find((w) => !w.active) || this.waves[0];
    const w = slot;

    // 切向基：tangent 指向扫动方向，bitangent 是刀身延展方向
    const tangent = this._tangent.copy(axis ? axis.clone().normalize() : UP.clone().cross(d));
    if (tangent.lengthSq() < 1e-4) tangent.set(1, 0, 0);
    tangent.normalize();
    const bitangent = this._bitangent.copy(d).cross(tangent).normalize();

    // 坑已经挖出来了：h 是坑底（负值），贴着它放会把剑气埋进球里，改用原始地表
    const h = Math.max(this.sampleH(d), 0);
    w.center.copy(d).multiplyScalar(PLANET_RADIUS + h + 0.16 * WORLD_SCALE);
    w.tangent.copy(tangent);
    w.size = (0.92 + 0.45 * p) * (0.9 + 0.35 * charge) * b * z;
    w.sweep = (0.46 + 0.38 * p) * (0.9 + 0.45 * charge) * WORLD_SCALE * z;
    w.life = 0.3 + 0.14 * p;
    w.strength = clamp(0.75 + 0.35 * p + 0.4 * charge, 0.7, 1);
    w.age = 0;
    w.active = true;
    // 刀锋扫过落点中心的那一帧才结算破坏
    w.onHit = onHit;
    w.hitFired = false;

    // 朝向：面片 +Z 朝外，局部 X 对齐 bitangent（刀身横着扫）
    const q = this._q.setFromUnitVectors(Z_AXIS, d);
    const inv = this._q2.copy(q).invert();
    const localX = this._v.copy(bitangent).applyQuaternion(inv);
    const roll = Math.atan2(localX.y, localX.x);
    w.mesh.quaternion.copy(q);
    w.mesh.rotateZ(roll);
    for (const g of w.ghosts) {
      g.mesh.quaternion.copy(w.mesh.quaternion);
      g.mesh.position.copy(w.center).addScaledVector(tangent, -w.sweep * 0.5);
      g.mesh.scale.set(w.size * 0.75, w.size * 0.5, 1);
      g.mesh.visible = true;
    }

    w.mesh.visible = true;
    w.mesh.scale.set(w.size * 0.75, w.size * 0.5, 1);
    w.mat.opacity = w.strength;
    w.sideMat.opacity = w.strength;
    w.coreMat.opacity = w.strength * 0.16;
    w.glowMat.opacity = w.strength * 0.04;
    w.mesh.position.copy(w.center).addScaledVector(tangent, -w.sweep * 0.5);
  }

  _updateWaves(dt) {
    for (const w of this.waves) {
      if (!w.active) continue;
      w.age += dt;
      const k = w.age / w.life;
      if (k >= 1) {
        w.active = false;
        w.mesh.visible = false;
        w.mat.opacity = 0;
        w.sideMat.opacity = 0;
        w.coreMat.opacity = 0;
        w.glowMat.opacity = 0;
        for (const g of w.ghosts) {
          g.mesh.visible = false;
          g.mat.opacity = 0;
          g.sideMat.opacity = 0;
        }
        continue;
      }
      if (!w.hitFired && k >= 0.48 && w.onHit) {
        w.hitFired = true;
        const cb = w.onHit;
        w.onHit = null;
        cb();
      }
      const e = 1 - (1 - k) ** 2.4; // 起手快、末端收
      const travel = -w.sweep * 0.5 + w.sweep * e;
      w.mesh.position.copy(w.center).addScaledVector(w.tangent, travel);
      const grow = 0.9 + 0.55 * e;
      w.mesh.scale.set(w.size * 0.9 * grow, w.size * 0.58 * grow, 1);
      // 中段最亮，两端淡出
      const fade = k < 0.18 ? k / 0.18 : (1 - k) / 0.82;
      const vis = clamp(fade, 0, 1);
      w.mat.opacity = w.strength * vis;
      w.sideMat.opacity = w.strength * vis;
      w.coreMat.opacity = w.strength * vis * 0.16;
      w.glowMat.opacity = w.strength * vis * 0.04;
      // 残影滞后一段距离，越靠后越淡越窄
      for (let gi = 0; gi < w.ghosts.length; gi += 1) {
        const g = w.ghosts[gi];
        const lag = (gi + 1) * 0.12;
        g.mesh.position.copy(w.center).addScaledVector(w.tangent, travel - w.sweep * lag);
        g.mesh.scale.set(w.size * 0.86 * grow, w.size * (0.5 - 0.07 * gi) * grow, 1);
        const gop = w.strength * vis * (0.5 - 0.18 * gi);
        g.mat.opacity = gop;
        g.sideMat.opacity = gop;
      }
    }
  }

  /* ---------------- 如来神掌 ---------------- */

  _buildPalms() {
    const plane = new THREE.PlaneGeometry(1, 1);
    const sigilGeo = new THREE.RingGeometry(0.9, 1, 48);
    const shockGeo = new THREE.RingGeometry(0.86, 1, 64);
    this.palmTex = palmTexture();
    this.palms = [];
    for (let i = 0; i < PALM_POOL; i += 1) {
      const group = new THREE.Group();

      // 手掌本体：一张带掌纹/金边/法印的贴图平面（普通混合，避免叠加烧白）
      const mat = new THREE.MeshBasicMaterial({
        map: this.palmTex,
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const hand = new THREE.Mesh(plane, mat);
      hand.position.y = 0.14; // 贴图上掌心偏下，抬一点让掌心落在 group 原点
      hand.scale.set(1.92, 1.92, 1);
      hand.renderOrder = 8;
      group.add(hand);

      // 掌心法阵：独立旋转的细环，叠在贴图法印上
      const sigilMat = new THREE.MeshBasicMaterial({
        color: 0xfff3c4,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const sigil = new THREE.Mesh(sigilGeo, sigilMat);
      sigil.position.set(0, 0.12, 0.03);
      sigil.renderOrder = 9;
      group.add(sigil);

      // 掌心光晕：收小一圈，只做落势辉光，不糊成白球
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({
        map: this.glowTex,
        color: 0xffd27a,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      }));
      halo.scale.setScalar(0.6 * WORLD_SCALE);
      halo.position.z = -0.12;
      group.add(halo);

      // 下落残影：独立挂在 root，每帧取上一帧位姿
      const ghosts = [];
      for (let k = 0; k < 2; k += 1) {
        const gm = mat.clone();
        gm.opacity = 0;
        const ghost = new THREE.Mesh(plane, gm);
        ghost.position.y = hand.position.y;
        ghost.visible = false;
        ghost.renderOrder = 7;
        this.root.add(ghost);
        ghosts.push({
          mesh: ghost,
          mat: gm,
          pos: new THREE.Vector3(),
          quat: new THREE.Quaternion(),
        });
      }

      // 拍击冲击波环：命中帧从掌心扩散
      const shockMat = new THREE.MeshBasicMaterial({
        color: 0xffd68a,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const shock = new THREE.Mesh(shockGeo, shockMat);
      shock.visible = false;
      shock.renderOrder = 9;
      this.root.add(shock);

      group.visible = false;
      group.renderOrder = 8;
      this.root.add(group);
      this.palms.push({
        group, mat, haloMat: halo.material, sigil, sigilMat, ghosts, shock, shockMat,
        active: false,
        age: 0,
        life: 0.52,
        from: new THREE.Vector3(),
        to: new THREE.Vector3(),
        size: 1,
        power: 0.6,
        hit: false,
        dir: new THREE.Vector3(),
        tilt: 0,
        shockAge: 0,
        onHit: null,
      });
    }
  }

  palm({ dir, power = 0.8, boost = 1, size = 1, onHit = null }) {
    const d = dir.clone().normalize();
    const p = clamp(power, 0.3, 1);
    const b = clamp(boost, 0.8, 2.2);
    const ss = clamp(Number(size) || 1, 0.32, 1.8); // 笔刷/力度 → 武器本体尺寸
    const slot = this.palms.find((q) => !q.active) || this.palms[0];
    const s = slot;

    const h = Math.max(this.sampleH(d), 0);
    s.dir.copy(d);
    s.to.copy(d).multiplyScalar(PLANET_RADIUS + h + 0.06 * WORLD_SCALE);
    // 从侧上方斜着拍下来：正上方会正对镜头糊成一片，稍微偏一点保留手形。
    // 起点必须留在画面内：放到 2.6~3R 时前半段投影到 NDC(-2.6, 2.2)，
    // 玩家只看到最后闪一下就炸了；收到地表上方约 0.7R，整段下落都看得见。
    const tilt = this._scatter(d, Math.PI / 2);
    s.from.copy(d).applyAxisAngle(tilt, 0.28).normalize()
      .multiplyScalar(PLANET_RADIUS + h + (0.62 + 0.16 * p) * PLANET_RADIUS);
    // 掌要比星球小一圈才读得出“手”：太大就只剩一片橙色铺满屏幕
    s.size = (0.72 + 0.34 * p) * Math.min(1.2, b) * ss;
    s.power = clamp(p * b, 0.35, 1.2);
    s.life = 0.46 + this.rng() * 0.08;
    s.age = 0;
    s.hit = false;
    s.tilt = (this.rng() - 0.5) * 0.5;
    s.onHit = onHit;
    s.active = true;
    s.group.visible = true;
    s.group.position.copy(s.from);
    s.group.scale.setScalar(s.size * 0.55);
    s.group.quaternion.setFromUnitVectors(Z_AXIS, d);
    s.group.rotateZ(s.tilt);
    s.mat.opacity = 0;
    s.haloMat.opacity = 0;
    s.sigilMat.opacity = 0;
    s.sigil.rotation.z = 0;
    s.shockAge = 0;
    s.shock.visible = false;
    s.shockMat.opacity = 0;
    for (const gh of s.ghosts) {
      gh.pos.copy(s.from);
      gh.quat.copy(s.group.quaternion);
      gh.mesh.position.copy(s.from);
      gh.mesh.quaternion.copy(s.group.quaternion);
      gh.mesh.visible = false;
      gh.mat.opacity = 0;
    }
  }

  _updatePalms(dt) {
    for (const s of this.palms) {
      if (!s.active) continue;
      s.age += dt;
      const k = s.age / s.life;
      const fall = 0.62; // 前 62% 下落，后面是拍击后的余韵
      if (k < fall) {
        const e = (k / fall) ** 2.2; // 越落越快
        s.group.position.copy(s.from).lerp(s.to, e);
        s.group.scale.setScalar(s.size * (0.55 + 0.45 * e));
        s.mat.opacity = 0.5 + 0.28 * e;
        s.haloMat.opacity = 0.14 + 0.12 * e;
        // 掌心法阵越接近地面转得越快
        s.sigil.rotation.z += dt * (3 + 10 * e);
        s.sigilMat.opacity = 0.12 + 0.42 * e;
        // 两层残影：每帧取更靠后的位姿，越靠后越淡
        for (let gi = 0; gi < s.ghosts.length; gi += 1) {
          const gh = s.ghosts[gi];
          gh.pos.lerp(s.group.position, 0.22 + 0.12 * gi);
          gh.quat.slerp(s.group.quaternion, 0.28 + 0.12 * gi);
          gh.mesh.position.copy(gh.pos);
          gh.mesh.quaternion.copy(gh.quat);
          const sc = s.size * 1.92 * (0.55 + 0.45 * e) * (1 - 0.11 * (gi + 1));
          gh.mesh.scale.set(sc, sc, 1);
          gh.mesh.visible = true;
          gh.mat.opacity = (0.10 + 0.13 * e) * (gi === 0 ? 1 : 0.55);
        }
        continue;
      }
      if (!s.hit) {
        s.hit = true;
        // 掌心拍到地表这一帧才结算破坏（时机不变）
        if (s.onHit) {
          const cb = s.onHit;
          s.onHit = null;
          cb();
        }
        if (this.onBurst) this.onBurst(s.dir, s.power);
        // 冲击波从掌心铺开
        s.shockAge = 0;
        s.shock.visible = true;
        s.shock.position.copy(s.to).addScaledVector(s.dir, 0.03 * WORLD_SCALE);
        s.shock.quaternion.copy(s.group.quaternion);
        s.shockMat.opacity = 0.85;
        for (const gh of s.ghosts) gh.mesh.visible = false;
        s.sigilMat.opacity = 0.7;
      }
      const kk = (k - fall) / (1 - fall);
      if (kk >= 1) {
        s.active = false;
        s.group.visible = false;
        s.mat.opacity = 0;
        s.haloMat.opacity = 0;
        s.sigilMat.opacity = 0;
        s.shock.visible = false;
        s.shockMat.opacity = 0;
        for (const gh of s.ghosts) { gh.mesh.visible = false; gh.mat.opacity = 0; }
        continue;
      }
      // 拍下后微微下沉 + 淡出
      s.group.position.copy(s.to).addScaledVector(s.dir, -0.12 * WORLD_SCALE * kk);
      s.group.scale.setScalar(s.size * (1 + 0.12 * kk));
      s.mat.opacity = 0.62 * (1 - kk) ** 1.6;
      s.haloMat.opacity = 0.3 * (1 - kk) ** 2;
      s.sigilMat.opacity *= 0.88;
      s.shockAge += dt;
      const sk = s.shockAge / 0.34;
      if (sk < 1) {
        const grow = 1 - (1 - sk) ** 2.2;
        s.shock.scale.setScalar(s.size * (0.5 + 2.0 * grow));
        s.shockMat.opacity = 0.85 * (1 - sk) ** 1.4;
      } else {
        s.shock.visible = false;
        s.shockMat.opacity = 0;
      }
    }
  }

  /* ---------------- 拳头（替代导弹） ---------------- */

  _buildFists() {
    const shockGeo = new THREE.RingGeometry(0.86, 1, 64);
    this.fists = [];
    for (let i = 0; i < FIST_POOL; i += 1) {
      // 实心拳头：掌根、指节、拇指、护圈都是带法线的网格，吃场景灯光
      const model = solidFistModel();
      const group = model.group;

      // 出拳光晕：只做落势辉光，不再拿贴图当拳头本体
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({
        map: this.glowTex,
        color: 0xffb45c,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      }));
      halo.scale.setScalar(0.5 * WORLD_SCALE);
      halo.position.z = -0.1;
      group.add(halo);

      // 两层残影：立体拳头的暗色副本，挂在 root，每帧取更靠后的位姿
      const ghosts = [];
      for (let k = 0; k < 2; k += 1) {
        const gm = solidFistModel();
        for (const m of gm.mats) {
          m.color.multiplyScalar(0.68);
          m.emissive.multiplyScalar(0.5);
          m.opacity = 0;
        }
        gm.group.visible = false;
        gm.group.renderOrder = 7;
        this.root.add(gm.group);
        ghosts.push({
          group: gm.group, mats: gm.mats,
          pos: new THREE.Vector3(), quat: new THREE.Quaternion(),
        });
      }

      // 命中冲击波环：从拳峰铺开
      const shockMat = new THREE.MeshBasicMaterial({
        color: 0xffd08a,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const shock = new THREE.Mesh(shockGeo, shockMat);
      shock.visible = false;
      shock.renderOrder = 9;
      this.root.add(shock);

      group.visible = false;
      group.renderOrder = 8;
      this.root.add(group);
      this.fists.push({
        group, mats: model.mats, haloMat: halo.material, ghosts, shock, shockMat,
        active: false, age: 0, life: 0.34,
        from: new THREE.Vector3(), to: new THREE.Vector3(),
        size: 1, power: 0.6, hit: false, dir: new THREE.Vector3(),
        shockAge: 0, onHit: null,
      });
    }
  }

  /** 一次拳击 → 一记具象拳头从上方砸向落点（命中帧回调 onHit，时序不变） */
  fist({ dir, power = 0.7, boost = 1, size = 1, onHit = null }) {
    const d = dir.clone().normalize();
    const p = clamp(power, 0.3, 1);
    const b = clamp(boost, 0.8, 2.2);
    const ss = clamp(Number(size) || 1, 0.32, 1.8); // 笔刷/力度 → 武器本体尺寸
    const s = this.fists.find((q) => !q.active) || this.fists[0];
    // 池满被迫复用时，不能把上一拳还没结算的破坏吞掉
    if (s.active && s.onHit) {
      const cb = s.onHit;
      s.onHit = null;
      cb();
    }

    const h = Math.max(this.sampleH(d), 0);
    s.dir.copy(d);
    s.to.copy(d).multiplyScalar(PLANET_RADIUS + h + 0.05 * WORLD_SCALE);
    // 从侧上方斜着砸下来：正对镜头会糊成一片，偏一点保留拳形。
    // 起点留在画面内（地表上方约 0.7R），整段出拳都看得见。
    const tilt = this._scatter(d, Math.PI / 2);
    s.from.copy(d).applyAxisAngle(tilt, 0.26).normalize()
      .multiplyScalar(PLANET_RADIUS + h + (0.66 + 0.18 * p) * PLANET_RADIUS);
    s.size = (0.78 + 0.36 * p) * Math.min(1.25, b) * ss;
    s.power = clamp(p * b, 0.35, 1.2);
    s.life = 0.3 + this.rng() * 0.08; // 拳比掌快，连打才跟手
    s.age = 0;
    s.hit = false;
    s.onHit = onHit;
    s.active = true;
    s.group.visible = true;
    s.group.position.copy(s.from);
    s.group.scale.setScalar(s.size * 0.45);
    s.group.quaternion.setFromUnitVectors(Z_AXIS, d);
    // 稍微侧一下拳面，让灯光打在指节上，而不是正对镜头的一片平光
    s.group.rotateZ((this.rng() - 0.5) * 0.4);
    s.group.rotateY((this.rng() - 0.5) * 0.5);
    for (const m of s.mats) m.opacity = 0;
    s.haloMat.opacity = 0;
    s.shockAge = 0;
    s.shock.visible = false;
    s.shockMat.opacity = 0;
    for (const gh of s.ghosts) {
      gh.pos.copy(s.from);
      gh.quat.copy(s.group.quaternion);
      gh.group.position.copy(s.from);
      gh.group.quaternion.copy(s.group.quaternion);
      gh.group.visible = false;
      for (const m of gh.mats) m.opacity = 0;
    }
  }

  _updateFists(dt) {
    for (const s of this.fists) {
      if (!s.active) continue;
      s.age += dt;
      const k = s.age / s.life;
      const fall = 0.64; // 前 64% 砸下，后面是命中余韵
      if (k < fall) {
        const e = (k / fall) ** 2.1; // 越砸越快
        s.group.position.copy(s.from).lerp(s.to, e);
        s.group.scale.setScalar(s.size * (0.45 + 0.45 * e));
        const op = 0.55 + 0.32 * e;
        for (const m of s.mats) m.opacity = op;
        s.haloMat.opacity = 0.14 + 0.14 * e;
        for (let gi = 0; gi < s.ghosts.length; gi += 1) {
          const gh = s.ghosts[gi];
          gh.pos.lerp(s.group.position, 0.24 + 0.12 * gi);
          gh.quat.slerp(s.group.quaternion, 0.3 + 0.12 * gi);
          gh.group.position.copy(gh.pos);
          gh.group.quaternion.copy(gh.quat);
          const sc = s.size * (0.45 + 0.45 * e) * (1 - 0.12 * (gi + 1));
          gh.group.scale.setScalar(sc);
          gh.group.visible = true;
          const ghop = (0.16 + 0.2 * e) * (gi === 0 ? 1 : 0.55);
          for (const m of gh.mats) m.opacity = ghop;
        }
        continue;
      }
      if (!s.hit) {
        s.hit = true;
        // 拳峰触地这一帧才结算破坏（时序不变）
        if (s.onHit) {
          const cb = s.onHit;
          s.onHit = null;
          cb();
        }
        if (this.onBurst) this.onBurst(s.dir, s.power);
        s.shockAge = 0;
        s.shock.visible = true;
        s.shock.position.copy(s.to).addScaledVector(s.dir, 0.03 * WORLD_SCALE);
        s.shock.quaternion.copy(s.group.quaternion);
        s.shockMat.opacity = 0.85;
        for (const gh of s.ghosts) gh.group.visible = false;
      }
      const kk = (k - fall) / (1 - fall);
      if (kk >= 1) {
        s.active = false;
        s.group.visible = false;
        for (const m of s.mats) m.opacity = 0;
        s.haloMat.opacity = 0;
        s.shock.visible = false;
        s.shockMat.opacity = 0;
        for (const gh of s.ghosts) {
          gh.group.visible = false;
          for (const m of gh.mats) m.opacity = 0;
        }
        continue;
      }
      // 砸下后微微陷入 + 淡出
      s.group.position.copy(s.to).addScaledVector(s.dir, -0.1 * WORLD_SCALE * kk);
      s.group.scale.setScalar(s.size * (0.9 + 0.13 * kk));
      const op = 0.62 * (1 - kk) ** 1.6;
      for (const m of s.mats) m.opacity = op;
      s.haloMat.opacity = 0.3 * (1 - kk) ** 2;
      s.shockAge += dt;
      const sk = s.shockAge / 0.3;
      if (sk < 1) {
        const grow = 1 - (1 - sk) ** 2.2;
        s.shock.scale.setScalar(s.size * (0.5 + 2.1 * grow));
        s.shockMat.opacity = 0.85 * (1 - sk) ** 1.4;
      } else {
        s.shock.visible = false;
        s.shockMat.opacity = 0;
      }
    }
  }

  /* ---------------- 一阳指激光 ---------------- */

  _buildLasers() {
    // 圆柱沿 +Y，长度 1；整体对齐入射方向后可贯穿整颗星球
    const coreGeo = new THREE.CylinderGeometry(1, 1, 1, 12, 1, true);
    this.lasers = [];
    for (let i = 0; i < LASER_POOL; i += 1) {
      const group = new THREE.Group();
      group.visible = false;
      group.renderOrder = 9;

      // 暗色轮廓：普通混合压在亮芯下面，白雪地表上 additive 会被吃白，
      // 这层不参与叠加的深蓝包边才能把光路勾出来（depthTest=false 让它穿透星球可见）。
      const rimMat = new THREE.MeshBasicMaterial({
        color: 0x0a3c63,
        transparent: true,
        opacity: 0,
        blending: THREE.NormalBlending,
        depthWrite: false,
        depthTest: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const rim = new THREE.Mesh(coreGeo, rimMat);
      rim.renderOrder = 8;
      group.add(rim);

      const glowMat = new THREE.MeshBasicMaterial({
        color: 0x49c8ff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const glow = new THREE.Mesh(coreGeo, glowMat);
      glow.renderOrder = 9;
      group.add(glow);

      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xdff9ff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const core = new THREE.Mesh(coreGeo, coreMat);
      core.renderOrder = 10;
      group.add(core);

      // 能量流：贴着 core 的滚动亮纹，比 core 略粗。
      // 每束克隆一份贴图，独立维护 offset —— 否则多发并发时最后一束会覆盖前面那束的相位。
      const streamTex = this.beamTex.clone();
      streamTex.needsUpdate = true;
      const streamMat = new THREE.MeshBasicMaterial({
        map: streamTex,
        color: 0xbdf0ff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const stream = new THREE.Mesh(coreGeo, streamMat);
      stream.renderOrder = 11;
      group.add(stream);

      // 前后出口的聚光点（挂在 group 局部 ±Y 上，随组旋转自动对齐入射轴）
      const makeSpot = (color) => new THREE.Sprite(new THREE.SpriteMaterial({
        map: this.glowTex,
        color,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        toneMapped: false,
      }));
      const entry = makeSpot(0xb9f4ff);
      const exit = makeSpot(0xffd8a0);
      entry.position.y = PLANET_RADIUS + 0.06 * WORLD_SCALE;
      exit.position.y = -(PLANET_RADIUS + 0.06 * WORLD_SCALE);
      group.add(entry, exit);

      // 命中环：入口 / 出口各一个，命中帧向外扩散
      const ringGeo = new THREE.RingGeometry(0.82, 1, 48);
      const makeRing = (color) => {
        const rm = new THREE.MeshBasicMaterial({
          color, transparent: true, opacity: 0,
          blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false,
          side: THREE.DoubleSide, toneMapped: false,
        });
        const r = new THREE.Mesh(ringGeo, rm);
        r.renderOrder = 11;
        group.add(r);
        return r;
      };
      const entryRing = makeRing(0x9fe8ff);
      const exitRing = makeRing(0xffcf7a);
      entryRing.position.y = PLANET_RADIUS + 0.07 * WORLD_SCALE;
      exitRing.position.y = -(PLANET_RADIUS + 0.07 * WORLD_SCALE);
      // 环面法线默认 +Z，转成与光轴垂直（+Y）
      entryRing.rotation.x = -Math.PI / 2;
      exitRing.rotation.x = -Math.PI / 2;

      this.root.add(group);
      this.lasers.push({
        group, core, glow, rim, stream, entry, exit, entryRing, exitRing,
        coreMat, glowMat, rimMat, streamMat, streamTex,
        entryMat: entry.material, exitMat: exit.material,
        entryRingMat: entryRing.material, exitRingMat: exitRing.material,
        ringAge: 0,
        active: false, age: 0, life: 0.62, hit: false,
        width: 0.04, sizeScale: 1, power: 0.8, onHit: null,
        dir: new THREE.Vector3(),
      });
    }
  }

  /** 一束激光从入射侧贯穿到背面：命中帧在光束到达背面时结算 */
  laser({ dir, power = 0.8, boost = 1, size = 1, onHit = null }) {
    const d = dir.clone().normalize();
    const p = clamp(power, 0.3, 1);
    const b = clamp(boost, 0.8, 2.4);
    const ss = clamp(Number(size) || 1, 0.32, 1.8); // 笔刷/力度 → 光束粗细
    const l = this.lasers.find((x) => !x.active) || this.lasers[0];
    l.dir.copy(d);
    l.power = clamp(p * b, 0.35, 1.2);
    l.sizeScale = ss;
    l.width = (0.013 + 0.014 * p) * WORLD_SCALE * Math.min(1.4, b) * ss;
    l.age = 0;
    l.life = 0.58;
    l.hit = false;
    l.onHit = onHit;
    l.active = true;
    l.group.visible = true;
    // 圆柱长度按世界单位：从入射侧 R+0.55R 一直穿到背面同样距离
    l.rim.scale.set(l.width * 1.7, 0.001, l.width * 1.7);
    l.core.scale.set(l.width, 0.001, l.width);
    l.glow.scale.set(l.width * 3.2, 0.001, l.width * 3.2);
    l.stream.scale.set(l.width * 2.2, 0.001, l.width * 2.2);
    l.rimMat.opacity = 0;
    l.coreMat.opacity = 0;
    l.glowMat.opacity = 0;
    l.streamMat.opacity = 0;
    l.entryMat.opacity = 0;
    l.exitMat.opacity = 0;
    l.entryRingMat.opacity = 0;
    l.exitRingMat.opacity = 0;
    l.ringAge = 0;
    l.beamTexOffset = this.rng();
    l.group.quaternion.setFromUnitVectors(UP, d);
    l.entry.scale.setScalar(0.25 * WORLD_SCALE);
    l.exit.scale.setScalar(0.25 * WORLD_SCALE);
    l.entryRing.scale.setScalar(0.1 * WORLD_SCALE);
    l.exitRing.scale.setScalar(0.1 * WORLD_SCALE);
  }

  _updateLasers(dt) {
    const full = 2 * (PLANET_RADIUS + 0.55 * PLANET_RADIUS);
    for (const l of this.lasers) {
      if (!l.active) continue;
      l.age += dt;
      const k = l.age / l.life;
      if (k >= 1) {
        l.active = false;
        l.group.visible = false;
        l.rimMat.opacity = 0;
        l.coreMat.opacity = 0;
        l.glowMat.opacity = 0;
        l.streamMat.opacity = 0;
        l.entryMat.opacity = 0;
        l.exitMat.opacity = 0;
        l.entryRingMat.opacity = 0;
        l.exitRingMat.opacity = 0;
        l.onHit = null;
        continue;
      }

      // 前 36%：光从入射侧窜出并贯穿；到背面那一帧结算破坏（时机不变）
      const reach = k < 0.36 ? (k / 0.36) ** 1.6 : 1;
      const length = Math.max(0.001, full * reach);
      l.rim.scale.y = length;
      l.core.scale.y = length;
      l.glow.scale.y = length * 0.92; // 光晕略短，避免粗侧面在出口处露出硬边
      l.stream.scale.y = length;
      l.group.position.copy(l.dir).multiplyScalar((full - length) * 0.5);
      const tailFade = 1 - Math.max(0, k - 0.36) / 0.64;
      l.rimMat.opacity = (k < 0.36 ? 0.5 + 0.45 * reach : tailFade) * 0.9;
      l.coreMat.opacity = (k < 0.36 ? 0.4 + 0.5 * reach : tailFade) * (0.85 + 0.15 * l.power);
      l.glowMat.opacity = 0.34 * (0.4 + 0.6 * reach) * tailFade;
      // 能量流沿轴向滚动（各束用自己的贴图，互不干扰）
      l.streamMat.opacity = 0.5 * Math.min(1, k * 8) * tailFade;
      l.streamTex.offset.y = (l.beamTexOffset + k * 3.2) % 1;
      // 入射蓄势：头几帧亮点快速闪烁，然后稳定
      const charge = k < 0.1 ? 0.45 + 0.55 * Math.abs(Math.sin(k * 90)) : 1;
      l.entryMat.opacity = (0.5 + 0.45 * Math.min(1, k * 6)) * charge;
      l.entry.scale.setScalar((0.25 + 0.16 * Math.min(1, k * 6)) * WORLD_SCALE * l.sizeScale);
      if (k >= 0.36) {
        l.exitMat.opacity = 0.55 * tailFade;
        l.exit.scale.setScalar((0.3 + 0.2 * Math.min(1, (k - 0.36) * 8)) * WORLD_SCALE * l.sizeScale);
      }
      // 命中环：命中帧起向外扩散
      if (l.hit) {
        l.ringAge += dt;
        const rk = l.ringAge / 0.42;
        if (rk < 1) {
          const rs = 1 - (1 - rk) ** 2.4;
          l.entryRing.scale.setScalar((0.12 + 0.7 * rs) * WORLD_SCALE * l.sizeScale);
          l.exitRing.scale.setScalar((0.12 + 0.7 * rs) * WORLD_SCALE * l.sizeScale);
          const ro = 0.8 * (1 - rk) ** 1.5;
          l.entryRingMat.opacity = ro;
          l.exitRingMat.opacity = ro * 0.9;
        } else {
          l.entryRingMat.opacity = 0;
          l.exitRingMat.opacity = 0;
        }
      }
      if (!l.hit && k >= 0.36) {
        l.hit = true;
        l.ringAge = 0;
        if (l.onHit) {
          const cb = l.onHit;
          l.onHit = null;
          cb(); // 先改高度场，再铺命中特效
        }
        if (this.onBurst) this.onBurst(l.dir, l.power);
      }
    }
  }

  /* ---------------- 蓄力光环 ---------------- */

  _buildAura() {
    const group = new THREE.Group();
    group.visible = false;
    group.renderOrder = 8;
    this.root.add(group);

    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xbfe9ff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.84, 1, 96), ringMat);
    ring.renderOrder = 8;
    group.add(ring);

    // 旋转刻度：让“蓄力”看得出在转
    const pts = [];
    const spokes = 18;
    for (let i = 0; i < spokes; i += 1) {
      const a = (i / spokes) * TAU;
      const r0 = i % 2 === 0 ? 1.06 : 1.12;
      pts.push(Math.cos(a) * r0, Math.sin(a) * r0, 0, Math.cos(a) * 1.3, Math.sin(a) * 1.3, 0);
    }
    const spokeGeo = new THREE.BufferGeometry();
    spokeGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const spokeMat = new THREE.LineBasicMaterial({
      color: 0xd8f4ff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const spokeMesh = new THREE.LineSegments(spokeGeo, spokeMat);
    spokeMesh.renderOrder = 8;
    group.add(spokeMesh);

    // 内环：反向旋转的虚线环，让蓄力层次更丰富
    const innerMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const inner = new THREE.Mesh(new THREE.RingGeometry(0.6, 0.66, 48, 1, 0, Math.PI * 1.6), innerMat);
    inner.renderOrder = 8;
    group.add(inner);

    // 环绕能量粒子：绕圈上升，蓄力越满越多越亮
    const PCOUNT = 24;
    const ppos = new Float32Array(PCOUNT * 3);
    const pgeo = new THREE.BufferGeometry();
    pgeo.setAttribute('position', new THREE.BufferAttribute(ppos, 3));
    const pMat = new THREE.PointsMaterial({
      map: this.dotTex,
      color: 0xeafaff,
      size: 0.16 * WORLD_SCALE,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
      sizeAttenuation: true,
    });
    const particles = new THREE.Points(pgeo, pMat);
    particles.renderOrder = 9;
    group.add(particles);

    // 光柱：从地面往外拔，蓄满时最亮
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0x9fe4ff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const beamGeo = new THREE.ConeGeometry(0.62, 1, 28, 1, true);
    beamGeo.translate(0, 0.5, 0); // 底部在原点，朝 +Y 拔起
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.rotation.x = Math.PI / 2; // 锥体朝 +Z，再整体对齐法线
    beam.renderOrder = 7;
    group.add(beam);

    this.aura = {
      group,
      ring,
      ringMat,
      spokeMesh,
      spokeMat,
      inner,
      innerMat,
      particles,
      particlesGeo: pgeo,
      particlesMat: pMat,
      particleCount: PCOUNT,
      beam,
      beamMat,
      active: false,
      fade: 0,
      progress: 0,
      skill: 'slash',
      spin: 0,
      color: new THREE.Color(0xbfe9ff),
    };
  }

  /** 每帧由 Game 调用：progress 0–1，skill 决定配色 */
  setCharge({ dir, progress = 0, skill = 'slash' }) {
    const a = this.aura;
    const d = dir.clone().normalize();
    const p = clamp(progress, 0, 1);
    const h = Math.max(this.sampleH(d), 0); // 坑底是负值，贴着放会沉进球里
    const color = skill === 'boom' ? 0xffc46a : skill === 'punch' ? 0xffc9a0 : 0x7fe8ff;
    a.color.setHex(color);
    a.skill = skill;
    a.progress = p;
    a.active = true;
    a.fade = 1;
    a.group.visible = true;
    // 圆环是平面，半径一大边缘就会沉到球面下（弦高 ≈ r²/2R），抬起来才看得全
    a.group.position.copy(d).multiplyScalar(PLANET_RADIUS + h + 0.16 * WORLD_SCALE);
    a.group.quaternion.setFromUnitVectors(Z_AXIS, d);
    a.ringMat.color.copy(a.color);
    a.spokeMat.color.copy(a.color);
    a.innerMat.color.copy(a.color);
    a.particlesMat.color.copy(a.color);
    a.beamMat.color.copy(a.color);
  }

  clearCharge() {
    this.aura.active = false;
  }

  _updateAura(dt) {
    const a = this.aura;
    if (!a.active && a.fade <= 0) {
      a.group.visible = false;
      return;
    }
    if (a.active) a.fade = Math.min(1, a.fade + dt * 6);
    else a.fade = Math.max(0, a.fade - dt * 5);
    if (a.fade <= 0) {
      a.group.visible = false;
      return;
    }
    const p = a.progress;
    a.spin += dt * (1.6 + 5.5 * p);
    a.ring.rotation.z = a.spin;
    a.spokeMesh.rotation.z = -a.spin * 0.7;
    a.inner.rotation.z = -a.spin * 1.35;
    const scale = 0.34 + 0.78 * p;
    a.ring.scale.setScalar(scale * a.fade);
    a.spokeMesh.scale.setScalar((0.4 + 0.85 * p) * a.fade);
    a.inner.scale.setScalar(scale * a.fade * 0.92);
    const pulse = 0.82 + 0.18 * Math.sin(a.spin * 3.4);
    a.ringMat.opacity = (0.25 + 0.6 * p) * a.fade * pulse;
    a.spokeMat.opacity = (0.2 + 0.55 * p) * a.fade * pulse;
    a.innerMat.opacity = (0.15 + 0.5 * p) * a.fade * (0.7 + 0.3 * Math.sin(a.spin * 2.2 + 1));
    // 环绕粒子：绕圈 + 随进度上升，数量随进度增加
    const arr = a.particlesGeo.attributes.position.array;
    const visible = Math.max(3, Math.round(a.particleCount * (0.3 + 0.7 * p)));
    for (let i = 0; i < a.particleCount; i += 1) {
      const ang = (i / a.particleCount) * TAU + a.spin * (0.8 + 0.4 * p);
      const rad = (0.95 + 0.16 * Math.sin(a.spin * 2 + i)) * scale;
      arr[i * 3] = Math.cos(ang) * rad;
      arr[i * 3 + 1] = Math.sin(ang) * rad;
      arr[i * 3 + 2] = i < visible ? 0.02 : 9999; // 未激活的挪到远处隐藏
    }
    a.particlesGeo.attributes.position.needsUpdate = true;
    a.particlesMat.opacity = (0.25 + 0.65 * p) * a.fade;
    // 光柱沿着法线往上长
    a.beam.scale.set(1 - 0.35 * p, 0.12 + 0.75 * p, 1 - 0.35 * p);
    a.beamMat.opacity = (0.1 + 0.35 * p) * a.fade;
  }

  /* ---------------- 杂项 ---------------- */

  /** 在 dir 附近随机偏一个方向（偏移角度 rad） */
  _scatter(dir, angle) {
    const t1 = this._v2.set(0, 1, 0).cross(dir);
    if (t1.lengthSq() < 1e-5) t1.set(1, 0, 0);
    t1.normalize();
    const t2 = new THREE.Vector3().copy(dir).cross(t1).normalize();
    const a = this.rng() * TAU;
    const r = angle * Math.sqrt(this.rng());
    return dir.clone()
      .multiplyScalar(Math.cos(r))
      .addScaledVector(t1, Math.sin(r) * Math.cos(a))
      .addScaledVector(t2, Math.sin(r) * Math.sin(a))
      .normalize();
  }

  update(dt) {
    if (!(dt > 0)) return;
    this._updateMissiles(dt);
    this._updateWaves(dt);
    this._updatePalms(dt);
    this._updateFists(dt);
    this._updateLasers(dt);
    this._updateAura(dt);
  }

  clear() {
    for (const m of this.missiles) {
      m.active = false;
      m.group.visible = false;
      m.trailMat.opacity = 0;
      m.flameMat.opacity = 0;
      m.onHit = null;
    }
    for (const w of this.waves) {
      w.active = false;
      w.mesh.visible = false;
      w.mat.opacity = 0;
      w.sideMat.opacity = 0;
      w.coreMat.opacity = 0;
      w.glowMat.opacity = 0;
      for (const g of w.ghosts) {
        g.mesh.visible = false;
        g.mat.opacity = 0;
        g.sideMat.opacity = 0;
      }
      w.onHit = null;
    }
    for (const s of this.palms) {
      s.active = false;
      s.group.visible = false;
      s.mat.opacity = 0;
      s.haloMat.opacity = 0;
      s.sigilMat.opacity = 0;
      s.shock.visible = false;
      s.shockMat.opacity = 0;
      for (const gh of s.ghosts) { gh.mesh.visible = false; gh.mat.opacity = 0; }
      s.onHit = null;
    }
    for (const s of this.fists) {
      s.active = false;
      s.group.visible = false;
      for (const m of s.mats) m.opacity = 0;
      s.haloMat.opacity = 0;
      s.shock.visible = false;
      s.shockMat.opacity = 0;
      for (const gh of s.ghosts) {
        gh.group.visible = false;
        for (const m of gh.mats) m.opacity = 0;
      }
      s.onHit = null;
    }
    for (const l of this.lasers) {
      l.active = false;
      l.group.visible = false;
      l.rimMat.opacity = 0;
      l.coreMat.opacity = 0;
      l.glowMat.opacity = 0;
      l.streamMat.opacity = 0;
      l.entryMat.opacity = 0;
      l.exitMat.opacity = 0;
      l.entryRingMat.opacity = 0;
      l.exitRingMat.opacity = 0;
      l.onHit = null;
    }
    this.aura.active = false;
    this.aura.fade = 0;
    this.aura.group.visible = false;
  }
}
