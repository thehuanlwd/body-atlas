// Property 31：Scored_Part 选择（需求 21.1）。
// 被测模块：src/logic/evaluator.js 的 evaluate，只检查输出中的 scoredParts 与 partScores。
// 参考候选分在本文件内独立实现，不调用被测模块的 partScoreCandidate 或 rotationError。
// 本文件之后还会追加 6.12–6.14 的测试，因此每个任务编号使用一个 describe 分组。
// 性质由 test/pbt.mjs 的 forAll 与 g 驱动，每条性质 100 组输入，可用 PBT_SEED 复现。

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { forAll, g } from './pbt.mjs';
import { evaluate } from '../src/logic/evaluator.js';
import { shuffledPrefix } from '../src/logic/rng.js';
import {
  ECTO_MAX,
  MAX_DISTANCE,
  MAX_ROTATION,
  SATISFACTION_WEIGHTS,
  TIP_RATE,
} from '../src/config.js';

const RUNS = 100;
/** 浮点比较容差，与 evaluator-scoring.test.mjs 一致。 */
const TOL = 1e-9;

/** Body_Space 范围，即 viewBox="0 0 560 920"。 */
const BODY_BOUNDS = { minX: 0, maxX: 560, minY: 0, maxY: 920 };
/** partId 候选池。每组输入从中取 3 到 8 个作为 Body_Part_Set。 */
const PART_POOL = ['skull', 'pi', 'gan', 'xin', 'shen', 'fei', 'dachang', 'xiaochang'];
const ATTRIBUTES = ['Common', 'Withered', 'Cursed', 'Cracked', 'Spectral'];
/** iid 的首字符。与序号拼接后必定唯一，且字典序与序号顺序不一致，便于检验字符串比较。 */
const IID_LETTERS = ['a', 'b', 'c', 'd', 'e'];

const JOB = { reward: 100, clauses: [] };
const PARAMS = {
  ecto: ECTO_MAX,
  ectoMax: ECTO_MAX,
  maxDistance: MAX_DISTANCE,
  maxRotation: MAX_ROTATION,
  weights: SATISFACTION_WEIGHTS,
  tipRate: TIP_RATE,
};

const genPoint = g.point(BODY_BOUNDS);
const genAngle = g.angle();
const genJitter = g.float(-60, 60);
const genAngleJitter = g.float(-100, 100);
const genBool = g.bool();

/** 随机位姿：位置在 Body_Space 内，角度在 [0, 360) 内。 */
const genPose = (rand) => ({ ...genPoint(rand), angle: genAngle(rand) });

/** 位于目标附近的位姿。这样部件有机会得到正的候选分，而不是全部为 0。 */
function nearPose(target) {
  return (rand) => ({
    x: target.x + genJitter(rand),
    y: target.y + genJitter(rand),
    angle: target.angle + genAngleJitter(rand),
  });
}

/** Target_Pose 表：3 到 8 个互不相同的 partId，每个对应一条随机位姿。 */
function genTargets(rand) {
  const n = g.int(3, PART_POOL.length)(rand);
  const ids = shuffledPrefix(rand, PART_POOL, n);
  const targets = {};
  for (const id of ids) targets[id] = genPose(rand);
  return targets;
}

/** 单个 Placed_Part（尚未分配 iid）。partId 只从 targets 的键中选取。 */
function genPlacedPart(targets) {
  const ids = Object.keys(targets);
  return (rand) => {
    const partId = g.pick(ids)(rand);
    const pose = genBool(rand) ? nearPose(targets[partId])(rand) : genPose(rand);
    return {
      partId,
      ...pose,
      attribute: g.pick(ATTRIBUTES)(rand),
      original: genBool(rand),
    };
  };
}

/**
 * 对同一 partId 的部件，以约 1/2 的概率让它们共享第一个实例的位姿。
 * 共享位姿时候选分由相同的浮点运算得到，结果逐位相等，因此会出现真正的并列。
 */
