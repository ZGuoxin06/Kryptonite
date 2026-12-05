import * as THREE from 'three';
import {
  MINION_COUNT,
  PLANET_RADIUS,
  MINION_FLIGHT,
  MINION_MAX,
  MINION_RAGDOLL,
  MINION_SPEED,
} from '../core/config.js';
import { createMinionRig, applyPose, attachCarry, detachCarry, resetRig } from './MinionRig.js';
import { poseFor } from './MinionPoses.js';
import { MinionFlight } from './MinionFlight.js';

const TAU = Math.PI * 2;
const _face = new THREE.Vector3();
const _right = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _m4 = new THREE.Matrix4();

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const randDir = () =>
  new THREE.Vector3(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1)
    .normalize();

/** 在 dir 的切平面上取一个朝向（用于站立朝向） */
function tangentOf(dir, out = new THREE.Vector3()) {
  out.set(0, 1, 0).cross(dir);
  if (out.lengthSq() < 1e-8) out.set(1, 0, 0).cross(dir);
  if (out.lengthSq() < 1e-8) out.set(1, 0, 0);
  return out.normalize();
}

/**
 * 小人：不可摧毁的粘土布偶（W4）。
 *
 * 本文件只负责：人口与状态机、AI 决策、搬运闭环、五池记账、碎片/缺口/生态接线。
 * 视觉与物理拆分在同目录：
 *  - MinionRig.js    骨架/弹簧-阻尼/squash&stretch/抱块视觉/拖尾
 *  - MinionPoses.js  姿态目标库（idle/walk/carry/flight/ragdoll/getup/cheer/build）
 *  - MinionFlight.js 太空飞行积分（引力只向球心）+ 抓取/落地事件
 *  - MinionBench.js  ?bench=minions 压测
 *
 * 状态机：idle → fetch(飞行 up) → carry(飞行 down 后步行) → cheer → idle；
 *         任意状态受击 → ragdoll → getup → idle；build 为生态建造分支。
 */
export class MinionSystem {
  constructor() {
    this.group = new THREE.Group();
    this.minions = [];
    this.pendingRemove = 0;
    this.flight = new MinionFlight();
    this._bus = null;

    for (let i = 0; i < MINION_COUNT; i++) this.minions.push(this.create(i));
  }

  create(i) {
    const rig = createMinionRig(i);
    const dir = randDir();
    const m = {
      rig,
      group: rig.group,
      dir,
      faceDir: tangentOf(dir),
      radius: MINION_FLIGHT.ground,
      state: 'idle',
      pose: 'idle',
      target: null,
      targetDir: dir.clone(),
      timer: 0,
      carry: null,
      wander: 4 + Math.random() * 3,
      phase: Math.random() * TAU,
      walkPhase: Math.random() * TAU,
      swaySeed: Math.random() * TAU,
      squashHold: 0,
      pendingDrop: false,
      air: { active: false, phase: 'up', t: 0, vel: new THREE.Vector3() },
      rag: {
        timer: 0,
        seed: Math.random() * TAU,
        hop: 0,
        vel: new THREE.Vector3(),
        bounces: 0,
        spin: 0,
        flail: 0,
      },
    };

    this.group.add(m.group);
    this.place(m);
    return m;
  }

  /** 基准 / 演示用：动态扩缩小人数量（1–30） */
  setPopulation(n) {
    const target = Math.round(Number(n) || MINION_COUNT);
    if (target >= this.minions.length) {
      this.pendingRemove = 0;
      while (this.minions.length < Math.min(MINION_MAX, target)) {
        this.minions.push(this.create(this.minions.length));
      }
    } else {
      this.pendingRemove = this.minions.length - Math.max(1, target);
    }
    return this.minions.length;
  }

