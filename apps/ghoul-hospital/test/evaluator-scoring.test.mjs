// Property 33：候选分公式（需求 22.2、22.3、22.4）。
// 被测模块：src/logic/evaluator.js 的 rotationError 与 partScoreCandidate。
// 本文件之后还会追加 6.7–6.10 的测试，因此每个任务编号使用一个 describe 分组。
// 性质由 test/pbt.mjs 的 forAll 与 g 驱动，每条性质 100 组输入，可用 PBT_SEED 复现。

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { forAll, g } from './pbt.mjs';
import { rotationError, partScoreCandidate, evaluate, satisfactionOf } from '../src/logic/evaluator.js';
import { ATTRIBUTE_WEIGHTS, ECTO_MAX, SATISFACTION_WEIGHTS, TIP_RATE } from '../src/config.js';
import { rngInt, shuffledPrefix } from '../src/logic/rng.js';

const RUNS = 100;
/** 浮点比较容差。角度与距离只经过加减、取模和 sqrt，误差远小于该值。 */
const TOL = 1e-9;

/** Body_Space 范围，即 viewBox="0 0 560 920"。 */
const BODY_BOUNDS = { minX: 0, maxX: 560, minY: 0, maxY: 920 };

// 角度：[0, 360) 的均匀值与 [-720, 720) 的区间，覆盖负值与大于 360 的值。
const genAngle = g.oneOf(g.angle(), g.float(-720, 720));
const genPoint = g.point(BODY_BOUNDS);
// g.point 只产出 {x, y}，这里补上角度，结果仍是 rand => value 形式的生成器。
const genPose = (rand) => ({ ...genPoint(rand), angle: genAngle(rand) });
// 候选分的完整输入：部件位姿、目标位姿与两个阈值。
const genCase = g.record({
  part: genPose,
  target: genPose,
  maxDistance: g.float(1, 500),
  maxRotation: g.float(1, 360),
});

/**
 * 独立于被测代码的角度差：把差值规约到 [0, 360) 后取较小一侧。
 * 与 rotationError 的实现路径不同，用于交叉核对公式。
 */
function refRotErr(a, b) {
  const diff = (((a - b) % 360) + 360) % 360;
  return Math.min(diff, 360 - diff);
}

/** 按需求 22.2 逐字展开的候选分，作为期望值。 */
function refScore(part, target, maxDistance, maxRotation) {
  const dist = Math.hypot(part.x - target.x, part.y - target.y);
  const rotErr = refRotErr(part.angle, target.angle);
  return 100 * Math.max(0, 1 - dist / maxDistance) * Math.max(0, 1 - rotErr / maxRotation);
}

