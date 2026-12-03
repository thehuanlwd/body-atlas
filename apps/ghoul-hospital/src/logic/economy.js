// 金币账本、Ecto 流失、Ecto_Meter 显示值与投掷速度（需求 7、8、14.6）。
// 依据 .kiro/specs/clocktower-lab-game/design.md 的 logic/economy.js 一节。
// 纯 ES Module：不访问 DOM，不使用 Math.random。常量只从 config.js 读取，本模块不重复定义。

import { ECTO_DRAIN_RATE, ECTO_MAX, THROW_MAX_SPEED, THROW_WINDOW_MS } from '../config.js';

/** 扣款类金币事件：金额为负（需求 7.2、7.4）。 */
const DEBIT_KINDS = new Set(['hoist', 'penalty']);
/** 收入类金币事件：金额为正（需求 7.3）。 */
const CREDIT_KINDS = new Set(['payout', 'tip']);

/** 把数值钳制到 [lo, hi]。 */
function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * 金币余额：start 加上全部事件金额之和（需求 7.6 累加不变量）。
 * @param {number} start 起始余额，通常为 Starting_Coins
 * @param {{amount: number}[]} events 金币事件列表
 * @returns {number} 余额，允许为负（需求 7.5）
 */
export function balanceOf(start, events) {
  let sum = start;
  for (const e of events) sum += e.amount;
  return sum;
}

/**
 * 构造一条金币事件。金额的符号完全由 kind 决定：hoist 与 penalty 为负，payout 与 tip 为正。
 * 调用方可以传入正数绝对值，传入负数时取其绝对值后再按 kind 定号。
 * @param {'hoist'|'payout'|'tip'|'penalty'} kind 事件种类
 * @param {number} amount 金额的绝对值，有限数
 * @returns {{kind: string, amount: number}}
 * @throws {RangeError} kind 不在四种取值之内
 * @throws {TypeError} amount 不是有限数
 */
export function coinEvent(kind, amount) {
  if (!DEBIT_KINDS.has(kind) && !CREDIT_KINDS.has(kind)) {
    throw new RangeError(`coinEvent: unknown kind ${String(kind)}`);
  }
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    throw new TypeError(`coinEvent: amount must be a finite number, got ${String(amount)}`);
  }
  const magnitude = Math.abs(amount);
  // 金额为 0 时不返回 -0，避免 deepStrictEqual 等比较出现歧义。
  const signed = DEBIT_KINDS.has(kind) && magnitude !== 0 ? -magnitude : magnitude;
  return { kind, amount: signed };
}

/**
 * 推进一步 Ecto_Level（需求 8.1、8.2）。
 * 仅当 phase 为 `operating` 且 zipper > 0 时减少 rate·dt，并钳制到 [0, max]；否则原样返回 level。
 * rate 与 max 默认取 config.js 的 ECTO_DRAIN_RATE 与 ECTO_MAX。
 * @param {number} level 当前 Ecto_Level
 * @param {{phase: string, zipper: number, dt: number, rate?: number, max?: number}} opts
 * @returns {number} 新的 Ecto_Level
 */
export function stepEcto(level, { phase, zipper, dt, rate = ECTO_DRAIN_RATE, max = ECTO_MAX }) {
  if (phase !== 'operating' || !(zipper > 0)) return level;
  return clamp(level - rate * dt, 0, max);
}

/**
 * Ecto_Meter 的显示值（需求 8.4、8.5）。
 * ratio 为 level / max 钳制到 [0, 1]；max 不为正数时 ratio 记为 0，避免除以零。
 * text 为 level 向下取整后的字符串；warn 在 level 低于 max 的 25% 时为真。
 * max 默认取 config.js 的 ECTO_MAX。
 * @param {number} level Ecto_Level
 * @param {number} [max=ECTO_MAX] Ecto_Max
 * @returns {{ratio: number, text: string, warn: boolean}}
 */
export function ectoDisplay(level, max = ECTO_MAX) {
  const ratio = max > 0 ? clamp(level / max, 0, 1) : 0;
  return {
    ratio,
    text: String(Math.floor(level)),
    warn: level < 0.25 * max,
  };
}

/**
 * 由指针样本估算投掷速度（需求 14.6）。
 * 只取时间落在 [now − windowMs, now] 内的样本，用其中首、末样本求差商：
 *   v = (Δx, Δy) / Δt，Δt 以秒计。样本按时间递增排列。
 * 窗口内少于 2 个样本，或首末样本时间差小于 1 ms，返回零速度。
 * 速度模长超过 cap 时按比例缩放到 cap。windowMs 与 cap 默认取 config.js 的 THROW_WINDOW_MS 与 THROW_MAX_SPEED。
 * @param {{t: number, x: number, y: number}[]} samples 时间戳单位为毫秒，坐标为 Scene 单位
 * @param {number} now 当前时间戳，毫秒
 * @param {number} [windowMs=THROW_WINDOW_MS]
 * @param {number} [cap=THROW_MAX_SPEED] 速度模长上限，Scene 单位每秒
 * @returns {{vx: number, vy: number}} Scene 单位每秒
 */
export function throwVelocity(samples, now, windowMs = THROW_WINDOW_MS, cap = THROW_MAX_SPEED) {
  const from = now - windowMs;
  let first = null;
  let last = null;
  let count = 0;
  for (const s of samples) {
    if (s.t < from || s.t > now) continue;
    if (first === null) first = s;
    last = s;
    count += 1;
  }
  if (count < 2) return { vx: 0, vy: 0 };

  const dtMs = last.t - first.t;
  if (!(dtMs >= 1)) return { vx: 0, vy: 0 };

  const perSecond = 1000 / dtMs;
  let vx = (last.x - first.x) * perSecond;
  let vy = (last.y - first.y) * perSecond;

  const speed = Math.sqrt(vx * vx + vy * vy);
  if (speed > cap) {
    const scale = cap / speed;
    vx *= scale;
    vy *= scale;
  }
  return { vx, vy };
}