function shareTiedPoses(rand, body) {
  const out = body.slice();
  for (const id of new Set(body.map((p) => p.partId))) {
    const indices = [];
    out.forEach((p, i) => {
      if (p.partId === id) indices.push(i);
    });
    if (indices.length < 2 || !genBool(rand)) continue;
    const { x, y, angle } = out[indices[0]];
    for (const i of indices) out[i] = { ...out[i], x, y, angle };
  }
  return out;
}

/**
 * 一组输入：Target_Pose 表、Final_Body（0 至 20 个 Placed_Part）及其随机置换。
 * iid 为 "首字符 + 序号"，因此全部唯一。
 */
function genCase(rand) {
  const targets = genTargets(rand);
  const parts = g.array(genPlacedPart(targets), { min: 0, max: 20 })(rand);
  const withIds = parts.map((p, i) => ({ iid: `${g.pick(IID_LETTERS)(rand)}${i}`, ...p }));
  const finalBody = shareTiedPoses(rand, withIds);
  const permuted = shuffledPrefix(rand, finalBody, finalBody.length);
  return { targets, finalBody, permuted };
}

/** 参考候选分：逐项对应需求 22.2 的公式。角度差改用 (d mod 360 + 360) mod 360 的方式规约，与被测代码不同。 */
function refCandidate(part, target) {
  const dx = part.x - target.x;
  const dy = part.y - target.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const diff = (((part.angle - target.angle) % 360) + 360) % 360;
  const rotErr = Math.min(diff, 360 - diff);
  return 100 * Math.max(0, 1 - dist / MAX_DISTANCE) * Math.max(0, 1 - rotErr / MAX_ROTATION);
}

/**
 * 参考 Scored_Part：先收集该 partId 的全部候选分，再取最高分。
 * 最高分并列时，在并列实例中用 < 比较取 iid 最小者。没有候选时返回 null。
 * firstTiedIid 为并列实例中在数组里最靠前者，用于统计 iid 规则是否真的改变了结果。
 */
function refScoredPart(finalBody, target, partId) {
  const cands = finalBody
    .filter((p) => p.partId === partId)
    .map((p) => ({ iid: p.iid, score: refCandidate(p, target) }));
  if (cands.length === 0) return null;
  const top = Math.max(...cands.map((c) => c.score));
  const tied = cands.filter((c) => c.score === top).map((c) => c.iid);
  let minIid = tied[0];
  for (const iid of tied) if (iid < minIid) minIid = iid;
  return { iid: minIid, score: top, tiedCount: tied.length, firstTiedIid: tied[0] };
}

describe('6.11 Scored_Part 选择（Property 31）', () => {
  // **Validates: Requirements 21.1**
  test('Scored_Part 为候选分最高的实例，并列时取 iid 字典序最小者，无候选时为 null', (t) => {
    let runs = 0;
    let tieEvents = 0; // 最高分被两个及以上实例并列的 (样本, partId) 次数
    let positiveTies = 0; // 其中并列分数大于 0 的次数
    let tieBreakChangedResult = 0; // 并列时 iid 规则选中的实例不是数组中最靠前的并列实例的次数

    forAll(
      genCase,
      ({ targets, finalBody }) => {
        runs++;
        const res = evaluate(JOB, finalBody, targets, PARAMS);
        for (const partId of Object.keys(targets)) {
          const ref = refScoredPart(finalBody, targets[partId], partId);
          if (ref === null) {
            assert.equal(res.scoredParts[partId], null, `${partId}: 无候选时 scoredParts 应为 null`);
            assert.equal(res.partScores[partId], 0, `${partId}: 无候选时 partScores 应为 0`);
            continue;
          }
          assert.equal(res.scoredParts[partId], ref.iid, `${partId}: Scored_Part 应为 ${ref.iid}`);
          assert.ok(
            Math.abs(res.partScores[partId] - ref.score) < TOL,
            `${partId}: partScores = ${res.partScores[partId]}，期望 ${ref.score}`,
          );
          if (ref.tiedCount >= 2) {
            tieEvents++;
            if (ref.score > 0) positiveTies++;
            if (ref.iid !== ref.firstTiedIid) tieBreakChangedResult++;
          }
        }
      },
      { runs: RUNS },
    );

    t.diagnostic(
      `运行样本数 ${runs}；并列分支覆盖次数 ${tieEvents}（其中分数大于 0 的 ${positiveTies} 次，` +
        `iid 规则改变结果的 ${tieBreakChangedResult} 次）`,
    );
    assert.equal(runs, RUNS);
    assert.ok(tieEvents > 0, '样本中没有出现候选分并列的情形');
    assert.ok(positiveTies > 0, '样本中没有出现分数大于 0 的并列情形');
    assert.ok(tieBreakChangedResult > 0, '样本中 iid 字典序规则从未改变结果');
  });

  // **Validates: Requirements 21.1**
  test('Scored_Part 与 Final_Body 的顺序无关', () => {
    forAll(
      genCase,
      ({ targets, finalBody, permuted }) => {
        const a = evaluate(JOB, finalBody, targets, PARAMS).scoredParts;
        const b = evaluate(JOB, permuted, targets, PARAMS).scoredParts;
        assert.deepEqual(b, a);
      },
      { runs: RUNS },
    );
  });
});

