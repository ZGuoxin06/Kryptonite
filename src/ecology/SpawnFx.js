import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0);
// RingGeometry 躺在 XY 平面、法线是 +Z：必须把 +Z 转到地表法线，
// 用 +Y 转会让光圈立起来、被地面切掉一半只剩一段弧。
const FWD = new THREE.Vector3(0, 0, 1);
const POOL = 20;
const LIFE = 0.62; // 秒：光圈扩散 + 柔光淡出

/** 程序化径向柔光贴图（无外部资源） */
function glowTexture() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 31);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.28, 'rgba(255,255,255,0.62)');
  g.addColorStop(0.65, 'rgba(255,255,255,0.16)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * 生态物件出现特效：贴地扩散的光圈 + 一团柔光。
 *
 * 和物件自身的「从 0.01 弹到目标尺寸」同时发生，让「这里长出了东西」一眼可见。
 * 池化复用，20 个槽位；按半径 / 颜色区分树（绿）、田（土黄）、屋（橙）、
 * 牲口（浅黄）、河（蓝）、火山（橙红）。挂在 Ecology.group 里，随星球一起转。
 */
export class SpawnFx {
  constructor(parent) {
    this.parent = parent;
    this.tex = glowTexture();
    this.ringGeo = new THREE.RingGeometry(0.78, 1, 36);
    this.items = [];
    for (let i = 0; i < POOL; i++) {
      const ring = new THREE.Mesh(
        this.ringGeo,
        new THREE.MeshBasicMaterial({
          color: 0xffffff,
          transparent: true,
          opacity: 0,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      );
      ring.renderOrder = 12;
      ring.visible = false;
      const glow = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.tex,
          color: 0xffffff,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      );
      glow.renderOrder = 13;
      glow.visible = false;
      if (parent) parent.add(ring, glow);
      this.items.push({ ring, glow, age: -1, radius: 0 });
    }
  }

  /** 在 pos 处放一圈光；up 是当地地表法线，radius 跟物件尺寸走 */
  spawn(pos, up, radius, colorHex = 0xffffff) {
    if (!pos) return;
    let it = this.items.find((x) => x.age < 0);
    if (!it) it = this.items.reduce((a, b) => (b.age > a.age ? b : a));
    it.age = 0;
    it.radius = Math.max(0.08, Number(radius) || 0.2);
    const dir = up || UP;
    it.ring.material.color.setHex(colorHex);
    it.glow.material.color.setHex(colorHex);
    // 抬离量随半径增大：球面是弯的，大光圈边缘会陷进球体，需要多抬一点
    const lift = Math.max(0.014, it.radius * 0.13);
    it.ring.position.copy(pos).addScaledVector(dir, lift);
    it.ring.quaternion.setFromUnitVectors(FWD, dir);
    it.glow.position.copy(pos).addScaledVector(dir, it.radius * 0.32);
    it.ring.visible = true;
    it.glow.visible = true;
  }

  update(dt) {
    for (const it of this.items) {
      if (it.age < 0) continue;
      it.age += dt;
      const k = Math.min(1, it.age / LIFE);
      if (k >= 1) {
        it.age = -1;
        it.ring.visible = false;
        it.glow.visible = false;
        continue;
      }
      const ease = 1 - (1 - k) * (1 - k);
      it.ring.scale.setScalar(it.radius * (0.35 + 1.55 * ease));
      it.ring.material.opacity = 0.9 * (1 - k) * (1 - k);
      it.glow.scale.setScalar(it.radius * (0.95 + 0.75 * ease));
      it.glow.material.opacity = 0.62 * (1 - k);
    }
  }

  clear() {
    for (const it of this.items) {
      it.age = -1;
      it.ring.visible = false;
      it.glow.visible = false;
    }
  }

  dispose() {
    this.clear();
    for (const it of this.items) {
      if (this.parent) this.parent.remove(it.ring, it.glow);
      it.ring.material.dispose();
      it.glow.material.dispose();
    }
    this.ringGeo.dispose();
    this.tex.dispose();
    this.items.length = 0;
  }
}
