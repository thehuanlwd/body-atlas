// Body_Transform：Body_Space 与 Scene 之间的仿射变换（需求 16）。
// 纯 ES Module：不访问 DOM，不调用 Math.random，不依赖 config.js。
// 调用方把 config.js 的 BODY_TRANSFORM 作为 T 传入，本模块不保存默认值。

/**
 * @typedef {Object} BodyTransform
 * @property {number} tx  平移 x，Scene 单位。
 * @property {number} ty  平移 y，Scene 单位。
 * @property {number} s   等比缩放系数，需大于 0。
 * @property {number} rot 旋转角，单位为度，屏幕坐标系（y 向下）中顺时针为正。
 */

/** @typedef {{x: number, y: number}} Vec2 */

const DEG_TO_RAD = Math.PI / 180;

/**
 * 把 Body_Space 点映射到 Scene：R(rot)·(s·p) + t。
 * @param {BodyTransform} T
 * @param {Vec2} p Body_Space 中的点。
 * @returns {Vec2} Scene 中的新点，不修改入参。
 */
export function bodyToScene(T, p) {
  const c = Math.cos(T.rot * DEG_TO_RAD);
  const sn = Math.sin(T.rot * DEG_TO_RAD);
  const x = T.s * p.x;
  const y = T.s * p.y;
  return {
    x: c * x - sn * y + T.tx,
    y: sn * x + c * y + T.ty,
  };
}

/**
 * 把 Scene 点映射回 Body_Space：R(−rot)·(q − t) / s，是 bodyToScene 的逆。
 * @param {BodyTransform} T
 * @param {Vec2} q Scene 中的点。
 * @returns {Vec2} Body_Space 中的新点，不修改入参。
 */
export function sceneToBody(T, q) {
  const c = Math.cos(T.rot * DEG_TO_RAD);
  const sn = Math.sin(T.rot * DEG_TO_RAD);
  const dx = q.x - T.tx;
  const dy = q.y - T.ty;
  // R(−rot) = [[c, sn], [−sn, c]]
  return {
    x: (c * dx + sn * dy) / T.s,
    y: (-sn * dx + c * dy) / T.s,
  };
}

/**
 * Body_Space 角度转 Scene 角度：normDeg(a + rot)。
 * @param {BodyTransform} T
 * @param {number} a Body_Space 中的角度，单位为度。
 * @returns {number} Scene 中的角度，位于 [0, 360)。
 */
export function bodyAngleToScene(T, a) {
  return normDeg(a + T.rot);
}

/**
 * Scene 角度转 Body_Space 角度：normDeg(a − rot)，是 bodyAngleToScene 的逆。
 * @param {BodyTransform} T
 * @param {number} a Scene 中的角度，单位为度。
 * @returns {number} Body_Space 中的角度，位于 [0, 360)。
 */
export function sceneAngleToBody(T, a) {
  return normDeg(a - T.rot);
}

/**
 * 把角度归一化到 [0, 360)。对负数和大于 360 的数都成立，例如 normDeg(-10) === 350。
 * @param {number} a 角度，单位为度。
 * @returns {number} 等价角度，位于 [0, 360)。
 */
export function normDeg(a) {
  return ((a % 360) + 360) % 360;
}