describe('6.11 Scored_Part 选择（示例）', () => {
  const targets = { gan: { x: 100, y: 200, angle: 30 } };
  const onTarget = { x: 100, y: 200, angle: 30 };

  // **Validates: Requirements 21.1**
  test('并列时选 iid 字典序最小者，与数组顺序无关；无候选时为 null', () => {
    const b2 = { iid: 'b2', partId: 'gan', ...onTarget, attribute: 'Common', original: false };
    const a9 = { iid: 'a9', partId: 'gan', ...onTarget, attribute: 'Cursed', original: false };
    for (const body of [[b2, a9], [a9, b2]]) {
      const res = evaluate(JOB, body, targets, PARAMS);
      assert.equal(res.scoredParts.gan, 'a9');
      assert.equal(res.partScores.gan, 100);
    }
    const empty = evaluate(JOB, [], targets, PARAMS);
    assert.equal(empty.scoredParts.gan, null);
    assert.equal(empty.partScores.gan, 0);
  });

  // **Validates: Requirements 21.1**
  test('候选分更高的实例优先，即使其 iid 字典序更大', () => {
    const near = { iid: 'z', partId: 'gan', x: 100, y: 200, angle: 30, attribute: 'Common', original: false };
    // 距离为 60，Max_Distance 为 120，候选分为 50。
    const far = { iid: 'a', partId: 'gan', x: 160, y: 200, angle: 30, attribute: 'Common', original: false };
    const res = evaluate(JOB, [far, near], targets, PARAMS);
    assert.equal(res.scoredParts.gan, 'z');
    assert.ok(Math.abs(res.partScores.gan - 100) < TOL);
  });
});