describe('6.6 候选分公式（Property 33）', () => {
  // **Validates: Requirements 22.3**
  test('rotationError lies in [0, 180] and is symmetric', () =>
    forAll(
      g.record({ a: genAngle, b: genAngle }),
      ({ a, b }) => {
        const e = rotationError(a, b);
        assert.ok(e >= 0 && e <= 180, `rotationError(${a}, ${b}) = ${e} is outside [0, 180]`);
        assert.equal(rotationError(b, a), e);
      },
      { runs: RUNS },
    ));

  // **Validates: Requirements 22.3**
  test('rotationError(a, a + k·360) is approximately 0 for any integer k', () =>
    forAll(
      g.record({ a: genAngle, k: g.int(-3, 3) }),
      ({ a, k }) => {
        const e = rotationError(a, a + k * 360);
        assert.ok(Math.abs(e) < TOL, `rotationError(${a}, ${a} + ${k}·360) = ${e}`);
      },
      { runs: RUNS },
    ));

  // **Validates: Requirements 22.2**
  test('partScoreCandidate lies in [0, 100]', () =>
    forAll(
      genCase,
      ({ part, target, maxDistance, maxRotation }) => {
        const s = partScoreCandidate(part, target, maxDistance, maxRotation);
        assert.ok(s >= 0 && s <= 100, `partScoreCandidate = ${s} is outside [0, 100]`);
      },
      { runs: RUNS },
    ));

  // **Validates: Requirements 22.2, 22.3**
  test('partScoreCandidate equals 100 · max(0, 1 − dist/maxD) · max(0, 1 − rotErr/maxR)', () =>
    forAll(
      genCase,
      ({ part, target, maxDistance, maxRotation }) => {
        const s = partScoreCandidate(part, target, maxDistance, maxRotation);
        const expected = refScore(part, target, maxDistance, maxRotation);
        assert.ok(Math.abs(s - expected) < TOL, `partScoreCandidate = ${s}, expected ${expected}`);
      },
      { runs: RUNS },
    ));

  // **Validates: Requirements 22.4**
  test('a placed part whose pose equals its target scores exactly 100', () =>
    forAll(
      g.record({ pose: genPose, maxDistance: g.float(1, 500), maxRotation: g.float(1, 360) }),
      ({ pose, maxDistance, maxRotation }) => {
        const s = partScoreCandidate({ ...pose }, { ...pose }, maxDistance, maxRotation);
        assert.equal(s, 100);
      },
      { runs: RUNS },
    ));

  // **Validates: Requirements 22.4**
  test('a pose whose angle differs from the target by a multiple of 360 scores about 100', () =>
    forAll(
      g.record({ pose: genPose, k: g.int(-3, 3), maxDistance: g.float(1, 500), maxRotation: g.float(1, 360) }),
      ({ pose, k, maxDistance, maxRotation }) => {
        const part = { x: pose.x, y: pose.y, angle: pose.angle + k * 360 };
        const s = partScoreCandidate(part, pose, maxDistance, maxRotation);
        assert.ok(Math.abs(s - 100) < TOL, `partScoreCandidate = ${s} for k = ${k}`);
      },
      { runs: RUNS },
    ));

  // **Validates: Requirements 22.2, 22.3**
  test('Rotation_Factor is 0 when the angle difference equals maxRotation', () =>
    forAll(
      g.record({
        pose: genPose,
        // 角度差上限为 180°，因此只有 maxRotation ≤ 180 时才能恰好达到该差值。
        maxRotation: g.float(1, 180),
        sign: g.pick([1, -1]),
        maxDistance: g.float(1, 500),
      }),
      ({ pose, maxRotation, sign, maxDistance }) => {
        const part = { x: pose.x, y: pose.y, angle: pose.angle + sign * maxRotation };
        const s = partScoreCandidate(part, pose, maxDistance, maxRotation);
        assert.ok(Math.abs(s) < TOL, `partScoreCandidate = ${s} at the rotation boundary`);
      },
      { runs: RUNS },
    ));

  // **Validates: Requirements 22.2**
  test('Distance_Factor is 0 when the distance equals maxDistance', () =>
    forAll(
      g.record({
        pose: genPose,
        dir: genAngle,
        maxDistance: g.float(1, 500),
        maxRotation: g.float(1, 360),
      }),
      ({ pose, dir, maxDistance, maxRotation }) => {
        const rad = (dir * Math.PI) / 180;
        const part = {
          x: pose.x + maxDistance * Math.cos(rad),
          y: pose.y + maxDistance * Math.sin(rad),
          angle: pose.angle,
        };
        const s = partScoreCandidate(part, pose, maxDistance, maxRotation);
        assert.ok(Math.abs(s) < TOL, `partScoreCandidate = ${s} at the distance boundary`);
      },
      { runs: RUNS },
    ));
});
// ---------- 6.7：评价输出方程与范围（Property 34） ----------

const ATTRIBUTES = Object.keys(ATTRIBUTE_WEIGHTS);
/** forbid 的 tier 只取非 Common 的属性，避免目录校验对 Common 的拦截。 */
const FORBID_TIERS = ATTRIBUTES.filter((a) => a !== 'Common');
/**
 * 部件 ID 池。每个输入从中取 3 至 8 个作为 Body_Part_Set，
 * Placed_Part 则从全池抽取，因此会出现 Body_Part_Set 之外的部件。
 */
const PART_POOL = ['skull', 'pi', 'gan', 'xin', 'shen', 'fei', 'dachang', 'xiaochang'];
const CLAUSE_TYPES = ['replace', 'require', 'forbid', 'keep'];
/** 实例 ID 池。每个输入从中不重复地抽取并打乱，使 iid 的字典序与部件 ID 无关。 */
const IID_POOL = Array.from({ length: 20 }, (_, i) => `inst-${String(i).padStart(2, '0')}`);
const pickPartId = g.pick(PART_POOL);
const pickAttribute = g.pick(ATTRIBUTES);

/** Body_Part_Set：3 至 8 个不重复的部件 ID，每个配一个随机 Target_Pose。 */
function genTargets(rand) {
  const ids = shuffledPrefix(rand, PART_POOL, rngInt(rand, 3, PART_POOL.length));
  const targets = {};
  for (const id of ids) targets[id] = genPose(rand);
  return targets;
}

/**
 * Final_Body：0 至 20 个 Placed_Part。约一半实例放在某个 Target_Pose 附近，其余为随机位姿，
 * 使候选分既有 0 也有非零取值。
 */
