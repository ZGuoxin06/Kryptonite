import * as THREE from 'three';
import {
  MINION_COUNT,
  PLANET_RADIUS,
  MINION_FLIGHT,
  MINION_MAX,
  MINION_RAGDOLL,
  MINION_SPEED,
  SKILLS,
  CRATER_FILL,
  IMPACT_FEEDBACK,
} from '../core/config.js';
import { EJECTA } from '../fx/ejectaMath.js';
import { createMinionRig, applyPose, attachCarry, detachCarry, resetRig } from './MinionRig.js';
import { poseFor } from './MinionPoses.js';
import { MinionFlight } from './MinionFlight.js';
import { impactPhysics } from './MinionPhysics.js';

const TAU = Math.PI * 2;
const _face = new THREE.Vector3();
const _right = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _m4 = new THREE.Matrix4();
const _up = new THREE.Vector3();
const _faceT = new THREE.Vector3();
const _impact = new THREE.Vector3();
const _rel = new THREE.Vector3();
const _closest = new THREE.Vector3();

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
      groundVel: 0,
      target: null,
      targetDir: dir.clone(),
      timer: 0,
      carry: null,
      carryItem: null,
      placeTimer: 0,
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
        slack: 0, // 软趴趴进度：0 紧绷乱甩 → 1 瘫软
        slammed: false, // 是否已经摔砸落地（首次触地拍开四肢）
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

  /**
   * 技能命中：只有真正被打到的小人才切入布偶状态（不扣血、不死亡）。
   * hitAngle 由 SkillSystem 按技能实际形变范围广播；演示直调时回退到拳击范围。
   */
  onImpact(dir, power = 1, skill = null, hitAngle = null) {
    if (!dir) return 0;
    const p = clamp(Number(power) || 1, 0.2, 1);
    const cfg = skill && SKILLS[skill];
    const reach = Number.isFinite(hitAngle)
      ? hitAngle
      : cfg
        ? cfg.radius * 1.25
        : SKILLS.punch.radius * 1.25;

    // 命中点取真实地表，3D 距离判定：空挥不会波及附近小人，飞在空中的也不会被地面技能打到
    const planet = this._planet;
    const surfaceR =
      planet && typeof planet.surfaceRadius === 'function'
        ? planet.surfaceRadius(dir)
        : MINION_FLIGHT.ground;
    _impact.copy(dir).normalize().multiplyScalar(surfaceR);

    let hits = 0;
    for (const m of this.minions) {
      if (m.state === 'ragdoll') continue;
      _rel.subVectors(_impact, m.group.position);
      // 小人身体约 0.11R 高：取脚到头顶这段到命中点的最近距离
      const along = clamp(_rel.dot(m.dir), 0, 0.11);
      _closest.copy(m.group.position).addScaledVector(m.dir, along);
      if (_closest.distanceTo(_impact) > reach) continue;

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
      m.rag.slack = 0;
      m.rag.slammed = false;
      // 活动布娃娃：给身体注入真实角速度，飞出去会连续翻滚；四肢随机相位各自甩
      impactPhysics(m.rig.physics, p);
      // 四肢随机旋转：给每条肢体的摆锤注入随机初速，飞出去手脚乱甩而不是摊成大字
      const limbs = m.rig.physics?.limbs;
      if (limbs) {
        for (const key of ['armL', 'armR', 'legL', 'legR']) {
          const L = limbs[key];
          if (L) {
            L.vx += (Math.random() * 2 - 1) * 5.5 * p;
            L.vz += (Math.random() * 2 - 1) * 4.5 * p;
          }
        }
      }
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

  /** 落地速度 → 地表反馈事件；慢速贴合不报，避免走路一直闪 */
  reportSurfaceImpact(dir, speed, bus) {
    if (!bus || !dir || !(speed >= IMPACT_FEEDBACK.minionMinSpeed)) return;
    const power = clamp(speed / IMPACT_FEEDBACK.minionRefSpeed, 0.18, 1);
    bus.emit('surfaceImpact', {
      dir: dir.clone().normalize(),
      power,
      kind: 'minion',
      speed,
    });
  }

  update(dt, fragments, planet, craters, ledger, bus, ecology) {
    this._planet = planet;
    // 6.5 契约：技能命中通过总线广播，小人模块自行订阅（不占 Game.js）
    if (bus !== this._bus) {
      this._bus = bus;
      bus.on('impact', ({ dir, power, skill, hitAngle }) =>
        this.onImpact(dir, power, skill, hitAngle),
      );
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
      if (m.placeTimer > 0) m.placeTimer -= dt;

      // 真实地表高度：堆叠/挖掘/squash 都会即时反映到小人脚下
      const ground =
        planet && typeof planet.surfaceRadius === 'function'
          ? planet.surfaceRadius(m.dir)
          : MINION_FLIGHT.ground;
      m.ground = ground;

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
          if (!m.repairSpot) m.repairSpot = this._repairSpot(crater);
          m.targetDir.copy(m.repairSpot);
          if (m.dir.angleTo(m.targetDir) < 0.045) {
            // 这块土真正放进被挖掉的位置：只抬升它自己的 footprint，并留下实体土块
            const item = m.carryItem;
            const spot = m.repairSpot.clone();
            this._placeRepair(spot, crater, item, planet, fragments);
            if (crater.depth <= CRATER_FILL.minDepth * PLANET_RADIUS) {
              const idx = craters.indexOf(crater);
              if (idx >= 0) craters.splice(idx, 1);
            }
            ledger.place(m.carryItem?.mass ?? 1);
            bus.emit('repair', { dir: spot });
            this.detachCarry(m);
            m.carryItem = null;
            m.repairSpot = null;
            m.squashHold = 0.14;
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
          this.tickRagdoll(m, dt, ground);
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
        const ev = this.flight.step(m, dt, tp, planet);
        if (ev === 'grab') {
          this.collect(m, fragments, ledger, bus, craters);
        } else if (ev === 'land') {
          this.reportSurfaceImpact(m.dir, m.air.impactSpeed || 0, bus);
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

      if (!m.air.active) {
        // 按移动后的方向再取一次地表：走上凸块立即贴合，地面被挖掉则自由落体
        const g =
          planet && typeof planet.surfaceRadius === 'function'
            ? planet.surfaceRadius(m.dir)
            : MINION_FLIGHT.ground;
        m.ground = g;
        if (m.state !== 'ragdoll') {
          if (m.radius > g + 0.001) {
            m.groundVel -= MINION_FLIGHT.gravity * dt;
            m.radius += m.groundVel * dt;
            if (m.radius <= g) {
              const hit = -m.groundVel;
              m.radius = g;
              if (hit > 0.25) m.squashHold = 0.12;
              this.reportSurfaceImpact(m.dir, hit, bus);
              m.groundVel = 0;
            }
          } else {
            m.radius = g;
            m.groundVel = 0;
          }
        } else if (m.radius < g) {
          m.radius = g;
          m.rag.hop = 0;
        }
      }

      this.updateFace(m, dt);
      applyPose(m.rig, poseFor(m), dt);
      this.place(m, planet);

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

  tickRagdoll(m, dt, ground = MINION_FLIGHT.ground) {
    m.rag.timer -= dt;
    // 软趴趴：倒地越久越瘫软，四肢摆幅由 poseFor 按 slack 收敛
    m.rag.slack = clamp(1 - m.rag.timer / MINION_RAGDOLL.slackTime, 0, 1);
    m.rag.flail += m.rag.spin * dt;
    m.rag.spin *= Math.exp(-0.45 * dt);

    if (!m.air.active) {
      // 切向滑行：被打飞后沿球面漂一段，再被阻尼收住
      if (m.rag.vel.lengthSq() > 1e-6) {
        m.dir.addScaledVector(m.rag.vel, dt).normalize();
        m.rag.vel.multiplyScalar(Math.exp(-1.35 * dt));
      }

      // 径向弹跳：离地 → 落地 → 衰减弹几下；落地高度取当前真实地表
      if (m.rag.hop !== 0 || m.radius > ground) {
        m.rag.hop -= MINION_FLIGHT.gravity * dt;
        m.radius += m.rag.hop * dt;
        if (m.radius <= ground) {
          m.radius = ground;
          const impactSpeed = -m.rag.hop;
          this.reportSurfaceImpact(m.dir, impactSpeed, this._bus);
          if (!m.rag.slammed && impactSpeed > 0.15) {
            // 首次摔砸落地：像一坨软胶拍在地上 —— 四肢向外拍开、身体压扁、翻滚骤停
            m.rag.slammed = true;
            m.squashHold = 0.32;
            m.rag.flail += MINION_RAGDOLL.slam; // 四肢瞬间拍开
            m.rag.spin *= 0.35; // 摔住，翻滚基本停下
            const limbs = m.rig.physics?.limbs;
            if (limbs) {
              for (const key of ['armL', 'armR']) {
                const L = limbs[key];
                if (L) { L.vx += 2.5 * (key === 'armL' ? -1 : 1); L.vz += (Math.random()*2-1)*2; }
              }
            }
          } else if (m.rag.bounces > 0 && impactSpeed > 0.1) {
            m.rag.bounces--;
            m.rag.hop = impactSpeed * MINION_RAGDOLL.bounce;
            m.rag.vel.multiplyScalar(0.7);
            m.squashHold = Math.max(m.squashHold, 0.14);
            m.rag.spin += (Math.random() * 2 - 1) * MINION_RAGDOLL.wobble;
            m.rag.flail += MINION_RAGDOLL.wobble * 0.6;
          } else {
            m.rag.hop = 0;
          }
        }
      } else if (m.radius < ground) {
        m.radius = ground;
        m.rag.hop = 0;
      }
    }

    if (m.rag.timer <= 0 && !m.air.active && m.radius <= ground + 1e-4) {
      m.state = 'getup';
      m.timer = MINION_RAGDOLL.getup;
    }
  }

  collect(m, fragments, ledger, bus, craters) {
    const f = m.target;
    if (!f || f.dead) return;
    // 按质量记账：这块土多重，carrying 池就加多少（与爆炸/挖掘扣掉的体积同一单位）
    const mass = Math.max(1e-4, f.mass ?? 1);
    fragments.remove(f);
    ledger.pick(mass);
    bus.emit('recover', { dir: m.dir.clone() });
    m.target = null;
    m.state = 'carry';
    // 保存被抓碎片的尺寸/几何/材质，放下时原样放回，不再变成统一大小的假石头
    m.carryItem = {
      size: f.size,
      geometry: f.mesh.geometry,
      material: f.mesh.material,
      scale: f.mesh.scale.clone(),
      mass,
    };
    this.attachCarry(m);
    const crater = this.nearestCrater(m, craters);
    m.repairSpot = crater ? this._repairSpot(crater) : null;
    m.targetDir.copy(m.repairSpot || m.dir);
    if (m.air.active) m.air.phase = 'down';
  }

  dropCarry(m, fragments, ledger) {
    if (!m.carry) return;
    const item = m.carryItem;
    const mass = Math.max(1e-4, item?.mass ?? 1);
    this.detachCarry(m);
    m.carryItem = null;
    ledger.drop(mass);
    // 放下：把原碎石放在身体前方的真实地表上（静止实体、大小颜色不变、立刻可再捡）
    if (fragments && item) {
      const dropDir = m.dir.clone().addScaledVector(m.faceDir, 0.012).normalize();
      fragments.placeAt(dropDir, item.size, item.geometry, item.material, this._planet, item.scale, { mass });
    }
    // 放置动作：短暂蹲下、手往前送，再起身
    m.placeTimer = 0.45;
  }

  move(m, dt) {
    const angle = m.dir.angleTo(m.targetDir);
    if (angle < 0.002) return;
    // 负载：背上土块越重走得越慢（1/(1+0.35·mass)），空手全速、重块明显吃力
    const load = m.carryItem ? 1 / (1 + 0.35 * Math.max(0.05, m.carryItem.mass ?? 1)) : 1;
    const step = Math.min(angle, MINION_SPEED * load * dt);
    m.dir.lerp(m.targetDir, step / angle).normalize();
    // 步态按实际位移推进：慢速时步频同步变慢，脚不滑行
    m.walkPhase += step * 50;
  }

  place(m, planet = this._planet) {
    // 局部 +Y → 地表法线，局部 +Z → 朝向（切向）；脚踩形变后的真实表面，坡度大时身体跟着倾斜
    _up.copy(m.dir);
    if (planet && !m.air.active && typeof planet.surfaceNormal === 'function') {
      _up.copy(planet.surfaceNormal(m.dir));
    }
    _faceT.copy(m.faceDir).addScaledVector(_up, -m.faceDir.dot(_up));
    if (_faceT.lengthSq() < 1e-8) tangentOf(_up, _faceT);
    _faceT.normalize();
    _right.crossVectors(_up, _faceT);
    if (_right.lengthSq() < 1e-8) tangentOf(_up, _faceT);
    _right.crossVectors(_up, _faceT).normalize();
    _fwd.crossVectors(_right, _up).normalize();
    _m4.makeBasis(_right, _up, _fwd);
    m.group.quaternion.setFromRotationMatrix(_m4);
    m.group.position.copy(m.dir).multiplyScalar(m.radius);
  }

  trimPopulation(fragments, ledger) {
    while (this.pendingRemove > 0 && this.minions.length > 1) {
      const m = this.minions.pop();
      if (m.target) m.target.claimed = false;
      if (m.task) m.task.claimed = false;
      if (m.carry) {
        ledger.drop(Math.max(1e-4, m.carryItem?.mass ?? 1));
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

  /** 给这只小人分配坑内一个具体落点：黄金角螺旋铺开，避免都堆在坑心造成一圈圈抬升 */
  _repairSpot(crater) {
    const i = crater.fillCount || 0;
    crater.fillCount = i + 1;
    const turn = i * 2.399963;
    const frac = Math.sqrt(((i % 16) + 0.5) / 16) * 0.72;
    const d = crater.dir.clone();
    tangentOf(d, _right);
    _fwd.crossVectors(d, _right).normalize();
    d.addScaledVector(_right, Math.cos(turn) * frac * crater.radius)
      .addScaledVector(_fwd, Math.sin(turn) * frac * crater.radius)
      .normalize();
    return d;
  }

  /** 把一块土就地填进坑里：只抬升这块土 footprint 大小的一小块地表，并留下实体土块 */
  _placeRepair(spot, crater, item, planet, fragments) {
    const base = item?.size ?? PLANET_RADIUS * 0.05;
    const s = item?.scale || new THREE.Vector3(base, base * 0.8, base);
    const mass = Math.max(1e-6, item?.mass ?? 1);
    // 守恒：这块土代表的土方(R³) = 质量 / 每R³坑的粘土数 × clamp补偿。
    // 与碎块几何体积脱钩——几何只是外观，质量才是挖/搬/填三处共用的账。
    const soilVolume = (mass / EJECTA.massPerR3) * CRATER_FILL.massToSoil;
    const footprint = Math.max(s.x, s.z);
    // 只影响这块土附近的坑面，不再用整坑半径做一个大穹顶；
    // 但 footprint 要接近坑的核心半径，否则一块土只碰到坑的一小点。
    const reach = clamp(
      (footprint / PLANET_RADIUS) * 2.2,
      Math.max(0.004, crater.radius * 0.55),
      Math.max(0.012, crater.radius * 1.3),
    );
    // Planet.deform 内部把 reach 放大 2.8 倍且用 cos² 衰减，实际有效面积
    // = π(R·reach)² × deformAreaK。用错面积会把抬升量放大约 2.3 倍 → 尖刺。
    const localArea = Math.PI * Math.pow(PLANET_RADIUS * reach, 2) * CRATER_FILL.deformAreaK;
    const craterArea = Math.PI * Math.pow(PLANET_RADIUS * crater.radius * 2.8, 2) * CRATER_FILL.deformAreaK;
    const addedVolume = soilVolume;
    // 坑壁越靠边越浅：按 deform 的 smooth 衰减算该落点的实际剩余深度，避免填出鼓包
    const a = spot.angleTo(crater.dir);
    const t = clamp(a / Math.max(0.001, crater.radius * 2.8), 0, 1);
    if (!(crater.initialDepth > 0)) crater.initialDepth = crater.depth;
    const localDepth = crater.initialDepth * Math.pow(Math.cos(t * Math.PI * 0.5), 2);
    // 单块抬升封顶：不超过坑局部深度，也不超过星球半径的 1.5%，杜绝细长尖刺。
    const fill = clamp(
      Math.min(addedVolume / localArea, localDepth),
      PLANET_RADIUS * 0.0005,
      Math.min(localDepth, PLANET_RADIUS * 0.015),
    );
    if (planet && typeof planet.deform === 'function') planet.deform(spot, reach, fill);
    // 坑的剩余深度按这块土实际抬起的体积扣，深坑仍然要很多趟
    crater.depth -= (fill * localArea) / craterArea;
    if (fragments && typeof fragments.placeAt === 'function' && item) {
      // 土块半嵌在新补好的地表里，成为修复的一部分；标记已归属，小人不会立刻又搬走
      fragments.placeAt(spot, item.size, item.geometry, item.material, planet, item.scale, {
        embed: 0.35,
        claimed: true,
        repaired: true,
        mass: item.mass ?? 1,
      });
    }
    return fill;
  }

  /** 一块土按体积换算成可填的深度；最多填掉坑深的一部分，保证“慢慢搬” */
  _fillDepth(item, crater) {
    const s = item?.scale;
    const volume = s
      ? (4 / 3) * Math.PI * s.x * s.y * s.z
      : Math.pow(item?.size ?? PLANET_RADIUS * 0.05, 3);
    // Planet.deform 的实际作用半径是 angle*2.8
    const area = Math.PI * Math.pow(PLANET_RADIUS * crater.radius * 2.8, 2);
    const soilVolume = (Math.max(1e-6, item?.mass ?? 1) / EJECTA.massPerR3) * CRATER_FILL.massToSoil;
    const raw = soilVolume / (area * CRATER_FILL.deformAreaK);
    return clamp(
      Math.min(raw, crater.depth * CRATER_FILL.maxFraction),
      PLANET_RADIUS * 0.0005,
      Math.min(crater.depth, PLANET_RADIUS * 0.015),
    );
  }

  nearestCrater(m, craters) {
    let best = null;
    let bestScore = Infinity;
    for (const c of craters) {
      const a = m.dir.angleTo(c.dir);
      // 深的坑加分，小人优先修真正被破坏得厉害的地方
      const score = a - Math.min(0.2, (c.depth / PLANET_RADIUS) * 0.35);
      if (score < bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return best;
  }

  attachCarry(m) {
    if (m.carry) return;
    // 把保存的原碎片信息传给 Rig，抱着时保持真实尺寸/颜色
    const fragment = m.carryItem
      ? { mesh: { geometry: m.carryItem.geometry, material: m.carryItem.material, scale: m.carryItem.scale } }
      : null;
    m.carry = attachCarry(m.rig, fragment);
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
      m.carryItem = null;
      m.placeTimer = 0;
      m.state = 'idle';
      m.pose = 'idle';
      m.groundVel = 0;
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
      m.rag.slack = 0;
      m.rag.slammed = false;
      m.walkPhase = Math.random() * TAU;
      m.swaySeed = Math.random() * TAU;
      m.dir.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize();
      m.radius =
        this._planet && typeof this._planet.surfaceRadius === 'function'
          ? this._planet.surfaceRadius(m.dir)
          : MINION_FLIGHT.ground;
      m.targetDir.copy(m.dir);
      tangentOf(m.dir, m.faceDir);
      resetRig(m.rig);
      this.place(m);
    }
  }
}