describe('6.12 Property 32: 条款语义', () => {
  /** forbid 的参数取非 Common 属性，与需求 4.7 的目录约束一致。 */
  const FORBID_TIERS = ['Withered', 'Cursed', 'Cracked', 'Spectral'];
  const TEMPLATE_TYPES = ['replace', 'require', 'forbid', 'keep'];

  /**
   * 单个 Placed_Part。partId 从 PART_POOL 中选取，因此可能落在 Body_Part_Set 之外。
   * 这类部件只参与 replace、require、keep 的判定，不会成为 Scored_Part。
   * targets 中的部件有约 1/2 的概率靠近目标位姿，使部分候选分为正值。
   */
  function genClausePart(targets) {
    return (rand) => {
      const partId = g.pick(PART_POOL)(rand);
      const target = targets[partId];
      const pose = target !== undefined && genBool(rand) ? nearPose(target)(rand) : genPose(rand);
      return { partId, ...pose, attribute: g.pick(ATTRIBUTES)(rand), original: genBool(rand) };
    };
  }

  /** 随机一条 Clause，四种模板等概率。require 的 tiers 为 Attribute 的非空子集。 */
  function genClause(rand) {
    const type = g.pick(TEMPLATE_TYPES)(rand);
    if (type === 'forbid') return { type, tier: g.pick(FORBID_TIERS)(rand) };
    const partId = g.pick(PART_POOL)(rand);
    if (type === 'require') {
      const k = g.int(1, ATTRIBUTES.length)(rand);
      return { type, partId, tiers: shuffledPrefix(rand, ATTRIBUTES, k) };
    }
    return { type, partId };
  }

  /** 一组输入：Target_Pose 表（3 至 8 个部件 ID）、Final_Body（0 至 15 个 Placed_Part）与 1 至 4 条 Clause。 */
  function genClauseCase(rand) {
    const targets = genTargets(rand);
    const parts = g.array(genClausePart(targets), { min: 0, max: 15 })(rand);
    const finalBody = parts.map((p, i) => ({ iid: `${g.pick(IID_LETTERS)(rand)}${i}`, ...p }));
    const clauses = g.array(genClause, { min: 1, max: 4 })(rand);
    return { targets, finalBody, clauses };
  }

  /** 参考 Scored_Part 的 Attribute 列表。每个有候选的 Body_Part_Set 部件 ID 贡献一项，无候选的不贡献。 */
  function refScoredAttributes(targets, finalBody) {
    const attrs = [];
    for (const partId of Object.keys(targets)) {
      const ref = refScoredPart(finalBody, targets[partId], partId);
      if (ref === null) continue;
      attrs.push(finalBody.find((p) => p.iid === ref.iid).attribute);
    }
    return attrs;
  }

  /**
   * 参考条款谓词，逐条对应需求 21.2 至 21.5（以 requirements.md 原文为准）。
   * replace：存在 partId 的部件，且这些部件都不是 Original_Instance。
   * require：存在 partId 的部件，且其 Attribute 属于 tiers。
   * forbid：全部 Scored_Part 的 Attribute 都不等于 tier。
   * keep：存在 partId 的 Original_Instance。
   */
  function refClausePasses(clause, finalBody, scoredAttrs) {
    switch (clause.type) {
      case 'replace': {
        const same = finalBody.filter((p) => p.partId === clause.partId);
        return same.length > 0 && same.every((p) => !p.original);
      }
      case 'require':
        return finalBody.some(
          (p) => p.partId === clause.partId && clause.tiers.includes(p.attribute),
        );
      case 'forbid':
        return scoredAttrs.every((a) => a !== clause.tier);
      case 'keep':
        return finalBody.some((p) => p.partId === clause.partId && p.original);
      default:
        throw new Error(`refClausePasses: 未知的 Clause 类型 ${String(clause.type)}`);
    }
  }

  // **Validates: Requirements 21.2, 21.3, 21.4, 21.5, 21.6, 21.7**
  test('每条 Clause 的结果等于参考谓词，且 clauseResults 与 job.clauses 同长同序', (t) => {
    const coverage = Object.fromEntries(TEMPLATE_TYPES.map((type) => [type, { pass: 0, fail: 0 }]));
    let runs = 0;

    forAll(
      genClauseCase,
      ({ targets, finalBody, clauses }) => {
        runs++;
        const res = evaluate({ reward: 100, clauses }, finalBody, targets, PARAMS);
        assert.equal(
          res.clauseResults.length,
          clauses.length,
          'clauseResults 长度应与 job.clauses 相同（需求 21.7）',
        );
        const scoredAttrs = refScoredAttributes(targets, finalBody);
        clauses.forEach((clause, i) => {
          const expected = refClausePasses(clause, finalBody, scoredAttrs);
          assert.equal(
            res.clauseResults[i],
            expected,
            `第 ${i} 条 Clause ${JSON.stringify(clause)} 的结果与参考谓词不符`,
          );
          coverage[clause.type][expected ? 'pass' : 'fail']++;
        });
      },
      { runs: RUNS },
    );

    t.diagnostic(`运行样本数 ${runs}；各模板通过/未通过计数 ${JSON.stringify(coverage)}`);
    assert.equal(runs, RUNS);
    for (const type of TEMPLATE_TYPES) {
      assert.ok(coverage[type].pass > 0, `${type} 在样本中从未判定为通过`);
      assert.ok(coverage[type].fail > 0, `${type} 在样本中从未判定为未通过`);
    }
  });

  // **Validates: Requirements 21.2, 21.3, 21.4, 21.5**
  test('Final_Body 为空时 replace、require、keep 不通过，forbid 通过', () => {
    const targets = {
      gan: { x: 100, y: 200, angle: 0 },
      xin: { x: 300, y: 300, angle: 0 },
    };
    const clauses = [
      { type: 'replace', partId: 'gan' },
      { type: 'require', partId: 'gan', tiers: ['Cursed', 'Spectral'] },
      { type: 'forbid', tier: 'Cursed' },
      { type: 'keep', partId: 'xin' },
    ];
    const res = evaluate({ reward: 100, clauses }, [], targets, PARAMS);
    assert.deepEqual(res.clauseResults, [false, false, true, false]);
  });
});

