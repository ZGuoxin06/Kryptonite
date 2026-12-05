import * as THREE from 'three';
import { ECO_PER_REPAIR, ECO_TICK } from '../core/config.js';

/** 生态演替：修复推高生态值，跨过阈值后长出树木 */
export class Ecology {
  constructor(bus) {
    this.bus = bus;
    this.group = new THREE.Group();
    this.value = 0;
    this.trees = [];
    this.acc = 0;

    this.coneGeo = new THREE.ConeGeometry(0.026, 0.07, 6);
    this.trunkGeo = new THREE.CylinderGeometry(0.005, 0.006, 0.02, 5);
    this.leafMat = new THREE.MeshStandardMaterial({ color: '#5fa866', roughness: 0.8, flatShading: true });
    this.trunkMat = new THREE.MeshStandardMaterial({ color: '#7a5636', roughness: 0.9 });

    bus.on('repair', () => {
      this.value = Math.min(100, this.value + ECO_PER_REPAIR);
      this.grow();
      this.bus.emit('eco', { value: this.value });
    });
  }

  update(dt) {
    this.acc += dt;
    if (this.acc >= ECO_TICK) {
      this.acc = 0;
      this.grow();
      this.bus.emit('eco', { value: this.value });
    }
  }

  grow() {
    if (this.value < 20) return;
    const target = Math.min(40, Math.floor((this.value - 20) / 8) + 1);
    while (this.trees.length < target) this.addTree();
  }

  addTree() {
    const tree = new THREE.Group();
    const trunk = new THREE.Mesh(this.trunkGeo, this.trunkMat);
    trunk.position.y = 0.01;
    const leaves = new THREE.Mesh(this.coneGeo, this.leafMat);
    leaves.position.y = 0.05;
    tree.add(trunk, leaves);

    const dir = new THREE.Vector3(
      Math.random() * 2 - 1,
      Math.random() * 2 - 1,
      Math.random() * 2 - 1,
    ).normalize();

    tree.position.copy(dir).multiplyScalar(1.008);
    tree.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    tree.scale.setScalar(0.8 + Math.random() * 0.6);

    this.group.add(tree);
    this.trees.push(tree);
    this.bus.emit('build', { kind: 'tree' });
  }

  reset() {
    for (const t of this.trees) this.group.remove(t);
    this.trees = [];
    this.value = 0;
    this.acc = 0;
    this.bus.emit('eco', { value: 0 });
  }
}
