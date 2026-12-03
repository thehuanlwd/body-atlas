// 备用尸体（Hanging_Body）的部件分配、超自然属性、掉落运动、Cracked 缺口与吊装补间。
// 对应需求 10.2–10.6、11.4、12.5、20.1、20.3、20.8、26.3。
// 依据 .kiro/specs/clocktower-lab-game/design.md 的「logic/spares.js」一节。
// 纯 ES Module：不访问 DOM，不使用 Math.random。随机量全部来自 deriveSeed 推导出的 mulberry32。
// 数值常量只从 config.js 读取。

import {
  ATTRIBUTE_WEIGHTS,
  HOIST_DOWN_S,
  HOIST_LIFT,
  HOIST_UP_S,
  PARTS_PER_BODY_RANGE,
  SPAWN_AV,
  SPAWN_JITTER,
  SPAWN_VX,
  SPAWN_VY,
} from '../config.js';
import { deriveSeed, mulberry32, rngInt, shuffledPrefix } from './rng.js';

/** Attribute 的累积分布顺序（需求 20.1）。 */
const ATTRIBUTE_ORDER = Object.freeze(['Common', 'Withered', 'Cursed', 'Cracked', 'Spectral']);

/**
 * 边的遍历方向与朝矩形内部的单位方向。
 * 矩形顶点按 TL、TR、BR、BL 排列，第 e 条边从第 e 个顶点到第 (e+1)%4 个顶点。
 * 边 0 上边、边 1 右边、边 2 下边、边 3 左边。
 */
const INWARD = Object.freeze([
  Object.freeze([0, 1]),
  Object.freeze([-1, 0]),
  Object.freeze([0, -1]),
  Object.freeze([1, 0]),
]);

/**
 * 为一个 Batch 的 3 具 Hanging_Body 各分配部件 ID 集合（需求 10.2–10.6）。
 *
 * 第 i 具尸体使用独立随机流 mulberry32(deriveSeed(batchSeed, 'body', i))：
 * 先用 rngInt 在 [minK, maxK] 中取部件数 k，再用 shuffledPrefix 取 k 个不重复的部件 ID。
 * maxK = min(range[1], partOrder.length − 1)，使每具尸体的集合都是 partOrder 的真子集；
 * minK = min(range[0], maxK)，当部件种类太少时下限让位给上限。
 *
 * @param {number} batchSeed uint32，由 batchSeedOf 得到
 * @param {readonly string[]} partOrder 去重后的部件 ID 列表（Body_Part_Set 的规范顺序），长度至少为 2
 * @param {readonly [number, number]} [range=PARTS_PER_BODY_RANGE] 单具尸体部件数的 [下限, 上限]
 * @returns {string[][]} 长度为 3 的数组，每项为一具尸体的部件 ID 数组，不修改 partOrder
 */
export function distributeBatch(batchSeed, partOrder, range = PARTS_PER_BODY_RANGE) {
  if (partOrder.length < 2) {
    throw new RangeError(`distributeBatch: partOrder needs at least 2 parts, got ${partOrder.length}`);
  }
  const maxK = Math.min(range[1], partOrder.length - 1);
  const minK = Math.min(range[0], maxK);
  const bodies = [];
  for (let i = 0; i < 3; i++) {
    const rand = mulberry32(deriveSeed(batchSeed, 'body', i));
    const k = rngInt(rand, minK, maxK);
    bodies.push(shuffledPrefix(rand, partOrder, k));
  }
  return bodies;
}

/**
 * 为一个 spare 部件抽取超自然属性（需求 20.1、20.3）。
 *
 * 随机量 u 取 mulberry32(deriveSeed(batchSeed, 'attr', bodyIndex, partId)) 的第一个输出，
 * 按 Common、Withered、Cursed、Cracked、Spectral 的顺序做累积分布：u × 合计权重落入哪一段就取哪个属性。
 * 权重为百分比，合计 100 时等价于直接按百分比划分。
 *
 * @param {number} batchSeed uint32
 * @param {number} bodyIndex Hanging_Body 在 Batch 内的序号（0–2）
 * @param {string} partId 部件 ID
 * @param {Readonly<Record<string, number>>} [weights=ATTRIBUTE_WEIGHTS] 各属性权重，非负，合计大于 0；缺失的键按 0 处理
 * @returns {'Common'|'Withered'|'Cursed'|'Cracked'|'Spectral'}
 */