describe('6.13 Property 30: 属性不影响摆放精度', () => {
  /** forbid 的参数，与需求 4.7 的目录约束一致（不含 Common）。 */
  const FORBID_TIERS = ['Withered', 'Cursed', 'Cracked', 'Spectral'];
  const CLAUSE_TYPES = ['replace', 'require', 'forbid', 'keep'];

  /**
   * 随机 Clause。forbid 会读取 Attribute，因此附加条款后仍应保证 accuracy 不受 Attribute 影响。
   */
  function genAnyClause(rand) {
    const type = g.pick(CLAUSE_TYPES)(rand);
    if (type === 'forbid') return { type, tier: g.pick(FORBID_TIERS)(rand) };
    const partId = g.pick(PART_POOL)(rand);
    if (type === 'require') {
      const k = g.int(1, ATTRIBUTES.length)(rand);
      return { type, partId, tiers: shuffledPrefix(rand, ATTRIBUTES, k) };
    }
    return { type, partId };
  }

  /**
   * 单个 Placed_Part。partId 可能落在 Body_Part_Set 之外；
   * partId 属于 targets 时约 1/2 概率靠近其 Target_Pose，否则位姿随机。
   */
  function genAttrPart(targets) {
    return (rand) => {
      const partId = g.pick(PART_POOL)(rand);
      const target = targets[partId];
      const pose = target !== undefined && genBool(rand) ? nearPose(target)(rand) : genPose(rand);
      return { partId, ...pose, attribute: g.pick(ATTRIBUTES)(rand), original: genBool(rand) };
    };
  }

  /**
   * 一组输入。
   * - targets：3 至 8 个 Target_Pose；
   * - finalBody：0 至 15 个 Placed_Part，iid 唯一，并经 shareTiedPoses 制造候选分并列；
   * - rewritten：finalBody 中每个元素的 attribute 换成随机属性（可与原值相同），其余字段不变；
   * - moved：随机一个 Placed_Part 的 x、y、angle 改动，其余字段不变，供反向确认使用；
   * - clauses：0 至 4 条随机 Clause；ecto 取 [0, ECTO_MAX)。
   */
  function genAttrCase(rand) {
    const targets = genTargets(rand);
    const parts = g.array(genAttrPart(targets), { min: 0, max: 15 })(rand);
    const withIids = parts.map((part, i) => ({ iid: `${g.pick(IID_LETTERS)(rand)}${i}`, ...part }));
    const finalBody = shareTiedPoses(rand, withIids);
    const rewritten = finalBody.map((part) => ({ ...part, attribute: g.pick(ATTRIBUTES)(rand) }));
    const moved = finalBody.slice();
    if (moved.length > 0) {
      const i = g.int(0, moved.length - 1)(rand);
      const old = moved[i];
      moved[i] = {
        ...old,
        x: old.x + g.float(-200, 200)(rand),
        y: old.y + g.float(-200, 200)(rand),
        angle: old.angle + g.float(-180, 180)(rand),
      };
    }
    const clauses = g.array(genAnyClause, { min: 0, max: 4 })(rand);
    const ecto = g.float(0, ECTO_MAX)(rand);
    return { targets, finalBody, rewritten, moved, clauses, ecto };
  }

  // **Validates: Requirements 20.14**
  test('改写 Attribute 后 partScores、scoredParts 与 accuracy 不变', (t) => {
    let runs = 0;
    let rewrittenParts = 0; // Attribute 实际发生变化的部件数
    let clauseChanges = 0; // 条款结果因此变化的样本数（允许变化，仅统计）

    forAll(
      genAttrCase,
      ({ targets, finalBody, rewritten, clauses, ecto }) => {
        runs++;
        // 生成器只应改写 attribute，其余字段必须与原输入逐项相同。
        finalBody.forEach((before, i) => {
          const after = rewritten[i];
          assert.equal(after.iid, before.iid);
          assert.equal(after.partId, before.partId);
          assert.equal(after.x, before.x);
          assert.equal(after.y, before.y);
          assert.equal(after.angle, before.angle);
          assert.equal(after.original, before.original);
          if (after.attribute !== before.attribute) rewrittenParts++;
        });

        const job = { reward: 100, clauses };
        const params = { ...PARAMS, ecto };
        const a = evaluate(job, finalBody, targets, params);
        const b = evaluate(job, rewritten, targets, params);

        assert.deepEqual(Object.keys(b.partScores), Object.keys(a.partScores));
        for (const id of Object.keys(a.partScores)) {
          assert.equal(b.partScores[id], a.partScores[id], `${id}: partScores 应逐项严格相等`);
        }
        assert.deepEqual(b.scoredParts, a.scoredParts, 'scoredParts 应相等（需求 21.1）');
        assert.ok(
          Math.abs(b.accuracy - a.accuracy) <= 1e-12,
          `accuracy 应不变：改写前 ${a.accuracy}，改写后 ${b.accuracy}`,
        );
        if (a.clauseResults.some((v, i) => v !== b.clauseResults[i])) clauseChanges++;
      },
      { runs: RUNS },
    );

    t.diagnostic(
      `运行样本数 ${runs}；Attribute 实际改写的部件数 ${rewrittenParts}；` +
        `条款结果因此变化的样本数 ${clauseChanges}（允许变化，仅统计）`,
    );
    assert.equal(runs, RUNS);
    assert.ok(rewrittenParts > 0, 'Attribute 从未被改写，断言为空转');
  });

  // **Validates: Requirements 20.14**
  test('只改变某个 Placed_Part 的位姿时 accuracy 会变化（确认上一条断言不是空转）', (t) => {
    let runs = 0;
    let accuracyChanges = 0; // 位姿改动后 accuracy 发生变化的样本数

    forAll(
      genAttrCase,
      ({ targets, finalBody, moved, clauses, ecto }) => {
        runs++;
        const job = { reward: 100, clauses };
        const params = { ...PARAMS, ecto };
        const a = evaluate(job, finalBody, targets, params);
        const b = evaluate(job, moved, targets, params);
        if (Math.abs(b.accuracy - a.accuracy) > 1e-12) accuracyChanges++;
      },
      { runs: RUNS },
    );

    t.diagnostic(`运行样本数 ${runs}；位姿改动后 accuracy 变化的样本数 ${accuracyChanges}`);
    assert.equal(runs, RUNS);
    assert.ok(accuracyChanges > 0, '样本中 accuracy 从未因位姿改动而变化，断言可能空转');
  });
});

