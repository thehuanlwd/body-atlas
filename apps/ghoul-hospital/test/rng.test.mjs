// rng 相关测试。当前包含 Batch_Seed 单射的性质测试（Property 11）。
// 设计依据：.kiro/specs/clocktower-lab-game/design.md「Property 11: Batch_Seed 单射」；需求 10.7。
//
// 文件结构（任务 1.5 的 rng 单元测试请追加到 describe('rng') 内，与下面的 Property 11 块并列）：
//   describe('rng')
//     describe('Property 11: Batch_Seed 单射')

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  batchSeedOf,
  deriveSeed,
  hashString,
  mix32,
  mulberry32,
  rngInt,
  shuffledPrefix,
} from '../src/logic/rng.js';
import { forAll, g } from './pbt.mjs';

const UINT32_MAX = 0xffffffff;
const PBT_RUNS = 100;
const ENUM_COUNT = 100000;
const ENUM_SEEDS = [0, 0xc0ffee, UINT32_MAX];
/** 边界 Batch_Index：0、1、2^31−1、2^32−1。 */
const BOUNDARY_INDICES = [0, 1, 0x7fffffff, UINT32_MAX];

/**
 * Batch_Index 生成器，三路等概率混合：
 * 全域 [0, 2^32)；速度上可取的 [0, 1e6]（真实会话的 Batch_Index 只会落在小区间内）；边界值。
 */
const batchIndexGen = g.oneOf(
  g.int(0, UINT32_MAX),
  g.int(0, 1e6),
  g.pick(BOUNDARY_INDICES),
);

