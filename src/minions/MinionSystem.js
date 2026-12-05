import * as THREE from 'three';
import { MINION_COUNT, MINION_SPEED, PLANET_RADIUS } from '../core/config.js';

const UP = new THREE.Vector3(0, 1, 0);

/** 粘土小人：不可摧毁，负责回收碎片与修补缺口 */
export class MinionSystem {
  constructor() {
    this.group = new THREE.Group();
    this.minions = [];

    this.bodyGeo = new THREE.CapsuleGeometry(0.016, 0.03, 4, 8);
    this.eyeGeo = new THREE.SphereGeometry(0.0045, 6, 6);
    this.eyeMat = new THREE.MeshBasicMaterial({ color: '#2b2119' });
    this.carryGeo = new THREE.IcosahedronGeometry(0.018, 0);
    this.carryMat = new THREE.MeshStandardMaterial({ color: '#8b6a4e', roughness: 0.8, flatShading: true });
    this.bodyMats = ['#f5d2ae', '#efc8a4', '#f7dcc0'].map(
      (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.65 }),
    );

    for (let i = 0; i < MINION_COUNT; i++) this.minions.push(this.create(i));
  }

  create(i) {
    const group = new THREE.Group();

    const body = new THREE.Mesh(this.bodyGeo, this.bodyMats[i % this.bodyMats.length]);
    body.position.y = 0.02;
    group.add(body);

    for (const sx of [-1, 1]) {
      const eye = new THREE.Mesh(this.eyeGeo, this.eyeMat);
      eye.position.set(sx * 0.0065, 0.024, 0.012);
      group.add(eye);
    }

    const dir = new THREE.Vector3(
      Math.random() * 2 - 1,
      Math.random() * 2 - 1,
      Math.random() * 2 - 1,
    ).normalize();

    const m = {
      group,
      dir,
      state: 'idle',
      target: null,
      targetDir: dir.clone(),
      timer: 0,
      carry: null,
      wander: 2 + Math.random() * 2,
      phase: Math.random() * Math.PI * 2,
    };

    this.group.add(group);
    this.place(m);
    return m;
  }

  place(m) {
    m.group.position.copy(m.dir).multiplyScalar(PLANET_RADIUS + 0.012);
    m.group.quaternion.setFromUnitVectors(UP, m.dir);
  }

  update(dt, fragments, planet, craters, ledger, bus, ecology) {
    const moving = this.minions.filter(
      (m) => m.state === 'fetch' || m.state === 'carry' || m.state === 'build',
    ).length;

    for (const m of this.minions) {
      m.phase += dt * 6;

      switch (m.state) {
        case 'idle': {
          m.timer -= dt;
          if (m.timer <= 0) {
            m.wander = 2.5 + Math.random() * 2.5;
            m.timer = m.wander;
            m.targetDir = m.dir
              .clone()
              .add(
                new THREE.Vector3(
                  (Math.random() - 0.5) * 0.3,
                  (Math.random() - 0.5) * 0.3,
                  (Math.random() - 0.5) * 0.3,
                ),
              )
              .normalize();
          }
          if (moving < 3) {
            const target = this.nearestFragment(m, fragments);
            if (target) {
              target.claimed = true;
              m.target = target;
              m.state = 'fetch';
              m.targetDir = target.dir.clone();
            } else if (ecology) {
              const task = ecology.takeTask(m.dir);
              if (task) {
                m.task = task;
                m.state = 'build';
                m.targetDir = task.dir.clone();
              }
            }
          }
          break;
        }

        case 'fetch': {
          if (!m.target || m.target.dead) {
            m.target = null;
            m.state = 'idle';
            break;
          }
          m.targetDir = m.target.dir.clone();
          if (m.dir.angleTo(m.targetDir) < 0.03) {
            fragments.remove(m.target);
            ledger.pick(1);
            bus.emit('recover', { dir: m.dir });
            m.target = null;
            m.state = 'carry';
            this.attachCarry(m);
            const crater = this.nearestCrater(m, craters);
            m.targetDir = crater ? crater.dir.clone() : m.dir.clone();
          }
          break;
        }

        case 'carry': {
          const crater = this.nearestCrater(m, craters);
          if (!crater) {
            m.state = 'idle';
            this.detachCarry(m);
            break;
          }
          m.targetDir = crater.dir.clone();
          if (m.dir.angleTo(m.targetDir) < 0.04) {
            planet.deform(crater.dir, crater.radius, crater.depth * 0.72);
            const idx = craters.indexOf(crater);
            if (idx >= 0) craters.splice(idx, 1);
            ledger.place(1);
            this.detachCarry(m);
            bus.emit('repair', { dir: m.dir });
            m.state = 'cheer';
            m.timer = 0.9;
          }
          break;
        }

        case 'cheer': {
          m.timer -= dt;
          if (m.timer <= 0) m.state = 'idle';
          break;
        }

        case 'build': {
          if (!m.task) {
            m.state = 'idle';
            break;
          }
          m.targetDir.copy(m.task.dir);
          if (m.dir.angleTo(m.targetDir) < 0.035) {
            const task = m.task;
            m.task = null;
            if (ecology) ecology.complete(task);
            m.state = 'cheer';
            m.timer = 1.1;
          }
          break;
        }

        default:
          break;
      }

      if (m.state !== 'cheer') this.move(m, dt);

      this.place(m);

      if (m.state === 'cheer') {
        const bob = Math.abs(Math.sin(m.phase * 1.6)) * 0.01;
        m.group.position.addScaledVector(m.dir, bob);
      }
    }
  }

  move(m, dt) {
    const angle = m.dir.angleTo(m.targetDir);
    if (angle < 0.002) return;
    const step = Math.min(angle, MINION_SPEED * dt);
    m.dir.lerp(m.targetDir, step / angle).normalize();
  }

  nearestFragment(m, fragments) {
    let best = null;
    let bestAngle = 0.9;
    for (const f of fragments.claimable()) {
      const a = m.dir.angleTo(f.dir);
      if (a < bestAngle) {
        bestAngle = a;
        best = f;
      }
    }
    return best;
  }

  nearestCrater(m, craters) {
    let best = null;
    let bestAngle = Infinity;
    for (const c of craters) {
      const a = m.dir.angleTo(c.dir);
      if (a < bestAngle) {
        bestAngle = a;
        best = c;
      }
    }
    return best;
  }

  attachCarry(m) {
    if (m.carry) return;
    const mesh = new THREE.Mesh(this.carryGeo, this.carryMat);
    mesh.position.set(0, 0.052, 0.008);
    m.group.add(mesh);
    m.carry = mesh;
  }

  detachCarry(m) {
    if (!m.carry) return;
    m.group.remove(m.carry);
    m.carry = null;
  }

  reset() {
    for (const m of this.minions) {
      this.detachCarry(m);
      m.state = 'idle';
      m.target = null;
      m.task = null;
      m.dir.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize();
      m.targetDir.copy(m.dir);
      m.timer = 0;
      this.place(m);
    }
  }
}