  /** 技能命中：范围内的小人切入布偶状态（不扣血、不死亡） */
  onImpact(dir, power = 1) {
    if (!dir) return 0;
    const p = clamp(Number(power) || 1, 0.2, 1);
    const radius = MINION_RAGDOLL.hitBase + MINION_RAGDOLL.hitPower * p;
    let hits = 0;
    for (const m of this.minions) {
      if (m.state === 'ragdoll') continue;
      if (m.dir.angleTo(dir) > radius) continue;

      hits++;
      if (m.target) {
        m.target.claimed = false;
        m.target = null;
      }
      if (m.task) {
        m.task.claimed = false;
        m.task = null;
      }
      // 沿切向被击飞：远离命中点；命中正中心时取随机切向
      const away = m.dir.clone().addScaledVector(dir, -m.dir.dot(dir));
      if (away.lengthSq() < 1e-6) {
        away
          .set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5)
          .cross(m.dir);
        if (away.lengthSq() < 1e-6) away.set(1, 0, 0);
      }
      away.normalize();

      m.state = 'ragdoll';
      m.pose = 'ragdoll';
      m.rag.timer =
        MINION_RAGDOLL.minTime + Math.random() * (MINION_RAGDOLL.maxTime - MINION_RAGDOLL.minTime);
      m.rag.seed = Math.random() * TAU;
      m.rag.vel.copy(away).multiplyScalar(MINION_RAGDOLL.fling + p * MINION_RAGDOLL.flingPower);
      m.rag.hop = m.air.active ? 0 : MINION_RAGDOLL.hop + p * MINION_RAGDOLL.hopPower;
      m.rag.bounces = MINION_RAGDOLL.bounces + Math.round(p);
      m.rag.spin =
        (Math.random() * 2 - 1) * (MINION_RAGDOLL.spin + p * MINION_RAGDOLL.spinPower);
      m.rag.flail = Math.random() * TAU;
      if (m.carry) m.pendingDrop = true;
      if (m.air.active) m.air.phase = 'down';
      m.squashHold = 0.16;
    }
    return hits;
  }

  poseCounts() {
    const out = {};
    for (const m of this.minions) out[m.pose] = (out[m.pose] || 0) + 1;
    return out;
  }

  update(dt, fragments, planet, craters, ledger, bus, ecology) {
    // 6.5 契约：技能命中通过总线广播，小人模块自行订阅（不占 Game.js）
    if (bus !== this._bus) {
      this._bus = bus;
      bus.on('impact', ({ dir, power }) => this.onImpact(dir, power));
    }

    if (this.pendingRemove > 0) this.trimPopulation(fragments, ledger);

    const movingCap = Math.max(3, Math.round(this.minions.length * 0.25));
    let moving = 0;
    for (const m of this.minions) {
      if (m.state === 'fetch' || m.state === 'carry' || m.state === 'build') moving++;
    }

    for (const m of this.minions) {
      m.phase += dt * 0.45; // 全体姿态节奏放慢（呼吸/欢呼/飞行/建造）
      if (m.squashHold > 0) m.squashHold -= dt;

      if (m.pendingDrop) {
        m.pendingDrop = false;
        this.dropCarry(m, fragments, ledger);
      }

      switch (m.state) {
        case 'idle': {
          m.timer -= dt;
          if (m.timer <= 0) {
            m.wander = 4 + Math.random() * 3;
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
          if (moving < movingCap) {
            // 生态建造保留 1 个并发槽：避免碎片一直可认领时 farm/house/river 永远排队
            const builders = this.minions.reduce((n, x) => n + (x.state === 'build' ? 1 : 0), 0);
            let task = null;
            if (ecology && builders < 1) task = ecology.takeTask(m.dir);
            if (task) {
              m.task = task;
              m.state = 'build';
              m.targetDir = task.dir.clone();
              moving++;
            } else {
              const target = this.nearestFragment(m, fragments);
              if (target) {
                target.claimed = true;
                m.target = target;
                m.state = 'fetch';
                m.targetDir = target.dir.clone();
                moving++;
              }
            }
          }
          break;
        }

        case 'fetch': {
          if (!m.target || m.target.dead) {
            m.target = null;
            if (m.air.active) m.air.phase = 'down';
            else m.state = 'idle';
            break;
          }
          m.targetDir.copy(m.target.dir);
          if (!m.air.active) {
            const fpos = m.target.mesh.position;
            if (fpos.length() > MINION_FLIGHT.ground + 0.1) {
              // 碎片在轨道上：起跳飞取，引力只向球心
              this.flight.launch(m, fpos);
            } else if (m.dir.angleTo(m.targetDir) < 0.03) {
              this.collect(m, fragments, ledger, bus, craters);
            }
          }
          break;
        }

        case 'carry': {
          if (m.air.active) break; // 下落中，落地后再找缺口
          const crater = this.nearestCrater(m, craters);
          if (!crater) {
            // 没有缺口：把土块放回轨道（carrying → orbit），避免五池悬空
            this.dropCarry(m, fragments, ledger);
            m.state = 'idle';
            break;
          }
          m.targetDir = crater.dir.clone();
          if (m.dir.angleTo(m.targetDir) < 0.04) {
            planet.deform(crater.dir, crater.radius, crater.depth * 0.72);
            const idx = craters.indexOf(crater);
            if (idx >= 0) craters.splice(idx, 1);
            ledger.place(1);
            this.detachCarry(m);
            m.squashHold = 0.14;
            bus.emit('repair', { dir: m.dir.clone() });
            m.state = 'cheer';
            m.timer = 1.3;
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

        case 'ragdoll': {
          this.tickRagdoll(m, dt);
          break;
        }

        case 'getup': {
          m.timer -= dt;
          if (m.timer <= 0) m.state = 'idle';
          break;
        }

        default:
          break;
      }

      if (m.air.active) {
        const tp = m.target && !m.target.dead ? m.target.mesh.position : null;
        const ev = this.flight.step(m, dt, tp);
        if (ev === 'grab') {
          this.collect(m, fragments, ledger, bus, craters);
        } else if (ev === 'land') {
          m.squashHold = 0.12;
          if (m.state === 'fetch') {
            if (m.target) {
              m.target.claimed = false;
              m.target = null;
            }
            m.state = 'idle';
          }
        }
      }

      if (
        !m.air.active &&
        m.state !== 'cheer' &&
        m.state !== 'ragdoll' &&
        m.state !== 'getup'
      ) {
        this.move(m, dt);
      }

      this.updateFace(m, dt);
      applyPose(m.rig, poseFor(m), dt);
      this.place(m);

      // 背面小人被星球遮挡，跳过绘制；高飞的保留，避免越过地平线时突然消失
      const facing = m.dir.dot(planet.viewDir);
      m.group.visible = facing > -0.25 || m.radius > PLANET_RADIUS + 0.12;
    }
  }

  /** 站立朝向：朝移动方向平滑转身，再投影回切平面 */
  updateFace(m, dt) {
    _face.copy(m.targetDir).addScaledVector(m.dir, -m.targetDir.dot(m.dir));
    if (_face.lengthSq() < 1e-8) return;
    _face.normalize();
    m.faceDir.lerp(_face, 1 - Math.exp(-4.5 * dt));
    m.faceDir.addScaledVector(m.dir, -m.faceDir.dot(m.dir));
    if (m.faceDir.lengthSq() < 1e-8) m.faceDir.copy(_face);
    else m.faceDir.normalize();
  }

  tickRagdoll(m, dt) {
    m.rag.timer -= dt;
    m.rag.flail += m.rag.spin * dt;
    m.rag.spin *= Math.exp(-0.45 * dt);

    if (!m.air.active) {
      // 切向滑行：被打飞后沿球面漂一段，再被阻尼收住
      if (m.rag.vel.lengthSq() > 1e-6) {
        m.dir.addScaledVector(m.rag.vel, dt).normalize();
        m.rag.vel.multiplyScalar(Math.exp(-1.35 * dt));
      }

      // 径向弹跳：离地 → 落地 → 衰减弹几下
      if (m.rag.hop !== 0 || m.radius > MINION_FLIGHT.ground) {
        m.rag.hop -= MINION_FLIGHT.gravity * dt;
        m.radius += m.rag.hop * dt;
        if (m.radius <= MINION_FLIGHT.ground) {
          m.radius = MINION_FLIGHT.ground;
          if (m.rag.bounces > 0 && m.rag.hop < -0.1) {
            m.rag.bounces--;
            m.rag.hop = -m.rag.hop * MINION_RAGDOLL.bounce;
            m.rag.vel.multiplyScalar(0.8);
            m.squashHold = 0.2;
          } else {
            m.rag.hop = 0;
          }
        }
      }
    }

    if (m.rag.timer <= 0 && !m.air.active && m.radius <= MINION_FLIGHT.ground + 1e-4) {
      m.state = 'getup';
      m.timer = MINION_RAGDOLL.getup;
    }
  }

  collect(m, fragments, ledger, bus, craters) {
    const f = m.target;
    if (!f || f.dead) return;
    fragments.remove(f);
    ledger.pick(1);
    bus.emit('recover', { dir: m.dir.clone() });
    m.target = null;
    m.state = 'carry';
    this.attachCarry(m);
    const crater = this.nearestCrater(m, craters);
    m.targetDir.copy(crater ? crater.dir : m.dir);
    if (m.air.active) m.air.phase = 'down';
  }

  dropCarry(m, fragments, ledger) {
    if (!m.carry) return;
    this.detachCarry(m);
    ledger.drop(1);
    if (fragments) fragments.spawn(m.dir, 1);
  }

  move(m, dt) {
    const angle = m.dir.angleTo(m.targetDir);
    if (angle < 0.002) return;
    const step = Math.min(angle, MINION_SPEED * dt);
    m.dir.lerp(m.targetDir, step / angle).normalize();
    // 步态按实际位移推进：慢速时步频同步变慢，脚不滑行
    m.walkPhase += step * 50;
  }

  place(m) {
    // 局部 +Y → 径向，局部 +Z → 朝向（切向）；保证脚踩球面、脸朝行走方向
    _right.crossVectors(m.dir, m.faceDir);
    if (_right.lengthSq() < 1e-8) tangentOf(m.dir, m.faceDir);
    _right.crossVectors(m.dir, m.faceDir).normalize();
    _fwd.crossVectors(_right, m.dir).normalize();
    _m4.makeBasis(_right, m.dir, _fwd);
    m.group.quaternion.setFromRotationMatrix(_m4);
    m.group.position.copy(m.dir).multiplyScalar(m.radius);
  }

  trimPopulation(fragments, ledger) {
    while (this.pendingRemove > 0 && this.minions.length > 1) {
      const m = this.minions.pop();
      if (m.target) m.target.claimed = false;
      if (m.task) m.task.claimed = false;
      if (m.carry) {
        ledger.drop(1);
        if (fragments) fragments.spawn(m.dir, 1);
      }
      this.group.remove(m.group);
      this.pendingRemove--;
    }
    this.pendingRemove = 0;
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
    m.carry = attachCarry(m.rig);
  }

  detachCarry(m) {
    if (!m.carry) return;
    detachCarry(m.rig);
    m.carry = null;
  }

  reset() {
    this.pendingRemove = 0;
    for (const m of this.minions) {
      this.detachCarry(m);
      m.state = 'idle';
      m.pose = 'idle';
      m.target = null;
      m.task = null;
      m.timer = 0;
      m.pendingDrop = false;
      m.squashHold = 0;
      m.air.active = false;
      m.air.phase = 'up';
      m.air.t = 0;
      m.air.vel.set(0, 0, 0);
      m.rag.timer = 0;
      m.rag.hop = 0;
      m.rag.vel.set(0, 0, 0);
      m.rag.bounces = 0;
      m.rag.spin = 0;
      m.rag.flail = 0;
      m.radius = MINION_FLIGHT.ground;
      m.walkPhase = Math.random() * TAU;
      m.swaySeed = Math.random() * TAU;
      m.dir.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize();
      m.targetDir.copy(m.dir);
      tangentOf(m.dir, m.faceDir);
      resetRig(m.rig);
      this.place(m);
    }
  }
}
