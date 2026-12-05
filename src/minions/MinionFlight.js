import * as THREE from 'three';
import { MINION_FLIGHT, ORBIT_GRAVITY, PLANET_RADIUS } from '../core/config.js';

/**
 * W4 · 小人太空飞行积分（中心引力 / 近似开普勒轨道）。
 *
 * 起跳按 vis-viva 给轨道初速：v = sqrt(mu·(2/r0 - 1/a))，
 * 之后只受软化中心引力 a = -mu·r/(r²+ε²)^(3/2)，加一点远距离微调推力。
 * 抓到碎片后关闭推力，沿椭圆轨道自然回落，落地高度取真实地表。
 * 地表贴地 / 布娃娃弹跳仍用 MINION_FLIGHT.gravity，与轨道引力分开。
 *
 * 返回事件字符串由 MinionSystem 解释：'grab' 抓取 / 'land' 落地 / null 飞行中。
 * 坐标全部为星球本地坐标（与 MinionSystem.dir/radius 一致）。
 */

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const _steer = new THREE.Vector3();
const _gravity = new THREE.Vector3();
const _radial = new THREE.Vector3();
const _tangent = new THREE.Vector3();
const _axis = new THREE.Vector3();

export class MinionFlight {
  /** 朝目标点起跳：按目标轨道高度算 vis-viva 初速，略带径向 + 大量切向 */
  launch(m, targetPos) {
    const pos = m.group.position;
    const r0 = Math.max(pos.length(), MINION_FLIGHT.ground);
    const rt = targetPos
      ? Math.max(targetPos.length(), r0 + PLANET_RADIUS * 0.075)
      : r0 + PLANET_RADIUS * 0.37;
    const a = Math.max((r0 + rt) * 0.5, r0 + PLANET_RADIUS * 0.037);
    const mu = ORBIT_GRAVITY.mu;

    let speed = Math.sqrt(Math.max(0, mu * (2 / r0 - 1 / a)));
    speed = clamp(speed, MINION_FLIGHT.launch * 0.75, MINION_FLIGHT.launch * 1.6);
    // 永不达到逃逸速度，保证会回落到星球
    speed = Math.min(speed, Math.sqrt((2 * mu) / r0) * 0.92);

    _radial.copy(pos).normalize();
    _tangent.copy(targetPos || pos).sub(pos);
    _tangent.addScaledVector(_radial, -_tangent.dot(_radial));
    if (_tangent.lengthSq() < 1e-8) {
      _axis.set(0, 1, 0).cross(_radial);
      if (_axis.lengthSq() < 1e-8) _axis.set(1, 0, 0).cross(_radial);
      _tangent.copy(_axis);
    }
    _tangent.normalize();

    m.air.active = true;
    m.air.phase = 'up';
    m.air.t = 0;
    m.air.impactSpeed = 0; // 本次落地速度，供 MinionSystem 触发地表反馈
    // 38% 径向抬升 + 92% 切向入轨（两分量平方和≈1）
    m.air.vel
      .copy(_radial)
      .multiplyScalar(0.38)
      .addScaledVector(_tangent, 0.925)
      .normalize()
      .multiplyScalar(speed);
  }

  /**
   * 推进一步。
   * @param {object} m 小人对象（读写 group.position / dir / radius / air）
   * @param {number} dt
   * @param {THREE.Vector3|null} targetPos 抓取目标；null 表示只受引力回收
   * @param {object|null} planet 提供 surfaceRadius(dir) 的星球；落地高度按真实地表算
   * @returns {'grab'|'land'|null}
   */
  step(m, dt, targetPos, planet = null) {
    const air = m.air;
    if (!air.active) return null;
    air.t += dt;
    const pos = m.group.position;
    const mu = ORBIT_GRAVITY.mu;
    const eps2 = ORBIT_GRAVITY.soft * ORBIT_GRAVITY.soft;
    const steps = Math.max(1, Math.ceil(dt / ORBIT_GRAVITY.substep));
    const h = dt / steps;

    for (let s = 0; s < steps; s++) {
      const r2 = pos.lengthSq();
      const soft = r2 + eps2;
      const invR3 = 1 / (soft * Math.sqrt(soft));
      _gravity.copy(pos).multiplyScalar(-mu * invR3);

      // 只在远距离给一点点推力；靠近目标后完全交给引力，避免“火箭追踪”感
      if (air.phase === 'up' && targetPos) {
        _steer.copy(targetPos).sub(pos);
        const dist = _steer.length();
        if (dist > 1e-5) {
          const w = Math.min(1, dist / (PLANET_RADIUS * 0.26));
          _gravity.addScaledVector(_steer, (MINION_FLIGHT.steer * w) / dist);
        }
      }

      air.vel.addScaledVector(_gravity, h);
      air.vel.multiplyScalar(Math.max(0, 1 - MINION_FLIGHT.drag * h));
      pos.addScaledVector(air.vel, h);

      const ground =
        planet && typeof planet.surfaceRadius === 'function'
          ? planet.surfaceRadius(pos)
          : MINION_FLIGHT.ground;
      if (pos.length() <= ground) {
        pos.setLength(ground);
        _radial.copy(pos).normalize();
        const vr = air.vel.dot(_radial);
        air.impactSpeed = Math.max(0, -vr); // 反弹前的真实撞击速度
        if (vr < 0) air.vel.addScaledVector(_radial, -vr * 1.2); // 轻微触地反弹
        m.dir.copy(_radial);
        m.radius = ground;
        air.active = false;
        air.phase = 'up';
        air.t = 0;
        air.vel.set(0, 0, 0);
        return 'land';
      }
    }

    m.dir.copy(pos).normalize();
    m.radius = pos.length();
    if (air.phase === 'up' && targetPos && pos.distanceTo(targetPos) <= MINION_FLIGHT.grab) {
      return 'grab';
    }
    return null;
  }
}
