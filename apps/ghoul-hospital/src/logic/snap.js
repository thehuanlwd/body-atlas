// 放置吸附：新部件放到"原位"附近时，自动对齐到该部件的 Target_Pose，但带一点随机的小角度偏转。
// 玩家可以不管，也可以手动旋转到对齐（手动转到目标角度附近就保留玩家的角度，不再加随机偏转）。
// 纯 ES Module：不访问 DOM，随机量只来自 rng.js，由会话种子与实例 ID 推导，因此同一局内结果可复现。

import { deriveSeed, mulberry32 } from './rng.js';
import { normDeg } from './transform.js';

/** 两个角度之差，结果落在 [−180, 180)。 */
export function angleDiff(a, b) {
  return ((((a - b) % 360) + 540) % 360) - 180;
}

/**
 * 计算吸附后的放置位姿；不在吸附范围内返回 null（调用方按松手点自由放置）。
 *
 * - 松手点距目标不超过 radius：位置对齐到目标。
 * - 角度：玩家转到目标角度 tol 度以内时保留玩家的角度；否则取目标角度加上
 *   5 至 14 度（jitter 区间）的随机偏转，方向随机。
 *
 * @param {object} p
 * @param {{x: number, y: number, angle: number}} p.target 该部件 ID 的 Target_Pose（Body_Space）
 * @param {{x: number, y: number}} p.drop 松手点（Body_Space）
 * @param {number} p.angle 松手时部件的角度（Body_Space，度）
 * @param {number} p.seed Session_Seed
 * @param {string} p.iid 实例 ID，使每个实例的偏转各不相同
 * @param {number} p.radius 吸附半径，Body_Space 单位；不大于 0 表示关闭吸附
 * @param {[number, number]} [p.jitter] 随机偏转的度数区间
 * @param {number} [p.tol] 手动对齐的容差，度
 * @returns {{x: number, y: number, angle: number}|null}
 */
export function snapPose({ target, drop, angle, seed, iid, radius, jitter = [5, 14], tol = 20 }) {
  if (!(radius > 0)) return null;
  if (Math.hypot(drop.x - target.x, drop.y - target.y) > radius) return null;

  if (Math.abs(angleDiff(angle, target.angle)) <= tol) {
    return { x: target.x, y: target.y, angle: normDeg(angle) };
  }
  const rand = mulberry32(deriveSeed(seed, 'snap', iid));
  const magnitude = jitter[0] + rand() * (jitter[1] - jitter[0]);
  const sign = rand() < 0.5 ? -1 : 1;
  return { x: target.x, y: target.y, angle: normDeg(target.angle + sign * magnitude) };
}
