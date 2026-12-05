import * as THREE from 'three';
import { MINION_PHYSICS as P } from '../core/config.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/**
 * 轻量活动布娃娃 —— HFF（Human: Fall Flat）风格的物理注入层。
 *
 * 设计原则：不替换 MinionRig / MinionPoses / MinionSystem 的架构，
 * 只在姿态积分前后注入三件事：
 *   1. 身体角速度积分 —— 被击飞时真翻滚（原来只是 sin 摆到固定倾角，根本不转）
 *   2. tonus 可变张力 —— 关节刚度随张力连续变化（橡胶感的核心）
 *   3. 力矩伺服限幅 —— 关节追不上目标就滞后/过冲，不再瞬间到位
 *
 * 四肢摆动的相位由身体角速度驱动（flailPhase），所以是"被身体带着甩"，
 * 而不是原来各关节独立乱抖。
 */
export function createPhysics() {
  return {
    angVel: new THREE.Vector3(), // 身体角速度 (rad/s)，局部 x=lean y=yaw z=roll
    spin: new THREE.Vector3(),   // 累积身体角度，可转多圈
    flailPhase: 0,               // 由角速度驱动的四肢甩动相位
    tonus: 1,                    // 当前张力 0..1
    targetTonus: 1,
    wasRolling: false,
    // 四肢重力摆：每条肢体的前后摆 x / 左右摆 z 及其角速度
    limbs: {
      al: { x: 0.12, z: -0.10, vx: 0, vz: 0 },
      ar: { x: 0.12, z: 0.10, vx: 0, vz: 0 },
      ll: { x: 0, z: -0.03, vx: 0, vz: 0 },
      lr: { x: 0, z: 0.03, vx: 0, vz: 0 },
    },
    // 身体上一帧位置，用来算惯性加速度（身体动 → 四肢被甩）
    prevBody: new THREE.Vector3(),
    bodyVel: new THREE.Vector3(),
    limbSeed: Math.random() * 100,
  };
}

/** 受击注入：给身体真实角速度 + 张力骤降 */
export function impactPhysics(phys, power = 1) {
  const s = clamp(Number(power) || 1, 0.2, 1);
  const base = P.tumble * s;
  phys.angVel.set(
    (Math.random() * 2 - 1) * base,
    (Math.random() * 2 - 1) * base * 0.5,
    (Math.random() * 2 - 1) * base,
  );
  // 保证至少有一个轴明显旋转，避免"被击飞却完全不转"
  if (phys.angVel.lengthSq() < base * base * 0.09) {
    phys.angVel.x = (Math.random() < 0.5 ? -1 : 1) * base * 0.75;
  }
  phys.targetTonus = P.hitTonus;
  phys.wasRolling = false;
}

/**
 * 每帧步进，由 MinionRig.applyPose 调用。
 * targets 需带 state / ragSlack / stateTimer / flying。
 * 返回本帧身体角度（翻滚中用物理角覆盖 sin 目标）+ 关节倍率输入。
 */
export function stepPhysics(phys, targets, dt) {
  const k = Math.min(dt, 0.04);
  const st = targets.state;
  const ragdoll = st === 'ragdoll';

  // ---- 张力 tonus：站立绷紧 → 受击骤降 → 倒地瘫软 → 爬起回升 ----
  if (ragdoll) {
    const slack = clamp(targets.ragSlack || 0, 0, 1);
    phys.targetTonus = P.hitTonus * (1 - slack) + P.limpTonus * slack;
  } else if (st === 'getup') {
    const t = clamp((targets.stateTimer || 0) / P.getupTime, 0, 1);
    phys.targetTonus = P.limpTonus + (1 - P.limpTonus) * (1 - t);
  } else if (targets.flying) {
    phys.targetTonus = P.airTonus;
  } else {
    phys.targetTonus = 1;
  }
  const rate = phys.targetTonus > phys.tonus ? P.tonusRise : P.tonusFall;
  phys.tonus += (phys.targetTonus - phys.tonus) * (1 - Math.exp(-rate * k));

  // ---- 身体旋转：角速度积分真翻滚 ----
  if (ragdoll) {
    if (!phys.wasRolling) {
      // 从当前站立姿态平滑接管，避免受击瞬间角度跳变
      phys.spin.set(targets.lean || 0, targets.yaw || 0, targets.roll || 0);
      phys.flailPhase = 0;
    }
    phys.spin.addScaledVector(phys.angVel, k);
    phys.angVel.multiplyScalar(Math.exp(-P.airDrag * k));
    // 四肢相位由身体转速驱动 —— 身体翻得快，四肢甩得凶
    phys.flailPhase += phys.angVel.length() * k * P.flailGain;
  } else {
    // 落地/爬起：角速度快速衰减，身体角度软扶正
    phys.angVel.multiplyScalar(Math.exp(-P.landDrag * k));
    const upright = 1 - Math.exp(-P.upright * k * (0.35 + 0.65 * phys.tonus));
    phys.spin.multiplyScalar(1 - upright);
  }
  phys.wasRolling = ragdoll;

  // ---- 四肢重力摆：空闲时像软胶一样自然垂下，身体一动就被惯性甩 ----
  const limbBlend = stepLimbs(phys, targets, k, ragdoll);

  const rolling = ragdoll || phys.spin.lengthSq() > 1e-4;
  return {
    lean: rolling ? phys.spin.x : targets.lean,
    yaw: rolling ? phys.spin.y : (targets.yaw || 0),
    roll: rolling ? phys.spin.z : targets.roll,
    rolling,
    tonus: phys.tonus,
    flailPhase: phys.flailPhase,
    limbs: phys.limbs,
    limbBlend,
  };
}

