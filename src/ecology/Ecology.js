import * as THREE from 'three';
import { ECO_PER_REPAIR, ECO_TICK } from '../core/config.js';

const UP = new THREE.Vector3(0, 1, 0);

const FARM_FROM = 12;
const HOUSE_FROM = 25;
const RIVER_FROM = 35;
const MAX_FARMS = 6;
const MAX_HOUSES = 3;
const MAX_TREES = 40;

/** 生态演替：修复推高生态值，树木自然生长，田与房子由小人建造，高处涌出河流 */
export class Ecology {
  constructor(bus) {
    this.bus = bus;
    this.group = new THREE.Group();
    this.value = 0;
    this.trees = [];
    this.farms = [];
    this.houses = [];
    this.river = null;
    this.tasks = [];
    this.acc = 0;
    this.time = 0;

    this.coneGeo = new THREE.ConeGeometry(0.026, 0.07, 6);
    this.trunkGeo = new THREE.CylinderGeometry(0.005, 0.006, 0.02, 5);
    this.leafMat = new THREE.MeshStandardMaterial({ color: '#5fa866', roughness: 0.8, flatShading: true });
    this.trunkMat = new THREE.MeshStandardMaterial({ color: '#7a5636', roughness: 0.9 });

    this.soilMat = new THREE.MeshStandardMaterial({ color: '#8a5a3b', roughness: 1 });
    this.cropMat = new THREE.MeshStandardMaterial({ color: '#86b04c', roughness: 0.85, flatShading: true });
    this.wallMat = new THREE.MeshStandardMaterial({ color: '#eadcc4', roughness: 0.8 });
    this.roofMat = new THREE.MeshStandardMaterial({ color: '#c26a4a', roughness: 0.85, flatShading: true });
    this.waterMat = new THREE.MeshPhysicalMaterial({
      color: '#4ea8de',
      roughness: 0.12,
      metalness: 0,
      clearcoat: 1,
      transparent: true,
      opacity: 0.82,
      side: THREE.DoubleSide,
    });

    bus.on('repair', () => {
      this.value = Math.min(100, this.value + ECO_PER_REPAIR);
      this.grow();
      this.bus.emit('eco', { value: this.value });
    });
  }

  update(dt) {
    this.time += dt;

    for (const m of this.farms) this.pose(m);
    for (const m of this.houses) this.pose(m);

    if (this.river && this.value > RIVER_FROM) {
      const expand = 1 + Math.min(0.35, (this.value - RIVER_FROM) / 180);
      const grow = Math.min(1, (this.time - this.river.userData.born) / 2.4);
      this.river.scale.setScalar(expand * (0.45 + 0.55 * grow));
    }

    this.acc += dt;
    if (this.acc >= ECO_TICK) {
      this.acc = 0;
      this.grow();
      this.bus.emit('eco', { value: this.value });
    }
  }

  /** 按生态值滚动生成树木与建造任务 */
  grow() {
    if (this.value >= 20) {
      const target = Math.min(MAX_TREES, Math.floor((this.value - 20) / 8) + 1);
      while (this.trees.length < target) this.addTree();
    }

    if (this.value >= FARM_FROM) {
      const target = Math.min(MAX_FARMS, Math.floor((this.value - FARM_FROM) / 10) + 1);
      while (this.farms.length + this.countTasks('farm') < target) this.queueTask('farm');
    }

    if (this.value >= HOUSE_FROM) {
      const target = Math.min(MAX_HOUSES, Math.floor((this.value - HOUSE_FROM) / 22) + 1);
      while (this.houses.length + this.countTasks('house') < target) this.queueTask('house');
    }

    if (this.value >= RIVER_FROM && !this.river && !this.countTasks('river')) this.queueTask('river');
  }

  countTasks(kind) {
    return this.tasks.reduce((n, t) => (t.kind === kind ? n + 1 : n), 0);
  }

  /** 派一个建造任务给小人 */
  queueTask(kind) {
    this.tasks.push({ kind, dir: randomDir(), claimed: false });
  }

