// spares.js 的性质测试：备用尸体（Hanging_Body）部件分配（Property 10）。
// 设计依据：.kiro/specs/clocktower-lab-game/design.md「Property 10: 备用尸体分配」；
// 需求 10.2、10.3、10.4、10.5、10.8、26.3。
//
// 断言范围：形状、部件数范围、真子集、单具内无重复、确定性。
// 不断言跨具重复（需求 10.6 允许重复），也不断言不同 batchSeed 结果不同（那是 Property 11，见 rng.test.mjs）。
//
// 文件结构（任务 4.3–4.7 的测试请追加到 describe('spares') 内，与下面的分组并列）：
//   describe('spares')
//     describe('4.2 Property 10: 备用尸体分配')

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ATTRIBUTE_WEIGHTS,
  HOIST_DOWN_S,
  HOIST_LIFT,
  HOIST_UP_S,
  PARTS_PER_BODY_RANGE,
} from '../src/config.js';
import { buildPartTable } from '../src/logic/parts.js';
import { crackPolygon, distributeBatch, hoistTween, rollAttribute } from '../src/logic/spares.js';
import { forAll, g } from './pbt.mjs';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TEST_DIR, '..', '..', '..');
const ASSET_ROOT = join(REPO_ROOT, 'packages', 'body-atlas-assets');
const manifest = JSON.parse(readFileSync(join(ASSET_ROOT, 'manifest.json'), 'utf8'));

/** 按 manifest.assets.male[layer].path 读取男性图层 JSON；manifest 缺少条目时直接失败。 */
function readMaleLayer(layer) {
  const entry = manifest.assets?.male?.[layer];
  assert.ok(entry && typeof entry.path === 'string', `manifest 中缺少 male.${layer}`);
  return JSON.parse(readFileSync(join(ASSET_ROOT, entry.path), 'utf8'));
}

const UINT32_MAX = 0xffffffff;
const PBT_RUNS = 200;
const PART_ID_SPACE = 10000;
/** 合成 partOrder 的长度范围。下限 2 是 distributeBatch 的最小合法输入，因此不会触发其 RangeError。 */
const SYNTH_MIN_PARTS = 2;
const SYNTH_MAX_PARTS = 30;

/** 真实男性 Body_Part_Set 的规范顺序：骨骼 partOrder 后接脏腑 zOrder（parts.js 的 order）。 */
const MALE_ORDER = buildPartTable(readMaleLayer('skeleton'), readMaleLayer('organs')).order;

const idNumber = g.int(0, PART_ID_SPACE - 1);
/** 合成部件 ID，形如 part-0 至 part-9999。g.uniqueArray 负责两两不同。 */
const partIdGen = (rand) => `part-${idNumber(rand)}`;

/** 合成输入：任意 batchSeed 与 2–30 个两两不同的部件 ID。 */
const syntheticCaseGen = g.record({
  batchSeed: g.int(0, UINT32_MAX),
  partOrder: g.uniqueArray(partIdGen, { min: SYNTH_MIN_PARTS, max: SYNTH_MAX_PARTS }),
});

/**
 * 检查 distributeBatch 输出的形状与需求 10.2–10.5。
 * 上限为 min(range[1], |partOrder| − 1)，下限为 min(range[0], 上限)，与 spares.js 的设计一致。
 * @param {string[][]} bodies distributeBatch 的返回值
 * @param {readonly string[]} partOrder 输入的部件顺序
 * @param {readonly [number, number]} [range=PARTS_PER_BODY_RANGE]
 */
