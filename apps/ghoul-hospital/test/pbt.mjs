// 手写性质测试工具：forAll 与生成器 g。零依赖，不引入 fast-check。
// 设计依据：.kiro/specs/clocktower-lab-game/design.md「性质测试工具」章节；需求 25.2。
//
// 用法（在 test/*.test.mjs 中）：
//   import { forAll, g } from './pbt.mjs';
//   test('Property N: ...', () => forAll(g.int(0, 10), x => x >= 0 && x <= 10));
//
// 生成器约定：生成器 gen 是形如 `rand => value` 的函数，rand 为 mulberry32 返回的 () => [0, 1)。
// `g.xxx(...)` 是工厂函数，返回这样的生成器，例如 `g.int(0, 10)`。
// 生成器的全部随机量只来自 rand，不调用 Math.random，因此同一 caseSeed 得到同一输入。
//
// 失败约定：prop 返回 false 或抛出异常即失败；返回 true 或 undefined 视为通过。
// prop 返回 Promise 时抛出 TypeError，因为本工具只支持同步性质。
//
// 复现约定：失败信息包含 seed、迭代号、caseSeed 与输入。环境变量 PBT_SEED（十进制或 0x 十六进制）
// 设置后覆盖传入的 seed，使同一条性质在相同 runs 下重放相同的输入序列。

import { deriveSeed, mulberry32, rngInt } from '../src/logic/rng.js';

const DEFAULT_RUNS = 100;
const DEFAULT_SEED = 0xc0ffee;
const SEED_LIMIT = 0x100000000;
const MAX_UNIQUE_TRIES = 100;

function isSeed(n) {
  return Number.isInteger(n) && n >= 0 && n < SEED_LIMIT;
}

/** 读取 PBT_SEED。未设置或为空时返回 undefined；格式非法时抛错，避免静默回退到默认种子。 */
function seedFromEnv() {
  const raw = process.env.PBT_SEED;
  if (raw === undefined || raw.trim() === '') return undefined;
  const s = raw.trim();
  let n = NaN;
  if (/^0x[0-9a-f]+$/i.test(s)) n = parseInt(s.slice(2), 16);
  else if (/^[0-9]+$/.test(s)) n = parseInt(s, 10);
  if (!isSeed(n)) {
    throw new RangeError(`PBT_SEED must be a uint32 in decimal or 0x-prefixed hex, got "${raw}"`);
  }
  return n;
}

function resolveSeed(explicit) {
  const fromEnv = seedFromEnv();
  if (fromEnv !== undefined) return fromEnv;
  if (explicit === undefined) return DEFAULT_SEED;
  if (!isSeed(explicit)) {
    throw new RangeError(`forAll: seed must be a uint32 integer, got ${String(explicit)}`);
  }
  return explicit;
}

function fmtSeed(n) {
  return `${n} (0x${n.toString(16)})`;
}

/** JSON.stringify 的 replacer：非有限数字、Set、Map 转为可读的标记形式。 */
function jsonReplacer(_key, value) {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    if (Number.isNaN(value)) return '[NaN]';
    return value > 0 ? '[Infinity]' : '[-Infinity]';
  }
  if (value instanceof Set) return { '[Set]': [...value] };
  if (value instanceof Map) return { '[Map]': [...value] };
  return value;
}

function describeInput(input) {
  try {
    const text = JSON.stringify(input, jsonReplacer);
    return text === undefined ? String(input) : text;
  } catch (err) {
    return `[not JSON-serializable: ${err.message}]`;
  }
}

