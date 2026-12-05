import * as THREE from 'three';

/**
 * 程序化粘土贴图：陶土色块 + 细土屑 + 指痕压纹，不加载任何外部纹理。
 * 同一张图既做 albedo 也做 bump，省一次 1024×512 的生成与显存。
 */
export function createClayTexture() {
  const w = 1024;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  // 固定种子，保证每次构建一致
  let seed = 20261205;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  ctx.fillStyle = '#b5885f';
  ctx.fillRect(0, 0, w, h);

  // 大块明暗：捏出来的深浅不一
  const tones = ['#a97b56', '#c1936d', '#96694a', '#cfa17c', '#ab7f5c', '#8f6440'];
  for (let i = 0; i < 90; i++) {
    const cx = rnd() * w;
    const cy = rnd() * h;
    const rx = 30 + rnd() * 170;
    const ry = 24 + rnd() * 120;
    ctx.save();
    ctx.filter = 'blur(9px)';
    ctx.globalAlpha = 0.28 + rnd() * 0.4;
    ctx.fillStyle = tones[(rnd() * tones.length) | 0];
    for (const ox of [-w, 0, w]) {
      ctx.beginPath();
      ctx.ellipse(cx + ox, cy, rx, ry, rnd() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // 细土屑：干裂的颗粒感
  for (let i = 0; i < 12000; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    ctx.fillStyle = rnd() > 0.48 ? 'rgba(255,238,216,0.10)' : 'rgba(86,56,36,0.10)';
    ctx.fillRect(x, y, 1 + rnd() * 2, 1 + rnd() * 2);
  }

  // 指痕：三圈同心弧，按压留下的浅色纹理
  for (let i = 0; i < 16; i++) {
    const cx = rnd() * w;
    const cy = rnd() * h;
    const r0 = 16 + rnd() * 34;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,240,222,0.15)';
    ctx.lineWidth = 1.4 + rnd() * 2.2;
    for (let k = 0; k < 3; k++) {
      ctx.beginPath();
      ctx.arc(cx, cy, r0 + k * 4.5, -0.9, 1.5);
      ctx.stroke();
    }
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}
