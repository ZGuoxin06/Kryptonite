import * as THREE from 'three';

/**
 * 程序化星球贴图：海洋蓝底 + 绿色大陆 + 两极白帽，保留粘土的手捏纹理。
 * 同一张图既做 albedo 也做 bump（亮的陆地/冰盖凸起，暗的海洋凹陷），
 * 不加载任何外部纹理。
 *
 * 逻辑坐标仍是 1024×512，实际画布 2048×1024：星球在画面里能占满整个屏高，
 * 1024 宽的贴图摊到近 700px 的球面上会明显发糊；翻倍后陆地边缘和土屑颗粒才立得住。
 */
export function createClayTexture() {
  const w = 1024;
  const h = 512;
  const S = 2; // 画布超采样倍数
  const canvas = document.createElement('canvas');
  canvas.width = w * S;
  canvas.height = h * S;
  const ctx = canvas.getContext('2d');
  ctx.scale(S, S); // 下面所有绘制坐标都按 1024×512 的逻辑单位写

  // 固定种子，保证每次构建一致
  let seed = 20261205;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  // 横向平铺：同一形状画在 -w / 0 / +w 三个位置，消除经度接缝
  const ellipses = (fill, cx, cy, rx, ry, rot, blur, alpha) => {
    ctx.save();
    ctx.filter = `blur(${blur * S}px)`; // filter 的长度不随 ctx 变换缩放，这里手动 ×S 保持原有观感
    ctx.globalAlpha = alpha;
    ctx.fillStyle = fill;
    for (const ox of [-w, 0, w]) {
      ctx.beginPath();
      ctx.ellipse(cx + ox, cy, rx, ry, rot, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };

  // —— 海洋底色：深浅蓝，像一层湿润的陶土 ——
  ctx.fillStyle = '#3272a4';
  ctx.fillRect(0, 0, w, h);

  const oceanTones = ['#2a648f', '#3f83b5', '#4f93c2', '#25597f', '#3a7aa8'];
  for (let i = 0; i < 70; i++) {
    const cx = rnd() * w;
    const cy = rnd() * h;
    const rx = 60 + rnd() * 220;
    const ry = 30 + rnd() * 110;
    ellipses(oceanTones[(rnd() * oceanTones.length) | 0], cx, cy, rx, ry, rnd() * Math.PI, 16, 0.18 + rnd() * 0.22);
  }

  // —— 大陆：多团叠加的绿色土块 ——
  const landTones = ['#5fa866', '#4f9558', '#6bb673', '#7aa868', '#8aa96b', '#579b5f'];
  for (let c = 0; c < 14; c++) {
    const cx = rnd() * w;
    const cy = h * 0.16 + rnd() * h * 0.68;
    const baseR = 34 + rnd() * 92;
    const blobs = 4 + ((rnd() * 5) | 0);
    for (let b = 0; b < blobs; b++) {
      const dx = (rnd() - 0.5) * baseR * 1.9;
      const dy = (rnd() - 0.5) * baseR * 1.1;
      const rx = baseR * (0.45 + rnd() * 0.75);
      const ry = baseR * (0.3 + rnd() * 0.6);
      ellipses(landTones[(rnd() * landTones.length) | 0], cx + dx, cy + dy, rx, ry, rnd() * Math.PI, 6, 0.72 + rnd() * 0.22);
    }
  }

  // 大陆上的沙地/高地：让绿色不至于一片纯色
  for (let i = 0; i < 26; i++) {
    const cx = rnd() * w;
    const cy = h * 0.18 + rnd() * h * 0.64;
    const rx = 14 + rnd() * 52;
    const ry = 10 + rnd() * 34;
    ellipses(rnd() > 0.45 ? '#c2a26b' : '#a9c98a', cx, cy, rx, ry, rnd() * Math.PI, 7, 0.3 + rnd() * 0.3);
  }

  // —— 两极白帽：边缘不规则，带一点奶油色 ——
  for (const edge of [0, h]) {
    const dir = edge === 0 ? 1 : -1;
    for (let i = 0; i < 18; i++) {
      const cx = rnd() * w;
      const rx = 70 + rnd() * 230;
      const ry = 16 + rnd() * 48;
      const cy = edge + dir * (ry * 0.15 + rnd() * 20);
      ellipses(rnd() > 0.35 ? '#eef6f3' : '#dcebe7', cx, cy, rx, ry, rnd() * Math.PI, 5, 0.9);
    }
  }

  // —— 云与浪：很淡的白色带状，增加层次 ——
  for (let i = 0; i < 16; i++) {
    const cx = rnd() * w;
    const cy = rnd() * h;
    const rx = 40 + rnd() * 130;
    const ry = 8 + rnd() * 24;
    ellipses('#ffffff', cx, cy, rx, ry, rnd() * Math.PI, 12, 0.05 + rnd() * 0.06);
  }

  // —— 细土屑：颗粒感，保持捏捏乐的粗糙质地 ——
  // 用小圆点而不是 fillRect：画布翻倍后方形颗粒在近景会读成一片马赛克
  for (let i = 0; i < 20000; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const r = 0.5 + rnd() * 1.1;
    ctx.fillStyle = rnd() > 0.5 ? 'rgba(255,246,232,0.08)' : 'rgba(40,48,44,0.08)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // 指痕：三圈同心弧，按压留下的浅色纹理
  for (let i = 0; i < 14; i++) {
    const cx = rnd() * w;
    const cy = rnd() * h;
    const r0 = 16 + rnd() * 34;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,250,240,0.13)';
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
  tex.anisotropy = 8;
  return tex;
}