// Property 37：顺序无关与确定性（需求 22.14、22.15）。
// 复用上文的 genCase、genPose、genBool、refScoredPart、PARAMS 等生成器。
// 6.12 与 6.13 的 Clause 生成器定义在各自的 describe 块内，无法跨块引用，因此这里单独定义同语义的一份。

const ORDER_TEMPLATE_TYPES = ['replace', 'require', 'forbid', 'keep'];
const ORDER_FORBID_TIERS = ['Withered', 'Cursed', 'Cracked', 'Spectral'];

/** 随机 Clause，四种模板等概率。forbid 的参数不含 Common（需求 4.7）。 */
function genOrderClause(rand) {
  const type = g.pick(ORDER_TEMPLATE_TYPES)(rand);
  if (type === 'forbid') return { type, tier: g.pick(ORDER_FORBID_TIERS)(rand) };
  const partId = g.pick(PART_POOL)(rand);
  if (type === 'require') {
    const k = g.int(1, ATTRIBUTES.length)(rand);
    return { type, partId, tiers: shuffledPrefix(rand, ATTRIBUTES, k) };
  }
  return { type, partId };
}

/**
 * 6.14 两条性质共用的输入。
 * - 复用 genCase 得到 Body_Part_Set 与 Final_Body，其中含候选分并列的情形。
 * - 再追加 0 至 3 个 partId 不在 Body_Part_Set 内的 Placed_Part。这类部件只参与条款判定，
 *   需求 22.14 要求对 Final_Body 的全部 Placed_Part 成立，因此置换也需要覆盖它们。
 * - permuted 为 finalBody 的一个随机置换，各项内容与 iid 均不变。
 * - Job：1 至 4 条 Clause，reward 为 20 至 200 的整数（需求 4.3）。ecto 为 [0, ECTO_MAX) 内的浮点数。
 */