function genPlacedParts(rand, targets) {
  const n = rngInt(rand, 0, 20);
  const iids = shuffledPrefix(rand, IID_POOL, n);
  const targetIds = Object.keys(targets);
  const parts = [];
  for (let i = 0; i < n; i++) {
    const partId = pickPartId(rand);
    let pose;
    if (targetIds.includes(partId) && rand() < 0.5) {
      const t = targets[partId];
      const d = rand() * 200;
      const dir = rand() * 2 * Math.PI;
      pose = {
        x: t.x + d * Math.cos(dir),
        y: t.y + d * Math.sin(dir),
        angle: t.angle + (rand() * 2 - 1) * 200,
      };
    } else {
      pose = genPose(rand);
    }
    parts.push({
      iid: iids[i],
      partId,
      x: pose.x,
      y: pose.y,
      angle: pose.angle,
      attribute: pickAttribute(rand),
      original: rand() < 0.3,
    });
  }
  return parts;
}

/** 一条随机 Clause：四种模板之一，partId 取自 Body_Part_Set。 */
function genClause(rand, partIds) {
  const type = g.pick(CLAUSE_TYPES)(rand);
  const partId = g.pick(partIds)(rand);
  if (type === 'require') {
    return { type, partId, tiers: shuffledPrefix(rand, ATTRIBUTES, rngInt(rand, 1, ATTRIBUTES.length)) };
  }
  if (type === 'forbid') {
    return { type, partId, tier: g.pick(FORBID_TIERS)(rand) };
  }
  return { type, partId };
}

/** 一次完整的评价输入：Job、Final_Body、Target_Pose 表与 p。 */
function genEvalCase(rand) {
  const targets = genTargets(rand);
  const partIds = Object.keys(targets);
  const finalBody = genPlacedParts(rand, targets);
  const nClauses = rngInt(rand, 1, 4);
  const clauses = [];
  for (let i = 0; i < nClauses; i++) clauses.push(genClause(rand, partIds));
  const reward = g.int(20, 200)(rand);
  const ectoMax = g.float(1, 200)(rand);
  const ecto = g.float(0, 1)(rand) * ectoMax;
  const maxDistance = g.float(1, 500)(rand);
  const maxRotation = g.float(1, 360)(rand);
  return {
    job: { reward, clauses },
    finalBody,
    targets,
    p: { ecto, ectoMax, maxDistance, maxRotation, weights: SATISFACTION_WEIGHTS, tipRate: TIP_RATE },
  };
}

/** 浮点断言，容差为 TOL。 */
function expectClose(actual, expected, label) {
  assert.ok(
    Math.abs(actual - expected) < TOL,
    `${label}: ${actual} 与期望值 ${expected} 相差超过 ${TOL}`,
  );
}

const clamp01Ref = (v) => Math.min(1, Math.max(0, v));

/** 参考条款谓词，逐条对应需求 21.2 至 21.5。forbid 只检查 Scored_Part，不看 partId。 */
function refClause(clause, finalBody, scoredAttrs) {
  const same = finalBody.filter((part) => part.partId === clause.partId);
  switch (clause.type) {
    case 'replace':
      return same.length > 0 && same.every((part) => !part.original);
    case 'require':
      return same.some((part) => clause.tiers.includes(part.attribute));
    case 'forbid':
      return scoredAttrs.every((attr) => attr !== clause.tier);
    case 'keep':
      return same.some((part) => part.original);
    default:
      throw new Error(`未知的 Clause 类型 ${clause.type}`);
  }
}

/**
 * 参考实现，按需求 22.1 至 22.10 逐步计算，不调用 evaluator.js 的任何函数。
 * 部件 ID 按字典序求和，与被测代码的浮点运算顺序一致。
 */
function refEvaluate({ job, finalBody, targets, p }) {
  const partIds = Object.keys(targets).sort();
  const partScores = {};
  const scoredParts = {};
  const scoredAttrs = [];
  let scoreSum = 0;
  for (const id of partIds) {
    let best = null;
    for (const part of finalBody) {
      if (part.partId !== id) continue;
      const s = refScore(part, targets[id], p.maxDistance, p.maxRotation);
      if (best === null || s > best.s || (s === best.s && part.iid < best.iid)) {
        best = { s, iid: part.iid, attribute: part.attribute };
      }
    }
    partScores[id] = best === null ? 0 : best.s;
    scoredParts[id] = best === null ? null : best.iid;
    if (best !== null) scoredAttrs.push(best.attribute);
    scoreSum += partScores[id];
  }
  const accuracy = scoreSum / (partIds.length * 100);
  const clauseResults = job.clauses.map((c) => refClause(c, finalBody, scoredAttrs));
  const clauseRatio = clauseResults.filter(Boolean).length / job.clauses.length;
  const ectoRatio = clamp01Ref(p.ecto / p.ectoMax);
  const w = p.weights;
  const satisfaction = clamp01Ref(
    w.clause * clauseRatio + w.accuracy * accuracy + w.ecto * ectoRatio,
  );
  const stars = Math.min(5, Math.max(0, Math.floor(satisfaction * 5 + 0.5)));
  const payout = Math.round(job.reward * satisfaction);
  const tip = stars === 5 ? Math.round(job.reward * p.tipRate) : 0;
  return { clauseResults, partScores, scoredParts, accuracy, satisfaction, stars, payout, tip };
}