function failure({ seed, iteration, caseSeed, inputText, reason, cause }) {
  const lines = [
    `forAll: property failed (${reason})`,
    `  seed: ${fmtSeed(seed)}`,
    `  iteration: ${iteration}`,
    `  caseSeed: ${fmtSeed(caseSeed)}`,
    `  input: ${inputText}`,
  ];
  if (cause !== undefined) {
    lines.push(`  error: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  lines.push(`  rerun with: PBT_SEED=${seed}`);
  return new Error(lines.join('\n'), cause === undefined ? undefined : { cause });
}

/**
 * 对 gen 生成的 runs 组输入逐一调用 prop。
 * @param {(rand: () => number) => unknown} gen 生成器
 * @param {(input: unknown) => unknown} prop 返回 false 或抛错即失败
 * @param {{ runs?: number, seed?: number }} [options] seed 为 uint32；环境变量 PBT_SEED 优先
 * @returns {void}
 */
export function forAll(gen, prop, options = {}) {
  assertGen('forAll', gen);
  if (typeof prop !== 'function') throw new TypeError('forAll: prop must be a function');
  const runs = options.runs ?? DEFAULT_RUNS;
  if (!Number.isInteger(runs) || runs < 0) {
    throw new RangeError(`forAll: runs must be a non-negative integer, got ${String(runs)}`);
  }
  const seed = resolveSeed(options.seed);

  for (let i = 0; i < runs; i++) {
    const caseSeed = deriveSeed(seed, i);
    const base = { seed, iteration: i, caseSeed };

    let input;
    try {
      input = gen(mulberry32(caseSeed));
    } catch (cause) {
      throw failure({ ...base, inputText: '<no input: generator threw>', reason: 'generator threw', cause });
    }

    let result;
    try {
      result = prop(input);
    } catch (cause) {
      throw failure({ ...base, inputText: describeInput(input), reason: 'property threw', cause });
    }
    if (result && typeof result.then === 'function') {
      throw new TypeError('forAll: async properties are not supported; the property must be synchronous');
    }
    if (result === false) {
      throw failure({ ...base, inputText: describeInput(input), reason: 'property returned false' });
    }
  }
}

function assertGen(name, gen) {
  if (typeof gen !== 'function') {
    throw new TypeError(`${name}: generator must be a function (rand => value)`);
  }
}

function assertIntRange(name, lo, hi) {
  if (!Number.isInteger(lo) || !Number.isInteger(hi) || hi < lo) {
    throw new RangeError(`${name}: need integers with lo <= hi, got [${lo}, ${hi}]`);
  }
}

function assertFiniteRange(name, lo, hi) {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) {
    throw new RangeError(`${name}: need finite numbers with lo <= hi, got [${lo}, ${hi}]`);
  }
}

function assertLengthRange(name, min, max) {
  assertIntRange(name, min, max);
  if (min < 0) throw new RangeError(`${name}: length must be >= 0, got min ${min}`);
}

/** 元素判等用的键：按 JSON 形式比较，非 JSON 值退回类型加字符串。 */
function identityKey(v) {
  const text = JSON.stringify(v, jsonReplacer);
  return text === undefined ? `${typeof v}:${String(v)}` : text;
}

/** int(lo, hi)：[lo, hi] 闭区间均匀整数。 */
function int(lo, hi) {
  assertIntRange('int', lo, hi);
  return (rand) => rngInt(rand, lo, hi);
}

/** float(lo, hi)：[lo, hi) 均匀浮点；lo === hi 时恒为 lo。 */
function float(lo, hi) {
  assertFiniteRange('float', lo, hi);
  return (rand) => {
    const v = lo + rand() * (hi - lo);
    // 浮点舍入可能使 v 等于 hi，此时退回 lo，保证结果不越过开区间上界。
    return (v < hi || lo === hi) ? v : lo;
  };
}

/** bool()：等概率的 true 或 false。 */
function bool() {
  return (rand) => rand() < 0.5;
}

/** pick(items)：从非空数组中等概率选一个，返回元素本身。 */
function pick(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new RangeError('pick: need a non-empty array');
  }
  const choices = items.slice();
  return (rand) => choices[rngInt(rand, 0, choices.length - 1)];
}

/** array(elemGen, { min, max })：长度为 [min, max] 内均匀整数的数组。默认 min = 0、max = 10。 */
function array(elem, { min = 0, max = 10 } = {}) {
  assertGen('array', elem);
  assertLengthRange('array', min, max);
  return (rand) => {
    const n = rngInt(rand, min, max);
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = elem(rand);
    return out;
  };
}

/**
 * uniqueArray(elemGen, { min, max })：长度在 [min, max] 内且元素两两不同（按 JSON 形式判等）。
 * 某个位置连续 MAX_UNIQUE_TRIES 次抽到已出现过的元素时抛错，不会死循环。
 * 因此 elemGen 的取值范围必须不小于目标长度，否则调用方会收到错误。
 */
function uniqueArray(elem, { min = 0, max = 10 } = {}) {
  assertGen('uniqueArray', elem);
  assertLengthRange('uniqueArray', min, max);
  return (rand) => {
    const n = rngInt(rand, min, max);
    const out = [];
    const seen = new Set();
    while (out.length < n) {
      let added = false;
      for (let tries = 0; tries < MAX_UNIQUE_TRIES && !added; tries++) {
        const v = elem(rand);
        const key = identityKey(v);
        if (!seen.has(key)) {
          seen.add(key);
          out.push(v);
          added = true;
        }
      }
      if (!added) {
        throw new Error(
          `uniqueArray: no unseen element after ${MAX_UNIQUE_TRIES} draws (got ${out.length} of ${n})`,
        );
      }
    }
    return out;
  };
}

/** record(shape)：shape 为 { key: gen }，按 Object.keys 顺序逐键生成，返回同键名对象。 */
function record(shape) {
  if (shape === null || typeof shape !== 'object' || Array.isArray(shape)) {
    throw new TypeError('record: shape must be a plain object of generators');
  }
  const entries = Object.keys(shape).map((key) => {
    assertGen(`record.${key}`, shape[key]);
    return [key, shape[key]];
  });
  return (rand) => {
    const out = {};
    for (const [key, gen] of entries) out[key] = gen(rand);
    return out;
  };
}

/** angle()：[0, 360) 度的均匀浮点。 */
function angle() {
  return (rand) => rand() * 360;
}

/**
 * point(bounds)：bounds 为 { minX, maxX, minY, maxY }（与 geometry.js 的包围盒格式一致），
 * 返回 { x, y }，x ∈ [minX, maxX)，y ∈ [minY, maxY)。
 */
function point(bounds) {
  if (bounds === null || typeof bounds !== 'object') {
    throw new TypeError('point: bounds must be { minX, maxX, minY, maxY }');
  }
  const gx = float(bounds.minX, bounds.maxX);
  const gy = float(bounds.minY, bounds.maxY);
  return (rand) => ({ x: gx(rand), y: gy(rand) });
}

/** oneOf(...gens)：等概率选择其中一个生成器并调用。 */
function oneOf(...gens) {
  if (gens.length === 0) throw new RangeError('oneOf: need at least one generator');
  gens.forEach((gen) => assertGen('oneOf', gen));
  return (rand) => gens[rngInt(rand, 0, gens.length - 1)](rand);
}

export const g = { int, float, bool, pick, array, uniqueArray, record, angle, point, oneOf };
