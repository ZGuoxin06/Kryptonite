import * as THREE from 'three';
import { PLANET_RADIUS } from '../core/config.js';

/** 破坏产生的缺口，等待小人修补 */
export class Crater {
  constructor(dir, radius, depth) {
    this.dir = dir;
    this.radius = radius;
    this.depth = depth;
  }
}

/** 轨道碎片：破坏产生，绕星球公转，等待小人回收 */
export class Fragments {
  constructor(max = 60) {
    this.group = new THREE.Group();
    this.items = [];
    this.max = max;
    // 粘土碎块：三种圆润土粒几何 + 四档土色，尺寸在 spawn 时随机
    this.geos = [1, 2, 3].map((salt) => makeClayChunk(salt));
    this.mats = ['#b98a63', '#ad7d57', '#c4946e', '#a2764f'].map(
      (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.92, metalness: 0 }),
    );
  }

  spawn(dir, count) {
    for (let i = 0; i < count; i++) {
      if (this.items.length >= this.max) break;

      // 大小不一致：0.02–0.095R，且三轴各自再缩放 0.6–1.3 倍
      const size = 0.02 + Math.random() * 0.075;
      const mesh = new THREE.Mesh(
        this.geos[(Math.random() * this.geos.length) | 0],
        this.mats[(Math.random() * this.mats.length) | 0],
      );
      mesh.scale.set(
        size * (0.82 + Math.random() * 0.5),
        size * (0.6 + Math.random() * 0.5),
        size * (0.82 + Math.random() * 0.5),
      );

      const d = dir
        .clone()
        .add(
          new THREE.Vector3(
            (Math.random() - 0.5) * 0.22,
            (Math.random() - 0.5) * 0.22,
            (Math.random() - 0.5) * 0.22,
          ),
        )
        .normalize();

      const item = {
        mesh,
        size,
        dir: d,
        radius: PLANET_RADIUS + 0.05,
        speed: 0.22 + Math.random() * 0.18,
        phase: 'fly',
        t: Math.random() * 0.15,
        targetRadius: 1.32 + Math.random() * 0.34,
        claimed: false,
        dead: false,
      };

      mesh.position.copy(d).multiplyScalar(item.radius);
      this.group.add(mesh);
      this.items.push(item);
    }
  }

  update(dt) {
    const up = new THREE.Vector3(0, 1, 0);

    for (const f of this.items) {
      if (f.dead) continue;

      if (f.phase === 'fly') {
        f.t += dt / 0.6;
        if (f.t >= 1) {
          f.t = 1;
          f.phase = 'orbit';
        }
        f.radius = THREE.MathUtils.lerp(PLANET_RADIUS + 0.05, f.targetRadius, easeOut(f.t));
      } else {
        f.dir.applyAxisAngle(up, f.speed * dt).normalize();
      }

      f.mesh.position.copy(f.dir).multiplyScalar(f.radius);
      f.mesh.rotation.x += dt * 0.9;
      f.mesh.rotation.y += dt * 0.6;
    }

    this.items = this.items.filter((f) => {
      if (f.dead) {
        this.group.remove(f.mesh);
        f.mesh.material.dispose();
        return false;
      }
      return true;
    });
  }

  claimable() {
    return this.items.filter((f) => !f.claimed && !f.dead && f.phase === 'orbit');
  }

  remove(f) {
    f.dead = true;
  }

  clear() {
    for (const f of this.items) {
      this.group.remove(f.mesh);
      f.mesh.material.dispose();
    }
    this.items = [];
  }
}

function easeOut(t) {
  return 1 - Math.pow(1 - t, 3);
}

/** 圆润土粒：球面细分后做低频顶点扰动，保持共顶点、不裂缝 */
function makeClayChunk(salt) {
  const geo = new THREE.SphereGeometry(1, 10, 7);
  const pos = geo.attributes.position;
  let s = salt * 7919 + 977;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const n = 1 + Math.sin(x * 2.7 + salt) * 0.12 + Math.sin(y * 3.1 - salt) * 0.1 + Math.sin(z * 2.3 + salt * 2) * 0.1;
    const k = n * (0.94 + rnd() * 0.12);
    pos.setXYZ(i, x * k, y * k * 0.82, z * k);
  }
  geo.computeVertexNormals();
  return geo;
}
