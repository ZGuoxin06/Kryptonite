/**
 * 打击特效层（任务 A）：让「砸」看起来真的砸坏了。
 *
 * 三个层次，全部挂在 world 组内（与 Planet 同一本地坐标系，随星球一起转）：
 *   1) 持续损伤：按当前高度场贴合生成的裂纹 / 焦痕 / 坑心贴片，命中去重不消失，
 *      数量封顶后移除最旧的；不同技能尺寸、形状不同（斩击沿刀痕拉伸）。
 *   2) 碎屑：单个 InstancedMesh 池（≤96 颗），受“重力”落回星球、自旋、末端收缩；
 *      和 Fragments 的可回收黏土块是两套东西，互不影响小人捡碎片。
 *   3) 冲击：发光球体闪光（加法球，不用面片/点光）+ 一道亮环冲击波 + 尘雾 Sprite。
 *
 * 零依赖（只 import three 与 config），所有贴图用 canvas 程序化生成；
 * 尺寸随 power 缩放。对外只暴露 impact({skill,dir,power}) / update(dt) / clear()。
 */
import * as THREE from 'three';
import { PLANET_RADIUS, RIVER, WORLD_SCALE, visualScaleFromBrush, weaponScaleFromBrush } from '../core/config.js';
import { AttackFx } from './AttackFx.js';

const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** 小确定性随机（贴图纹理可复现，不影响玩法） */
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function canvas2d(size) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return [c, c.getContext('2d')];
}

function toTexture(canvas) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/**
 * 把贴图四周按径向渐变“咬掉”：所有带透明度的 Sprite（闪光/尘雾）都必须
 * 在画布边缘留出全透明安全区，否则方形面片会在黏土上印出亮方块。
 */