export function rollAttribute(batchSeed, bodyIndex, partId, weights = ATTRIBUTE_WEIGHTS) {
  let total = 0;
  for (const name of ATTRIBUTE_ORDER) {
    const w = weights[name] ?? 0;
    if (!(w >= 0)) {
      throw new RangeError(`rollAttribute: weight for ${name} must be non-negative, got ${String(w)}`);
    }
    total += w;
  }
  if (!(total > 0)) {
    throw new RangeError('rollAttribute: weights must sum to a positive number');
  }

  const u = mulberry32(deriveSeed(batchSeed, 'attr', bodyIndex, partId))();
  const x = u * total;
  let cum = 0;
  for (const name of ATTRIBUTE_ORDER) {
    cum += weights[name] ?? 0;
    if (x < cum) return name;
  }
  // 浮点舍入可能让 x 落在累积和之外，此时取最后一个权重大于 0 的属性。
  let last = ATTRIBUTE_ORDER[0];
  for (const name of ATTRIBUTE_ORDER) {
    if ((weights[name] ?? 0) > 0) last = name;
  }
  return last;
}

/**
 * 为一个掉落的 spare 部件生成初始位置、速度与角度（需求 12.5）。
 *
 * 随机流为 mulberry32(deriveSeed(batchSeed, 'kin', bodyIndex, partId))，依次取 x 抖动、y 抖动、vx、vy、angle、av。
 * - 位置：躯干中心加上 ±SPAWN_JITTER 的均匀抖动。
 * - vx ∈ SPAWN_VX，vy ∈ SPAWN_VY（负值向上），angle ∈ [0, 360)，av ∈ SPAWN_AV（度每秒）。
 *
 * @param {number} batchSeed uint32
 * @param {number} bodyIndex Hanging_Body 在 Batch 内的序号
 * @param {string} partId 部件 ID
 * @param {{x: number, y: number}} torsoCenter 该 Hanging_Body 躯干的 Scene 中心
 * @returns {{x: number, y: number, vx: number, vy: number, angle: number, av: number}}
 */
export function spawnKinematics(batchSeed, bodyIndex, partId, torsoCenter) {
  const rand = mulberry32(deriveSeed(batchSeed, 'kin', bodyIndex, partId));
  const uniform = ([lo, hi]) => lo + (hi - lo) * rand();

  const x = torsoCenter.x + (rand() * 2 - 1) * SPAWN_JITTER;
  const y = torsoCenter.y + (rand() * 2 - 1) * SPAWN_JITTER;
  const vx = uniform(SPAWN_VX);
  const vy = uniform(SPAWN_VY);
  const angle = rand() * 360;
  const av = uniform(SPAWN_AV);
  return { x, y, vx, vy, angle, av };
}

/**
 * 生成 Cracked 属性的裁剪多边形（需求 20.8）：包围盒矩形，外加沿一条边切入的一道锯齿咬口。
 *
 * 随机流为 mulberry32(seed)，依次决定：
 * - 咬口所在的边：上、右、下、左四条之一，取 floor(rand × 4)。
 * - 锯齿点个数 m = 5 + floor(rand × 3)，即 5–7 个。
 * - 咬口两端点位于该边跨度的 30% 与 50% 处；锯齿点沿这段均匀分布，位于 30%–50% 之间。
 * - 每个锯齿点向内侵入的深度按序号交替取深、浅两档，最深为垂直于该边的包围盒尺寸的 35%。
 *
 * 返回的顶点按矩形边界顺序排列，咬口的点插在所选边的两个顶点之间。全部顶点位于包围盒内（含边界）。
 *
 * @param {{minX: number, minY: number, maxX: number, maxY: number}} bbox 部件局部坐标下的包围盒，宽与高都必须大于 0
 * @param {number} seed uint32
 * @returns {{x: number, y: number}[]} 多边形顶点，不重复首点
 */
