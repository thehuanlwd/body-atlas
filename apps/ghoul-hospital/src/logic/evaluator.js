// 评价器：摆放精度、条款判定、满意度、星级、报酬与小费（需求 20.14、21、22）。
// 依据 .kiro/specs/clocktower-lab-game/design.md 的 logic/evaluator.js 一节。
// 纯 ES Module：不访问 DOM，不使用 Math.random，不修改入参。
//
// 字段约定（与 design.md 的数据模型一致）：
// - Clause：{type: 'replace' | 'require' | 'forbid' | 'keep', partId, tiers（require 专用）, tier（forbid 专用）}。
// - FinalPart：{iid, partId, x, y, angle, attribute, original}。x、y 为 Body_Space 中心点，angle 为度。
// - Pose：{x, y, angle}，Body_Space 坐标，angle 为度。

import { ECTO_MAX, MAX_DISTANCE, MAX_ROTATION, SATISFACTION_WEIGHTS, TIP_RATE } from '../config.js';

/** 把数值钳制到 [0, 1]。 */
function clamp01(v) {
  return Math.min(1, Math.max(0, v));
}

/**
 * 两个角度（度）之间的最小夹角（需求 22.3）。
 * d = |a − b| mod 360，返回 min(d, 360 − d)，结果位于 [0, 180]。
 * @param {number} a
 * @param {number} b
 * @returns {number}
 */
export function rotationError(a, b) {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d);
}

/**
 * 单个 Placed_Part 相对其 Target_Pose 的摆放候选分（需求 22.2、22.4）。
 * 候选分 = 100 · max(0, 1 − dist / maxDistance) · max(0, 1 − rotErr / maxRotation)。
 * dist 为 Body_Space 欧氏距离，rotErr 为 rotationError。Attribute 不参与计算（需求 20.14）。
 * @param {{x: number, y: number, angle: number}} part 放置部件的位姿
 * @param {{x: number, y: number, angle: number}} target 该部件 ID 的 Target_Pose
 * @param {number} maxDistance Body_Space 单位，须为正数
 * @param {number} maxRotation 度，须为正数
 * @returns {number} 取值位于 [0, 100]
 * @throws {RangeError} maxDistance 或 maxRotation 不为正数
 */
export function partScoreCandidate(part, target, maxDistance, maxRotation) {
  if (!(maxDistance > 0) || !(maxRotation > 0)) {
    throw new RangeError('partScoreCandidate: maxDistance 与 maxRotation 必须为正数');
  }
  const dx = part.x - target.x;
  const dy = part.y - target.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const rotErr = rotationError(part.angle, target.angle);
  const distFactor = Math.max(0, 1 - dist / maxDistance);
  const rotFactor = Math.max(0, 1 - rotErr / maxRotation);
  return 100 * distFactor * rotFactor;
}

/**
 * 满意度 = clamp(w.clause·clauseRatio + w.accuracy·accuracy + w.ecto·ectoRatio, 0, 1)（需求 22.7）。
 * 三项权重在浮点下相加为 0.9999999999999999，因此结果必须经过钳制。
 * @param {number} clauseRatio 通过的 Clause 比例，[0, 1]
 * @param {number} accuracy Placement_Accuracy，[0, 1]
 * @param {number} ectoRatio Ecto_Level / Ecto_Max，[0, 1]
 * @param {{clause: number, accuracy: number, ecto: number}} weights
 * @returns {number} [0, 1]
 */
export function satisfactionOf(clauseRatio, accuracy, ectoRatio, weights) {
  return clamp01(
    weights.clause * clauseRatio + weights.accuracy * accuracy + weights.ecto * ectoRatio,
  );
}

/**
 * 星级 = floor(s · 5 + 0.5)，钳制到整数区间 [0, 5]（需求 22.8）。
 * s 为 1 时结果为 5。
 * @param {number} s 满意度，[0, 1]
 * @returns {number} 0 至 5 的整数
 */
export function starsOf(s) {
  return Math.min(5, Math.max(0, Math.floor(s * 5 + 0.5)));
}

/**
 * 判定单条 Clause 是否通过（需求 21.2 至 21.5）。
 *
 * replace 依需求 21.2 原文判定：存在 partId 的 Placed_Part，且这些实例中没有 Original_Instance。
 * 因此同一部件 ID 同时保留原件和备件时，replace 不通过。
 *
 * @param {object} clause Clause 对象
 * @param {Array<{partId: string, attribute: string, original: boolean}>} finalBody 全部 Placed_Part，含 Body_Part_Set 之外的部件
 * @param {string[]} scoredAttributes 全部 Scored_Part 的 Attribute（不含 null）
 * @returns {boolean}
 * @throws {TypeError} clause.type 不是四种模板之一
 */
function clausePasses(clause, finalBody, scoredAttributes) {
  switch (clause.type) {
    case 'replace': {
      let found = false;
      for (const part of finalBody) {
        if (part.partId !== clause.partId) continue;
        if (part.original) return false;
        found = true;
      }
      return found;
    }
    case 'require':
      return finalBody.some(
        (part) => part.partId === clause.partId && clause.tiers.includes(part.attribute),
      );
    case 'forbid':
      // 只检查 Scored_Part。tier 为 Common 时目录校验已拦截，这里不会抛错。
      return scoredAttributes.every((attr) => attr !== clause.tier);
    case 'keep':
      return finalBody.some((part) => part.partId === clause.partId && part.original);
    default:
      throw new TypeError(`evaluate: 未知的 Clause 类型 ${String(clause.type)}`);
  }
}

