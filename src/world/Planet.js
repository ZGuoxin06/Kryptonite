import * as THREE from 'three';
import { MAX_HEIGHT, MIN_HEIGHT, PLANET_RADIUS, RINGS, SEGMENTS } from '../core/config.js';

/**
 * 星球：低模球体 + 球面高度场。
 * 堆叠与破坏只改高度场，再重建顶点位置与法线。
 */
export class Planet {
  constructor() {
    this.group = new THREE.Group();

    this.geometry = new THREE.SphereGeometry(PLANET_RADIUS, SEGMENTS, RINGS);
    const pos = this.geometry.attributes.position;
    this.count = pos.count;
    this.heights = new Float32Array(this.count);
    this.dirs = new Float32Array(this.count * 3);

    const v = new THREE.Vector3();
    for (let i = 0; i < this.count; i++) {
      v.fromBufferAttribute(pos, i).normalize();
      this.dirs[i * 3] = v.x;
      this.dirs[i * 3 + 1] = v.y;
      this.dirs[i * 3 + 2] = v.z;
    }

    const material = new THREE.MeshPhysicalMaterial({
      map: createEarthTexture(),
      roughness: 0.3,
      metalness: 0,
      clearcoat: 0.75,
      clearcoatRoughness: 0.22,
      sheen: 0.4,
      sheenColor: new THREE.Color('#bfe9ff'),
    });

    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), PLANET_RADIUS + 1);

    const halo = new THREE.Mesh(
      new THREE.SphereGeometry(PLANET_RADIUS * 1.035, 48, 32),
      new THREE.MeshBasicMaterial({
        color: '#7fd0ff',
        transparent: true,
        opacity: 0.07,
        side: THREE.BackSide,
        depthWrite: false,
      }),
    );

    this.squash = 0;
    this.squashVel = 0;

    this.group.add(this.mesh, halo);
  }

  /** 在 dir 方向堆 / 挖一块粘土。amount 为负即挖走。 */
  deform(dir, angle, amount) {
    const d = dir.clone().normalize();
    const h = this.heights;
    const dirs = this.dirs;
    const reach = angle * 2.8;

    for (let i = 0; i < this.count; i++) {
      const dot = d.x * dirs[i * 3] + d.y * dirs[i * 3 + 1] + d.z * dirs[i * 3 + 2];
      const ang = Math.acos(Math.min(1, Math.max(-1, dot)));
      if (ang > reach) continue;
      const t = ang / reach;
      const falloff = Math.cos(t * Math.PI * 0.5) ** 2;
      let next = h[i] + amount * falloff;
      if (next > MAX_HEIGHT) next = MAX_HEIGHT;
      if (next < MIN_HEIGHT) next = MIN_HEIGHT;
      h[i] = next;
    }
    this.refresh(false);
  }

  refresh(recomputeNormals = true) {
    const pos = this.geometry.attributes.position;
    const arr = pos.array;
    for (let i = 0; i < this.count; i++) {
      const r = PLANET_RADIUS + this.heights[i];
      arr[i * 3] = this.dirs[i * 3] * r;
      arr[i * 3 + 1] = this.dirs[i * 3 + 1] * r;
      arr[i * 3 + 2] = this.dirs[i * 3 + 2] * r;
    }
    pos.needsUpdate = true;
    if (recomputeNormals) this.geometry.computeVertexNormals();
  }

  /** Q 弹：受击压扁回弹 */
  bounce(strength) {
    this.squashVel += strength;
  }

  update(dt) {
    this.squashVel += -this.squash * 120 * dt;
    this.squashVel *= Math.exp(-7 * dt);
    this.squash += this.squashVel * dt;

    const s = Math.max(-0.25, Math.min(0.25, this.squash));
    this.mesh.scale.set(1 - s * 0.5, 1 + s, 1 - s * 0.5);
  }

  reset() {
    this.heights.fill(0);
    this.squash = 0;
    this.squashVel = 0;
    this.mesh.scale.set(1, 1, 1);
    this.refresh(true);
  }
}

/** 程序化地球贴图：海洋 + 大陆 + 极地，柔边，卡通质感 */
function createEarthTexture() {
  const w = 1024;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  const ocean = ctx.createLinearGradient(0, 0, 0, h);
  ocean.addColorStop(0, '#0d2b45');
  ocean.addColorStop(0.28, '#2a6f9f');
  ocean.addColorStop(0.52, '#3f8fc0');
  ocean.addColorStop(0.78, '#245c86');
  ocean.addColorStop(1, '#0b2338');
  ctx.fillStyle = ocean;
  ctx.fillRect(0, 0, w, h);

  // 固定种子，保证每次构建一致
  let seed = 20261205;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  const land = ['#5fa866', '#6fb873', '#4f9459', '#7cc07e'];
  for (let i = 0; i < 22; i++) {
    const cx = rnd() * w;
    const cy = h * 0.16 + rnd() * h * 0.68;
    const rx = 34 + rnd() * 120;
    const ry = 22 + rnd() * 70;
    ctx.save();
    ctx.filter = 'blur(2px)';
    ctx.fillStyle = land[i % land.length];
    for (const ox of [-w, 0, w]) {
      ctx.beginPath();
      ctx.ellipse(cx + ox, cy, rx, ry, rnd() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  const capTop = ctx.createLinearGradient(0, 0, 0, h * 0.14);
  capTop.addColorStop(0, 'rgba(255,255,255,0.96)');
  capTop.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = capTop;
  ctx.fillRect(0, 0, w, h * 0.14);

  const capBottom = ctx.createLinearGradient(0, h, 0, h * 0.86);
  capBottom.addColorStop(0, 'rgba(255,255,255,0.96)');
  capBottom.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = capBottom;
  ctx.fillRect(0, h * 0.86, w, h * 0.14);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
