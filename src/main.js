import { Game } from './core/Game.js';
import { maybeStartBench } from './bench/Bench.js';
import { maybeStartMinionDemo } from './minions/MinionDemo.js';
import { PhoneRemote } from './input/PhoneRemote.js';
import { CameraMotion } from './input/CameraMotion.js';
import { Ejecta } from './fx/Ejecta.js';
import { ExplosionSound } from './audio/ExplosionSound.js';

const canvas = document.querySelector('#stage');
if (!canvas) throw new Error('canvas #stage missing');

const game = new Game(canvas);
window.__game = game;

// 爆炸音效（追加式）：首次交互解锁播放，boom 命中时触发
const explosionSound = new ExplosionSound();
window.__explosionSound = explosionSound;
game.bus.on('impact', ({ skill, power }) => {
  if (skill === 'boom') explosionSound.play(power);
});

// 爆炸碎石（追加式）：飞行段用 InstancedMesh，落地转成 Fragments 持久实体（小人可搬运）。
// 挂在 game 上供 SkillSystem 取用；重置时统一清空。
const ejecta = new Ejecta(game.world, game.planet, game.bus, game.fragments);
game.ejecta = ejecta;
game.skills.ejecta = ejecta;
window.__ejecta = ejecta;
const resetWithEjecta = game.reset.bind(game);
game.reset = () => {
  resetWithEjecta();
  ejecta.clear();
};

// 独立的轻量更新循环（只写 InstancedMesh 矩阵，不参与渲染顺序）
let ejectaLast = performance.now();
const tickEjecta = (now) => {
  requestAnimationFrame(tickEjecta);
  const dt = Math.min(0.05, (now - ejectaLast) / 1000);
  ejectaLast = now;
  ejecta.update(dt);
};
requestAnimationFrame(tickEjecta);

const phone = new PhoneRemote(game);
phone.start();
window.__phone = phone;

// 桌面摄像头体感（追加式）：面板常驻左下角，点「开启摄像头」才加载模型并请求权限
const camera = new CameraMotion(game);
window.__camera = camera;

maybeStartBench(game);
maybeStartMinionDemo(game);