  /** 小人就近接单，没有则返回 null */
  takeTask(fromDir, maxAngle = 1.4) {
    let best = null;
    let bestAngle = maxAngle;
    for (const t of this.tasks) {
      if (t.claimed) continue;
      const a = fromDir.angleTo(t.dir);
      if (a < bestAngle) {
        bestAngle = a;
        best = t;
      }
    }
    if (best) best.claimed = true;
    return best;
  }

  /** 小人走到位置后落成 */
  complete(task) {
    const idx = this.tasks.indexOf(task);
    if (idx >= 0) this.tasks.splice(idx, 1);

    if (task.kind === 'farm') {
      const farm = this.createFarm();
      this.attach(farm, task.dir, 0.004);
      this.farms.push(farm);
    } else if (task.kind === 'house') {
      const house = this.createHouse();
      this.attach(house, task.dir, 0.002);
      this.houses.push(house);
    } else if (task.kind === 'river') {
      this.createRiver();
    }

    this.bus.emit('build', { kind: task.kind });
  }

  addTree() {
    const tree = new THREE.Group();
    const trunk = new THREE.Mesh(this.trunkGeo, this.trunkMat);
    trunk.position.y = 0.01;
    const leaves = new THREE.Mesh(this.coneGeo, this.leafMat);
    leaves.position.y = 0.05;
    tree.add(trunk, leaves);

    this.attach(tree, randomDir(), 0.008);
    tree.scale.setScalar(0.8 + Math.random() * 0.6);
    tree.userData.born = this.time;

    this.group.add(tree);
    this.trees.push(tree);
    this.bus.emit('build', { kind: 'tree' });
  }

  createFarm() {
    const g = new THREE.Group();
    const soil = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.004, 0.05), this.soilMat);
    g.add(soil);

    const cropGeo = new THREE.BoxGeometry(0.011, 0.007, 0.011);
    for (let x = -1; x <= 1; x++) {
      for (let z = -1; z <= 1; z++) {
        const crop = new THREE.Mesh(cropGeo, this.cropMat);
        crop.position.set(x * 0.015, 0.005, z * 0.015);
        g.add(crop);
      }
    }
    return g;
  }

  createHouse() {
    const g = new THREE.Group();
    const wall = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.04, 0.048), this.wallMat);
    wall.position.y = 0.02;
    const roof = new THREE.Mesh(new THREE.ConeGeometry(0.043, 0.034, 4), this.roofMat);
    roof.position.y = 0.056;
    roof.rotation.y = Math.PI / 4;
    g.add(wall, roof);
    return g;
  }

  createRiver() {
    const geo = new THREE.SphereGeometry(1.004, 64, 24, 1.15, 0.46, 0.98, 0.3);
    const river = new THREE.Mesh(geo, this.waterMat);
    river.userData.born = this.time;
    river.scale.setScalar(0.45);
    this.group.add(river);
    this.river = river;
  }

  attach(obj, dir, lift) {
    obj.position.copy(dir).multiplyScalar(1 + lift);
    obj.quaternion.setFromUnitVectors(UP, dir);
    obj.userData.born = this.time;
    obj.scale.setScalar(0.01);
    this.group.add(obj);
  }

  /** 落成动画：约 0.45 秒从 0.01 弹到 1 */
  pose(obj) {
    const k = Math.min(1, (this.time - (obj.userData.born || 0)) / 0.45);
    const e = 1 + 0.12 * Math.sin(Math.PI * k);
    obj.scale.setScalar(Math.max(0.01, k * e));
  }

  reset() {
    for (const t of this.trees) this.group.remove(t);
    for (const f of this.farms) this.group.remove(f);
    for (const h of this.houses) this.group.remove(h);
    if (this.river) this.group.remove(this.river);

    this.trees = [];
    this.farms = [];
    this.houses = [];
    this.river = null;
    this.tasks = [];
    this.value = 0;
    this.acc = 0;
    this.time = 0;
    this.bus.emit('eco', { value: 0 });
  }
}

function randomDir() {
  return new THREE.Vector3(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize();
}
