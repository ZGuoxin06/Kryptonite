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
    this.geo = new THREE.IcosahedronGeometry(0.028, 0);
  }

  spawn(dir, count) {
    for (let i = 0; i < count; i++) {
      if (this.items.length >= this.max) break;

      const mesh = new THREE.Mesh(
        this.geo,
        new THREE.MeshStandardMaterial({
          color: i % 3 === 0 ? '#7e5a42' : '#5fa866',
          roughness: 0.75,
          flatShading: true,
        }),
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
