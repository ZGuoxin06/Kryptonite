import * as THREE from 'three';
import { PLANET_RADIUS } from '../core/config.js';

/**
 * 真实地球表面外观（纯视觉层，不触碰任何物理/高度场逻辑）：
 *  - 昼面：Blue Marble 卫星影像（assets/earth/earth_day_2048.jpg），绘制到 canvas
 *    后替换粘土贴图。必须走 canvas：Planet.surfaceColorAt 依赖 map.image.getContext('2d')
 *    给碎片/小人取地表色。
 *  - 夜面：城市灯光纹理，按世界空间太阳方向沿晨昏线混合进自发光。
 *  - 云层：程序化球面噪声薄壳，缓慢漂移；拾取只针对 planet.mesh，不影响交互。
 * 挖开处的沉积层理 shader 原样保留（游戏反馈的一部分）。
 */

const DAY_URL = new URL('../../assets/earth/earth_day_4096.jpg', import.meta.url).href;
const NIGHT_URL = new URL('../../assets/earth/earth_night_4096.jpg', import.meta.url).href;
const NORMAL_URL = new URL('../../assets/earth/earth_normal_2048.jpg', import.meta.url).href;

// 与 Game.addLights 的主光 key 位置一致；world 旋转时世界法线随之转动，晨昏线自动正确
const SUN_DIR = new THREE.Vector3(-4.5, 4.5, 5.5).normalize();

/** 程序化云层：球面 3D 值噪声 FBM，经度无缝（与独立模型同一算法） */
export function createCloudTexture(w = 512, h = 256) {
  function hash3(ix, iy, iz) {
    let n = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 1440662683)) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    n = (n ^ (n >>> 16)) >>> 0;
    return n / 4294967295;
  }
  function noise3(x, y, z) {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    let fx = x - xi, fy = y - yi, fz = z - zi;
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz);
    const c000 = hash3(xi, yi, zi),     c100 = hash3(xi + 1, yi, zi);
    const c010 = hash3(xi, yi + 1, zi), c110 = hash3(xi + 1, yi + 1, zi);
    const c001 = hash3(xi, yi, zi + 1), c101 = hash3(xi + 1, yi, zi + 1);
    const c011 = hash3(xi, yi + 1, zi + 1), c111 = hash3(xi + 1, yi + 1, zi + 1);
    const x00 = c000 + (c100 - c000) * fx, x10 = c010 + (c110 - c010) * fx;
    const x01 = c001 + (c101 - c001) * fx, x11 = c011 + (c111 - c011) * fx;
    const y0 = x00 + (x10 - x00) * fy, y1 = x01 + (x11 - x01) * fy;
    return y0 + (y1 - y0) * fz;
  }
  function fbm(x, y, z, oct) {
    let s = 0, a = 0.5, f = 1;
    for (let o = 0; o < oct; o++) { s += a * noise3(x * f, y * f, z * f); f *= 2.03; a *= 0.5; }
    return s;
  }
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const d = img.data;
  const TAU = Math.PI * 2;
  for (let y = 0; y < h; y++) {
    const theta = ((y + 0.5) / h) * Math.PI;
    const st = Math.sin(theta), ct = Math.cos(theta);
    for (let x = 0; x < w; x++) {
      const phi = ((x + 0.5) / w) * TAU;
      const dx = st * Math.cos(phi), dy = ct, dz = st * Math.sin(phi);
      const px = dx * 2.5 + 3.1, py = dy * 2.5 + 7.7, pz = dz * 2.5 + 1.9;
      const warp = fbm(px * 1.7, py * 1.7, pz * 1.7, 3);
      let n = fbm(px + (warp - 0.5) * 1.5, py + (warp - 0.5) * 1.5, pz + (warp - 0.5) * 1.5, 4);
      n += 0.05 * Math.sin(dy * 8.0 + warp * 5.0);
      let c = (n - 0.55) / (0.75 - 0.55);
      c = c < 0 ? 0 : c > 1 ? 1 : c;
      c = c * c * (3 - 2 * c);
      const v = Math.round(c * 255);
      const i = (y * w + x) * 4;
      d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/**
 * 把真实地球外观接入星球材质。返回云层 mesh（已加入 planet.group）。
 * 只改材质/贴图/附加视觉壳，不改几何、高度场、deform、自愈等任何物理路径。
 */
export function applyEarthSurface(planet) {
  const material = planet.mesh.material;

  // 夜面灯光：先挂 1×1 黑图占位，纹理加载完成后替换 uniform 即可
  const placeholder = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  placeholder.needsUpdate = true;
  const nightUniform = { value: placeholder };

  const baseCompile = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    if (baseCompile) baseCompile(shader, renderer); // 保留挖开层理
    shader.uniforms.uNightMap = nightUniform;
    shader.uniforms.uSunDir = { value: SUN_DIR.clone() };
    shader.uniforms.uNightStrength = { value: 1.3 };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vEarthNormalW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvEarthNormalW = normalize(mat3(modelMatrix) * normal);');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uNightMap;
        uniform vec3 uSunDir;
        uniform float uNightStrength;
        varying vec3 vEarthNormalW;`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        {
          // 晨昏线夜侧渐入城市灯光（世界空间，world 旋转时自动跟随）
          float ndl = dot(normalize(vEarthNormalW), normalize(uSunDir));
          float nightK = smoothstep(0.06, -0.18, ndl);
          vec3 lights = texture2D(uNightMap, vMapUv).rgb;
          totalEmissiveRadiance += lights * nightK * uNightStrength;
        }`,
      );
  };
  material.customProgramCacheKey = () => 'planet-strata-earth';

  // 昼面：4096 卫星影像绘制到 canvas（保持 surfaceColorAt 的像素读取路径）。
  // 另建一张 1024×512 低分辨率取色画布供 surfaceColorAt 读取，避免对 4096 大图
  // 做整幅 getImageData（~67MB）拖慢碎片/小人取色。
  const dayImg = new Image();
  dayImg.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width = dayImg.width;
    canvas.height = dayImg.height;
    canvas.getContext('2d').drawImage(dayImg, 0, 0);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 16;
    const colorCanvas = document.createElement('canvas');
    colorCanvas.width = 1024;
    colorCanvas.height = 512;
    colorCanvas.getContext('2d').drawImage(dayImg, 0, 0, 1024, 512);
    planet._colorCanvas = colorCanvas;
    const old = material.map;
    material.map = tex;
    material.bumpMap = null; // 起伏改由法线贴图承担，避免 albedo 亮度造成假凹凸
    material.bumpScale = 0;
    material.roughness = 0.85;
    material.needsUpdate = true;
    planet._surfacePixels = null; // 失效旧贴图的取色缓存
    if (old && old.dispose) old.dispose();
  };
  dayImg.src = DAY_URL;

  // 山体起伏：真实地形法线贴图 + 强法线强度，让山脉/海沟在光照下读出起伏
  new THREE.TextureLoader().load(NORMAL_URL, (tex) => {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 8;
    material.normalMap = tex;
    material.normalScale = new THREE.Vector2(2.2, 2.2);
    material.needsUpdate = true;
  });

  new THREE.TextureLoader().load(NIGHT_URL, (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    nightUniform.value = tex;
  });

  // 程序化云层薄壳（拾取只针对 planet.mesh，不影响点击/挖掘）
  const clouds = new THREE.Mesh(
    new THREE.SphereGeometry(PLANET_RADIUS * 1.02, 64, 48),
    new THREE.MeshLambertMaterial({
      color: 0xffffff,
      alphaMap: createCloudTexture(),
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
    }),
  );
  planet.group.add(clouds);
  return clouds;
}