function assertDistribution(bodies, partOrder, range = PARTS_PER_BODY_RANGE) {
  assert.equal(bodies.length, 3, 'distributeBatch 应返回 3 具尸体');
  const universe = new Set(partOrder);
  const upper = Math.min(range[1], partOrder.length - 1);
  const lower = Math.min(range[0], upper);
  bodies.forEach((body, i) => {
    assert.ok(
      body.length < partOrder.length,
      `第 ${i} 具部件数 ${body.length} 不是 partOrder（长度 ${partOrder.length}）的真子集`,
    );
    assert.ok(
      body.length >= lower && body.length <= upper,
      `第 ${i} 具部件数 ${body.length} 不在 [${lower}, ${upper}] 内`,
    );
    for (const id of body) {
      assert.ok(universe.has(id), `第 ${i} 具包含 partOrder 之外的部件 ${id}`);
    }
    assert.equal(new Set(body).size, body.length, `第 ${i} 具内部存在重复部件`);
  });
}

describe('spares', () => {
  describe('4.2 Property 10: 备用尸体分配', () => {
    // **Validates: Requirements 10.2, 10.3, 10.4, 10.5, 10.8, 26.3**
    test('合成 partOrder：返回 3 具，每具为真子集且数量在范围内、无重复，相同输入结果确定', () => {
      forAll(
        syntheticCaseGen,
        ({ batchSeed, partOrder }) => {
          const bodies = distributeBatch(batchSeed, partOrder);
          assertDistribution(bodies, partOrder);
          assert.deepEqual(distributeBatch(batchSeed, partOrder), bodies, '相同输入两次调用的结果不同');
        },
        { runs: PBT_RUNS },
      );
    });

    // **Validates: Requirements 10.2, 10.3, 10.4, 10.5, 10.8, 26.3**
    test('真实 male 部件顺序（骨骼 18 + 脏腑 12）：同样的约束对任意 batchSeed 成立', () => {
      const expectedCount = manifest.assets.male.skeleton.partCount + manifest.assets.male.organs.partCount;
      assert.equal(MALE_ORDER.length, expectedCount, '真实 male 部件顺序的长度与 manifest 的 partCount 之和不一致');

      forAll(
        g.int(0, UINT32_MAX),
        (batchSeed) => {
          const bodies = distributeBatch(batchSeed, MALE_ORDER);
          assertDistribution(bodies, MALE_ORDER);
          assert.deepEqual(distributeBatch(batchSeed, MALE_ORDER), bodies, '相同输入两次调用的结果不同');
        },
        { runs: PBT_RUNS },
      );
    });
  });

  describe('4.3 Property 12: 吊装补间', () => {
    const OPTS = Object.freeze({ up: HOIST_UP_S, down: HOIST_DOWN_S, lift: HOIST_LIFT });
    /** 两段补间的总时长，也是 done 翻转的时刻。 */
    const END = HOIST_UP_S + HOIST_DOWN_S;
    /** 随机 t 的上界，覆盖两段以及 done 之后的区间。 */
    const MAX_T = 3;
    const TOL = 1e-9;
    /**
     * 边界两侧的采样步长。oldY 在 up 附近的斜率约为 2300 单位每秒，
     * 步长 1e-13 带来的变化约 2e-10，低于 TOL。
     */
    const EPS = 1e-13;

    const tween = (t) => hoistTween(t, OPTS);
    /** 两个独立的随机时间，调用 sorted 后得到 t1 ≤ t2。 */
    const pairIn = (lo, hi) => g.record({ a: g.float(lo, hi), b: g.float(lo, hi) });
    const sorted = ({ a, b }) => (a <= b ? [a, b] : [b, a]);

    // **Validates: Requirements 11.4**
    test('阶段划分：[0, up) 时新 Batch 停在顶部之外；[up, up+down) 时旧 Batch 停在顶部之外；up+down 之后补间完成', () => {
      forAll(
        g.float(0, HOIST_UP_S),
        (t) => {
          const r = tween(t);
          assert.equal(r.newY, -HOIST_LIFT, `t=${t} 时新 Batch 应停在顶部之外`);
          assert.equal(r.done, false);
          assert.ok(r.oldY >= -HOIST_LIFT && r.oldY <= 0, `t=${t} 时 oldY=${r.oldY} 超出 [-lift, 0]`);
        },
        { runs: PBT_RUNS },
      );
      forAll(
        g.float(HOIST_UP_S, END),
        (t) => {
          const r = tween(t);
          assert.equal(r.oldY, -HOIST_LIFT, `t=${t} 时旧 Batch 应已移出 Scene`);
          assert.equal(r.done, false);
          assert.ok(r.newY >= -HOIST_LIFT && r.newY <= 0, `t=${t} 时 newY=${r.newY} 超出 [-lift, 0]`);
        },
        { runs: PBT_RUNS },
      );
      forAll(
        g.float(END, MAX_T),
        (t) => {
          const r = tween(t);
          assert.equal(r.done, true, `t=${t} 时补间应已完成`);
          assert.equal(r.oldY, -HOIST_LIFT);
          assert.equal(r.newY, 0);
        },
        { runs: PBT_RUNS },
      );
    });

    // **Validates: Requirements 11.4**
    test('连续性：up 与 up+down 两处的端点值与前后段一致（误差 < 1e-9）', () => {
      const expectAt = (t, oldY, newY) => {
        const r = tween(t);
        assert.ok(Math.abs(r.oldY - oldY) < TOL, `t=${t} 时 oldY=${r.oldY}，期望 ${oldY}`);
        assert.ok(Math.abs(r.newY - newY) < TOL, `t=${t} 时 newY=${r.newY}，期望 ${newY}`);
      };
      // up 处：前段结束值与后段起始值同为 (−lift, −lift)。
      expectAt(HOIST_UP_S, -HOIST_LIFT, -HOIST_LIFT);
      // up + down 处：后段结束值为 (−lift, 0)。
      expectAt(END, -HOIST_LIFT, 0);
      // 两侧极小步长内的取值应与端点一致。
      for (const boundary of [HOIST_UP_S, END]) {
        const edge = tween(boundary);
        for (const t of [boundary - EPS, boundary + EPS]) {
          const r = tween(t);
          assert.ok(
            Math.abs(r.oldY - edge.oldY) < TOL && Math.abs(r.newY - edge.newY) < TOL,
            `边界 ${boundary} 附近 t=${t} 不连续：(${r.oldY}, ${r.newY}) 与 (${edge.oldY}, ${edge.newY})`,
          );
        }
      }
    });

    // **Validates: Requirements 11.4**
    test('时长：up + down ≤ 1.5 秒；done 恰在总时长处翻转；默认参数与显式传入的 config 常量一致', () => {
      assert.ok(HOIST_UP_S + HOIST_DOWN_S <= 1.5, `补间总时长 ${HOIST_UP_S + HOIST_DOWN_S} 秒超过 1.5 秒`);
      assert.equal(tween(END - EPS).done, false);
      assert.equal(tween(END).done, true);
      for (const t of [0, HOIST_UP_S, END - EPS, END, END + 1]) {
        assert.deepEqual(hoistTween(t), tween(t), `t=${t} 时默认参数与显式参数的结果不同`);
      }
    });

    // **Validates: Requirements 11.4**
    test('边界不变量：任意 t ≥ 0 时 oldY、newY 位于 [−lift, 0]，且 done 当且仅当 t ≥ up + down', () => {
      forAll(
        g.float(0, MAX_T),
        (t) => {
          const r = tween(t);
          assert.ok(r.oldY >= -HOIST_LIFT && r.oldY <= 0, `t=${t} 时 oldY=${r.oldY} 超出 [-lift, 0]`);
          assert.ok(r.newY >= -HOIST_LIFT && r.newY <= 0, `t=${t} 时 newY=${r.newY} 超出 [-lift, 0]`);
          assert.equal(r.done, t >= END, `t=${t} 时 done=${r.done}`);
        },
        { runs: PBT_RUNS },
      );
    });

    // **Validates: Requirements 11.4**
    test('确定性：同一 t 两次调用的结果完全相同', () => {
      forAll(
        g.float(0, MAX_T),
        (t) => {
          assert.deepEqual(tween(t), tween(t));
        },
        { runs: PBT_RUNS },
      );
    });

    // **Validates: Requirements 11.4**
    test('单调性：第一段内 oldY 单调不增，第二段内 newY 单调不减', () => {
      forAll(
        pairIn(0, HOIST_UP_S),
        (p) => {
          const [t1, t2] = sorted(p);
          assert.ok(tween(t2).oldY <= tween(t1).oldY, `t1=${t1}, t2=${t2}: oldY 增大`);
        },
        { runs: PBT_RUNS },
      );
      forAll(
        pairIn(HOIST_UP_S, END),
        (p) => {
          const [t1, t2] = sorted(p);
          assert.ok(tween(t2).newY >= tween(t1).newY, `t1=${t1}, t2=${t2}: newY 减小`);
        },
        { runs: PBT_RUNS },
      );
    });

    // **Validates: Requirements 11.4**
    test('全局单调性：任意 t1 ≤ t2 时 oldY 不增、newY 不减（跨越两段与 done 之后）', () => {
      forAll(
        pairIn(0, MAX_T),
        (p) => {
          const [t1, t2] = sorted(p);
          const a = tween(t1);
          const b = tween(t2);
          assert.ok(b.oldY <= a.oldY, `t1=${t1}, t2=${t2}: oldY 增大`);
          assert.ok(b.newY >= a.newY, `t1=${t1}, t2=${t2}: newY 减小`);
        },
        { runs: PBT_RUNS },
      );
    });
  });

  describe('4.4 Property 27: 属性抽取确定性', () => {
    /** 五种合法的 Attribute 取值（需求 20）。 */
    const ATTRIBUTES = new Set(['Common', 'Withered', 'Cursed', 'Cracked', 'Spectral']);

    /** 一次 rollAttribute 调用的输入：Batch_Seed、Hanging_Body 序号与真实 Body_Part_Set 中的部件 ID。 */
    const callGen = g.record({
      batchSeed: g.int(0, UINT32_MAX),
      bodyIndex: g.int(0, 2),
      partId: g.pick(MALE_ORDER),
    });

    // **Validates: Requirements 20.1, 20.3**
    test('确定性：相同的 batchSeed、序号与部件 ID 两次调用结果严格相等，且属于五种 Attribute', () => {
      forAll(
        callGen,
        ({ batchSeed, bodyIndex, partId }) => {
          const first = rollAttribute(batchSeed, bodyIndex, partId);
          const second = rollAttribute(batchSeed, bodyIndex, partId);
          assert.equal(second, first, '相同参数两次调用的结果不同');
          assert.ok(ATTRIBUTES.has(first), `结果 ${String(first)} 不是五种 Attribute 之一`);
        },
        { runs: PBT_RUNS },
      );
    });

    // **Validates: Requirements 20.1, 20.3**
    test('与调用顺序无关：先正序记录一批调用结果，再逆序重新调用，结果逐项一致', () => {
      forAll(
        g.array(callGen, { min: 5, max: 40 }),
        (inputs) => {
          const call = ({ batchSeed, bodyIndex, partId }) => rollAttribute(batchSeed, bodyIndex, partId);
          const recorded = inputs.map(call);
          const replayed = new Array(inputs.length);
          for (let i = inputs.length - 1; i >= 0; i--) {
            replayed[i] = call(inputs[i]);
          }
          assert.deepEqual(replayed, recorded, '逆序调用的结果与正序记录不一致');
        },
        { runs: PBT_RUNS },
      );
    });

    // **Validates: Requirements 20.1, 20.3**
    test('结果仅取决于参数：weights 换成新构造的深拷贝后结果不变', () => {
      forAll(
        callGen,
        ({ batchSeed, bodyIndex, partId }) => {
          const copy = structuredClone(ATTRIBUTE_WEIGHTS);
          assert.notEqual(copy, ATTRIBUTE_WEIGHTS, '深拷贝应为新对象');
          assert.deepEqual(copy, ATTRIBUTE_WEIGHTS, '深拷贝的内容应与 ATTRIBUTE_WEIGHTS 相同');
          const fromCopy = rollAttribute(batchSeed, bodyIndex, partId, copy);
          const fromConfig = rollAttribute(batchSeed, bodyIndex, partId, ATTRIBUTE_WEIGHTS);
          assert.equal(fromCopy, fromConfig, '深拷贝 weights 得到的结果与原对象不同');
          assert.equal(
            rollAttribute(batchSeed, bodyIndex, partId),
            fromConfig,
            '省略 weights 时的结果应与传入 ATTRIBUTE_WEIGHTS 时相同',
          );
        },
        { runs: PBT_RUNS },
      );
    });

    // **Validates: Requirements 20.1, 20.3**
    test('参数敏感性（统计）：在 runs 个样本中，改变 partId 与改变 bodyIndex 时结果各至少有一次不同', (t) => {
      const partCount = MALE_ORDER.length;
      const sensitivityGen = g.record({
        batchSeed: g.int(0, UINT32_MAX),
        bodyIndex: g.int(0, 2),
        otherBodyIndex: g.int(0, 1),
        partIndex: g.int(0, partCount - 1),
        otherPartIndex: g.int(0, partCount - 2),
      });

      let samples = 0;
      let partChanged = 0;
      let bodyChanged = 0;
      forAll(
        sensitivityGen,
        ({ batchSeed, bodyIndex, otherBodyIndex, partIndex, otherPartIndex }) => {
          // 把 [0, n-2] 上的偏移映射到 [0, n-1] 中除原值以外的值，保证"改变"后的参数一定不同于原参数。
          const partId = MALE_ORDER[partIndex];
          const otherPartId = MALE_ORDER[otherPartIndex >= partIndex ? otherPartIndex + 1 : otherPartIndex];
          const otherBody = otherBodyIndex >= bodyIndex ? otherBodyIndex + 1 : otherBodyIndex;

          const base = rollAttribute(batchSeed, bodyIndex, partId);
          samples += 1;
          if (rollAttribute(batchSeed, bodyIndex, otherPartId) !== base) partChanged += 1;
          if (rollAttribute(batchSeed, otherBody, partId) !== base) bodyChanged += 1;
        },
        { runs: PBT_RUNS },
      );

      t.diagnostic(
        `样本 ${samples}：改变 partId 时结果不同 ${partChanged} 次；改变 bodyIndex 时结果不同 ${bodyChanged} 次`,
      );
      assert.ok(partChanged > 0, `改变 partId 时结果从未不同（${samples} 个样本），抽取可能与部件 ID 无关`);
      assert.ok(bodyChanged > 0, `改变 bodyIndex 时结果从未不同（${samples} 个样本），抽取可能与序号无关`);
    });
  });

  describe('4.5 Property 28: 属性频率分布', () => {
    /** 样本数下限（需求 20.4：不少于 10,000 个样本）。 */
    const SAMPLE_COUNT = 10000;
    /**
     * 派生样本集合的固定基准种子。forAll 的第 i 个样本由 deriveSeed(SAMPLE_SEED, i) 生成，
     * 每个样本的生成种子互不相同，且整个集合只依赖这一个基准种子。
     */
    const SAMPLE_SEED = 0x20044ab1;
    /** 经验频率与权重之差的上限，单位为百分点（需求 20.4）。 */
    const TOLERANCE_PP = 3;
    const ATTRIBUTE_NAMES = ['Common', 'Withered', 'Cursed', 'Cracked', 'Spectral'];

    /** 单个 spare Part_Instance 的抽取输入：Batch_Seed、Hanging_Body 序号与真实 male 部件 ID。 */
    const sampleGen = g.record({
      batchSeed: g.int(0, UINT32_MAX),
      bodyIndex: g.int(0, 2),
      partId: g.pick(MALE_ORDER),
    });

    // **Validates: Requirements 20.4**
    test('10,000 组不同 (Batch_Seed, 序号, 部件 ID) 样本：每种 Attribute 的频率与权重之差不超过 3 个百分点', (t) => {
      const weightSum = ATTRIBUTE_NAMES.reduce((sum, name) => sum + ATTRIBUTE_WEIGHTS[name], 0);
      assert.equal(weightSum, 100, `ATTRIBUTE_WEIGHTS 合计应为 100，实际为 ${weightSum}`);

      const counts = new Map(ATTRIBUTE_NAMES.map((name) => [name, 0]));
      const keys = new Set();
      forAll(
        sampleGen,
        ({ batchSeed, bodyIndex, partId }) => {
          keys.add(`${batchSeed}|${bodyIndex}|${partId}`);
          const attribute = rollAttribute(batchSeed, bodyIndex, partId, ATTRIBUTE_WEIGHTS);
          assert.ok(counts.has(attribute), `抽取结果 ${String(attribute)} 不是五种 Attribute 之一`);
          counts.set(attribute, counts.get(attribute) + 1);
        },
        { runs: SAMPLE_COUNT, seed: SAMPLE_SEED },
      );

      assert.equal(keys.size, SAMPLE_COUNT, `样本中存在重复的 (Batch_Seed, 序号, 部件 ID)，只有 ${keys.size} 组不同`);

      const lines = ATTRIBUTE_NAMES.map((name) => {
        const observed = (100 * counts.get(name)) / SAMPLE_COUNT;
        return `${name} ${observed.toFixed(2)}%（权重 ${ATTRIBUTE_WEIGHTS[name]}%，差 ${Math.abs(observed - ATTRIBUTE_WEIGHTS[name]).toFixed(2)} 个百分点）`;
      });
      t.diagnostic(`样本数 ${SAMPLE_COUNT}：${lines.join('；')}`);

      for (const name of ATTRIBUTE_NAMES) {
        const observed = (100 * counts.get(name)) / SAMPLE_COUNT;
        const diff = Math.abs(observed - ATTRIBUTE_WEIGHTS[name]);
        assert.ok(
          diff <= TOLERANCE_PP,
          `${name} 的经验频率 ${observed.toFixed(2)}% 与权重 ${ATTRIBUTE_WEIGHTS[name]}% 之差为 ${diff.toFixed(2)} 个百分点，超过 ${TOLERANCE_PP}`,
        );
      }
    });
  });

  describe('4.6 Property 29: Cracked 缺口位于包围盒内', () => {
    /** 包围盒宽高范围（部件尺寸量级，单位为部件局部坐标）。 */
    const SIZE_MIN = 4;
    const SIZE_MAX = 200;
    /** 包围盒左上角坐标的取值范围，覆盖负坐标与正坐标。 */
    const ORIGIN_RANGE = 100;
    /** 顶点与包围盒边界比较时允许的浮点误差。 */
    const TOL = 1e-9;
    const MIN_VERTICES = 3;

    /**
     * 单次 crackPolygon 调用的输入。宽高由 g.float 在 [4, 200) 内生成，因此严格为正；
     * maxX、maxY 由 minX + width、minY + height 推出，保证 maxX > minX 且 maxY > minY。
     */
    const caseGen = g.record({
      minX: g.float(-ORIGIN_RANGE, ORIGIN_RANGE),
      minY: g.float(-ORIGIN_RANGE, ORIGIN_RANGE),
      width: g.float(SIZE_MIN, SIZE_MAX),
      height: g.float(SIZE_MIN, SIZE_MAX),
      seed: g.int(0, UINT32_MAX),
    });
    const toBBox = ({ minX, minY, width, height }) => ({
      minX,
      minY,
      maxX: minX + width,
      maxY: minY + height,
    });

    // **Validates: Requirements 20.8**
    test('顶点全部位于包围盒闭区间内（容差 1e-9），且顶点数不少于 3', () => {
      forAll(
        caseGen,
        (c) => {
          const bbox = toBBox(c);
          const polygon = crackPolygon(bbox, c.seed);
          assert.ok(Array.isArray(polygon), 'crackPolygon 应返回数组');
          assert.ok(
            polygon.length >= MIN_VERTICES,
            `顶点数 ${polygon.length} 少于 ${MIN_VERTICES}`,
          );
          for (const [i, v] of polygon.entries()) {
            assert.ok(
              Number.isFinite(v.x) && Number.isFinite(v.y),
              `第 ${i} 个顶点含非有限数 (${v.x}, ${v.y})`,
            );
            assert.ok(
              v.x >= bbox.minX - TOL && v.x <= bbox.maxX + TOL,
              `第 ${i} 个顶点 x=${v.x} 超出包围盒 [${bbox.minX}, ${bbox.maxX}]`,
            );
            assert.ok(
              v.y >= bbox.minY - TOL && v.y <= bbox.maxY + TOL,
              `第 ${i} 个顶点 y=${v.y} 超出包围盒 [${bbox.minY}, ${bbox.maxY}]`,
            );
          }
        },
        { runs: PBT_RUNS },
      );
    });

    // **Validates: Requirements 20.8**
    test('确定性：相同的 seed 与 bbox 两次调用结果完全相同', () => {
      forAll(
        caseGen,
        (c) => {
          const bbox = toBBox(c);
          assert.deepEqual(crackPolygon(bbox, c.seed), crackPolygon(bbox, c.seed));
        },
        { runs: PBT_RUNS },
      );
    });
  });

  describe('4.7 分配单元测试：同一 Batch 内两具尸体的部件集合有交集', () => {
    /**
     * 搜索上限。从 batchSeed = 0 起逐个递增，遇到第一个使 bodies[0] 与 bodies[1] 有交集的种子即停止。
     * 搜索只依赖 distributeBatch 与真实 male 部件顺序 MALE_ORDER，不读取随机源，
     * 因此每次运行找到的都是同一个种子，结果确定。
     */
    const SEED_SEARCH_LIMIT = 1000;

    // **Validates: Requirements 10.6**
    test('从 batchSeed=0 起递增搜索，找到的种子使同一 Batch 的两具尸体部件 ID 有交集，且两者各自无重复、数量在范围内', (t) => {
      const [lo, hi] = PARTS_PER_BODY_RANGE;
      assert.ok(
        MALE_ORDER.length - 1 >= hi,
        `部件总数 ${MALE_ORDER.length} 无法容纳上限 ${hi}，本测试假设上限不会被截断`,
      );

      let found = null;
      for (let seed = 0; seed < SEED_SEARCH_LIMIT; seed++) {
        const [first, second] = distributeBatch(seed, MALE_ORDER);
        if (first.some((id) => second.includes(id))) {
          found = { seed, first, second };
          break;
        }
      }
      assert.ok(found, `在 batchSeed ∈ [0, ${SEED_SEARCH_LIMIT}) 内没有找到同一 Batch 两具尸体部件有交集的种子`);

      const { seed, first, second } = found;
      const shared = first.filter((id) => second.includes(id));
      t.diagnostic(
        `找到的种子 ${seed}：第 0 具 ${first.length} 个部件，第 1 具 ${second.length} 个部件，交集为 ${shared.join(', ')}`,
      );

      assert.ok(shared.length > 0, `种子 ${seed} 下两具尸体的部件集合没有交集`);
      for (const [i, body] of [first, second].entries()) {
        assert.equal(new Set(body).size, body.length, `种子 ${seed} 下第 ${i} 具内部存在重复部件`);
        assert.ok(
          body.length >= lo && body.length <= hi,
          `种子 ${seed} 下第 ${i} 具部件数 ${body.length} 不在 [${lo}, ${hi}] 内`,
        );
      }
    });
  });
});
