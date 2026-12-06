/**
 * 具象化攻击层 —— 三种招式各有一套“真的在打”的实体，而不是只在地上留个坑。
 *
 *   拳击 punch：轨道导弹连番落下 → 落点炸开（可连发，拳越快导弹越密）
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
const PALM_POOL = 4;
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

    this._buildMissiles();
    this._buildWaves();
    this._buildPalms();
    this._buildLasers();
    this._buildAura();
  }

  /* ---------------- 导弹 ---------------- */

  _buildMissiles() {
    const body = new THREE.ConeGeometry(0.075, 0.42, 8);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffb066,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.missiles = [];
    for (let i = 0; i < MISSILE_POOL; i += 1) {
      const group = new THREE.Group();
      const mesh = new THREE.Mesh(body, mat.clone());
      mesh.frustumCulled = false;
      group.add(mesh);

      const trail = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.glowTex,
          color: 0xffa860,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          toneMapped: false,
        }),
      );
      trail.scale.setScalar(0.13 * WORLD_SCALE);
      trail.position.set(0, -0.3, 0);
      group.add(trail);

      group.visible = false;
      this.root.add(group);
      this.missiles.push({
        group,
        mesh,
        mat: mesh.material,
        trail,
        trailMat: trail.material,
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
      m.trailMat.opacity = 0.85;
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
      m.trailMat.opacity = 0.85 * (0.35 + 0.65 * k);
      m.trail.scale.setScalar((0.09 + 0.08 * k) * WORLD_SCALE * (0.8 + 0.4 * m.power));
      m.mat.opacity = 0.95;
    }
  }

  /* ---------------- 剑气 ---------------- */

  _buildWaves() {
    const geo = new THREE.PlaneGeometry(1, 1);
    this.waves = [];
    for (let i = 0; i < WAVE_POOL; i += 1) {
      const mat = new THREE.MeshBasicMaterial({
        map: this.waveTex,
        color: 0xd8f4ff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 8;
      this.root.add(mesh);

      this.waves.push({
        mesh,
        mat,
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
    w.size = (0.92 + 0.45 * p) * (0.9 + 0.35 * charge) * b;
    w.sweep = (0.46 + 0.38 * p) * (0.9 + 0.45 * charge) * WORLD_SCALE;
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

    w.mesh.visible = true;
    w.mesh.scale.set(w.size * 0.75, w.size * 0.5, 1);
    w.mat.opacity = w.strength;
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
      w.mat.opacity = w.strength * clamp(fade, 0, 1);
    }
  }

  /* ---------------- 如来神掌 ---------------- */

  _buildPalms() {
    this.palms = [];
    for (let i = 0; i < PALM_POOL; i += 1) {
      const group = new THREE.Group();
      const mat = new THREE.MeshBasicMaterial({
        color: 0xff8a2a,
        transparent: true,
        opacity: 0,
        // 不用加法混合：掌心/五指/光晕多层叠加会烧成纯白，看不出是手
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });

      // 掌心：扁圆盘（俯看就是掌形轮廓）
      const palm = new THREE.Mesh(new THREE.SphereGeometry(0.78, 24, 14), mat);
      palm.scale.set(1, 1.12, 0.3);
      group.add(palm);

      // 五指：上沿四根 + 侧面拇指
      const fingerGeo = new THREE.CapsuleGeometry(0.105, 0.42, 4, 8);
      const tips = [
        [-0.44, 0.86, 0.16],
        [-0.15, 1.0, 0.3],
        [0.15, 1.0, 0.26],
        [0.44, 0.9, 0.12],
      ];
      for (const [x, y, rot] of tips) {
        const f = new THREE.Mesh(fingerGeo, mat);
        f.position.set(x, y, 0);
        f.rotation.z = -rot;
        f.scale.set(1.05, 1.15, 0.55);
        group.add(f);
      }
      const thumb = new THREE.Mesh(fingerGeo, mat);
      thumb.position.set(-0.8, 0.06, 0.02);
      thumb.rotation.z = 1.0;
      thumb.scale.set(1.1, 1.25, 0.6);
      group.add(thumb);

      // 掌心光晕
      const halo = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.glowTex,
          color: 0xffd27a,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          toneMapped: false,
        }),
      );
      halo.scale.setScalar(0.8 * WORLD_SCALE);
      halo.position.z = -0.15;
      group.add(halo);

      group.visible = false;
      group.renderOrder = 8;
      this.root.add(group);
      this.palms.push({
        group,
        mat,
        haloMat: halo.material,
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
        onHit: null,
      });
    }
  }

  palm({ dir, power = 0.8, boost = 1, onHit = null }) {
    const d = dir.clone().normalize();
    const p = clamp(power, 0.3, 1);
    const b = clamp(boost, 0.8, 2.2);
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
    s.size = (0.72 + 0.34 * p) * Math.min(1.2, b);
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
        s.mat.opacity = 0.38 + 0.2 * e;
        s.haloMat.opacity = 0.18 + 0.16 * e;
        continue;
      }
      if (!s.hit) {
        s.hit = true;
        // 掌心拍到地表这一帧才结算破坏
        if (s.onHit) {
          const cb = s.onHit;
          s.onHit = null;
          cb();
        }
        if (this.onBurst) this.onBurst(s.dir, s.power);
      }
      const kk = (k - fall) / (1 - fall);
      if (kk >= 1) {
        s.active = false;
        s.group.visible = false;
        s.mat.opacity = 0;
        s.haloMat.opacity = 0;
        continue;
      }
      // 拍下后微微下沉 + 淡出
      s.group.position.copy(s.to).addScaledVector(s.dir, -0.12 * WORLD_SCALE * kk);
      s.group.scale.setScalar(s.size * (1 + 0.12 * kk));
      s.mat.opacity = 0.52 * (1 - kk) ** 1.6;
      s.haloMat.opacity = 0.3 * (1 - kk) ** 2;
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

      this.root.add(group);
      this.lasers.push({
        group, core, glow, entry, exit,
        coreMat, glowMat,
        entryMat: entry.material, exitMat: exit.material,
        active: false, age: 0, life: 0.62, hit: false,
        width: 0.04, power: 0.8, onHit: null,
        dir: new THREE.Vector3(),
      });
    }
  }

  /** 一束激光从入射侧贯穿到背面：命中帧在光束到达背面时结算 */
  laser({ dir, power = 0.8, boost = 1, onHit = null }) {
    const d = dir.clone().normalize();
    const p = clamp(power, 0.3, 1);
    const b = clamp(boost, 0.8, 2.4);
    const l = this.lasers.find((x) => !x.active) || this.lasers[0];
    l.dir.copy(d);
    l.power = clamp(p * b, 0.35, 1.2);
    l.width = (0.013 + 0.014 * p) * WORLD_SCALE * Math.min(1.4, b);
    l.age = 0;
    l.life = 0.58;
    l.hit = false;
    l.onHit = onHit;
    l.active = true;
    l.group.visible = true;
    // 圆柱长度按世界单位：从入射侧 R+0.55R 一直穿到背面同样距离
    l.core.scale.set(l.width, 0.001, l.width);
    l.glow.scale.set(l.width * 5, 0.001, l.width * 5);
    l.coreMat.opacity = 0;
    l.glowMat.opacity = 0;
    l.entryMat.opacity = 0;
    l.exitMat.opacity = 0;
    l.group.quaternion.setFromUnitVectors(UP, d);
    l.entry.scale.setScalar(0.25 * WORLD_SCALE);
    l.exit.scale.setScalar(0.25 * WORLD_SCALE);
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
        l.coreMat.opacity = 0;
        l.glowMat.opacity = 0;
        l.entryMat.opacity = 0;
        l.exitMat.opacity = 0;
        l.onHit = null;
        continue;
      }

      // 前 36%：光从入射侧窜出并贯穿；到背面那一帧结算破坏
      const reach = k < 0.36 ? (k / 0.36) ** 1.6 : 1;
      const length = Math.max(0.001, full * reach);
      l.core.scale.y = length;
      l.glow.scale.y = length;
      l.group.position.copy(l.dir).multiplyScalar((full - length) * 0.5);
      l.coreMat.opacity = (k < 0.36 ? 0.4 + 0.5 * reach : 1 - (k - 0.36) / 0.64) * (0.85 + 0.15 * l.power);
      l.glowMat.opacity = 0.34 * (0.4 + 0.6 * reach) * (1 - Math.max(0, k - 0.36) / 0.64);
      l.entryMat.opacity = 0.5 + 0.45 * Math.min(1, k * 6);
      l.entry.scale.setScalar((0.25 + 0.16 * Math.min(1, k * 6)) * WORLD_SCALE);
      if (k >= 0.36) {
        l.exitMat.opacity = 0.55 * (1 - (k - 0.36) / 0.64);
        l.exit.scale.setScalar((0.3 + 0.2 * Math.min(1, (k - 0.36) * 8)) * WORLD_SCALE);
      }
      if (!l.hit && k >= 0.36) {
        l.hit = true;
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
    const scale = 0.34 + 0.78 * p;
    a.ring.scale.setScalar(scale * a.fade);
    a.spokeMesh.scale.setScalar((0.4 + 0.85 * p) * a.fade);
    const pulse = 0.82 + 0.18 * Math.sin(a.spin * 3.4);
    a.ringMat.opacity = (0.25 + 0.6 * p) * a.fade * pulse;
    a.spokeMat.opacity = (0.2 + 0.55 * p) * a.fade * pulse;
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
    this._updateLasers(dt);
    this._updateAura(dt);
  }

  clear() {
    for (const m of this.missiles) {
      m.active = false;
      m.group.visible = false;
      m.trailMat.opacity = 0;
      m.onHit = null;
    }
    for (const w of this.waves) {
      w.active = false;
      w.mesh.visible = false;
      w.mat.opacity = 0;
      w.onHit = null;
    }
    for (const s of this.palms) {
      s.active = false;
      s.group.visible = false;
      s.mat.opacity = 0;
      s.haloMat.opacity = 0;
      s.onHit = null;
    }
    for (const l of this.lasers) {
      l.active = false;
      l.group.visible = false;
      l.coreMat.opacity = 0;
      l.glowMat.opacity = 0;
      l.entryMat.opacity = 0;
      l.exitMat.opacity = 0;
      l.onHit = null;
    }
    this.aura.active = false;
    this.aura.fade = 0;
    this.aura.group.visible = false;
  }
}