describe('rng', () => {
  describe('Property 11: Batch_Seed 单射', () => {
    test('对固定 sessionSeed，任意两个不同的 batchIndex 得到不同的 batchSeed', () => {
      let distinctPairs = 0;
      forAll(
        g.record({
          sessionSeed: g.int(0, UINT32_MAX),
          i: batchIndexGen,
          j: batchIndexGen,
        }),
        ({ sessionSeed, i, j }) => {
          // 相同的 batchIndex 不构成"两个不同的 Batch_Index"，跳过。
          if (i === j) return true;
          distinctPairs += 1;
          return batchSeedOf(sessionSeed, i) !== batchSeedOf(sessionSeed, j);
        },
        { runs: PBT_RUNS },
      );
      // 防止生成器退化后几乎所有样本都被跳过，从而空洞地通过。
      assert.ok(
        distinctPairs >= PBT_RUNS * 0.9,
        `only ${distinctPairs} of ${PBT_RUNS} generated pairs had distinct batchIndex`,
      );
    });

    test(`枚举：batchIndex ∈ [0, ${ENUM_COUNT}) 内 batchSeed 无碰撞`, () => {
      for (const sessionSeed of ENUM_SEEDS) {
        const seen = new Set();
        for (let i = 0; i < ENUM_COUNT; i++) seen.add(batchSeedOf(sessionSeed, i));
        assert.equal(seen.size, ENUM_COUNT, `batchSeed collision for sessionSeed ${sessionSeed}`);
      }
    });

    test('边界 batchIndex（0、1、2^31−1、2^32−1）两两得到不同的 batchSeed', () => {
      for (const sessionSeed of ENUM_SEEDS) {
        const seeds = BOUNDARY_INDICES.map((i) => batchSeedOf(sessionSeed, i));
        assert.equal(
          new Set(seeds).size,
          BOUNDARY_INDICES.length,
          `batchSeed collision at boundary indices for sessionSeed ${sessionSeed}`,
        );
      }
    });
  });

  describe('1.5 rng 单元测试', () => {
    /** mulberry32(1) 前 5 个输出，来自任务 1.2 汇报，已在运行时核对与实现逐位相等。 */
    const MULBERRY32_SEED1_FLOATS = [
      0.6270739405881613,
      0.002735721180215478,
      0.5274470399599522,
      0.9810509674716741,
      0.9683778982143849,
    ];
    /** 同一组输出乘以 2^32 后的 uint32 形式。 */
    const MULBERRY32_SEED1_UINT32 = [2693262067, 11749833, 2265367787, 4213581821, 4159151403];

    test('mulberry32(1) 前 5 个输出与锁定的浮点值严格相等', () => {
      const rand = mulberry32(1);
      for (let i = 0; i < MULBERRY32_SEED1_FLOATS.length; i++) {
        assert.equal(rand(), MULBERRY32_SEED1_FLOATS[i], `mulberry32(1) 第 ${i} 个输出`);
      }
    });

    test('mulberry32(1) 前 5 个输出乘以 2^32 后与锁定的 uint32 值相等', () => {
      const rand = mulberry32(1);
      for (let i = 0; i < MULBERRY32_SEED1_UINT32.length; i++) {
        assert.equal(rand() * 4294967296, MULBERRY32_SEED1_UINT32[i], `mulberry32(1) 第 ${i} 个 uint32 输出`);
      }
    });

    test('mix32(0) === 0', () => {
      assert.equal(mix32(0), 0);
    });

    test('mix32 输出为 uint32（整数且 0 ≤ x < 2^32）', () => {
      const samples = [-1, -2147483648, 1, 0x7fffffff, 0x80000000, UINT32_MAX];
      for (let i = 0; i < 1000; i++) samples.push(i * 0x9e3779b9);
      for (const x of samples) {
        const y = mix32(x);
        assert.ok(Number.isInteger(y), `mix32(${x}) 不是整数：${y}`);
        assert.ok(y >= 0 && y < 2 ** 32, `mix32(${x}) 超出 uint32 范围：${y}`);
      }
    });

    test('hashString 与 FNV-1a 标准测试向量一致', () => {
      assert.equal(hashString(''), 0x811c9dc5);
      assert.equal(hashString('a'), 0xe40c292c);
      assert.equal(hashString('foobar'), 0xbf9cf968);
    });

    test('rngInt(mulberry32(7), 4, 12) 结果为 [4, 12] 内整数，连续 1000 次覆盖两端点', () => {
      const rand = mulberry32(7);
      const seen = new Set();
      for (let i = 0; i < 1000; i++) {
        const v = rngInt(rand, 4, 12);
        assert.ok(Number.isInteger(v), `第 ${i} 次结果不是整数：${v}`);
        assert.ok(v >= 4 && v <= 12, `第 ${i} 次结果越界：${v}`);
        seen.add(v);
      }
      assert.ok(seen.has(4), '1000 次内未出现端点 4');
      assert.ok(seen.has(12), '1000 次内未出现端点 12');
    });

    test('shuffledPrefix 不修改入参，返回长度为 min(k, n) 且元素两两不同', () => {
      const items = Array.from({ length: 10 }, (_, i) => i);
      const snapshot = items.slice();
      const rand = mulberry32(3);

      const out = shuffledPrefix(rand, items, 4);
      assert.deepEqual(items, snapshot, '入参被修改');
      assert.equal(out.length, 4);
      assert.equal(new Set(out).size, 4, '返回元素有重复');
      for (const x of out) assert.ok(items.includes(x), `返回了非入参元素：${x}`);

      // k 超过 n 时返回全部元素的一个排列，长度为 n。
      const all = shuffledPrefix(rand, items, 25);
      assert.equal(all.length, 10);
      assert.equal(new Set(all).size, 10, '返回元素有重复');
      assert.deepEqual(items, snapshot, '入参被修改');
    });

    test('deriveSeed 对相同参数结果相等，对 1000 个不同字符串键结果两两不同', () => {
      assert.equal(deriveSeed(42, 'board', 3), deriveSeed(42, 'board', 3));
      const seen = new Set();
      for (let i = 0; i < 1000; i++) seen.add(deriveSeed(42, `key-${i}`));
      assert.equal(seen.size, 1000, '不同字符串键出现碰撞');
    });
  });
});