describe('6.7 Property 34: 评价输出方程与范围', () => {
  // **Validates: Requirements 22.5, 22.6, 22.7, 22.8, 22.9, 22.10**
  test('evaluate 的每个输出字段与独立参考实现逐项相等', () =>
    forAll(
      genEvalCase,
      (c) => {
        const out = evaluate(c.job, c.finalBody, c.targets, c.p);
        const ref = refEvaluate(c);
        assert.deepEqual(out.clauseResults, ref.clauseResults, 'clauseResults');
        assert.deepEqual(out.scoredParts, ref.scoredParts, 'scoredParts');
        assert.deepEqual(
          Object.keys(out.partScores).sort(),
          Object.keys(ref.partScores).sort(),
          'partScores 的键集合应等于 Body_Part_Set',
        );
        for (const id of Object.keys(ref.partScores)) {
          expectClose(out.partScores[id], ref.partScores[id], `partScores.${id}`);
        }
        expectClose(out.accuracy, ref.accuracy, 'accuracy');
        expectClose(out.satisfaction, ref.satisfaction, 'satisfaction');
        assert.equal(out.stars, ref.stars, 'stars');
        assert.equal(out.payout, ref.payout, 'payout');
        assert.equal(out.tip, ref.tip, 'tip');
      },
      { runs: RUNS },
    ));

  // **Validates: Requirements 22.5, 22.6, 22.7, 22.8, 22.9, 22.10**
  test('Part_Score、accuracy、satisfaction、stars、payout、tip 位于规定的范围内', () =>
    forAll(
      genEvalCase,
      (c) => {
        const out = evaluate(c.job, c.finalBody, c.targets, c.p);
        for (const [id, s] of Object.entries(out.partScores)) {
          assert.ok(s >= 0 && s <= 100, `partScores.${id} = ${s} 超出 [0, 100]`);
        }
        assert.ok(out.accuracy >= 0 && out.accuracy <= 1, `accuracy = ${out.accuracy} 超出 [0, 1]`);
        assert.ok(
          out.satisfaction >= 0 && out.satisfaction <= 1,
          `satisfaction = ${out.satisfaction} 超出 [0, 1]`,
        );
        assert.ok(
          Number.isInteger(out.stars) && out.stars >= 0 && out.stars <= 5,
          `stars = ${out.stars} 不是 0 至 5 的整数`,
        );
        assert.ok(
          out.payout >= 0 && out.payout <= c.job.reward,
          `payout = ${out.payout} 超出 [0, ${c.job.reward}]`,
        );
        const fullTip = Math.round(c.job.reward * TIP_RATE);
        assert.ok(
          out.tip === 0 || out.tip === fullTip,
          `tip = ${out.tip}，应为 0 或 ${fullTip}`,
        );
      },
      { runs: RUNS },
    ));

  // **Validates: Requirements 22.7, 22.8**
  test('满意度恰好为 1 时 stars 为 5', () => {
    const targets = {
      skull: { x: 100, y: 100, angle: 0 },
      pi: { x: 200, y: 200, angle: 90 },
    };
    // 两个部件都在目标位姿上且为 Original_Instance，accuracy 恰好为 1。
    const finalBody = [
      { iid: 'a', partId: 'skull', x: 100, y: 100, angle: 0, attribute: 'Common', original: true },
      { iid: 'b', partId: 'pi', x: 200, y: 200, angle: 90, attribute: 'Common', original: true },
    ];
    const job = {
      reward: 120,
      clauses: [
        { type: 'keep', partId: 'skull' },
        { type: 'require', partId: 'pi', tiers: ['Common'] },
      ],
    };
    // 默认权重三项相加为 0.9999999999999999，无法在浮点下恰好得到 1，
    // 因此这里把 clause 权重设为 1、其余设为 0，使 satisfaction 恰好为 1。
    const exact = evaluate(job, finalBody, targets, {
      ecto: 50,
      ectoMax: 50,
      maxDistance: 120,
      maxRotation: 90,
      weights: { clause: 1, accuracy: 0, ecto: 0 },
      tipRate: TIP_RATE,
    });
    assert.equal(exact.satisfaction, 1);
    assert.equal(exact.stars, 5);
    assert.equal(exact.payout, 120);
    assert.equal(exact.tip, Math.round(120 * TIP_RATE));

    // 默认权重下满分输入的满意度约为 1，星级仍为 5。
    const defaults = evaluate(job, finalBody, targets, {
      ecto: 50,
      ectoMax: 50,
      maxDistance: 120,
      maxRotation: 90,
      weights: SATISFACTION_WEIGHTS,
      tipRate: TIP_RATE,
    });
    expectClose(defaults.satisfaction, 1, 'satisfaction（默认权重）');
    assert.equal(defaults.stars, 5);
  });

  // **Validates: Requirements 22.5**
  test('Body_Part_Set 中没有 Placed_Part 的部件 ID 的 Part_Score 为 0，Scored_Part 为 null', () =>
    forAll(
      genEvalCase,
      (c) => {
        const out = evaluate(c.job, c.finalBody, c.targets, c.p);
        const present = new Set(c.finalBody.map((part) => part.partId));
        for (const id of Object.keys(c.targets)) {
          if (present.has(id)) continue;
          assert.equal(out.partScores[id], 0, `partScores.${id} 应为 0`);
          assert.equal(out.scoredParts[id], null, `scoredParts.${id} 应为 null`);
        }
      },
      { runs: RUNS },
    ));
});
// ---------- 6.8：满意度单调（Property 35） ----------