function genOrderCase(rand) {
  const { targets, finalBody: base } = genCase(rand);
  const outside = PART_POOL.filter((id) => !Object.prototype.hasOwnProperty.call(targets, id));
  const extraCount = outside.length > 0 ? g.int(0, 3)(rand) : 0;
  const extras = [];
  for (let i = 0; i < extraCount; i++) {
    extras.push({
      // genCase 的 iid 首字符取自 a 至 e，这里以 z 开头，两者不会冲突。
      iid: `z${i}`,
      partId: g.pick(outside)(rand),
      ...genPose(rand),
      attribute: g.pick(ATTRIBUTES)(rand),
      original: genBool(rand),
    });
  }
  const finalBody = [...base, ...extras];
  const permuted = shuffledPrefix(rand, finalBody, finalBody.length);
  const clauses = g.array(genOrderClause, { min: 1, max: 4 })(rand);
  const job = { reward: g.int(20, 200)(rand), clauses };
  const ecto = g.float(0, ECTO_MAX)(rand);
  return { job, targets, finalBody, permuted, ecto };
}

describe('6.14 Property 37: 顺序无关与确定性', () => {
  // **Validates: Requirements 22.14**
  test('Final_Body 任意置换后，Clause 结果、Part_Score、Scored_Part、Placement_Accuracy、Satisfaction、Stars、Payout 与 Tip 均保持不变', (t) => {
    let runs = 0;
    let nontrivialPerms = 0; // 置换后 iid 顺序确实改变的样本数
    let tieSeen = 0; // 存在正分并列、需要由 iid 决定 Scored_Part 的 (样本, partId) 次数
    let positiveAccuracy = 0; // Placement_Accuracy 大于 0 的样本数
    let tipSeen = 0; // Tip 大于 0 的样本数
    const starValues = new Set();

    forAll(
      genOrderCase,
      ({ job, targets, finalBody, permuted, ecto }) => {
        runs++;
        const params = { ...PARAMS, ecto };
        const a = evaluate(job, finalBody, targets, params);
        const b = evaluate(job, permuted, targets, params);

        if (finalBody.some((part, i) => part.iid !== permuted[i].iid)) nontrivialPerms++;
        for (const id of Object.keys(targets)) {
          const ref = refScoredPart(finalBody, targets[id], id);
          if (ref !== null && ref.tiedCount >= 2 && ref.score > 0) tieSeen++;
        }
        if (a.accuracy > 0) positiveAccuracy++;
        if (a.tip > 0) tipSeen++;
        starValues.add(a.stars);

        assert.deepEqual(b.clauseResults, a.clauseResults, 'Clause 结果随 Final_Body 置换而改变');
        assert.deepEqual(Object.keys(b.partScores), Object.keys(a.partScores), 'Part_Score 的键集合随置换而改变');
        for (const id of Object.keys(a.partScores)) {
          assert.equal(b.partScores[id], a.partScores[id], `${id}: Part_Score 随置换而改变`);
        }
        assert.deepEqual(b.scoredParts, a.scoredParts, 'Scored_Part 随置换而改变（按 partId 对比）');
        assert.equal(b.accuracy, a.accuracy, 'Placement_Accuracy 随置换而改变');
        assert.equal(b.satisfaction, a.satisfaction, 'Satisfaction 随置换而改变');
        assert.equal(b.stars, a.stars, 'Stars 随置换而改变');
        assert.equal(b.payout, a.payout, 'Payout 随置换而改变');
        assert.equal(b.tip, a.tip, 'Tip 随置换而改变');
      },
      { runs: RUNS },
    );

    t.diagnostic(
      `运行样本数 ${runs}；置换改变顺序的样本数 ${nontrivialPerms}；正分并列次数 ${tieSeen}；` +
        `accuracy > 0 的样本数 ${positiveAccuracy}；Tip > 0 的样本数 ${tipSeen}；` +
        `出现的 Stars 取值 ${[...starValues].sort((x, y) => x - y).join(',')}`,
    );
    assert.equal(runs, RUNS);
    assert.ok(nontrivialPerms > 0, '样本中置换从未改变顺序，断言可能空转');
    assert.ok(tieSeen > 0, '样本中没有出现正分并列，iid 决定 Scored_Part 的分支未被检验');
    assert.ok(positiveAccuracy > 0, '样本中 Placement_Accuracy 全部为 0，断言区分度不足');
    assert.ok(starValues.size >= 2, '样本中 Stars 只出现一种取值，断言区分度不足');
  });

  // **Validates: Requirements 22.14**
  test('示例：满分样本经置换后结果不变（Stars 为 5，Tip 大于 0），且候选分更高者优先于 iid 更小者', () => {
    const targets = {
      gan: { x: 100, y: 200, angle: 30 },
      xin: { x: 300, y: 400, angle: 0 },
    };
    const job = {
      reward: 120,
      clauses: [
        { type: 'keep', partId: 'gan' },
        { type: 'keep', partId: 'xin' },
        { type: 'forbid', tier: 'Cursed' },
      ],
    };
    const exactGan = { iid: 'b1', partId: 'gan', x: 100, y: 200, angle: 30, attribute: 'Common', original: true };
    const exactXin = { iid: 'a2', partId: 'xin', x: 300, y: 400, angle: 0, attribute: 'Common', original: true };
    // 与目标相距 60，候选分为 50。其 iid 字典序小于 exactGan，但不应被选为 Scored_Part。
    const farGan = { iid: 'a0', partId: 'gan', x: 160, y: 200, angle: 30, attribute: 'Spectral', original: false };
    const params = { ...PARAMS, ecto: ECTO_MAX };

    const a = evaluate(job, [farGan, exactGan, exactXin], targets, params);
    const b = evaluate(job, [exactXin, exactGan, farGan], targets, params);

    assert.equal(a.scoredParts.gan, 'b1');
    assert.equal(a.stars, 5);
    assert.equal(a.tip, Math.round(job.reward * TIP_RATE));
    assert.deepStrictEqual(b, a);
  });

  // **Validates: Requirements 22.15**
  test('同一输入连续两次调用 evaluate，输出逐字段深度相等，且不修改入参', () => {
    let runs = 0;
    forAll(
      genOrderCase,
      ({ job, targets, finalBody, ecto }) => {
        runs++;
        const params = { ...PARAMS, ecto };
        const snapshot = structuredClone({ job, targets, finalBody, params });
        const first = evaluate(job, finalBody, targets, params);
        const second = evaluate(job, finalBody, targets, params);
        assert.deepStrictEqual(second, first, '同一输入两次调用的输出不一致');
        assert.deepStrictEqual({ job, targets, finalBody, params }, snapshot, 'evaluate 修改了入参');
      },
      { runs: RUNS },
    );
    assert.equal(runs, RUNS);
  });
});
