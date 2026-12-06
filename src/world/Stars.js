import * as THREE from 'three';

/**
 * 深空背景：一张程序化渐变贴图（无外部资源），比纯色背景多一层纵深感。
 * 上深蓝下近黑 + 左上一个很淡的青色光晕，和星球边缘的冷色大气呼应。
 */
export function createBackdrop() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d');
  const base = ctx.createLinearGradient(0, 0, 0, canvas.height);
  base.addColorStop(0, '#0a1324');
  base.addColorStop(0.55, '#060a14');
  base.addColorStop(1, '#02040a');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const haze = ctx.createRadialGradient(
    canvas.width * 0.32,
    canvas.height * 0.28,
    0,
    canvas.width * 0.32,
    canvas.height * 0.28,
    canvas.width * 0.62,
  );
  haze.addColorStop(0, 'rgba(70, 110, 180, 0.16)');
  haze.addColorStop(0.5, 'rgba(60, 80, 140, 0.05)');
  haze.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = haze;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

/** 背景星点 */
export function createStars() {
  const count = 2000;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const v = new THREE.Vector3();

  for (let i = 0; i < count; i++) {
    const r = 40 + Math.random() * 40;
    v.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1)
      .normalize()
      .multiplyScalar(r);
    positions[i * 3] = v.x;
    positions[i * 3 + 1] = v.y;
    positions[i * 3 + 2] = v.z;

    const warm = Math.random() > 0.82;
    const c = new THREE.Color(warm ? '#ffe1c2' : '#cfe3ff');
    c.multiplyScalar(0.55 + Math.random() * 0.45);
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.PointsMaterial({
    size: 0.38,
    sizeAttenuation: true,
    vertexColors: true,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
  });

  return new THREE.Points(geo, mat);
}
