// Property 23：坐标变换往返（需求 16.2、16.3）。
// 被测模块：src/logic/transform.js。BODY_TRANSFORM 取自 src/config.js。
// 性质由 test/pbt.mjs 的 forAll 与 g 驱动，每条 100 组输入，使用默认种子（可用 PBT_SEED 复现）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forAll, g } from './pbt.mjs';
import { BODY_TRANSFORM, SCENE_W, SCENE_H } from '../src/config.js';
import {
  bodyToScene,
  sceneToBody,
  bodyAngleToScene,
  sceneAngleToBody,
} from '../src/logic/transform.js';

const RUNS = 100;
const EPS = 1e-6;

/** Body_Space 范围，即 viewBox="0 0 560 920"。 */
const BODY_BOUNDS = { minX: 0, maxX: 560, minY: 0, maxY: 920 };
/** Scene 范围，即 1600 × 900 逻辑画布。 */
const SCENE_BOUNDS = { minX: 0, maxX: SCENE_W, minY: 0, maxY: SCENE_H };

// g.point 与 g.float 按 [lo, hi) 采样，因此再用 pick 显式加入闭区间的四个角点，覆盖端点。
const genBodyPoint = g.oneOf(
  g.point(BODY_BOUNDS),
  g.pick([
    { x: 0, y: 0 },
    { x: 560, y: 0 },
    { x: 0, y: 920 },
    { x: 560, y: 920 },
  ]),
);

const genScenePoint = g.oneOf(
  g.point(SCENE_BOUNDS),
  g.pick([
    { x: 0, y: 0 },
    { x: SCENE_W, y: SCENE_H },
  ]),
);

const genAngle = g.oneOf(
  g.angle(),
  g.float(-720, 720),
  g.pick([0, 90, 180, 270, 360, -90, -360, 720]),
);

// 设计文档 Property 23 的全称量化对象：s ∈ [0.1, 4]、任意 rot、任意平移。
const genTransform = g.record({
  tx: g.float(-2000, 2000),
  ty: g.float(-2000, 2000),
  s: g.float(0.1, 4),
  rot: g.float(-720, 720),
});

/** 两点之间的欧氏距离。 */
function pointGap(p, q) {
  return Math.hypot(p.x - q.x, p.y - q.y);
}

/**
 * 两个角度在模 360° 下的差，结果位于 [0, 180]。
 * 不复用 normDeg，避免断言与被测代码共用同一个函数。
 */
function angleGap(x, y) {
  const d = Math.abs(x - y) % 360;
  return Math.min(d, 360 - d);
}

/** 差值必须严格小于 EPS。NaN 与任何数比较都为假，因此也会失败。 */
function assertWithin(gap, label) {
  assert.ok(gap < EPS, `${label}: gap ${gap} is not below ${EPS}`);
}

test('Property 23: point round trip Body_Space -> Scene -> Body_Space (Req 16.2)', () =>
  forAll(
    genBodyPoint,
    (p) => {
      const back = sceneToBody(BODY_TRANSFORM, bodyToScene(BODY_TRANSFORM, p));
      assertWithin(pointGap(back, p), 'sceneToBody(bodyToScene(p)) vs p');
    },
    { runs: RUNS },
  ));

test('Property 23: point round trip Scene -> Body_Space -> Scene (optional)', () =>
  forAll(
    genScenePoint,
    (q) => {
      const back = bodyToScene(BODY_TRANSFORM, sceneToBody(BODY_TRANSFORM, q));
      assertWithin(pointGap(back, q), 'bodyToScene(sceneToBody(q)) vs q');
    },
    { runs: RUNS },
  ));

test('Property 23: angle round trip in both orders (Req 16.3)', () =>
  forAll(
    genAngle,
    (a) => {
      const viaScene = sceneAngleToBody(BODY_TRANSFORM, bodyAngleToScene(BODY_TRANSFORM, a));
      assertWithin(angleGap(viaScene, a), 'sceneAngleToBody(bodyAngleToScene(a)) vs a');
      const viaBody = bodyAngleToScene(BODY_TRANSFORM, sceneAngleToBody(BODY_TRANSFORM, a));
      assertWithin(angleGap(viaBody, a), 'bodyAngleToScene(sceneAngleToBody(a)) vs a');
    },
    { runs: RUNS },
  ));

test('Property 23: point and angle round trips hold for any Body_Transform', () =>
  forAll(
    g.record({ T: genTransform, p: genBodyPoint, a: genAngle }),
    ({ T, p, a }) => {
      assertWithin(pointGap(sceneToBody(T, bodyToScene(T, p)), p), 'point Body->Scene->Body');
      assertWithin(angleGap(bodyAngleToScene(T, sceneAngleToBody(T, a)), a), 'angle Scene->Body->Scene');
    },
    { runs: RUNS },
  ));