function maskEdges(ctx, size, inner = 0.7) {
  const r = size / 2;
  const g = ctx.createRadialGradient(r, r, r * inner, r, r, r);
  g.addColorStop(0, 'rgba(0,0,0,1)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  ctx.globalCompositeOperation = 'source-over';
}

/* ------------------------------------------------------------------ */
/* 程序化贴图                                                          */
/* ------------------------------------------------------------------ */

/** 放射状裂纹：多条主裂 + 少量分叉 + 细碎点，四周透明。整体偏“细而利”，
 *  不能黑成一团树根——它只是损伤读数，主角是焦痕和塌陷的坑。 */
function crackTexture(seed) {
  const [c, ctx] = canvas2d(512);
  const rnd = makeRng(seed);
  ctx.translate(256, 256);
  ctx.lineCap = 'round';

  const drawBranch = (x0, y0, ang, steps, seg, width, depth) => {
    let x = x0;
    let y = y0;
    let a = ang;
    for (let s = 0; s < steps; s += 1) {
      a += (rnd() - 0.5) * 0.3;
      const px = Math.cos(a);
      const py = Math.sin(a);
      const nx = x + px * seg;
      const ny = y + py * seg;
      if (Math.hypot(nx, ny) > 226) break; // 别顶到画布边，否则贴片边缘会被切一圈
      const fade = 1 - s / steps;
      // 裂口暗晕（薄薄一层就够）
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(nx, ny);
      ctx.strokeStyle = 'rgba(16,8,3,0.10)';
      ctx.lineWidth = Math.max(1, width * fade * 2.6);
      ctx.stroke();
      // 主裂：半透明暖黑，保持细
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(nx, ny);
      ctx.strokeStyle = `rgba(26,13,6,${0.34 + 0.28 * fade})`;
      ctx.lineWidth = Math.max(0.7, width * fade);
      ctx.stroke();
      // 裂口一侧的受光小边（伪 3D 斜坡）
      if (rnd() < 0.5) {
        ctx.beginPath();
        ctx.moveTo(x - py * 1.4, y + px * 1.4);
        ctx.lineTo(nx - py * 1.4, ny + px * 1.4);
        ctx.strokeStyle = 'rgba(216,172,124,0.16)';
        ctx.lineWidth = Math.max(0.5, width * fade * 0.4);
        ctx.stroke();
      }
      if (depth > 0 && s > steps * 0.3 && s < steps * 0.8 && rnd() < 0.22) {
        drawBranch(x, y, a + (rnd() < 0.5 ? -1 : 1) * (0.5 + rnd() * 0.5), Math.max(2, Math.round(steps * 0.4)), seg * 0.55, width * 0.5, depth - 1);
      }
      x = nx;
      y = ny;
    }
  };

  const branches = 5 + Math.floor(rnd() * 2);
  const base = rnd() * TAU;
  for (let b = 0; b < branches; b += 1) {
    const ang = base + (b / branches) * TAU + (rnd() - 0.5) * 0.7;
    drawBranch(Math.cos(ang) * 14, Math.sin(ang) * 14, ang, 7 + Math.floor(rnd() * 4), 14 + rnd() * 13, 1.8 + rnd() * 1.4, 1);
  }

  // 中心冲击点：一小撮碎石暗斑，不再画高不透明度的黑核
  const core = ctx.createRadialGradient(0, 0, 0, 0, 0, 20);
  core.addColorStop(0, 'rgba(20,10,4,0.42)');
  core.addColorStop(1, 'rgba(30,15,7,0)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(0, 0, 20, 0, TAU);
  ctx.fill();

  // 碎屑小点
  for (let i = 0; i < 34; i += 1) {
    const a = rnd() * TAU;
    const r = 26 + rnd() * 190;
    ctx.beginPath();
    ctx.fillStyle = `rgba(28,14,7,${0.1 + rnd() * 0.22})`;
    ctx.arc(Math.cos(a) * r, Math.sin(a) * r, 0.7 + rnd() * 2.2, 0, TAU);
    ctx.fill();
  }

  return toTexture(c);
}

/** 大范围焦痕：中心深、边缘虚化，附带熏黑斑点 */
function scorchTexture() {
  const [c, ctx] = canvas2d(512);
  const rnd = makeRng(99);
  const g = ctx.createRadialGradient(256, 256, 8, 256, 256, 250);
  g.addColorStop(0, 'rgba(26,13,7,0.7)');
  g.addColorStop(0.3, 'rgba(40,21,10,0.5)');
  g.addColorStop(0.55, 'rgba(66,36,17,0.32)');
  g.addColorStop(0.76, 'rgba(102,60,28,0.13)');
  g.addColorStop(1, 'rgba(120,74,38,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 512, 512);

  // 大块斑驳：把“黑色大饼”打散成烧过的土
  for (let i = 0; i < 26; i += 1) {
    const a = rnd() * TAU;
    const r = Math.pow(rnd(), 0.7) * 200;
    const rr = 8 + rnd() * 26;
    const g2 = ctx.createRadialGradient(256 + Math.cos(a) * r, 256 + Math.sin(a) * r, 1, 256 + Math.cos(a) * r, 256 + Math.sin(a) * r, rr);
    g2.addColorStop(0, `rgba(18,9,4,${0.05 + rnd() * 0.1})`);
    g2.addColorStop(1, 'rgba(18,9,4,0)');
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, 512, 512);
  }
  for (let i = 0; i < 90; i += 1) {
    const a = rnd() * TAU;
    const r = 20 + Math.pow(rnd(), 1.5) * 225;
    ctx.beginPath();
    ctx.fillStyle = `rgba(20,10,5,${0.04 + rnd() * 0.18})`;
    ctx.arc(256 + Math.cos(a) * r, 256 + Math.sin(a) * r, 1 + rnd() * 5, 0, TAU);
    ctx.fill();
  }
  return toTexture(c);
}

/** 坑缘焦黑环：柔和的炭化圈（不做硬边，避免像贴图噪点） */
function rimTexture() {
  const [c, ctx] = canvas2d(512);
  const rnd = makeRng(1234);
  ctx.translate(256, 256);

  const g = ctx.createRadialGradient(0, 0, 90, 0, 0, 250);
  g.addColorStop(0, 'rgba(16,8,4,0)');
  g.addColorStop(0.42, 'rgba(20,10,5,0.04)');
  g.addColorStop(0.56, 'rgba(22,11,5,0.3)');
  g.addColorStop(0.66, 'rgba(14,7,3,0.52)');
  g.addColorStop(0.78, 'rgba(14,7,3,0.32)');
  g.addColorStop(0.9, 'rgba(28,15,8,0.08)');
  g.addColorStop(1, 'rgba(30,16,8,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, 250, 0, TAU);
  ctx.fill();

  for (let i = 0; i < 34; i += 1) {
    const a = rnd() * TAU;
    const r = 120 + rnd() * 130;
    ctx.beginPath();
    ctx.fillStyle = `rgba(18,9,4,${0.04 + rnd() * 0.12})`;
    ctx.arc(Math.cos(a) * r, Math.sin(a) * r, 2 + rnd() * 7, 0, TAU);
    ctx.fill();
  }
  return toTexture(c);
}

/** 坑心：小范围深色，骗出“凹进去”的错觉 */
function pitTexture() {
  const [c, ctx] = canvas2d(256);
  const g = ctx.createRadialGradient(128, 128, 2, 128, 128, 122);
  g.addColorStop(0, 'rgba(14,7,3,0.92)');
  g.addColorStop(0.5, 'rgba(24,12,6,0.55)');
  g.addColorStop(0.82, 'rgba(38,20,9,0.18)');
  g.addColorStop(1, 'rgba(40,22,10,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  return toTexture(c);
}

/** 环形冲击波改用几何圆环，不再用平面贴图（避免被地表土块切出方块边） */

/** 尘雾团 */
function dustTexture() {
  const [c, ctx] = canvas2d(128);
  const rnd = makeRng(555);
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
  g.addColorStop(0, 'rgba(255,255,255,0.55)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.32)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 8; i += 1) {
    const a = rnd() * TAU;
    const r = rnd() * 30;
    const rr = 10 + rnd() * 22;
    const g2 = ctx.createRadialGradient(64 + Math.cos(a) * r, 64 + Math.sin(a) * r, 1, 64 + Math.cos(a) * r, 64 + Math.sin(a) * r, rr);
    g2.addColorStop(0, 'rgba(255,255,255,0.18)');
    g2.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, 128, 128);
  }
  maskEdges(ctx, 128, 0.55);
  return toTexture(c);
}

/** 爆炸火光：白热核心 → 橙红色光晕，四周透明 */
function glowTexture() {
  const [c, ctx] = canvas2d(256);
  const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 126);
  g.addColorStop(0, 'rgba(255,255,246,1)');
  g.addColorStop(0.16, 'rgba(255,240,186,0.95)');
  g.addColorStop(0.38, 'rgba(255,168,66,0.6)');
  g.addColorStop(0.66, 'rgba(255,92,24,0.2)');
  g.addColorStop(1, 'rgba(255,60,10,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  return toTexture(c);
}

/** 可用切平面基（center 单位向量） */
function tangentBasis(center, t1, t2) {
  if (Math.abs(center.y) > 0.9) t1.set(1, 0, 0);
  else t1.set(0, 1, 0);
  t1.crossVectors(center, t1).normalize();
  t2.crossVectors(center, t1).normalize();
}

/** center 周围 maxAngle 内的随机单位方向 */
function randomDirAround(center, maxAngle, rnd, out, t1, t2) {
  tangentBasis(center, t1, t2);
  const theta = maxAngle * Math.sqrt(rnd());
  const phi = rnd() * TAU;
  out.copy(center).multiplyScalar(Math.cos(theta));
  out.addScaledVector(t1, Math.sin(theta) * Math.cos(phi));
  out.addScaledVector(t2, Math.sin(theta) * Math.sin(phi));
  return out.normalize();
}

/* ------------------------------------------------------------------ */
/* 特效系统                                                            */
/* ------------------------------------------------------------------ */

// 命中瞬间的爆裂碎岩池：一次大爆炸要能同时喷出几十块，才读得出「石头被炸裂」，
// 连击时上一发的碎岩还没落完就要有槽位可用，池子给到 220。
const DEBRIS_POOL = 320;
// 碎石落地溅射：独立池，不和技能碎屑/实体碎石抢槽位。
// 贴着地表切向飞散的一圈小石屑，寿命短、数量多，专门强化"落地砸出一蓬碎石"的观感。
const SPLASH_POOL = 220;
const DUST_POOL = 14;
// 生态物件（树 / 田 / 小屋）在半空被碎块撞碎时的土雾：独立池，
// 不跟爆炸尘雾抢槽位，否则一次大战会把成粉效果挤没。
const PUFF_POOL = 60;
const FLASH_POOL = 2;
const HOT_WAVE_POOL = 6;
const ARC_POOL = 8;      // 斩击刀光（双弧 × 多次命中）
const SPOKE_POOL = 5;    // 拳击放射状冲击刺
const SHELL_POOL = 5;    // 爆炸立体冲击壳

export class ImpactFx {
  constructor(parent, planet) {
    this.parent = parent;
    this.planet = planet;
    // 轻量落地反馈不建高度网格，直接按星球高度场给粒子落位
    this._surfaceAt = planet && typeof planet.heightAt === 'function'
      ? (dir) => planet.heightAt(dir)
      : null;
    this.root = new THREE.Group();
    this.root.name = 'impact-fx';
    parent.add(this.root);

    this.rng = makeRng(20261205);
    this.decals = [];
    this.maxDecals = 110;
    this._grid = null;

    // 临时对象（避免每帧分配）
    this._v = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    this._t1 = new THREE.Vector3();
    this._t2 = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    this._q2 = new THREE.Quaternion();
    this._e = new THREE.Euler();
    this._m = new THREE.Matrix4();
    this._s = new THREE.Vector3();
    this._zAxis = new THREE.Vector3(0, 0, 1);

    // 具象化攻击层：导弹 / 剑气 / 如来神掌 / 蓄力光环（落点小爆炸回调到 _burstFx）
    this.attack = new AttackFx(this.root, {
      sampleH: (d) => (this._surfaceAt ? this._surfaceAt(d) : 0),
      rng: this.rng,
      onBurst: (d, p) => this._burstFx(d, p),
    });

    const tex = {
      cracks: [crackTexture(11), crackTexture(37), crackTexture(73)],
      scorch: scorchTexture(),
      rim: rimTexture(),
      pit: pitTexture(),
      dust: dustTexture(),
      glow: glowTexture(),
    };
    this.tex = tex;

    const decalOpts = {
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    };
    this.mats = {
      cracks: tex.cracks.map((map) => new THREE.MeshBasicMaterial({ map, ...decalOpts })),
      scorch: new THREE.MeshBasicMaterial({ map: tex.scorch, ...decalOpts }),
      rim: new THREE.MeshBasicMaterial({ map: tex.rim, ...decalOpts }),
      pit: new THREE.MeshBasicMaterial({ map: tex.pit, ...decalOpts }),
    };
    this.decalOrder = new Map([
      [this.mats.pit, 1],
      [this.mats.scorch, 2],
      [this.mats.rim, 3],
      ...this.mats.cracks.map((m) => [m, 4]),
    ]);

    this._buildDebris(tex);
    this._buildSplash();
    this._buildDust(tex);
    this._buildPuffs(tex);
    this._buildFlash();
    this._buildWaves();
    this._buildFire();
    this._buildGlow(tex);
    this._buildEmbers(tex);
    this._buildFireLight();
    this._buildScreenFlash();
    this._buildRimRocks();
    this._buildAttackShapes();
    this.time = 0;
  }

  /* ---------------- 高度场贴合 ---------------- */

  /** 把当前星球高度场压成 48×96 的粗网格，供贴片顶点查高度（一次 impact 建一次） */
  _heightGrid() {
    const p = this.planet;
    const LAT = 48;
    const LON = 96;
    const acc = new Float32Array(LAT * LON);
    const cnt = new Uint8Array(LAT * LON);
    const dirs = p.dirs;
    const hs = p.heights;
    for (let i = 0; i < p.count; i += 1) {
      const y = dirs[i * 3 + 1];
      const lat = Math.asin(clamp(y, -1, 1));
      const lon = Math.atan2(dirs[i * 3 + 2], dirs[i * 3]);
      const yi = clamp(Math.floor(((lat + Math.PI / 2) / Math.PI) * LAT), 0, LAT - 1);
      const xi = clamp(Math.floor(((lon + Math.PI) / TAU) * LON), 0, LON - 1);
      const k = yi * LON + xi;
      acc[k] += hs[i];
      cnt[k] += 1;
    }
    for (let k = 0; k < acc.length; k += 1) if (cnt[k]) acc[k] /= cnt[k];
    return { grid: acc, cnt, LAT, LON };
  }

  _sampleH(g, dir) {
    const lat = Math.asin(clamp(dir.y, -1, 1));
    const lon = Math.atan2(dir.z, dir.x);
    const yi = clamp(Math.floor(((lat + Math.PI / 2) / Math.PI) * g.LAT), 0, g.LAT - 1);
    const xi = clamp(Math.floor(((lon + Math.PI) / TAU) * g.LON), 0, g.LON - 1);
    for (let r = 0; r <= 2; r += 1) {
      for (let dy = -r; dy <= r; dy += 1) {
        for (let dx = -r; dx <= r; dx += 1) {
          const yj = yi + dy;
          if (yj < 0 || yj >= g.LAT) continue;
          const xj = (xi + dx + g.LON) % g.LON;
          const k = yj * g.LON + xj;
          if (g.cnt[k]) return g.grid[k];
        }
      }
    }
    return 0;
  }

  /* ---------------- 贴片 ---------------- */

  /**
   * 以 center 为中心、角半径 capAngle 的“贴地”圆片；每个顶点按高度场落位，
   * 因此能盖住坑壁/坑沿而不是悬空。stretch 沿 t1 拉伸（斩击刀痕用）。
   */
  _capGeometry(g, center, capAngle, opts = {}) {
    const rings = opts.rings ?? 10;
    const segs = opts.segs ?? 32;
    const stretch = opts.stretch ?? 1;
    const roll = opts.roll ?? 0;
    const lift = (opts.lift ?? 0.006) * WORLD_SCALE;
    const R = PLANET_RADIUS;

    const t1 = this._t1;
    const t2 = this._t2;
    tangentBasis(center, t1, t2);

    const positions = [];
    const uvs = [];
    const dir = new THREE.Vector3();

    const put = (theta, phi, ring) => {
      const st = Math.sin(theta);
      dir.copy(center).multiplyScalar(Math.cos(theta));
      dir.addScaledVector(t1, st * Math.cos(phi) * stretch);
      dir.addScaledVector(t2, st * Math.sin(phi));
      dir.normalize();
      const h = this._sampleH(g, dir);
      const rad = R + h + lift;
      positions.push(dir.x * rad, dir.y * rad, dir.z * rad);
      const rr = ring <= 0 ? 0 : ring / rings;
      const u = 0.5 + 0.5 * Math.cos(phi) * rr;
      const v = 0.5 + 0.5 * Math.sin(phi) * rr;
      uvs.push(u, v);
    };

    // 中心点
    put(0, 0, 0);
    for (let i = 1; i <= rings; i += 1) {
      const theta = (capAngle * i) / rings;
      for (let j = 0; j < segs; j += 1) put(theta, roll + (j / segs) * TAU, i);
    }

    const indices = [];
    const ringStart = (i) => 1 + (i - 1) * segs;
    for (let j = 0; j < segs; j += 1) {
      indices.push(0, ringStart(1) + j, ringStart(1) + ((j + 1) % segs));
    }
    for (let i = 1; i < rings; i += 1) {
      for (let j = 0; j < segs; j += 1) {
        const a = ringStart(i) + j;
        const b = ringStart(i) + ((j + 1) % segs);
        const c = ringStart(i + 1) + j;
        const d = ringStart(i + 1) + ((j + 1) % segs);
        indices.push(a, c, b, b, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  _addDecal(mat, g, center, capAngle, opts = {}) {
    const geo = this._capGeometry(g, center, capAngle, opts);
    // 每片独立材质克隆：才能按片淡出（共享材质会一起变透明）
    const mesh = new THREE.Mesh(geo, mat.clone());
    mesh.renderOrder = this.decalOrder.get(mat) ?? 3;
    mesh.frustumCulled = false;
    // 等贴片附近的 chunk 重建完再显形：命中瞬间由闪光/碎屑/冲击波接管，
    // 否则贴片按新高度、网格还是旧高度，会被切出方块状的破绽。
    const ready = !this._localPending(center, capAngle + 0.2);
    mesh.visible = ready;
    this.root.add(mesh);
    this.decals.push({ mesh, center: center.clone(), cap: capAngle, born: this.time, shown: ready, life: opts.life ?? 12 });
    while (this.decals.length > this.maxDecals) {
      const old = this.decals.shift();
      this.root.remove(old.mesh);
      old.mesh.geometry.dispose();
      old.mesh.material.dispose();
    }
  }

  /* ---------------- 坑缘棱角碎石 ---------------- */

  _buildRimRocks() {
    // 低模二十面体 + 平面着色：坑沿留下有棱有角的碎岩，而不是圆滑土堆
    this.rimRockGeo = new THREE.IcosahedronGeometry(1, 0);
    this.rimRockMat = new THREE.MeshStandardMaterial({
      color: 0x6f4830,
      roughness: 0.42,
      metalness: 0.04,
      flatShading: true,
    });
    this.rimRocks = [];
    this._rimMatCache = new Map();
  }

  /** 坑缘碎石按当地地表取色（草地炸出绿边、冰盖炸出白边），混一点岩棕 */
  _rimMatFor(dir) {
    const rock = new THREE.Color(0x6f4830);
    const base = rock.clone();
    const surf = this.planet && typeof this.planet.surfaceColorAt === 'function'
      ? this.planet.surfaceColorAt(dir, 0)
      : null;
    if (surf) {
      base.lerp(surf, 0.55);
      // 海面取色是深蓝，混 55% 出来是暗紫石块：既不像岩石，也和坑壁露出的岩土色对不上。
      // 比岩棕更暗的结果一律退回岩棕 —— 草地/冰盖那种比岩棕更亮的地表色照旧保留。
      const lum = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
      if (lum(base) < lum(rock)) base.copy(rock);
    }
    const key = base.getHex();
    let mat = this._rimMatCache.get(key);
    if (!mat) {
      // 同碎屑：蓝色环境光下背光面会糊成深蓝剪影，给一点暖色自发光托底
      mat = new THREE.MeshStandardMaterial({
        color: key,
        roughness: 0.42,
        metalness: 0.04,
        flatShading: true,
        emissive: 0x3a2212,
        emissiveIntensity: 1.0,
      });
      if (this._rimMatCache.size > 64) this._rimMatCache.clear();
      this._rimMatCache.set(key, mat);
    }
    return mat;
  }

  _spawnRimRocks(center, angle, count, sizeScale = 1) {
    const g = this._grid;
    const rnd = this.rng;
    for (let i = 0; i < count; i += 1) {
      const dir = randomDirAround(center, angle * (0.75 + rnd() * 0.45), rnd, this._v, this._t1, this._t2);
      const h = g ? this._sampleH(g, dir) : this._surfaceAt ? this._surfaceAt(dir) : 0;
      const s = PLANET_RADIUS * (0.018 + rnd() * 0.032) * sizeScale;
      const mesh = new THREE.Mesh(this.rimRockGeo, this._rimMatFor(dir));
      mesh.scale.set(s * (0.8 + rnd() * 0.6), s * (0.5 + rnd() * 0.5), s * (0.8 + rnd() * 0.6));
      mesh.position.copy(dir).multiplyScalar(PLANET_RADIUS + h + s * 0.3);
      mesh.quaternion.setFromUnitVectors(this._zAxis, dir);
      mesh.rotateZ(rnd() * TAU);
      mesh.renderOrder = 3;
      this.root.add(mesh);
      this.rimRocks.push(mesh);
    }
    while (this.rimRocks.length > 90) {
      const old = this.rimRocks.shift();
      this.root.remove(old);
    }
  }

  /* ---------------- 具象化攻击形状：刀光 / 冲击刺 / 爆炸壳 ---------------- */

  /**
   * 三种攻击各自有可辨认的形状：
   *   slash → 沿刀痕方向的亮弧（双刃 + 残影）
   *   punch → 地表放射状冲击刺（像被锤出的星芒）
   *   boom  → 立体膨胀的冲击壳（不再只有平面圆环）
   * 全部走池化 + 加法混合，随力感倍率 boost 放大。
   */
  _buildAttackShapes() {
    const arcGeo = new THREE.RingGeometry(0.84, 1, 56, 1, -0.62, 1.24);
    this.arcs = [];
    for (let i = 0; i < ARC_POOL; i += 1) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(arcGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 7;
      this.root.add(mesh);
      this.arcs.push({ mesh, mat, age: 0, life: 0.3, from: 1, to: 2, peak: 0.9, active: false });
    }

    const pts = [];
    const spokes = 14;
    for (let i = 0; i < spokes; i += 1) {
      const a = (i / spokes) * TAU;
      pts.push(0, 0, 0, Math.cos(a) * 0.95, Math.sin(a) * 0.95, 0);
    }
    const spokeGeo = new THREE.BufferGeometry();
    spokeGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.spokes = [];
    for (let i = 0; i < SPOKE_POOL; i += 1) {
      const mat = new THREE.LineBasicMaterial({
        color: 0xffe0b0,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      const mesh = new THREE.LineSegments(spokeGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 7;
      this.root.add(mesh);
      this.spokes.push({ mesh, mat, age: 0, life: 0.25, from: 1, to: 2, peak: 0.85, active: false });
    }

    const shellGeo = new THREE.IcosahedronGeometry(1, 2);
    this.shells = [];
    for (let i = 0; i < SHELL_POOL; i += 1) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffb877,
        transparent: true,
        opacity: 0,
        wireframe: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(shellGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 7;
      this.root.add(mesh);
      this.shells.push({ mesh, mat, age: 0, life: 0.45, from: 0.4, to: 2, peak: 0.7, active: false });
    }
  }

  /** 亮弧：roll 让弧线中心对齐 axis，flip 出另一侧的残影 */
  _spawnArc(center, axis, h, size, colorHex, opts = {}) {
    const pool = this.arcs;
    let slot = pool.findIndex((p) => !p.active);
    if (slot < 0) slot = 0;
    const p = pool[slot];
    const q = new THREE.Quaternion().setFromUnitVectors(this._zAxis, center);
    this._q2.copy(q).invert();
    const local = this._v2.copy(axis).applyQuaternion(this._q2);
    const roll = Math.atan2(local.y, local.x) + (opts.flip ? Math.PI : 0) + (opts.roll || 0);
    p.mesh.quaternion.copy(q);
    p.mesh.rotateZ(roll);
    p.mesh.position.copy(center).multiplyScalar(PLANET_RADIUS + h + 0.07 * WORLD_SCALE);
    p.from = size * (opts.from ?? 0.62) * WORLD_SCALE;
    p.to = size * (opts.to ?? 1.18) * WORLD_SCALE;
    p.peak = opts.peak ?? 0.9;
    p.life = opts.life ?? 0.3;
    p.mat.color.setHex(colorHex);
    p.mat.opacity = p.peak;
    p.mesh.scale.setScalar(p.from);
    p.mesh.visible = true;
    p.age = 0;
    p.active = true;
  }

  /** 拳击星芒：贴地放射线，朝镜头外撑开 */
  _spawnSpokes(center, h, size, colorHex, peak = 0.85) {
    const pool = this.spokes;
    let slot = pool.findIndex((p) => !p.active);
    if (slot < 0) slot = 0;
    const p = pool[slot];
    p.mesh.quaternion.setFromUnitVectors(this._zAxis, center);
    p.mesh.rotateZ(this.rng() * TAU);
    p.mesh.position.copy(center).multiplyScalar(PLANET_RADIUS + h + 0.08 * WORLD_SCALE);
    p.from = size * 0.35 * WORLD_SCALE;
    p.to = size * 1.15 * WORLD_SCALE;
    p.peak = peak;
    p.life = 0.26;
    p.mat.color.setHex(colorHex);
    p.mat.opacity = peak;
    p.mesh.scale.setScalar(p.from);
    p.mesh.visible = true;
    p.age = 0;
    p.active = true;
  }

  /** 爆炸壳：立体网格球从坑口胀开，比平面圆环更有“炸开”的体积感 */
  _spawnShell(center, h, size, colorHex, peak = 0.7) {
    const pool = this.shells;
    let slot = pool.findIndex((p) => !p.active);
    if (slot < 0) slot = 0;
    const p = pool[slot];
    p.mesh.position.copy(center).multiplyScalar(PLANET_RADIUS + h + 0.1 * WORLD_SCALE);
    p.from = size * 0.35 * WORLD_SCALE;
    p.to = size * 1.55 * WORLD_SCALE;
    p.peak = peak;
    p.life = 0.5;
    p.mat.color.setHex(colorHex);
    p.mat.opacity = peak;
    p.mesh.scale.setScalar(p.from);
    p.mesh.visible = true;
    p.age = 0;
    p.active = true;
  }

  _updateAttackShapes(dt) {
    const step = (pool, decay) => {
      for (const p of pool) {
        if (!p.active) continue;
        p.age += dt;
        const k = p.age / p.life;
        if (k >= 1) {
          p.active = false;
          p.mesh.visible = false;
          p.mat.opacity = 0;
          continue;
        }
        const ease = 1 - (1 - k) ** 2;
        p.mesh.scale.setScalar(p.from + (p.to - p.from) * ease);
        p.mat.opacity = p.peak * (1 - k) ** decay;
      }
    };
    step(this.arcs, 1.5);
    step(this.spokes, 1.4);
    step(this.shells, 1.7);
  }

  /* ---------------- 碎屑 ---------------- */

  _buildDebris(tex) {
    // 细分 1（80 面）+ 按顶点位置做确定性扰动。
    // 原来用 detail 0 并逐顶点独立随机缩放：二十面体在 three 里是非索引几何，
    // 同一个角上的三个顶点各拿到不同缩放 → 面与面之间被拉出裂缝，
    // 碎屑看起来是一堆互相错开的三角形纸片，而不是一块石头。
    // 改成按「坐标取整后的哈希」给扰动，同一角上的重复顶点拿到同一个值，面不会裂。
    const geo = new THREE.IcosahedronGeometry(1, 1);
    const pos = geo.attributes.position;
    const hash = (x, y, z) => {
      const h = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719 + 4.13) * 43758.5453;
      return h - Math.floor(h);
    };
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const s = 0.78 + hash(Math.round(x * 1000), Math.round(y * 1000), Math.round(z * 1000)) * 0.36;
      pos.setXYZ(i, x * s, y * s * 0.86, z * s);
    }
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.96,
      metalness: 0.02,
      flatShading: true,
      // 环境光/补光偏蓝，碎屑背光面只吃得到蓝光会变成深蓝小点（和海水一个色，看不见）。
      // 给一点暖色自发光当反弹光，碎屑在任何角度都读得出是「炸出来的土石」。
      emissive: 0x4d2e18,
      emissiveIntensity: 1.0,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, DEBRIS_POOL);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = DEBRIS_POOL;
    this.root.add(mesh);
    this.debrisMesh = mesh;

    this._zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < DEBRIS_POOL; i += 1) mesh.setMatrixAt(i, this._zero);
    mesh.instanceMatrix.needsUpdate = true;

    // 每个实例先给个颜色，之后 spawn 时覆盖
    const color = new THREE.Color();
    for (let i = 0; i < DEBRIS_POOL; i += 1) {
      color.setHSL(0.07, 0.3, 0.3);
      mesh.setColorAt(i, color);
    }
    mesh.instanceColor.needsUpdate = true;

    this.debris = [];
    for (let i = 0; i < DEBRIS_POOL; i += 1) {
      this.debris.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rot: new THREE.Euler(),
        rate: new THREE.Vector3(),
        age: 0,
        life: 1,
        size: 0.02,
      });
    }
  }

  _spawnDebris(center, maxAngle, count, speedScale, sizeScale = 1) {
    const g = this._grid;
    const rnd = this.rng;
    for (let n = 0; n < count; n += 1) {
      let slot = this.debris.findIndex((p) => !p.active);
      if (slot < 0) {
        let oldest = 0;
        for (let i = 1; i < this.debris.length; i += 1) {
          if (this.debris[i].age - this.debris[i].life < this.debris[oldest].age - this.debris[oldest].life) oldest = i;
        }
        slot = oldest;
      }
      const p = this.debris[slot];
      const dir = randomDirAround(center, maxAngle, rnd, this._v, this._t1, this._t2);
      const h = g ? this._sampleH(g, dir) : this._surfaceAt ? this._surfaceAt(dir) : 0;
      // 坑底可能比 R 低很多（deform 后 h 是负的）：碎块从“坑沿高度”起跳，
      // 否则一出生就低于落回判定线，被当成落地直接回收（实测 slash/boom 全灭）。
      p.pos.copy(dir).multiplyScalar(PLANET_RADIUS + Math.max(h, 0) + 0.02 * WORLD_SCALE);
      p.ground = PLANET_RADIUS + h + 0.015 * WORLD_SCALE;
      const out = (0.3 + rnd() * 0.95) * speedScale * WORLD_SCALE;
      const tang = (rnd() - 0.5) * 1.1 * WORLD_SCALE;
      p.vel.copy(dir).multiplyScalar(out);
      p.vel.addScaledVector(this._t1, tang);
      p.vel.addScaledVector(this._t2, (rnd() - 0.5) * 0.8 * WORLD_SCALE);
      p.rot.set(rnd() * TAU, rnd() * TAU, rnd() * TAU);
      p.rate.set((rnd() - 0.5) * 16, (rnd() - 0.5) * 16, (rnd() - 0.5) * 16);
      p.age = 0;
      // 滞空拉长：原来 0.8~1.8s，碎屑刚散开就消失，爆裂只剩闪光；
      // 1.3~2.8s 够它们飞出去再落回坑边，看得出「炸开 → 飞散 → 落回」。
      p.life = 1.3 + rnd() * 1.5;
      // 尺寸分布偏长尾：多数是小碎屑，少数几块大的撑起「炸裂」的轮廓。
      // 上限按默认机位（离地表 2.6）收敛：原来最大 0.066·3·1.35 ≈ 0.27 世界单位，
      // 离镜头 2 个单位时直径占屏幕高度三分之一，是「糊脸」而不是「碎屑」。
      // 0.026 → 最大约 0.14，仍明显比飞行碎石大一号，但不再挡住坑。
      p.size = (0.010 + Math.pow(rnd(), 2.2) * 0.026) * WORLD_SCALE * sizeScale;
      p.active = true;

      const color = new THREE.Color();
      // 亮度整体抬高：原来 0.15~0.45 的土色在蓝色环境光下几乎和海面同色。
      color.setHSL(0.055 + rnd() * 0.035, 0.34 + rnd() * 0.26, 0.3 + rnd() * 0.32);
      this.debrisMesh.setColorAt(slot, color);
    }
    if (this.debrisMesh.instanceColor) this.debrisMesh.instanceColor.needsUpdate = true;
  }

  _updateDebris(dt) {
    const mesh = this.debrisMesh;
    let dirty = false;
    for (let i = 0; i < this.debris.length; i += 1) {
      const p = this.debris[i];
      if (!p.active) continue;
      p.age += dt;
      const r = p.pos.length();
      const floor = p.ground || PLANET_RADIUS * 0.985;
      if (p.age >= p.life || r < floor) {
        p.active = false;
        mesh.setMatrixAt(i, this._zero);
        dirty = true;
        continue;
      }
      // 朝星球中心的“重力”
      this._v.copy(p.pos).multiplyScalar((-3.4 * WORLD_SCALE) / Math.max(r, 0.2));
      p.vel.addScaledVector(this._v, dt);
      p.vel.multiplyScalar(Math.exp(-0.45 * dt));
      p.pos.addScaledVector(p.vel, dt);
      p.rot.x += p.rate.x * dt;
      p.rot.y += p.rate.y * dt;
      p.rot.z += p.rate.z * dt;

      const k = p.age / p.life;
      const shrink = k > 0.72 ? 1 - ((k - 0.72) / 0.28) ** 1.2 : 1;
      const s = p.size * shrink;
      this._q.setFromEuler(p.rot);
      this._s.set(s, s, s);
      this._m.compose(p.pos, this._q, this._s);
      mesh.setMatrixAt(i, this._m);
      dirty = true;
    }
    if (dirty) mesh.instanceMatrix.needsUpdate = true;
  }

  /* ---------------- 落地溅射石屑 ---------------- */

  _buildSplash() {
    // 小四面体：棱角比碎屑更硬，贴地高速飞散时读得出"碎石屑"
    const geo = new THREE.TetrahedronGeometry(1, 0);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.94,
      metalness: 0.02,
      flatShading: true,
      // 同碎屑：蓝色环境光下背光面会变成和海面同色的深蓝小三角，给一点暖色自发光托底
      emissive: 0x4d2e18,
      emissiveIntensity: 1.0,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, SPLASH_POOL);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = SPLASH_POOL;
    mesh.renderOrder = 3;
    this.root.add(mesh);
    this.splashMesh = mesh;

    for (let i = 0; i < SPLASH_POOL; i += 1) mesh.setMatrixAt(i, this._zero);
    mesh.instanceMatrix.needsUpdate = true;
    const color = new THREE.Color();
    for (let i = 0; i < SPLASH_POOL; i += 1) {
      color.setHSL(0.07, 0.3, 0.3);
      mesh.setColorAt(i, color);
    }
    mesh.instanceColor.needsUpdate = true;

    this.splashPool = [];
    for (let i = 0; i < SPLASH_POOL; i += 1) {
      this.splashPool.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rot: new THREE.Euler(),
        rate: new THREE.Vector3(),
        age: 0,
        life: 1,
        size: 0.02,
        ground: 0,
      });
    }
  }

  /** 落地瞬间从撞击点沿地表切向炸开一圈小石屑 */
  _spawnSplash(center, count, power = 1) {
    const g = this._grid;
    const rnd = this.rng;
    for (let n = 0; n < count; n += 1) {
      let slot = this.splashPool.findIndex((p) => !p.active);
      if (slot < 0) {
        let oldest = 0;
        for (let i = 1; i < this.splashPool.length; i += 1) {
          if (this.splashPool[i].age / this.splashPool[i].life > this.splashPool[oldest].age / this.splashPool[oldest].life) oldest = i;
        }
        slot = oldest;
      }
      const p = this.splashPool[slot];
      const dir = randomDirAround(center, 0.055 + rnd() * 0.075, rnd, this._v, this._t1, this._t2);
      const h = g ? this._sampleH(g, dir) : this._surfaceAt ? this._surfaceAt(dir) : 0;
      p.ground = PLANET_RADIUS + h + 0.012 * WORLD_SCALE;
      p.pos.copy(dir).multiplyScalar(p.ground + 0.02 * WORLD_SCALE);

      // 切向为主 + 一点径向外抛：贴着地表散开，不是垂直冲天
      const tang = (0.45 + rnd() * 0.85) * (0.7 + 0.3 * power) * WORLD_SCALE;
      const out = (0.08 + rnd() * 0.27) * (0.7 + 0.3 * power) * WORLD_SCALE;
      const phi = rnd() * TAU;
      p.vel.copy(this._t1).multiplyScalar(Math.cos(phi) * tang);
      p.vel.addScaledVector(this._t2, Math.sin(phi) * tang);
      p.vel.addScaledVector(dir, out);
      p.rot.set(rnd() * TAU, rnd() * TAU, rnd() * TAU);
      p.rate.set((rnd() - 0.5) * 22, (rnd() - 0.5) * 22, (rnd() - 0.5) * 22);
      p.age = 0;
      p.life = 0.32 + rnd() * 0.42;
      p.size = (0.009 + rnd() * 0.02) * WORLD_SCALE;
      p.active = true;

      const color = new THREE.Color();
      color.setHSL(0.055 + rnd() * 0.035, 0.34 + rnd() * 0.26, 0.3 + rnd() * 0.3);
      this.splashMesh.setColorAt(slot, color);
    }
    if (this.splashMesh.instanceColor) this.splashMesh.instanceColor.needsUpdate = true;
  }

  _updateSplash(dt) {
    const mesh = this.splashMesh;
    let dirty = false;
    for (let i = 0; i < this.splashPool.length; i += 1) {
      const p = this.splashPool[i];
      if (!p.active) continue;
      p.age += dt;
      const r = p.pos.length();
      if (p.age >= p.life || r < p.ground - 0.02 * WORLD_SCALE) {
        p.active = false;
        mesh.setMatrixAt(i, this._zero);
        dirty = true;
        continue;
      }
      // 朝球心的重力 + 阻尼：石屑沿地表划一段就落地
      this._v.copy(p.pos).multiplyScalar((-8 * WORLD_SCALE) / Math.max(r, 0.2));
      p.vel.addScaledVector(this._v, dt);
      p.vel.multiplyScalar(Math.exp(-0.7 * dt));
      p.pos.addScaledVector(p.vel, dt);
      p.rot.x += p.rate.x * dt;
      p.rot.y += p.rate.y * dt;
      p.rot.z += p.rate.z * dt;

      const k = p.age / p.life;
      const shrink = k > 0.7 ? 1 - ((k - 0.7) / 0.3) ** 1.4 : 1;
      const s = p.size * shrink;
      this._q.setFromEuler(p.rot);
      this._s.set(s, s, s);
      this._m.compose(p.pos, this._q, this._s);
      mesh.setMatrixAt(i, this._m);
      dirty = true;
    }
    if (dirty) mesh.instanceMatrix.needsUpdate = true;
  }

  /* ---------------- 尘雾 ---------------- */

  _buildDust(tex) {
    this.dust = [];
    for (let i = 0; i < DUST_POOL; i += 1) {
      const mat = new THREE.SpriteMaterial({
        map: tex.dust,
        color: 0xc9a279,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      sprite.renderOrder = 6;
      this.root.add(sprite);
      this.dust.push({
        sprite,
        mat,
        vel: new THREE.Vector3(),
        age: 0,
        life: 1,
        size: 0.3,
        active: false,
      });
    }
  }

  _spawnDust(center, maxAngle, count, sizeScale, colorHex) {
    const g = this._grid;
    const rnd = this.rng;
    for (let n = 0; n < count; n += 1) {
      let slot = this.dust.findIndex((p) => !p.active);
      if (slot < 0) {
        let oldest = 0;
        for (let i = 1; i < this.dust.length; i += 1) {
          if (this.dust[i].age - this.dust[i].life < this.dust[oldest].age - this.dust[oldest].life) oldest = i;
        }
        slot = oldest;
      }
      const p = this.dust[slot];
      const dir = randomDirAround(center, maxAngle, rnd, this._v, this._t1, this._t2);
      const h = g ? this._sampleH(g, dir) : this._surfaceAt ? this._surfaceAt(dir) : 0;
      p.sprite.position.copy(dir).multiplyScalar(PLANET_RADIUS + h + 0.03 * WORLD_SCALE);
      p.vel.copy(dir).multiplyScalar((0.12 + rnd() * 0.2) * WORLD_SCALE);
      p.vel.addScaledVector(this._t1, (rnd() - 0.5) * 0.16 * WORLD_SCALE);
      p.vel.addScaledVector(this._t2, (rnd() - 0.5) * 0.16 * WORLD_SCALE);
      p.mat.color.setHex(colorHex);
      p.mat.opacity = 0.26;
      p.age = 0;
      p.life = 0.7 + rnd() * 0.6;
      p.size = (0.15 + rnd() * 0.13) * sizeScale * WORLD_SCALE;
      p.sprite.scale.setScalar(p.size);
      p.sprite.visible = true;
      p.active = true;
    }
  }

  _updateDust(dt) {
    for (const p of this.dust) {
      if (!p.active) continue;
      p.age += dt;
      const k = p.age / p.life;
      if (k >= 1) {
        p.active = false;
        p.sprite.visible = false;
        p.mat.opacity = 0;
        continue;
      }
      p.sprite.position.addScaledVector(p.vel, dt);
      p.vel.multiplyScalar(Math.exp(-1.6 * dt));
      const grow = 0.6 + k * 1.5;
      p.sprite.scale.setScalar(p.size * grow);
      p.mat.opacity = 0.26 * (1 - k) ** 1.5;
    }
  }

  /* ---------------- 半空成粉（生态物件被撞碎） ---------------- */

  _buildPuffs(tex) {
    this.puffs = [];
    for (let i = 0; i < PUFF_POOL; i += 1) {
      const mat = new THREE.SpriteMaterial({
        map: tex.dust,
        color: 0xbfa487,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      sprite.renderOrder = 6;
      this.root.add(sprite);
      this.puffs.push({
        sprite,
        mat,
        vel: new THREE.Vector3(),
        // 重力 / 浮力：水花沿径向往下落，火山烟沿径向往上飘；轴是单位方向
        ax: new THREE.Vector3(0, 1, 0),
        grav: 0,
        stretch: false,
        peak: 0.5,
        age: 0,
        life: 1,
        size: 0.3,
        active: false,
      });
    }
  }

  /**
   * 在任意局部位置喷一团土雾（树 / 田 / 小屋在半空被撞成粉末时用）。
   * 与 splash 不同：这里不贴地表，直接在物件所在高度炸开，随后向外飘散、变淡。
   */
  puff(pos, scale = 1, colorHex = 0xd9c1a4) {
    if (!pos || !this.puffs) return;
    const rnd = this.rng;
    const s = clamp(scale, 0.4, 2.2);
    const n = Math.round(9 + 8 * s);
    for (let i = 0; i < n; i += 1) {
      let slot = this.puffs.findIndex((p) => !p.active);
      if (slot < 0) slot = (this.dustCursor = ((this.dustCursor || 0) + 1) % PUFF_POOL);
      const p = this.puffs[slot];
      const dir = this._v.set(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1);
      if (dir.lengthSq() < 1e-6) dir.set(0, 1, 0);
      dir.normalize();
      p.sprite.position.copy(pos).addScaledVector(dir, (0.03 + rnd() * 0.05) * s * WORLD_SCALE);
      p.vel.copy(dir).multiplyScalar((0.2 + rnd() * 0.4) * s * WORLD_SCALE);
      p.mat.color.setHex(colorHex);
      p.mat.opacity = 0.5;
      p.grav = 0;
      p.stretch = false;
      p.drag = 2.1;
      p.peak = 0.5;
      p.age = 0;
      p.life = 0.55 + rnd() * 0.6;
      p.size = (0.11 + rnd() * 0.1) * s * WORLD_SCALE;
      p.sprite.scale.setScalar(p.size);
      p.sprite.visible = true;
      p.active = true;
    }
  }

  /**
   * 水花：河面被炸中时把水掀起来。
   * 和土雾共用同一批精灵池，但有三点不同：
   *  - 粒子沿“上方向”喷出（不是各向随机），整体是一根炸开的水柱；
   *  - 受重力，按抛物线落回河面，而不是浮在空中；
   *  - 一部分粒子纵向拉长成水线，看得出水被扯开的样子。
   */
  waterBurst(pos, scale = 1, up = null) {
    if (!pos || !this.puffs) return;
    const rnd = this.rng;
    const s = clamp(scale, 0.5, 2.4);
    const ax = this._v2.copy(up || pos).normalize();
    const jets = 16; // 前 16 颗是最高的水柱，其余是扇形水珠
    const n = Math.round(jets + RIVER.splashN * (0.7 + 0.5 * s));
    for (let i = 0; i < n; i += 1) {
      let slot = this.puffs.findIndex((p) => !p.active);
      if (slot < 0) slot = (this.dustCursor = ((this.dustCursor || 0) + 1) % PUFF_POOL);
      const p = this.puffs[slot];
      const isJet = i < jets;
      // 切平面上的随机横向方向 → 再沿轴抬起来，形成扇形水柱
      const lat = this._v.set(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1)
        .addScaledVector(ax, -this._v.dot(ax));
      if (lat.lengthSq() < 1e-6) lat.set(1, 0, 0);
      lat.normalize();
      p.sprite.position.copy(pos).addScaledVector(ax, 0.01 + rnd() * 0.05 * s);
      const upSpeed = (isJet ? 0.8 + rnd() * 0.45 : 0.25 + rnd() * 0.55) * RIVER.splashUp * s;
      const sideSpeed = (isJet ? 0.25 + rnd() * 0.5 : 0.5 + rnd() * 1.3) * RIVER.splashSpread * s;
      p.vel.copy(ax).multiplyScalar(upSpeed).addScaledVector(lat, sideSpeed);
      p.ax.copy(ax);
      p.grav = RIVER.splashGrav; // 水珠要真的落回河里，不能浮着
      p.drag = isJet ? 0.4 : 0.85;
      p.stretch = isJet || rnd() < 0.3; // 水柱 / 一部分水珠拉长成水线
      p.mat.color.setHex(isJet ? 0xeaf9ff : rnd() < 0.45 ? 0xd8f0ff : 0x5fb6e6);
      p.peak = isJet ? 0.85 : 0.7;
      p.mat.opacity = p.peak;
      p.age = 0;
      p.life = (isJet ? 0.9 + rnd() * 0.5 : 0.5 + rnd() * 0.55);
      // 水柱要真的看得见：一条 0.3~0.6 世界单位高的白蓝色水线（约等于河宽的两倍）
      p.size = (isJet ? 0.16 + rnd() * 0.09 : 0.07 + rnd() * 0.07) * s;
      p.sprite.scale.setScalar(p.size);
      p.sprite.visible = true;
      p.active = true;
    }
  }

  /** 火山冒烟：沿径向往上飘的灰烟（负重力 = 浮力），一边升一边散 */
  smoke(pos, scale = 1) {
    if (!pos || !this.puffs) return;
    const rnd = this.rng;
    const s = clamp(scale, 0.6, 2.2);
    const ax = this._v2.copy(pos).normalize();
    for (let i = 0; i < 5; i += 1) {
      let slot = this.puffs.findIndex((p) => !p.active);
      if (slot < 0) slot = (this.dustCursor = ((this.dustCursor || 0) + 1) % PUFF_POOL);
      const p = this.puffs[slot];
      p.sprite.position.copy(pos);
      p.vel.copy(ax).multiplyScalar(0.25 + rnd() * 0.2)
        .addScaledVector(this._v.set(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5), 0.18 * s);
      p.ax.copy(ax);
      p.grav = -0.55;
      p.drag = 0.7;
      p.stretch = false;
      p.mat.color.setHex(0x9a9188);
      p.peak = 0.32;
      p.mat.opacity = p.peak;
      p.age = 0;
      p.life = 2.2 + rnd() * 1.8;
      p.size = (0.16 + rnd() * 0.1) * s;
      p.sprite.scale.setScalar(p.size);
      p.sprite.visible = true;
      p.active = true;
    }
  }

  /** 火山喷发：口沿一团大火 + 一批飞出去的火星（复用技能的火焰与火星池） */
  erupt(dir, height = 0.8, power = 1) {
    if (!dir) return;
    const center = this._v.copy(dir).normalize();
    this._spawnFire(center, height, 0.7 + 0.5 * power, 'core');
    this._spawnFire(center, height + 0.04, 1.0 + 0.5 * power, 'blast');
    this._spawnEmbers(center, Math.round(22 + 28 * power), power, height);
  }

  _updatePuffs(dt) {
    for (const p of this.puffs) {
      if (!p.active) continue;
      p.age += dt;
      const k = p.age / p.life;
      if (k >= 1) {
        p.active = false;
        p.sprite.visible = false;
        p.mat.opacity = 0;
        continue;
      }
      p.sprite.position.addScaledVector(p.vel, dt);
      if (p.grav) p.vel.addScaledVector(p.ax, -p.grav * dt);
      p.vel.multiplyScalar(Math.exp(-(p.drag || 2.1) * dt));
      if (p.stretch) {
        // 水柱：纵向拉长、横向收细（Sprite 的 scale 在相机平面上，看着就是飞溅的水线）
        p.sprite.scale.set(p.size * (0.8 - k * 0.35), p.size * (1.8 + k * 2.6), 1);
      } else {
        p.sprite.scale.setScalar(p.size * (0.8 + k * 3.0));
      }
      p.mat.opacity = p.peak * (1 - k) ** 1.5;
    }
  }

  /* ---------------- 闪光 ---------------- */

  /**
   * 命中瞬间的爆闪用加法发光的球体，不用面片、也不用点光源：
   *  Sprite 面片会在地表印出方形边；点光源在这么近的距离会被平方衰减打到
   *  爆白，把最近的一块三角面照成一个亮方块（都实测出现过）。小球体是
   *  3D 几何，任何角度看都没有面片轮廓。
   *  每颗闪光 = 白热内核 + 暖色光晕（两层球），比单球更像“爆”而不像灯泡。
   */
  _buildFlash() {
    this.flashes = [];
    const geo = new THREE.SphereGeometry(1, 20, 14);
    this.flashGeo = geo;
    const makeMesh = (color) => {
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 4;
      this.root.add(mesh);
      return { mesh, mat };
    };
    for (let i = 0; i < FLASH_POOL; i += 1) {
      const core = makeMesh(0xfff4e0);
      const halo = makeMesh(0xffb877);
      this.flashes.push({ core, halo, age: 0, life: 0.15, base: 0.1, active: false });
    }
  }

  _spawnFlash(center, h, size) {
    let slot = this.flashes.findIndex((p) => !p.active);
    if (slot < 0) slot = 0;
    const p = this.flashes[slot];
    const at = this._v.copy(center).multiplyScalar(PLANET_RADIUS + h + 0.02 * WORLD_SCALE);
    p.core.mesh.position.copy(at);
    p.halo.mesh.position.copy(at);
    p.base = size * 0.18 * WORLD_SCALE;
    p.core.mesh.scale.setScalar(p.base);
    p.halo.mesh.scale.setScalar(p.base * 2.2);
    p.core.mat.opacity = 1;
    p.halo.mat.opacity = 0.22;
    p.core.mesh.visible = true;
    p.halo.mesh.visible = true;
    p.age = 0;
    p.life = 0.13 + this.rng() * 0.03;
    p.active = true;
  }

  _updateFlash(dt) {
    for (const p of this.flashes) {
      if (!p.active) continue;
      p.age += dt;
      const k = p.age / p.life;
      if (k >= 1) {
        p.active = false;
        p.core.mesh.visible = false;
        p.halo.mesh.visible = false;
        p.core.mat.opacity = 0;
        p.halo.mat.opacity = 0;
        continue;
      }
      p.core.mesh.scale.setScalar(p.base * (1 + k * 0.7));
      p.halo.mesh.scale.setScalar(p.base * 2.2 * (1 + k * 0.9));
      p.core.mat.opacity = (1 - k) ** 1.4;
      p.halo.mat.opacity = 0.22 * (1 - k) ** 1.2;
    }
  }

  /* ---------------- 冲击波 ---------------- */

  _buildWaves() {
    // 只保留一道亮环（冲击波读数）；不再叠第二层“尘环”——它会在坑外扫出
    // 一大圈奶油色厚环，既廉价又和贴地裂纹抢注意力。
    const geo = new THREE.RingGeometry(0.9, 1, 64);
    this.hotWaves = [];
    for (let i = 0; i < HOT_WAVE_POOL; i += 1) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 5;
      this.root.add(mesh);
      this.hotWaves.push({ mesh, mat, age: 0, life: 0.5, start: 0.12, reach: 0.8, strength: 0.8, active: false });
    }
  }

  _spawnWave(center, h, reach, life, strength, colorHex) {
    const pool = this.hotWaves;
    let slot = pool.findIndex((p) => !p.active);
    if (slot < 0) slot = 0;
    const p = pool[slot];
    // 抬高一点，避免被黏土凸起切掉圆环
    p.mesh.position.copy(center).multiplyScalar(PLANET_RADIUS + h + 0.06 * WORLD_SCALE);
    p.mesh.quaternion.setFromUnitVectors(this._zAxis, center);
    p.mesh.scale.setScalar(0.08 * WORLD_SCALE);
    p.mat.color.setHex(colorHex);
    p.mat.opacity = strength;
    p.mesh.visible = true;
    p.age = 0;
    p.life = life;
    p.start = 0.1 * WORLD_SCALE;
    p.reach = reach * WORLD_SCALE;
    p.strength = strength;
    p.active = true;
  }

  _updateWaves(dt) {
    const step = (p) => {
      if (!p.active) return;
      p.age += dt;
      const k = p.age / p.life;
      if (k >= 1) {
        p.active = false;
        p.mesh.visible = false;
        p.mat.opacity = 0;
        return;
      }
      const ease = 1 - (1 - k) ** 3;
      p.mesh.scale.setScalar(p.start + (p.reach - p.start) * ease);
      p.mat.opacity = p.strength * (1 - k) ** 1.8;
    };
    this.hotWaves.forEach(step);
  }

  /* ---------------- 火光 / 火星 / 屏幕闪光 ---------------- */

  /** 火球：两层加法发光球，白热核心 + 橙红外壳，边涨边暗 */
  _buildFire() {
    const geo = new THREE.SphereGeometry(1, 20, 14);
    this.fireGeo = geo;
    this.fire = [];
    for (let i = 0; i < 10; i += 1) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xfff0c0,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 4;
      this.root.add(mesh);
      this.fire.push({
        mesh,
        mat,
        age: 0,
        life: 0.4,
        from: 0.05,
        to: 0.5,
        peak: 0.9,
        colorA: new THREE.Color(),
        colorB: new THREE.Color(),
        active: false,
      });
    }
  }

  _spawnFire(center, h, size, kind) {
    const pool = this.fire;
    let slot = pool.findIndex((p) => !p.active);
    if (slot < 0) slot = 0;
    const p = pool[slot];
    const core = kind === 'core';
    p.mesh.position.copy(center).multiplyScalar(PLANET_RADIUS + h + 0.03 * WORLD_SCALE);
    p.from = (core ? 0.02 : 0.08) * WORLD_SCALE;
    p.to = (core ? size * 0.35 : size * 1.1) * WORLD_SCALE;
    p.life = core ? 0.3 : 0.8;
    p.peak = core ? 0.85 : 0.7;
    p.colorA.set(core ? 0xffe9b0 : 0xffb347);
    p.colorB.set(core ? 0xff7a1a : 0xff3d00);
    p.age = 0;
    p.mesh.scale.setScalar(p.from);
    p.mat.color.copy(p.colorA);
    p.mat.opacity = p.peak;
    p.mesh.visible = true;
    p.active = true;
  }

  _updateFire(dt) {
    for (const p of this.fire) {
      if (!p.active) continue;
      p.age += dt;
      const k = p.age / p.life;
      if (k >= 1) {
        p.active = false;
        p.mesh.visible = false;
        p.mat.opacity = 0;
        continue;
      }
      const ease = 1 - (1 - k) ** 2;
      p.mesh.scale.setScalar(p.from + (p.to - p.from) * ease);
      p.mat.color.copy(p.colorA).lerp(p.colorB, Math.min(1, k * 1.35));
      p.mat.opacity = p.peak * (1 - k) ** (p.life < 0.4 ? 1.2 : 0.7);
    }
  }

  /** 面向镜头的柔光爆闪 */
  _buildGlow(tex) {
    this.glo = [];
    for (let i = 0; i < 4; i += 1) {
      const mat = new THREE.SpriteMaterial({
        map: tex.glow,
        color: 0xffc078,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      sprite.renderOrder = 4;
      this.root.add(sprite);
      this.glo.push({ sprite, mat, age: 0, life: 0.4, from: 0.2, to: 1.2, peak: 0.9, active: false });
    }
  }

  _spawnGlow(center, h, size) {
    const pool = this.glo;
    let slot = pool.findIndex((p) => !p.active);
    if (slot < 0) slot = 0;
    const p = pool[slot];
    p.sprite.position.copy(center).multiplyScalar(PLANET_RADIUS + h + 0.05 * WORLD_SCALE);
    p.from = size * 0.4 * WORLD_SCALE;
    p.to = size * 2.0 * WORLD_SCALE;
    p.life = 0.55;
    p.peak = 0.6;
    p.sprite.scale.setScalar(p.from);
    p.mat.opacity = p.peak;
    p.sprite.visible = true;
    p.age = 0;
    p.active = true;
  }

  _updateGlow(dt) {
    for (const p of this.glo) {
      if (!p.active) continue;
      p.age += dt;
      const k = p.age / p.life;
      if (k >= 1) {
        p.active = false;
        p.sprite.visible = false;
        p.mat.opacity = 0;
        continue;
      }
      p.sprite.scale.setScalar(p.from + (p.to - p.from) * (1 - (1 - k) ** 3));
      p.mat.opacity = p.peak * (1 - k) ** 1.2;
    }
  }

  /** 火星：一个 Points 池，受球心引力回落，加法发光、颜色随寿命变暗 */
  _buildEmbers(tex) {
    const N = 260;
    const pos = new Float32Array(N * 3);
    const col = new Float32Array(N * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mat = new THREE.PointsMaterial({
      size: 0.07 * WORLD_SCALE,
      map: tex.glow,
      vertexColors: true,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
      toneMapped: false,
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    points.renderOrder = 5;
    this.root.add(points);
    this.emberMesh = points;
    this.emberPos = pos;
    this.emberCol = col;
    this.embers = Array.from({ length: N }, () => ({
      active: false,
      p: new THREE.Vector3(),
      v: new THREE.Vector3(),
      age: 0,
      life: 1,
      c: new THREE.Color(),
    }));
  }

  _spawnEmbers(center, count, power, h) {
    const rnd = this.rng;
    let made = 0;
    for (const e of this.embers) {
      if (made >= count) break;
      if (e.active) continue;
      const dir = randomDirAround(center, 0.62, rnd, this._v, this._t1, this._t2);
      const hh = this._grid ? this._sampleH(this._grid, dir) : h;
      e.p.copy(dir).multiplyScalar(PLANET_RADIUS + Math.max(hh, 0) + 0.02 * WORLD_SCALE);
      const speed = (0.5 + rnd() * 1.35) * (0.8 + 0.4 * power) * WORLD_SCALE;
      e.v.copy(dir).multiplyScalar(speed);
      e.v.addScaledVector(this._t1, (rnd() - 0.5) * 1.5 * WORLD_SCALE);
      e.v.addScaledVector(this._t2, (rnd() - 0.5) * 1.5 * WORLD_SCALE);
      e.age = 0;
      e.life = 0.5 + rnd() * 0.8;
      e.c.setHSL(0.015 + rnd() * 0.085, 1, 0.55 + rnd() * 0.2);
      e.active = true;
      made += 1;
    }
  }

  _updateEmbers(dt) {
    let dirty = false;
    for (let i = 0; i < this.embers.length; i += 1) {
      const e = this.embers[i];
      if (!e.active) continue;
      e.age += dt;
      const k = e.age / e.life;
      dirty = true;
      if (k >= 1) {
        e.active = false;
        this.emberPos[i * 3] = 0;
        this.emberPos[i * 3 + 1] = 0;
        this.emberPos[i * 3 + 2] = 0;
        this.emberCol[i * 3] = 0;
        this.emberCol[i * 3 + 1] = 0;
        this.emberCol[i * 3 + 2] = 0;
        continue;
      }
      // 朝球心的引力 + 阻尼
      this._v.copy(e.p).normalize().multiplyScalar(-2.2 * WORLD_SCALE * dt);
      e.v.add(this._v);
      e.v.multiplyScalar(Math.exp(-0.9 * dt));
      e.p.addScaledVector(e.v, dt);
      this.emberPos[i * 3] = e.p.x;
      this.emberPos[i * 3 + 1] = e.p.y;
      this.emberPos[i * 3 + 2] = e.p.z;
      const f = (1 - k) ** 1.3;
      this.emberCol[i * 3] = e.c.r * f;
      this.emberCol[i * 3 + 1] = e.c.g * f;
      this.emberCol[i * 3 + 2] = e.c.b * f;
    }
    if (dirty) {
      this.emberMesh.geometry.attributes.position.needsUpdate = true;
      this.emberMesh.geometry.attributes.color.needsUpdate = true;
    }
  }

  /** 短促的橙色点光：只负责把坑沿和碎块照亮一点，强度刻意压低避免爆白 */
  _buildFireLight() {
    this.fireLight = new THREE.PointLight(0xffa25a, 0, 2.6 * WORLD_SCALE, 2);
    this.root.add(this.fireLight);
    this.fireLightLife = 0;
    this.fireLightMax = 0.22;
    this.fireLightPeak = 0;
  }

  _spawnFireLight(center, h, strength) {
    this.fireLight.position.copy(center).multiplyScalar(PLANET_RADIUS + h + 0.1 * WORLD_SCALE);
    this.fireLightPeak = 2.2 * strength;
    this.fireLight.intensity = this.fireLightPeak;
    this.fireLightLife = this.fireLightMax;
  }

  _updateFireLight(dt) {
    if (this.fireLightLife <= 0) return;
    this.fireLightLife -= dt;
    const k = Math.max(0, this.fireLightLife / this.fireLightMax);
    this.fireLight.intensity = this.fireLightPeak * k * k;
    if (this.fireLightLife <= 0) this.fireLight.intensity = 0;
  }

  /** 全屏暖色闪光（DOM），只在爆炸时用，一次 0.3s */
  _buildScreenFlash() {
    if (typeof document === 'undefined') return;
    const el = document.createElement('div');
    el.style.cssText =
      'position:fixed;inset:0;pointer-events:none;z-index:60;opacity:0;' +
      'background:radial-gradient(circle at 50% 42%, rgba(255,238,196,.7) 0%, rgba(255,170,80,.34) 24%, rgba(255,96,24,.12) 50%, rgba(255,60,10,0) 72%);' +
      'transition:opacity .24s ease-out;mix-blend-mode:screen;';
    document.body.appendChild(el);
    this.screenFlashEl = el;
  }

  _flashScreen(strength) {
    const el = this.screenFlashEl;
    if (!el) return;
    el.style.transition = 'none';
    el.style.opacity = String(Math.min(0.46, 0.28 + 0.18 * strength));
    void el.offsetWidth;
    el.style.transition = 'opacity .24s ease-out';
    el.style.opacity = '0';
  }

  /* ---------------- 对外 ---------------- */

  /**
   * 碎石落地溅射：每次落地都调用，不受 onSurfaceImpact 的震屏节流影响。
   * dir 为星球本地方向；独立粒子池，和技能碎屑互不抢槽。
   */
  splash(dir, power = 0.6) {
    if (!dir) return;
    const d = dir.clone().normalize();
    this._grid = null; // 用 _surfaceAt 单点采样，不依赖 impact 的临时高度网格
    this._spawnSplash(d, 8 + Math.round(10 * Math.min(1, Math.max(0.15, power))), power);
  }

  /**
   * 导弹 / 神掌落点的小爆炸：只复用既有粒子池（闪光、冲击波、尘、火星、碎石），
   * 不再派生具象化形状，避免“爆炸套爆炸”的递归。
   */
  _burstFx(dir, power = 0.6) {
    const p = clamp(power, 0.25, 1.2);
    const d = dir.clone().normalize();
    const h = this._surfaceAt ? this._surfaceAt(d) : 0;
    this._spawnFlash(d, h, (0.16 + 0.12 * p) * Math.min(1.5, p + 0.4));
    this._spawnWave(d, h, 0.16 + 0.12 * p, 0.26, 0.75, 0xfff1c8);
    this._spawnWave(d, h, 0.3 + 0.18 * p, 0.4, 0.5, 0xff7a2a);
    this._spawnDust(d, 0.1, 2, 0.62, 0xc9a279);
    this._spawnEmbers(d, Math.round(14 + 18 * p), p, h);
    this._spawnDebris(d, 0.09, 3 + Math.round(3 * p), 0.62);
  }

  /** 蓄力预览：progress 0–1，由 Game 每帧调用；传 active=false 淡出 */
  charge({ skill = 'slash', dir = null, progress = 0, active = true } = {}) {
    if (!this.attack) return;
    if (!active || !dir) {
      this.attack.clearCharge();
      return;
    }
    this.attack.setCharge({ dir, progress, skill });
  }

  /**
   * 一次攻击的入口。
   *
   * 具象武器（导弹 / 剑气 / 如来神掌）是有飞行过程的，而坑、焦痕、碎屑、
   * 火光、震屏必须等武器真的打到地面才出现。所以传了 onHit 时拆成两阶段：
   *   flight —— 只放武器在飞，什么都不破坏；
   *   hit    —— 武器命中帧：先 onHit() 结算破坏（改高度场），再铺贴片/碎屑/火光。
   * 没传 onHit 的调用点（land / mold / dig 等）保持原来的「立即全铺」。
   */
  impact(args) {
    const onHit = typeof args.onHit === 'function' ? args.onHit : null;
    if (!onHit) {
      this._impactVisual(args);
      return;
    }
    const hitArgs = { ...args, onHit: null, spawnAttack: false };
    this._armAttackHit({
      ...args,
      onHit: () => {
        // 顺序不能反：贴片要贴着新坑，必须等高度场改完
        onHit();
        this._impactVisual(hitArgs);
      },
    });
  }

  /** 飞行段：只生成具象武器，把结算回调挂到命中帧 */
  _armAttackHit({ skill, dir, power = 1, fxBoost = 1, charge = 0, radiusScale = 1, onHit }) {
    if (!this.attack) { onHit(); return; }
    const d = dir.clone().normalize();
    const p = clamp(power, 0.3, 1);
    const boost = clamp(Number(fxBoost) || 1, 0.7, 3);
    // 武器本体尺寸：正常技能走 visualScaleFromBrush，尊重玩家主动调小笔刷的意图；
    // 只有 Boom 的专属点状默认(0.001，玩家没碰滑块)改用 weaponScaleFromBrush 抬高下限，
    // 免得如来神掌缩成针尖。命中特效一律走 visualScaleFromBrush，坑口/焦痕与实际笔刷一致。
    // boost 编进尺寸：C→SSS 武器本身更大。
    const bodyVs = skill === 'boom' ? weaponScaleFromBrush(radiusScale) : visualScaleFromBrush(radiusScale);
    const vs = bodyVs * (0.82 + 0.18 * boost); // 武器本体用
    if (skill === 'boom') {
      this.attack.palm({ dir: d, power: p, boost: Math.min(1.8, boost), size: vs, onHit });
    } else if (skill === 'laser') {
      this.attack.laser({ dir: d, power: p, boost, size: vs, onHit });
    } else if (skill === 'slash') {
      const axis = new THREE.Vector3(0, 1, 0).cross(d);
      if (axis.lengthSq() < 1e-4) axis.set(1, 0, 0);
      axis.normalize();
      this.attack.swordWave({ dir: d, power: p, size: vs, boost, charge, axis: axis.clone(), onHit });
    } else if (skill === 'punch') {
      // 一记具象拳头砸向落点，命中帧回调 onHit 结算破坏（时序与旧导弹一致）
      this.attack.fist({ dir: d, power: p, boost: Math.min(1.8, boost), size: vs, onHit });
    } else {
      // 非三招式没有飞行实体，直接结算，避免破坏丢失
      onHit();
    }
  }

  /**
   * 命中视觉。dir 为星球本地方向（Game.toLocal 之后），power 0.3–1。
   * 调用时机：SkillSystem 已改完高度场之后，贴片才能贴住新坑。
   *
   * skill === 'land' 是轻量落地反馈（小人 / 轨道碎片砸回地表）：
   * 不铺大焦痕，只给闪光、小冲击波、尘雾；陨石再补几块碎屑和浅坑。
   *
   * grade / fxBoost 来自手机力感评级：C→SSS 依次让刀光、火星、冲击壳更猛烈。
   * spawnAttack=false 表示武器已在飞行段生成过，这里只补命中特效。
   */
  _impactVisual({ skill, dir, power = 1, kind = 'minion', radiusScale = 1, grade = 'C', fxBoost = 1, force, charge = 0, axis = null, spawnAttack = true }) {
    const p = clamp(power, 0.3, 1);
    const d = dir.clone().normalize();
    // 视觉尺寸倍率：贴片/冲击/火光/碎屑与武器本体共用同一条映射，
    // 和真实坑口同源 —— 爆炸点状笔刷(0.001)会得到小一圈的命中特效，
    // 大笔刷则整体放大，不再出现“针眼坑配大爆炸”的错位。
    const vs = visualScaleFromBrush(radiusScale) * (0.85 + 0.15 * clamp(Number(fxBoost) || 1, 0.7, 3));
    // 力感倍率：负责“猛不猛”（粒子数/亮度），尺寸已并入 vs
    const boost = clamp(Number(fxBoost) || 1, 0.7, 3);
    const gradeId = String(grade || 'C');
    const fierce = gradeId === 'SS' || gradeId === 'SSS';

    if (skill === 'land') {
      const meteor = kind === 'fragment';
      const g = meteor ? this._heightGrid() : null;
      this._grid = g;
      const h = g
        ? this._sampleH(g, d)
        : this._surfaceAt
          ? this._surfaceAt(d)
          : 0;

      this._spawnFlash(d, h, meteor ? 0.06 + 0.08 * p : 0.025 + 0.03 * p);
      this._spawnWave(
        d,
        h,
        meteor ? 0.12 + 0.16 * p : 0.06 + 0.08 * p,
        meteor ? 0.32 : 0.22,
        meteor ? 0.45 : 0.28,
        meteor ? 0xffd0a0 : 0xf2e1c8,
      );
      this._spawnDust(
        d,
        meteor ? 0.08 : 0.045,
        meteor ? 3 : 1,
        meteor ? 0.7 : 0.28,
        0xc9a279,
      );
      if (meteor) {
        // 溅射石屑由 splash() 每次落地直接触发（见 Game.onSurfaceImpact，不受节流）；
        // 这里只补少量抛起的碎块 + 冲击波/尘雾，作为节流后的重反馈。
        this._spawnDebris(d, 0.07, 14 + Math.round(12 * p), 0.45);
        // 只有砸得够重才留一个很浅的坑心，避免每次碎片弹跳都在星球上堆黑点
        if (p > 0.55) {
          this._addDecal(this.mats.pit, g, d, 0.03 + 0.03 * p, { lift: 0.009, rings: 3, segs: 10 });
          this._spawnRimRocks(d, 0.08, 4, 0.5);
        }
      }
      this._grid = null;
      return;
    }

    const g = this._heightGrid();
    this._grid = g;
    const h = this._sampleH(g, d);
    const rnd = this.rng;

    if (skill === 'boom') {
      // 贴片/火光/碎屑全部接 vs：点状笔刷(0.001)只留小焦痕+小火花，
      // 与针眼坑口同源；手动调大笔刷后这里同步放大，不再“显示中等、实际针眼”。
      this._addDecal(this.mats.scorch, g, d, 0.5 * vs, { lift: 0.005, rings: 13, segs: 42, roll: rnd() * TAU });
      // 坑缘/坑心用低分段贴片：多边形边缘才像被砸出的棱角断面
      this._addDecal(this.mats.rim, g, d, 0.78 * vs, { lift: 0.008, roll: rnd() * TAU, rings: 4, segs: 16 });
      this._addDecal(this.mats.pit, g, d, 0.22 * vs, { lift: 0.011, rings: 3, segs: 12 });
      // 坑缘岩石是留在坑边的静态装饰，不再大量抛向空中冒充"炸飞的石头"。
      this._spawnRimRocks(d, 0.2 * vs, 4, 0.9 * Math.min(1.2, vs));
      // 裂纹长度随 vs：小笔刷裂纹只在坑口附近，大笔刷才往外爬
      const cracks = [
        [0.64, 0.15],
        [0.48, 0.62],
        [0.34, 0.4],
      ];
      for (const [cap, ph] of cracks) {
        this._addDecal(this.mats.cracks[(rnd() * 3) | 0], g, d, Math.min(0.64, cap * vs) + (rnd() - 0.5) * 0.04, {
          lift: 0.014,
          roll: ph * TAU + rnd() * 0.4,
          rings: 8,
          segs: 30,
        });
      }
      const S = (0.42 + 0.22 * p) * Math.min(1.6, boost) * vs;
      // 爆裂碎岩：命中瞬间从坑沿往外喷的一蓬石头，是「炸裂」的第一眼读数。
      // 真实飞出去的实体土块交给 Ejecta，但它们要飞一段才看得出；这里的碎岩负责
      // 命中那一帧的冲击感，所以数量给足（一次 boom 约 30 块），并带几块大的撑轮廓。
      this._spawnDebris(d, 0.2 * vs, Math.round((26 + 22 * p) * boost), 0.95 * Math.min(1.4, boost), 1.35);
      this._spawnDust(d, 0.3 * vs, Math.round((5 + 3 * p) * boost), 1.15 * Math.min(1.5, vs), 0xc9a279);
      // 贴地外扩尘环 + 一缕余烟：爆炸后坑口有一圈扬尘慢慢散
      this._spawnDust(d, 0.55 * vs, 6, 1.35, 0xb99772);
      this.smoke(this._v.copy(d).multiplyScalar(PLANET_RADIUS + h + 0.05 * WORLD_SCALE), 1.3);
      // —— 火光：白热火球 + 橙红外壳 + 侧向火舌 + 面向镜头的爆闪 + 火星 + 双层冲击环 ——
      this._spawnFire(d, h, S, 'core');
      this._spawnFire(d, h, S, 'shell');
      for (let i = 0; i < 3; i += 1) {
        const sd = randomDirAround(d, 0.2, this.rng, this._v2, this._t1, this._t2);
        this._spawnFire(sd, this._sampleH(g, sd), S * 0.62, 'shell');
      }
      this._spawnGlow(d, h, (0.45 + 0.25 * p) * Math.min(1.7, boost) * vs);
      this._spawnEmbers(d, Math.round((120 + 90 * p) * boost), p, h);
      this._spawnFlash(d, h, (0.36 + 0.24 * p) * Math.min(1.7, boost) * vs);
      this._spawnWave(d, h, (0.34 + 0.1 * p) * Math.min(1.8, boost) * vs, 0.22, 1.0, 0xfff1c8);
      this._spawnWave(d, h, (0.65 + 0.22 * p) * Math.min(1.8, boost) * vs, 0.55, 1.0, 0xff7a2a);
      // 立体冲击壳：爆炸有“体积”，高评级再叠一层白热壳
      this._spawnShell(d, h, (0.5 + 0.22 * p) * Math.min(1.5, boost) * vs, 0xffb877, 0.5);
      this._spawnSpokes(d, h, (0.45 + 0.25 * p) * Math.min(1.7, boost) * vs, 0xffd2a0, 0.7);
      this._spawnFireLight(d, h, (0.7 + 0.6 * p) * Math.min(1.7, boost) * vs);
      this._flashScreen(Math.min(1, p * boost * Math.min(1, vs + 0.4)));
      // 具象化掌击：如来神掌从天而降，拍在同一个落点（飞行段已生成）
      if (spawnAttack) this.attack.palm({ dir: d, power: p, boost: Math.min(1.8, boost), size: vs });
    } else if (skill === 'laser') {
      // 一阳指：入射孔 + 背面穿出孔，光束已在飞行段生成，这里只补命中爆点
      const exit = d.clone().negate();
      const cap = 0.18 * vs;
      this._addDecal(this.mats.pit, g, d, cap, { lift: 0.011, rings: 3, segs: 12 });
      this._addDecal(this.mats.scorch, g, d, cap * 1.5, { lift: 0.005, roll: rnd() * TAU, rings: 7, segs: 22 });
      this._addDecal(this.mats.pit, g, exit, cap * 0.85, { lift: 0.011, rings: 3, segs: 12 });
      this._addDecal(this.mats.scorch, g, exit, cap * 1.25, { lift: 0.005, roll: rnd() * TAU, rings: 6, segs: 18 });
      this._spawnSpokes(d, h, (0.34 + 0.2 * p) * Math.min(1.8, boost) * vs, 0x9ff0ff, 0.9);
      this._spawnFlash(d, h, (0.3 + 0.18 * p) * Math.min(1.7, boost) * vs);
      this._spawnWave(d, h, (0.22 + 0.12 * p) * Math.min(1.8, boost) * vs, 0.22, 0.5, 0xb9f4ff);
      this._spawnDebris(d, 0.12 * vs, Math.round((26 + 26 * p) * boost), 0.95, 1.15);
      this._spawnEmbers(d, Math.round((14 + 18 * p) * boost), p, h);
      // 背面穿出：偏暖的一小蓬火花，说明真的打穿了
      this._spawnFlash(exit, this._sampleH(g, exit), (0.18 + 0.12 * p) * Math.min(1.5, boost));
      this._spawnDebris(exit, 0.09, Math.round((5 + 6 * p) * boost), 0.8);
      this._spawnWave(exit, this._sampleH(g, exit), 0.16 * boost, 0.2, 0.42, 0xffd8a0);
      this._spawnFireLight(d, h, (0.5 + 0.5 * p) * Math.min(1.6, boost));
      this._flashScreen(Math.min(1, 0.45 * p * boost));
    } else if (skill === 'slash') {
      // 和 SkillSystem 的扇形一致：9 道，绕 (0,1,0)×d 偏 ±4×0.043
      const axis = new THREE.Vector3(0, 1, 0).cross(d);
      if (axis.lengthSq() < 1e-4) axis.set(1, 0, 0);
      axis.normalize();
      for (let i = -4; i <= 4; i += 1) {
        const q = new THREE.Quaternion().setFromAxisAngle(axis, i * 0.043);
        const sd = d.clone().applyQuaternion(q).normalize();
        this._addDecal(this.mats.scorch, g, sd, (0.1 + 0.03 * p) * vs, {
          lift: 0.005,
          roll: rnd() * TAU,
          stretch: 2.6,
          rings: 8,
          segs: 28,
        });
        if (i % 2 === 0) {
          this._addDecal(this.mats.cracks[(rnd() * 3) | 0], g, sd, (0.24 + 0.12 * p) * vs, {
            lift: 0.012,
            roll: rnd() * TAU,
          });
        }
      }
      // 具象化刀光：双弧顺着刀痕方向撕开，高评级多一道白刃残影
      const arcSize = (0.24 + 0.14 * p) * Math.min(2.2, boost) * vs;
      this._spawnArc(d, axis, h, arcSize, fierce ? 0xff5e7a : 0xe6f7ff, { peak: 0.95, life: 0.3, to: 1.3 });
      this._spawnArc(d, axis, h, arcSize * 0.86, 0x7fd4ff, { flip: true, peak: 0.7, life: 0.42, from: 0.45, to: 1.5 });
      if (fierce) {
        this._spawnArc(d, axis, h, arcSize * 1.15, 0xffffff, { peak: 0.9, life: 0.22, from: 0.8, to: 1.05 });
      }
      this._spawnDebris(d, 0.16 * vs, Math.round((26 + 22 * p) * boost), 0.85 * Math.min(1.6, boost), 1.2);
      this._spawnDust(d, 0.18 * vs, 2, 0.8 * Math.min(1.5, vs), 0xbfa07d);
      this._spawnRimRocks(d, 0.14 * vs, Math.round(5 * boost), 0.7);
      this._spawnEmbers(d, Math.round((18 + 22 * p) * boost), p, h);
      this._spawnFlash(d, h, (0.2 + 0.12 * p) * Math.min(1.7, boost) * vs);
      this._spawnWave(d, h, (0.16 + 0.08 * p) * Math.min(1.8, boost) * vs, 0.24, 0.5, 0xbfe9ff);
      // 具象化斩击：一道半月剑气贴着刀痕横扫过去（蓄力越满越宽越亮）
      if (spawnAttack) this.attack.swordWave({ dir: d, power: p, size: vs, boost, charge, axis: axis.clone() });
    } else if (skill === 'mold') {
      // 手机「捏/堆」：只给土屑与柔和小环，不铺焦痕（这不是破坏）
      this._spawnDust(d, 0.08, 2, 0.45, 0xbfa07d);
      this._spawnDebris(d, 0.06, 2 + Math.round(2 * boost), 0.4);
      this._spawnWave(d, h, 0.12 * boost, 0.3, 0.4, 0x9fd8a8);
      this._spawnSpokes(d, h, 0.16 * boost, 0x9fd8a8, 0.5);
    } else if (skill === 'dig') {
      // 右键挖土：浅坑 + 土屑 + 小环，和三种技能是同一套视觉语言
      this._addDecal(this.mats.pit, g, d, 0.1 * vs, { lift: 0.009, rings: 3, segs: 12 });
      this._addDecal(this.mats.scorch, g, d, 0.14 * vs, { lift: 0.005, rings: 6, segs: 20, roll: rnd() * TAU });
      this._spawnDebris(d, 0.1 * vs, 8, 0.6, 1.0);
      this._spawnDust(d, 0.09 * vs, 2, 0.5, 0xc9a279);
      this._spawnWave(d, h, 0.11 * vs, 0.22, 0.4, 0xd8b891);
    } else {
      // punch：deform reach 与坑半径随笔刷放大
      this._addDecal(this.mats.scorch, g, d, 0.28 * vs, { lift: 0.005, roll: rnd() * TAU });
      this._addDecal(this.mats.pit, g, d, 0.12 * vs, { lift: 0.009, rings: 3, segs: 12 });
      this._spawnRimRocks(d, 0.19 * vs, 6, 0.8);
      const cracks = [
        [0.42, 0.2],
        [0.32, 0.66],
        [0.24, 0.9],
      ];
      for (const [cap, ph] of cracks) {
        this._addDecal(this.mats.cracks[(rnd() * 3) | 0], g, d, cap * vs, {
          lift: 0.012,
          roll: ph * TAU + rnd() * 0.4,
          rings: 8,
          segs: 28,
        });
      }
      this._spawnDebris(d, 0.15 * vs, Math.round((28 + 24 * p) * boost), 0.85 * Math.min(1.6, boost), 1.25);
      this._spawnDust(d, 0.14 * vs, 2, 0.62 * Math.min(1.5, vs), 0xc9a279);
      this._spawnFlash(d, h, (0.22 + 0.14 * p) * Math.min(1.7, boost) * vs);
      this._spawnWave(d, h, (0.24 + 0.08 * p) * Math.min(1.8, boost) * vs, 0.26, 0.55, 0xffe0b0);
      // 具象化拳击：星芒冲击刺 + 双层同心环，高评级再加一圈亮刺
      this._spawnSpokes(d, h, (0.3 + 0.16 * p) * Math.min(2, boost) * vs, fierce ? 0xff9a5e : 0xffe0b0, 0.8);
      if (fierce) this._spawnSpokes(d, h, (0.24 + 0.1 * p) * vs, 0xffffff, 0.6);
      this._spawnWave(d, h, (0.12 + 0.05 * p) * boost * vs, 0.18, 0.7, 0xffffff);
      // 具象化拳击：无飞行回调的旧路径补一记拳头（正常走两阶段时 spawnAttack=false）
      if (spawnAttack) this.attack.fist({ dir: d, power: p, boost: Math.min(1.8, boost), size: vs });
    }

    this._grid = null;
  }

  /**
   * 贴片本地化显形：只等“这片贴图附近”的 chunk 重建完，而不是全星球。
   * 星球 12° chunk 增量重建时，坑区 chunk 每帧只处理 2 个，贴片若按新高度提前
   * 显形，会与旧高度相邻 chunk 形成方块状台阶（用户截图里的“方形浮片”）。
   * 保守策略：附近仍在 dirty / 在途 / 待应用 → 先不显示；带中心角距 + chunk 半径余量。
   */
  _localPending(dir, reach) {
    const p = this.planet;
    if (!p) return false;
    const cc = p.chunkCenter;
    const cosA = Math.cos(Math.min(Math.PI, reach));
    const near = (id) => {
      const i3 = id * 3;
      return cc[i3] * dir.x + cc[i3 + 1] * dir.y + cc[i3 + 2] * dir.z > cosA;
    };
    if (!cc) return p.pendingCount ? p.pendingCount() > 0 : false;
    if (p.dirty) for (const id of p.dirty) if (near(id)) return true;
    if (p._inflight) for (const id of p._inflight.keys()) if (near(id)) return true;
    if (p._ready) for (let i = 0; i < p._ready.length; i += 1) if (near(p._ready[i].id)) return true;
    return false;
  }

  update(dt) {
    this.time += dt;
    const keep = [];
    for (const d of this.decals) {
      if (!d.shown) {
        // 12° chunk 的半对角约 0.15 rad，加进贴片帽角里做余量；4s 兜底避免永远不显形
        const settled = !this._localPending(d.center, d.cap + 0.2);
        if (settled || this.time - d.born > 4) {
          d.shown = true;
          d.mesh.visible = true;
        }
      }
      // 损伤贴片随时间淡出：自愈补圆后地表不留永久黑疤
      const age = this.time - d.born;
      const fadeStart = d.life * 0.45;
      const k = clamp((age - fadeStart) / (d.life - fadeStart), 0, 1);
      d.mesh.material.opacity = 1 - k;
      if (k >= 1) {
        this.root.remove(d.mesh);
        d.mesh.geometry.dispose();
        d.mesh.material.dispose();
      } else {
        keep.push(d);
      }
    }
    this.decals = keep;
    this._updateDebris(dt);
    this._updateSplash(dt);
    this._updateDust(dt);
    this._updatePuffs(dt);
    this._updateFlash(dt);
    this._updateWaves(dt);
    this._updateFire(dt);
    this._updateGlow(dt);
    this._updateEmbers(dt);
    this._updateFireLight(dt);
    this._updateAttackShapes(dt);
    if (this.attack) this.attack.update(dt);
  }

  clear() {
    for (const d of this.decals) {
      this.root.remove(d.mesh);
      d.mesh.geometry.dispose();
      d.mesh.material.dispose();
    }
    this.decals.length = 0;
    if (this.rimRocks) {
      for (const rock of this.rimRocks) this.root.remove(rock);
      this.rimRocks.length = 0;
    }
    this._grid = null;
    for (let i = 0; i < this.debris.length; i += 1) {
      this.debris[i].active = false;
      this.debrisMesh.setMatrixAt(i, this._zero);
    }
    this.debrisMesh.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < this.splashPool.length; i += 1) {
      this.splashPool[i].active = false;
      this.splashMesh.setMatrixAt(i, this._zero);
    }
    this.splashMesh.instanceMatrix.needsUpdate = true;
    for (const p of this.dust) {
      p.active = false;
      p.sprite.visible = false;
      p.mat.opacity = 0;
    }
    for (const p of this.puffs) {
      p.active = false;
      p.sprite.visible = false;
      p.mat.opacity = 0;
    }
    for (const p of this.flashes) {
      p.active = false;
      p.core.mesh.visible = false;
      p.halo.mesh.visible = false;
      p.core.mat.opacity = 0;
      p.halo.mat.opacity = 0;
    }
    for (const p of this.hotWaves) {
      p.active = false;
      p.mesh.visible = false;
      p.mat.opacity = 0;
    }
    for (const p of this.fire) {
      p.active = false;
      p.mesh.visible = false;
      p.mat.opacity = 0;
    }
    for (const p of this.glo) {
      p.active = false;
      p.sprite.visible = false;
      p.mat.opacity = 0;
    }
    for (let i = 0; i < this.embers.length; i += 1) {
      const e = this.embers[i];
      e.active = false;
      this.emberPos[i * 3] = 0;
      this.emberPos[i * 3 + 1] = 0;
      this.emberPos[i * 3 + 2] = 0;
      this.emberCol[i * 3] = 0;
      this.emberCol[i * 3 + 1] = 0;
      this.emberCol[i * 3 + 2] = 0;
    }
    this.emberMesh.geometry.attributes.position.needsUpdate = true;
    this.emberMesh.geometry.attributes.color.needsUpdate = true;
    this.fireLight.intensity = 0;
    this.fireLightLife = 0;
    for (const pool of [this.arcs, this.spokes, this.shells]) {
      if (!pool) continue;
      for (const p of pool) {
        p.active = false;
        p.mesh.visible = false;
        p.mat.opacity = 0;
      }
    }
    if (this.attack) this.attack.clear();
  }
}