const SAT_COMPONENTS = ['clauseRatio', 'accuracy', 'ectoRatio'];
const unit = g.float(0, 1);

/**
 * 满意度权重（需求 22.7 的 Satisfaction_Weights：非负且合计为 1）。
 * 三个原始值各取 [0, 1) 后归一化到合计 1；原始合计为 0 时回退到 SATISFACTION_WEIGHTS，避免除零。
 */
function genWeights(rand) {
  const raw = { clause: unit(rand), accuracy: unit(rand), ecto: unit(rand) };
  const sum = raw.clause + raw.accuracy + raw.ecto;
  if (!(sum > 0)) return { ...SATISFACTION_WEIGHTS };
  return { clause: raw.clause / sum, accuracy: raw.accuracy / sum, ecto: raw.ecto / sum };
}

/** 确认生成器的前置条件：权重非负且合计为 1。 */
function assertWeightsValid(w) {
  const { clause, accuracy, ecto } = w;
  assert.ok(clause >= 0 && accuracy >= 0 && ecto >= 0, `权重含负值：${JSON.stringify(w)}`);
  assert.ok(Math.abs(clause + accuracy + ecto - 1) < TOL, `权重合计不为 1：${JSON.stringify(w)}`);
}

/**
 * 单调性输入：指定分量取有序对 lo ≤ hi，其余两个分量固定，另带一组权重。
 * 同一输入的 lo 与 hi 只在 component 上不同。
 */
function genMonotoneCase(component) {
  return (rand) => {
    const x = unit(rand);
    const y = unit(rand);
    return {
      weights: genWeights(rand),
      component,
      lo: Math.min(x, y),
      hi: Math.max(x, y),
      fixed: { clauseRatio: unit(rand), accuracy: unit(rand), ectoRatio: unit(rand) },
    };
  };
}

/** 断言 satisfactionOf 在 component 上从 lo 增至 hi 时不减，其余分量保持不变。 */
function checkMonotone({ weights, component, lo, hi, fixed }) {
  assertWeightsValid(weights);
  const at = (v) => ({ ...fixed, [component]: v });
  const score = (args) => satisfactionOf(args.clauseRatio, args.accuracy, args.ectoRatio, weights);
  const sLo = score(at(lo));
  const sHi = score(at(hi));
  assert.ok(
    sLo <= sHi,
    `单独增大 ${component}（${lo} → ${hi}）时 satisfaction 从 ${sLo} 降为 ${sHi}，` +
      `固定项 ${JSON.stringify(fixed)}，权重 ${JSON.stringify(weights)}`,
  );
}

/**
 * ecto 单调输入：固定 Job、Final_Body、Target_Pose，两个 ecto 值 ecto1 ≤ ecto2 位于 [0, Ecto_Max]。
 */