/**
 * 四肢重力摆（HFF 风格"软趴趴"的核心）。
 *
 * 每个肢体是一个受重力回复 + 阻尼的摆：
 *   - 空闲(idle/站立)：摆向自然下垂角，并叠加低频微扰让它持续活着
 *   - 身体倾斜/转向变化 → 算角加速度 → 反向甩给四肢（惯性）
 *   - 走路/搬运/飞行/受击：弱化摆，交给姿态层驱动（避免破坏步态和击飞）
 *
 * 返回时直接写回 phys.limbs，applyPose 用它覆盖四肢目标角。
 */
function stepLimbs(phys, targets, k, ragdoll) {
  const st = targets.state;
  // 摆接管程度：站立/空闲完全接管(1)；搬运半接管(0.5)；
  // 行走/受击/飞行/爬起不接管(0)，交还姿态层驱动，避免破坏步态与击飞
  const idle = !ragdoll && st !== 'getup' && !targets.flying && !targets.walking;
  const carrying = !!targets.carrying;
  const blend = idle ? 1 : (carrying ? 0.5 : 0);
  const free = idle;
  const damp = Math.exp(-P.limbDamp * k);
  const g = P.limbGravity;
  const t = (phys.limbT = (phys.limbT || 0) + k);

  // 身体倾斜的角速度/角加速度 → 四肢惯性甩动源
  const body = {
    x: targets.lean || 0,
    y: (targets.yaw || 0),
    z: targets.roll || 0,
  };
  const ax = (body.x - phys.prevBody.x) / Math.max(k, 1e-4);
  const ay = (body.y - phys.prevBody.y) / Math.max(k, 1e-4);
  const az = (body.z - phys.prevBody.z) / Math.max(k, 1e-4);
  // 平滑身体角速度，避免差分噪声直接进摆
  phys.bodyVel.x += (ax - phys.bodyVel.x) * 0.25;
  phys.bodyVel.y += (ay - phys.bodyVel.y) * 0.25;
  phys.bodyVel.z += (az - phys.bodyVel.z) * 0.25;
  phys.prevBody.set(body.x, body.y, body.z);

  const inertia = P.limbInertia * (free ? 1 : 0.25);
  // 身体前倾(x) → 手臂/腿向后甩；身体侧倾(z) → 左右摆
  const driveX = -phys.bodyVel.x * inertia;
  const driveZ = -phys.bodyVel.z * inertia * 0.8 - phys.bodyVel.y * inertia * 0.25;

  for (const key of ['al', 'ar', 'll', 'lr']) {
    const L = phys.limbs[key];
    const isArm = key[0] === 'a';
    const side = key[1] === 'l' ? -1 : 1;
    const restX = isArm ? 0.12 : 0;
    const restZ = side * (isArm ? P.limbArmRest : P.limbLegRest);

    // 低频微扰：直接偏移"下垂目标角"，幅度用很小的弧度值，重力自然压住
    const ph = phys.limbSeed + (isArm ? 0 : 2.1) + (side < 0 ? 0 : 1.3);
    // 手臂晃得明显，腿更稳（只是轻微重心转移），避免原地乱踢
    const idleAmp = (free ? 0.16 : 0.03) * (isArm ? 1 : 0.3);
    const wobbleX = Math.sin(t * 1.7 + ph) * idleAmp;
    const wobbleZ = Math.sin(t * 1.15 + ph * 1.4) * idleAmp * 0.75;

    // 重力把摆拉回自然下垂角（软胶：低刚度 + 欠阻尼 → 晃晃悠悠）
    L.vx += (-(L.x - restX - wobbleX) * g + driveX * (isArm ? 1 : 0.4)) * k;
    L.vz += (-(L.z - restZ - wobbleZ) * g + driveZ * (isArm ? 1 : 0.4)) * k;
    L.vx *= damp;
    L.vz *= damp;
    L.x += L.vx * k;
    L.z += L.vz * k;
    // 限位：软胶也会甩，但不至于转圈
    L.x = clamp(L.x, -0.85, 0.85);
    L.z = clamp(L.z, -0.6, 0.6);
  }
  return blend;
}

/** 关节倍率：软度 + 张力共同决定刚度/阻尼，低张力时限速（力矩伺服近似） */
export function jointScale(phys, soft) {
  if (!phys) return { stiff: 1, damp: 1, limit: false, maxVel: 0 };
  return {
    stiff: (1 - soft * (1 - P.softStiff)) * (0.45 + 0.55 * phys.tonus),
    damp: 1 - soft * (1 - P.softDamp),
    limit: soft > 0 || phys.tonus < 0.85,
    maxVel: P.maxServo * (0.3 + 0.7 * phys.tonus),
  };
}

export function resetPhysics(phys) {
  phys.angVel.set(0, 0, 0);
  phys.spin.set(0, 0, 0);
  phys.flailPhase = 0;
  phys.tonus = 1;
  phys.targetTonus = 1;
  phys.wasRolling = false;
  phys.limbs.al = { x: 0.12, z: -0.10, vx: 0, vz: 0 };
  phys.limbs.ar = { x: 0.12, z: 0.10, vx: 0, vz: 0 };
  phys.limbs.ll = { x: 0, z: -0.03, vx: 0, vz: 0 };
  phys.limbs.lr = { x: 0, z: 0.03, vx: 0, vz: 0 };
  phys.prevBody.set(0, 0, 0);
  phys.bodyVel.set(0, 0, 0);
}