export function crackPolygon(bbox, seed) {
  const { minX, minY, maxX, maxY } = bbox;
  const w = maxX - minX;
  const h = maxY - minY;
  if (!(w > 0 && h > 0)) {
    throw new RangeError(`crackPolygon: bbox must have positive width and height, got ${w} x ${h}`);
  }

  const rand = mulberry32(seed);
  const edge = Math.floor(rand() * 4);
  const m = 5 + Math.floor(rand() * 3);

  const corners = [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];
  const a = corners[edge];
  const b = corners[(edge + 1) % 4];
  // 垂直于所选边的包围盒尺寸：上下边为 h，左右边为 w。
  const perpSpan = edge % 2 === 0 ? h : w;
  const [inX, inY] = INWARD[edge];

  /** 沿所选边取比例 f 处的点，并向内侧偏移 depth。 */
  const pointAt = (f, depth) => ({
    x: a.x + (b.x - a.x) * f + inX * depth,
    y: a.y + (b.y - a.y) * f + inY * depth,
  });

  const zigzag = [];
  for (let k = 1; k <= m; k++) {
    const f = 0.3 + (0.2 * k) / (m + 1);
    const r = rand();
    // 奇数序号取深档（0.35 × [0.75, 1]），偶数序号取浅档（0.35 × [0.2, 0.5]）。
    const frac = k % 2 === 1 ? 0.35 * (0.75 + 0.25 * r) : 0.35 * (0.2 + 0.3 * r);
    zigzag.push(pointAt(f, frac * perpSpan));
  }

  const polygon = [];
  for (let i = 0; i < 4; i++) {
    polygon.push(corners[i]);
    if (i === edge) {
      polygon.push(pointAt(0.3, 0), ...zigzag, pointAt(0.5, 0));
    }
  }
  return polygon;
}

/** 三次缓入 easeIn(u) = u³，u ∈ [0, 1]：开始慢、结束快。 */
function easeIn(u) {
  return u * u * u;
}

/** 三次缓出 easeOut(v) = 1 − (1 − v)³，v ∈ [0, 1]：开始快、结束慢。 */
function easeOut(v) {
  const q = 1 - v;
  return 1 - q * q * q;
}

/**
 * 吊装补间（需求 11.4）：先把旧 Batch 吊出 Scene 顶部，再把新 Batch 从顶部落到挂点。
 *
 * t 为从 Hoist_Animation 开始经过的秒数，负值按 0 处理。竖直位移以向下为正，0 为挂点高度。
 * - 0 ≤ t < up：oldY = −lift · easeIn(t / up)，newY = −lift（新 Batch 停在 Scene 顶部之外）。
 * - up ≤ t < up + down：oldY = −lift，newY = −lift · (1 − easeOut((t − up) / down))。
 * - t ≥ up + down：done = true，oldY = −lift，newY = 0。
 *
 * 两段在边界处连续：t = up 时两段的值都是 oldY = newY = −lift；t = up + down 时 newY = 0。
 * 缓动使用三次曲线，见上方 easeIn 与 easeOut 的注释。
 *
 * @param {number} t 自补间开始经过的秒数
 * @param {{up?: number, down?: number, lift?: number}} [opts] 默认值取 config.js 的 HOIST_UP_S、HOIST_DOWN_S、HOIST_LIFT
 * @returns {{oldY: number, newY: number, done: boolean}}
 */
export function hoistTween(t, { up = HOIST_UP_S, down = HOIST_DOWN_S, lift = HOIST_LIFT } = {}) {
  const time = Math.max(0, t);
  if (time < up) {
    return { oldY: -lift * easeIn(time / up), newY: -lift, done: false };
  }
  if (time < up + down) {
    return { oldY: -lift, newY: -lift * (1 - easeOut((time - up) / down)), done: false };
  }
  return { oldY: -lift, newY: 0, done: true };
}
