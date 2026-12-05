import { CLAY_TOTAL } from './config.js';

/**
 * 粘土账本：五个池，总量恒定。
 * 任何操作都必须成对调用，禁止单边增减。
 */
export class ClayLedger {
  constructor() {
    this.pools = { core: 140, surface: 800, orbit: 0, carrying: 0, solid: 60 };
  }

  get(pool) {
    return this.pools[pool];
  }

  total() {
    return Object.keys(this.pools).reduce((sum, key) => sum + this.pools[key], 0);
  }

  /** 取土：core → surface（堆叠） */
  stack(amount = 1) {
    return this.transfer('core', 'surface', amount);
  }

  /** 挖走 / 剥离：surface → orbit */
  strip(amount) {
    return this.transfer('surface', 'orbit', amount);
  }

  /** 回收：orbit → carrying */
  pick(amount = 1) {
    return this.transfer('orbit', 'carrying', amount);
  }

  /** 修补：carrying → solid */
  place(amount = 1) {
    return this.transfer('carrying', 'solid', amount);
  }

  /** 建造：core → solid */
  build(amount) {
    return this.transfer('core', 'solid', amount);
  }

  /** 被震飞：carrying → orbit */
  drop(amount = 1) {
    return this.transfer('carrying', 'orbit', amount);
  }

  transfer(from, to, amount) {
    if (this.pools[from] < amount) return false;
    this.pools[from] -= amount;
    this.pools[to] += amount;
    return true;
  }

  /** 开发期校验，偏差 > 0.01 时告警 */
  assertBalanced() {
    const ok = Math.abs(this.total() - CLAY_TOTAL) < 0.01;
    if (!ok) console.warn('[clay] ledger out of balance:', this.total(), this.pools);
    return ok;
  }

  reset() {
    this.pools = { core: 140, surface: 800, orbit: 0, carrying: 0, solid: 60 };
  }
}
