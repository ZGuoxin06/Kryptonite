import * as THREE from 'three';
import { GLTFLoader } from '../../vendor/GLTFLoader.js';
import { clone as cloneSkeleton } from '../../vendor/SkeletonUtils.js';

/**
 * W4 · 小人底模：KayKit Adventurers（CC0）Barbarian。
 * 只保留 6 个 SkinnedMesh（body/head/arms/legs），去掉武器/帽子/披风；
 * 采样 Unarmed_Idle 作为自然站姿，再把关键 FK 骨骼包进姿态 Group，
 * 让原有 MinionRig.applyPose 的肩/肘/髋/膝/头角度继续直接驱动。
 *
 * 材质由 MinionRig 传入（bodyMatCache），方便另一位同事继续调 QQ 橡胶质感；
 * 本文件不写材质参数。
 */

const MODEL_URL = new URL('../../assets/minions/kaykit-barbarian.glb', import.meta.url).href;
const TARGET_HEIGHT = 0.132;
const POSE_BONES = [
  ['head', 'head'],
  ['upperarm.l', 'shL'],
  ['lowerarm.l', 'elL'],
  ['upperarm.r', 'shR'],
  ['lowerarm.r', 'elR'],
  ['upperleg.l', 'hiL'],
  ['lowerleg.l', 'knL'],
  ['upperleg.r', 'hiR'],
  ['lowerleg.r', 'knR'],
];

let template = null;
let loadError = null;

function findBone(root, name) {
  let found = null;
  root.traverse((o) => {
    if (found) return;
    if ((o.isBone || o.type === 'Bone') && o.name && o.name.toLowerCase() === name.toLowerCase()) found = o;
  });
  return found;
}

function wrapBone(bone, poseName) {
  if (!bone) return null;
  const parent = bone.parent;
  if (!parent) return null;
  const g = new THREE.Group();
  g.name = `pose-${poseName}`;
  g.position.copy(bone.position);
  g.quaternion.copy(bone.quaternion);
  g.scale.copy(bone.scale);
  parent.add(g);
  parent.remove(bone);
  g.add(bone);
  bone.position.set(0, 0, 0);
  bone.quaternion.identity();
  bone.scale.set(1, 1, 1);
  g.userData.poseRest = [g.quaternion.x, g.quaternion.y, g.quaternion.z, g.quaternion.w];
  return g;
}

function prepareTemplate(gltf) {
  const root = gltf.scene;

  // 去掉所有非蒙皮的武器/帽子/披风/道具
  const accessories = [];
  root.traverse((o) => {
    if (o.isMesh && !o.isSkinnedMesh) accessories.push(o);
  });
  for (const o of accessories) {
    if (o.parent) o.parent.remove(o);
  }

  // 采一帧 Unarmed_Idle 作为自然站姿，避免 T-pose 伸手
  const idle = gltf.animations.find((a) => a.name === 'Unarmed_Idle') || gltf.animations.find((a) => a.name === 'Idle');
  if (idle) {
    const mixer = new THREE.AnimationMixer(root);
    const action = mixer.clipAction(idle);
    action.play();
    mixer.update(0.5);
    root.updateMatrixWorld(true);
  }

  const groups = {};
  for (const [boneName, poseName] of POSE_BONES) {
    groups[poseName] = wrapBone(findBone(root, boneName), poseName);
  }

  // 归一化到小人尺寸，脚底落在 y=0
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3();
  box.getSize(size);
  const scale = TARGET_HEIGHT / Math.max(0.0001, size.y);
  root.scale.setScalar(scale);
  root.updateMatrixWorld(true);
  const box2 = new THREE.Box3().setFromObject(root);
  const center = new THREE.Vector3();
  box2.getCenter(center);
  root.position.x -= center.x;
  root.position.z -= center.z;
  root.position.y -= box2.min.y;
  root.updateMatrixWorld(true);

  return {
    root,
    groups,
    source: 'KayKit Adventurers / Barbarian (CC0)',
  };
}

try {
  const gltf = await new GLTFLoader().loadAsync(MODEL_URL);
  template = prepareTemplate(gltf);
  console.info('[minion-model] loaded', template.source);
} catch (e) {
  loadError = e;
  console.error('[minion-model] load failed', e);
}

export function getMinionModel() {
  return template;
}

export function getMinionModelError() {
  return loadError;
}

export function createMinionModel(material) {
  if (!template) throw new Error('minion model not loaded: ' + (loadError?.message || 'unknown'));
  const root = cloneSkeleton(template.root);
  root.traverse((o) => {
    if (o.isMesh) o.material = material;
    if (o.isSkinnedMesh) o.frustumCulled = false;
  });

  const group = (name) => root.getObjectByName(`pose-${name}`);
  return {
    root,
    headPivot: group('head'),
    arms: [
      { root: group('shL'), elbow: group('elL') },
      { root: group('shR'), elbow: group('elR') },
    ],
    legs: [
      { root: group('hiL'), knee: group('knL') },
      { root: group('hiR'), knee: group('knR') },
    ],
  };
}
