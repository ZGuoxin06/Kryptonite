import * as THREE from 'three';
import { MINION_FLIGHT } from '../core/config.js';

/**
 * W4 · 小人太空飞行积分。
 * 契约：引力只指向球心（不落向碎片、不落向切线），到达地面半径即结束；
 * 返回事件字符串由 MinionSystem 解释（'grab' 抓取碎片 / 'land' 落地 / null 飞行中）。
 * 坐标全部为星球本地坐标（与 MinionSystem.dir/radius 一致）。
 */

const _steer = new THREE.Vector3();
const _gravity = new THREE.Vector3();

export class MinionFlight {
  /** 朝目标点起跳（初速沿目标方向） */
  launch(m, targetPos) {
    m.air.active = true;
    m.air.phase = 'up';
    m.air.t = 0;
    m.air.vel
      .copy(targetPos)
      .sub(m.group.position)
      .normalize()
      .multiplyScalar(MINION_FLIGHT.launch);
  }

  /**
   * 推进一步。
   * @param {object} m 小人对象（读写 group.position / dir / radius / air）
   * @param {number} dt
   * @param {THREE.Vector3|null} targetPos 抓取目标；null 表示只受引力回收
   * @returns {'grab'|'land'|null}
   */
  step(m, dt, targetPos) {
    const air = m.air;
    if (!air.active) return null;
    air.t += dt;
    const pos = m.group.position;

    if (air.phase === 'up' && targetPos) {
      _steer.copy(targetPos).sub(pos).multiplyScalar(MINION_FLIGHT.steer);
      air.vel.addScaledVector(_steer, dt);
    }

    // 引力只指向球心
    _gravity.copy(pos).normalize().negate();
    air.vel.addScaledVector(_gravity, MINION_FLIGHT.gravity * dt);
    air.vel.multiplyScalar(Math.max(0, 1 - MINION_FLIGHT.drag * dt));
    pos.addScaledVector(air.vel, dt);

    const r = pos.length();
    if (r <= MINION_FLIGHT.ground) {
      pos.setLength(MINION_FLIGHT.ground);
      m.dir.copy(pos).normalize();
      m.radius = MINION_FLIGHT.ground;
      air.active = false;
      air.phase = 'up';
      air.t = 0;
      air.vel.set(0, 0, 0);
      return 'land';
    }

    m.dir.copy(pos).normalize();
    m.radius = r;

    if (air.phase === 'up' && targetPos && pos.distanceTo(targetPos) <= MINION_FLIGHT.grab) {
      return 'grab';
    }
    return null;
  }
}