function genEctoCase(rand) {
  const c = genEvalCase(rand);
  const a = unit(rand) * c.p.ectoMax;
  const b = unit(rand) * c.p.ectoMax;
  return { ...c, weights: genWeights(rand), ecto1: Math.min(a, b), ecto2: Math.max(a, b) };
}

describe('6.8 Property 35: 满意度单调', () => {
  // 三个分量各自的单调性，权重为随机的非负归一化权重。
  for (const component of SAT_COMPONENTS) {
    // **Validates: Requirements 22.11, 22.12**
    test(`satisfactionOf 单独增大 ${component} 时不减`, () =>
      forAll(genMonotoneCase(component), checkMonotone, { runs: RUNS }));
  }

  // **Validates: Requirements 22.7**
  test('satisfactionOf 位于 [0, 1]（含 [0, 1]³ 的八个角点）', () => {
    for (const c of [0, 1]) {
      for (const a of [0, 1]) {
        for (const e of [0, 1]) {
          const s = satisfactionOf(c, a, e, SATISFACTION_WEIGHTS);
          assert.ok(s >= 0 && s <= 1, `角点 (${c}, ${a}, ${e}) 的 satisfaction = ${s}`);
        }
      }
    }
    forAll(
      g.record({ clauseRatio: unit, accuracy: unit, ectoRatio: unit, weights: genWeights }),
      ({ clauseRatio, accuracy, ectoRatio, weights }) => {
        const s = satisfactionOf(clauseRatio, accuracy, ectoRatio, weights);
        assert.ok(s >= 0 && s <= 1, `satisfaction = ${s} 超出 [0, 1]`);
      },
      { runs: RUNS },
    );
  });

  // **Validates: Requirements 22.11**
  test('evaluate：固定 Job、Final_Body、Target_Pose 时 ecto₁ ≤ ecto₂ 给出 satisfaction₁ ≤ satisfaction₂', () =>
    forAll(
      genEctoCase,
      (c) => {
        const base = { ...c.p, weights: c.weights };
        const s1 = evaluate(c.job, c.finalBody, c.targets, { ...base, ecto: c.ecto1 }).satisfaction;
        const s2 = evaluate(c.job, c.finalBody, c.targets, { ...base, ecto: c.ecto2 }).satisfaction;
        assert.ok(s1 <= s2, `ecto ${c.ecto1} 时 satisfaction = ${s1}，ecto ${c.ecto2} 时降为 ${s2}`);
      },
      { runs: RUNS },
    ));

  // **Validates: Requirements 22.11, 22.12**
  test('权重为 {clause: 1, accuracy: 0, ecto: 0} 时 satisfactionOf 只随 clauseRatio 变化', () => {
    const w = { clause: 1, accuracy: 0, ecto: 0 };
    forAll(
      g.record({ x: unit, y: unit, accuracy: unit, ectoRatio: unit }),
      ({ x, y, accuracy, ectoRatio }) => {
        const lo = Math.min(x, y);
        const hi = Math.max(x, y);
        assert.equal(satisfactionOf(lo, accuracy, ectoRatio, w), lo, '结果应等于 clauseRatio');
        assert.ok(
          satisfactionOf(lo, accuracy, ectoRatio, w) <= satisfactionOf(hi, accuracy, ectoRatio, w),
          'clauseRatio 增大时结果应不减',
        );
      },
      { runs: RUNS },
    );
  });

  // **Validates: Requirements 22.11, 22.12**
  test('权重为 {clause: 0, accuracy: 0, ecto: 1} 时 satisfactionOf 只随 ectoRatio 变化', () => {
    const w = { clause: 0, accuracy: 0, ecto: 1 };
    forAll(
      g.record({ clauseRatio: unit, accuracy: unit, x: unit, y: unit }),
      ({ clauseRatio, accuracy, x, y }) => {
        const lo = Math.min(x, y);
        const hi = Math.max(x, y);
        assert.equal(satisfactionOf(clauseRatio, accuracy, lo, w), lo, '结果应等于 ectoRatio');
        assert.ok(
          satisfactionOf(clauseRatio, accuracy, lo, w) <= satisfactionOf(clauseRatio, accuracy, hi, w),
          'ectoRatio 增大时结果应不减',
        );
      },
      { runs: RUNS },
    );
  });
});
// ---------- 6.9：移近目标不降低精度（Property 36） ----------

/** 移动比例：均匀取 [0, 1)，另有约 1/3 概率取边界 0 或 1（不动 / 直达目标）。 */
const genFraction = g.oneOf(g.float(0, 1), g.float(0, 1), g.pick([0, 1]));