/**
 * 评价一次通电结果（需求 21、22）。
 *
 * 计算顺序与 design.md 一致：
 *   1. 对 Body_Part_Set（即 targets 的键）中每个部件 ID，在 finalBody 中选出候选分最高的 Placed_Part 作为 Scored_Part。
 *      并列时取 iid 字典序最小者；没有候选时 Part_Score 为 0，Scored_Part 为 null。
 *   2. accuracy = Σ partScore / (|Body_Part_Set| · 100)。
 *   3. 逐条判定 Clause。replace、require、keep 检查全部 finalBody；forbid 只检查 Scored_Part。
 *   4. clauseRatio = 通过数 / Clause 总数（无 Clause 时为 0）；ectoRatio = clamp(ecto / ectoMax, 0, 1)。
 *   5. satisfaction、stars、payout、tip。Attribute 不进入第 1、2 步（需求 20.14）。
 *
 * finalBody 中属于 Body_Part_Set 之外的部件（例如女性病人切换后残留的部件）只参与条款判定，不参与平均分。
 * 本函数不修改任何入参。
 *
 * @param {{reward: number, clauses: object[]}} job
 * @param {Array<{iid: string, partId: string, x: number, y: number, angle: number, attribute: string, original: boolean}>} finalBody
 *   Final_Body，可为空数组
 * @param {Record<string, {x: number, y: number, angle: number}>} targets Target_Pose 表，键集合即 Body_Part_Set
 * @param {{ecto: number, ectoMax?: number, maxDistance?: number, maxRotation?: number, weights?: {clause: number, accuracy: number, ecto: number}, tipRate?: number}} p
 *   ecto 必填。其余字段未传入时取 config.js 的 ECTO_MAX、MAX_DISTANCE、MAX_ROTATION、SATISFACTION_WEIGHTS、TIP_RATE。
 * @returns {{
 *   clauseResults: boolean[],
 *   partScores: Record<string, number>,
 *   scoredParts: Record<string, string | null>,
 *   accuracy: number,
 *   satisfaction: number,
 *   stars: number,
 *   payout: number,
 *   tip: number
 * }} clauseResults 与 job.clauses 同序；partScores 与 scoredParts 的键集合为 Body_Part_Set；scoredParts 的值为 Scored_Part 的 iid 或 null。
 */
export function evaluate(job, finalBody, targets, p) {
  if (typeof p.ecto !== 'number' || !Number.isFinite(p.ecto)) {
    throw new TypeError('evaluate: p.ecto 必须是有限数');
  }
  const ectoMax = p.ectoMax ?? ECTO_MAX;
  const maxDistance = p.maxDistance ?? MAX_DISTANCE;
  const maxRotation = p.maxRotation ?? MAX_ROTATION;
  const weights = { ...SATISFACTION_WEIGHTS, ...p.weights };
  const tipRate = p.tipRate ?? TIP_RATE;

  // 按字典序排列 Body_Part_Set，使浮点求和的顺序与 targets 的键插入顺序无关。
  const partIds = Object.keys(targets).sort();

  // 第 1 步：Scored_Part。候选分相同时比较 iid 的字典序。
  const best = new Map();
  for (const part of finalBody) {
    if (!Object.prototype.hasOwnProperty.call(targets, part.partId)) continue;
    const score = partScoreCandidate(part, targets[part.partId], maxDistance, maxRotation);
    const cur = best.get(part.partId);
    if (cur === undefined || score > cur.score || (score === cur.score && part.iid < cur.iid)) {
      best.set(part.partId, { iid: part.iid, score, attribute: part.attribute });
    }
  }

  const partScores = {};
  const scoredParts = {};
  const scoredAttributes = [];
  let scoreSum = 0;
  for (const id of partIds) {
    const b = best.get(id);
    partScores[id] = b ? b.score : 0;
    scoredParts[id] = b ? b.iid : null;
    scoreSum += partScores[id];
    if (b) scoredAttributes.push(b.attribute);
  }

  // 第 2 步：accuracy。Body_Part_Set 为空时记为 0，避免除以零。
  const accuracy = partIds.length > 0 ? scoreSum / (partIds.length * 100) : 0;

  // 第 3 步：条款判定，结果与 job.clauses 同序。
  const clauseResults = job.clauses.map((clause) => clausePasses(clause, finalBody, scoredAttributes));

  // 第 4 步：clauseRatio 与 ectoRatio。没有 Clause 时 clauseRatio 记为 0；ectoMax 不为正数时 ectoRatio 记为 0。
  const passed = clauseResults.filter(Boolean).length;
  const clauseRatio = clauseResults.length > 0 ? passed / clauseResults.length : 0;
  const ectoRatio = ectoMax > 0 ? clamp01(p.ecto / ectoMax) : 0;

  // 第 5 步：满意度、星级、报酬与小费。
  const satisfaction = satisfactionOf(clauseRatio, accuracy, ectoRatio, weights);
  const stars = starsOf(satisfaction);
  const payout = Math.round(job.reward * satisfaction);
  const tip = stars === 5 ? Math.round(job.reward * tipRate) : 0;

  return { clauseResults, partScores, scoredParts, accuracy, satisfaction, stars, payout, tip };
}
