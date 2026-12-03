// 确定性随机数工具。
// 全部为 32 位整数运算，不使用 Math.random，不依赖 DOM，浏览器与 Node 中同一种子得到逐位相同的结果。
// 设计依据：.kiro/specs/clocktower-lab-game/design.md 的 logic/rng.js 章节。

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
/** 0x9E3779B9 为奇数，乘以它在 mod 2^32 下是双射，用于 batchSeedOf。 */
const GOLDEN_GAMMA = 0x9e3779b9;

/**
 * murmur3 fmix32：32 位双射混合函数。
 * @param {number} x 任意整数，按 uint32 解释
 * @returns {number} [0, 2^32) 内的整数
 */
export function mix32(x) {
  let h = x >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * FNV-1a 32 位字符串哈希，逐个 UTF-16 码元折叠。
 * @param {string} str
 * @returns {number} uint32
 */
export function hashString(str) {
  const s = String(str);
  let h = FNV_OFFSET_BASIS;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, FNV_PRIME);
  }
  return h >>> 0;
}

/**
 * 由种子与若干键推导子种子：逐个折叠 h = mix32(h ^ k')。
 * 字符串键 k' 为 hashString(k)；整数键 k' 为其 uint32 值。其他类型抛出 TypeError，避免 undefined 等被静默当作 0。
 * @param {number} seed
 * @param {...(number|string)} keys
 * @returns {number} uint32
 */
export function deriveSeed(seed, ...keys) {
  let h = seed >>> 0;
  for (const key of keys) {
    let k;
    if (typeof key === 'string') {
      k = hashString(key);
    } else if (Number.isInteger(key)) {
      k = key >>> 0;
    } else {
      throw new TypeError(`deriveSeed: key must be a string or an integer, got ${String(key)}`);
    }
    h = mix32(h ^ k);
  }
  return h;
}

/**
 * 由 Session_Seed 与 Batch_Index 推导 Batch_Seed（需求 10.7）。
 * 对 batchIndex ∈ [0, 2^32) 单射：乘以奇数常数在 mod 2^32 下双射，加 sessionSeed 双射，mix32 双射。
 * @param {number} sessionSeed
 * @param {number} batchIndex
 * @returns {number} uint32
 */
export function batchSeedOf(sessionSeed, batchIndex) {
  return mix32((sessionSeed + Math.imul(batchIndex, GOLDEN_GAMMA)) >>> 0);
}

/**
 * mulberry32 伪随机数生成器。每次调用返回 [0, 1) 内的浮点数。
 * 输出为 uint32 除以 2^32，该除法在 IEEE 754 双精度下精确，因此各引擎结果逐位一致。
 * @param {number} seed
 * @returns {() => number}
 */
export function mulberry32(seed) {
  let a = seed | 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 闭区间整数 [lo, hi]，均匀取值。
 * @param {() => number} rand
 * @param {number} lo 整数
 * @param {number} hi 整数，且 hi ≥ lo
 * @returns {number}
 */
export function rngInt(rand, lo, hi) {
  if (!Number.isInteger(lo) || !Number.isInteger(hi) || hi < lo) {
    throw new RangeError(`rngInt: need integers with lo <= hi, got [${lo}, ${hi}]`);
  }
  return lo + Math.floor(rand() * (hi - lo + 1));
}

/**
 * 部分 Fisher–Yates：从 items 中不重复地取前 k 个，返回新数组，不修改 items。
 * k 超过 items.length 时返回全部元素的随机排列。
 * @param {() => number} rand
 * @param {readonly unknown[]} items
 * @param {number} k 非负整数
 * @returns {unknown[]}
 */
export function shuffledPrefix(rand, items, k) {
  if (!Number.isInteger(k) || k < 0) {
    throw new RangeError(`shuffledPrefix: k must be a non-negative integer, got ${String(k)}`);
  }
  const n = items.length;
  const take = Math.min(k, n);
  const a = items.slice();
  for (let i = 0; i < take; i++) {
    const j = i + Math.floor(rand() * (n - i));
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  }
  a.length = take;
  return a;
}
