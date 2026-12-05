import * as THREE from 'three';
import { SKILLS } from '../core/config.js';

/** 三种破坏技能：拳击 / 斩击 / 爆炸 */
export class SkillSystem {
  constructor(scene, planet, fragments, ledger, bus, craters) {
    this.scene = scene;
    this.planet = planet;
    this.fragments = fragments;
    this.ledger = ledger;
    this.bus = bus;
    this.craters = craters;

    this.cooldowns = { punch: 0, slash: 0, boom: 0 };
    this.rings = [];
  }

  cast(skill, dir, power = 1) {
    if (this.cooldowns[skill] > 0) return false;

    const cfg = SKILLS[skill];
    this.cooldowns[skill] = cfg.cooldown;

    const d = dir.clone().normalize();
    const p = Math.min(1, Math.max(0.4, power));

    if (skill === 'slash') {
      const axis = new THREE.Vector3(0, 1, 0).cross(d);
      if (axis.lengthSq() < 0.001) axis.set(1, 0, 0);
      axis.normalize();

      for (let i = -4; i <= 4; i++) {
        const q = new THREE.Quaternion().setFromAxisAngle(axis, i * 0.043);
        const sd = d.clone().applyQuaternion(q).normalize();
        const depth = cfg.depth * (1 - Math.abs(i) * 0.14) * p;
        this.planet.deform(sd, cfg.radius, -depth);
        this.craters.push({ dir: sd, radius: cfg.radius, depth });
      }
    } else {
      this.planet.deform(d, cfg.radius, -cfg.depth * p);
      this.craters.push({ dir: d.clone(), radius: cfg.radius, depth: cfg.depth * p });
    }

    this.planet.bounce(skill === 'boom' ? 0.18 : 0.06);
    this.fragments.spawn(d, Math.round(cfg.fragments * p));
    this.ledger.strip(cfg.clayCost);
    this.spawnRing(d, cfg.radius * (skill === 'boom' ? 2.8 : 2.0), skill === 'boom' ? '#ffb27a' : '#bfe9ff');

    // 命中反馈只走 bus（Game 震屏/顿帧、MinionSystem 布偶、PhoneRemote 回推各自订阅）
    this.bus.emit('impact', { skill, dir: d, power: p });
    this.bus.emit('fragment', { count: cfg.fragments });
    return true;
  }

  cooldownRatio(skill) {
    return Math.min(1, Math.max(0, this.cooldowns[skill] / SKILLS[skill].cooldown));
  }

  update(dt) {
    this.cooldowns.punch = Math.max(0, this.cooldowns.punch - dt);
    this.cooldowns.slash = Math.max(0, this.cooldowns.slash - dt);
    this.cooldowns.boom = Math.max(0, this.cooldowns.boom - dt);

    for (const r of this.rings) {
      r.t += dt;
      const k = r.t / r.life;
      if (k >= 1) {
        this.scene.remove(r.mesh);
        r.material.dispose();
        r.mesh.geometry.dispose();
        continue;
      }
      const s = 0.4 + k * 3.2;
      r.mesh.scale.set(s, s, s);
      r.material.opacity = 0.55 * (1 - k) ** 2;
    }
    this.rings = this.rings.filter((r) => r.t < r.life);
  }

  spawnRing(dir, size, color) {
    const material = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const mesh = new THREE.Mesh(new THREE.RingGeometry(size * 0.62, size * 0.78, 56), material);
    mesh.position.copy(dir).multiplyScalar(1.012);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
    this.scene.add(mesh);
    this.rings.push({ mesh, material, t: 0, life: 0.5 });
  }

  clearCooldowns() {
    this.cooldowns = { punch: 0, slash: 0, boom: 0 };
  }
}
