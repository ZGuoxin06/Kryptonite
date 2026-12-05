import { Game } from './core/Game.js';

const canvas = document.querySelector('#stage');
if (!canvas) throw new Error('canvas #stage missing');

new Game(canvas);