/** 待移动 Placed_Part 的实例 ID。它不在 IID_POOL 中，因此与其他实例不冲突。 */
const MOVED_IID = 'inst-moved';

/**
 * 从 from 沿最短弧转到 to 的有符号角度差（度），位于 [-180, 180)。
 * 先把 to − from 规约到 [0, 360)，再平移到 [-180, 180)，避免绕远路（例如 350° → 10° 应为 +20°，而不是 −340°）。
 */
function shortestSignedDelta(from, to) {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

/**
 * 把位姿 pose 沿直线向目标中心移动比例 lambda，并沿最短弧朝目标角度转动比例 mu（需求 22.13）。
 * 移动后 Distance_Error 为 (1 − lambda) 倍原值，Rotation_Error 为 (1 − mu) 倍原值。
 */
function approach(pose, target, lambda, mu) {
  const s = shortestSignedDelta(pose.angle, target.angle);
  return {
    x: pose.x + lambda * (target.x - pose.x),
    y: pose.y + lambda * (target.y - pose.y),
    angle: pose.angle + mu * s,
  };
}

/** Distance_Error。与 partScoreCandidate 使用相同的运算顺序，保证前提判断与被测代码的浮点结果一致。 */
function distanceError(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * 移近输入：一个完整的评价输入（genEvalCase），外加一个待移动的 Placed_Part。
 * 该部件的 partId 取自 Body_Part_Set，因此移动会影响 accuracy；其位姿 movedPose 作为起点 p。
 */
function genApproachCase(rand) {
  const c = genEvalCase(rand);
  const partId = g.pick(Object.keys(c.targets))(rand);
  const movedPose = genPose(rand);
  const moved = {
    iid: MOVED_IID,
    partId,
    x: movedPose.x,
    y: movedPose.y,
    angle: movedPose.angle,
    attribute: pickAttribute(rand),
    original: rand() < 0.3,
  };
  return {
    ...c,
    finalBody: [...c.finalBody, moved],
    partId,
    movedPose,
    lambda: genFraction(rand),
    mu: genFraction(rand),
  };
}

describe('6.9 Property 36: 移近目标不降低精度', () => {
  // **Validates: Requirements 22.13**
  test('移动使 Distance_Error 与 Rotation_Error 均不增时，候选分与 Placement_Accuracy 均不降低', () =>
    forAll(
      genApproachCase,
      (c) => {
        const target = c.targets[c.partId];
        const start = c.movedPose;
        const end = approach(start, target, c.lambda, c.mu);

        // 前提（需求 22.13）：在实现所用的浮点运算下，两项误差都不大于移动前。
        const distBefore = distanceError(start, target);
        const distAfter = distanceError(end, target);
        const rotBefore = rotationError(start.angle, target.angle);
        const rotAfter = rotationError(end.angle, target.angle);
        assert.ok(
          distAfter <= distBefore && rotAfter <= rotBefore,
          `前提不成立：Distance_Error ${distBefore} → ${distAfter}，Rotation_Error ${rotBefore} → ${rotAfter}`,
        );

        // 候选分不降低。
        const { maxDistance, maxRotation } = c.p;
        const candBefore = partScoreCandidate(start, target, maxDistance, maxRotation);
        const candAfter = partScoreCandidate(end, target, maxDistance, maxRotation);
        assert.ok(candAfter >= candBefore, `候选分从 ${candBefore} 降为 ${candAfter}`);

        // Placement_Accuracy 不降低。
        const evalBefore = evaluate(c.job, c.finalBody, c.targets, c.p);
        const movedBody = c.finalBody.map((part) =>
          part.iid === MOVED_IID ? { ...part, x: end.x, y: end.y, angle: end.angle } : part,
        );
        const evalAfter = evaluate(c.job, movedBody, c.targets, c.p);
        assert.ok(
          evalAfter.accuracy >= evalBefore.accuracy,
          `accuracy 从 ${evalBefore.accuracy} 降为 ${evalAfter.accuracy}`,
        );
      },
      { runs: RUNS },
    ));
});
// ---------- 6.10：评价器单元测试（示例） ----------

/**
 * 手工构造的小型 Body_Part_Set（5 个脏腑 ID），每个部件 ID 有唯一的 Target_Pose。
 * 不读取构建产物，数值固定，失败时便于人工核对。
 */
const EXAMPLE_TARGETS = {
  pi: { x: 280, y: 400, angle: 0 },
  gan: { x: 300, y: 350, angle: 10 },
  xin: { x: 260, y: 300, angle: 0 },
  fei: { x: 280, y: 250, angle: -5 },
  shen: { x: 280, y: 480, angle: 0 },
};

/**
 * 满分工单，四条 Clause 在满分 Final_Body 下全部通过：
 * - keep(pi)：pi 保留原件；
 * - replace(gan)：gan 只有备件，Final_Body 中没有 gan 的 Original_Instance；
 * - require(xin, [Cursed, Spectral])：xin 的备件属性为 Spectral；
 * - forbid(Withered)：全部 Scored_Part 都不是 Withered。
 * keep 与 replace 针对不同的 partId（需求 4.6）。
 */
const FULL_JOB = {
  reward: 137,
  clauses: [
    { type: 'keep', partId: 'pi' },
    { type: 'replace', partId: 'gan' },
    { type: 'require', partId: 'xin', tiers: ['Cursed', 'Spectral'] },
    { type: 'forbid', tier: 'Withered' },
  ],
};

/**
 * 满分 Final_Body：每个 Body_Part_Set 部件 ID 恰有一个 Placed_Part，
 * 位姿与其 Target_Pose 完全相同（展开 EXAMPLE_TARGETS 取得 x、y、angle）。
 * 因此每个 Part_Score 为 100，Scored_Part 即为该实例。
 */
const FULL_BODY = [
  { iid: 'pi-orig', partId: 'pi', ...EXAMPLE_TARGETS.pi, attribute: 'Common', original: true },
  { iid: 'gan-spare', partId: 'gan', ...EXAMPLE_TARGETS.gan, attribute: 'Cursed', original: false },
  { iid: 'xin-spare', partId: 'xin', ...EXAMPLE_TARGETS.xin, attribute: 'Spectral', original: false },
  { iid: 'fei-orig', partId: 'fei', ...EXAMPLE_TARGETS.fei, attribute: 'Common', original: true },
  { iid: 'shen-spare', partId: 'shen', ...EXAMPLE_TARGETS.shen, attribute: 'Cracked', original: false },
];

describe('6.10 评价器单元测试（示例）', () => {
  // **Validates: Requirements 21.6, 22.16**
  test('满分示例：全部条款通过、accuracy = 1、satisfaction ≈ 1、stars 5、payout = reward、tip = round(reward·Tip_Rate)', () => {
    // 只传 ecto，其余参数取 config.js 的默认值，同时覆盖默认参数路径。
    const out = evaluate(FULL_JOB, FULL_BODY, EXAMPLE_TARGETS, { ecto: ECTO_MAX });

    assert.deepEqual(out.clauseResults, [true, true, true, true]);
    for (const id of Object.keys(EXAMPLE_TARGETS)) {
      assert.equal(out.partScores[id], 100, `partScores.${id}`);
    }
    assert.deepEqual(out.scoredParts, {
      pi: 'pi-orig',
      gan: 'gan-spare',
      xin: 'xin-spare',
      fei: 'fei-orig',
      shen: 'shen-spare',
    });
    // 每个部件的 Part_Score 都是 100，分子与分母都是精确整数，因此 accuracy 严格等于 1。
    assert.equal(out.accuracy, 1);
    assert.ok(Math.abs(out.satisfaction - 1) < TOL, `satisfaction = ${out.satisfaction}`);
    assert.equal(out.stars, 5);
    assert.equal(out.payout, FULL_JOB.reward);
    assert.equal(out.tip, Math.round(FULL_JOB.reward * TIP_RATE));
  });

  // **Validates: Requirements 21.4, 21.6, 22.5**
  test('Final_Body 为空：accuracy = 0，replace/require/keep 不通过，forbid 通过', () => {
    const job = {
      reward: 80,
      clauses: [
        { type: 'replace', partId: 'gan' },
        { type: 'require', partId: 'xin', tiers: ['Cursed'] },
        { type: 'keep', partId: 'pi' },
        { type: 'forbid', tier: 'Withered' },
      ],
    };
    const out = evaluate(job, [], EXAMPLE_TARGETS, { ecto: ECTO_MAX });

    assert.deepEqual(out.clauseResults, [false, false, false, true]);
    assert.equal(out.accuracy, 0);
    for (const id of Object.keys(EXAMPLE_TARGETS)) {
      assert.equal(out.partScores[id], 0, `partScores.${id}`);
      assert.equal(out.scoredParts[id], null, `scoredParts.${id}`);
    }
    // clauseRatio = 1/4，accuracy = 0，ectoRatio = 1：0.6 · 0.25 + 0.3 · 0 + 0.1 · 1 = 0.25。
    assert.ok(Math.abs(out.satisfaction - 0.25) < TOL, `satisfaction = ${out.satisfaction}`);
    assert.equal(out.tip, 0);
  });
});
