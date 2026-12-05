import { Game } from './core/Game.js';
import { maybeStartBench } from './bench/Bench.js';
import { maybeStartMinionDemo } from './minions/MinionDemo.js';
import { PhoneRemote } from './input/PhoneRemote.js';
import { CameraMotion } from './input/CameraMotion.js';

const canvas = document.querySelector('#stage');
if (!canvas) throw new Error('canvas #stage missing');

const game = new Game(canvas);
window.__game = game;

const phone = new PhoneRemote(game);
phone.start();
window.__phone = phone;

// 桌面摄像头体感（追加式）：面板常驻左下角，点「开启摄像头」才加载模型并请求权限
const camera = new CameraMotion(game);
window.__camera = camera;

maybeStartBench(game);
maybeStartMinionDemo(game);
