// 直接旋转已放好的部件（rotatePlaced）。会话只需要它读取的那几个字段，这里用最小的假会话。
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { PERFECT_DETENT_DEG, PLACED_ROTATE_STEP_DEG } from '../src/config.js';
import { rotatePlaced, setPlacedAngle } from '../src/logic/session.js';

function fakeSession(overrides = {}) {
  const flaps = { chestL: true, chestR: true, bellyL: true, bellyR: true };
  return {
    phase: 'operating',
    zipper: 1,
    flaps,
    limbOpen: { rArm: false, lArm: false, rLeg: false, lLeg: false },
    parts: new Map([
      ['i1', { iid: 'i1', partId: 'gan', state: 'placed', placed: { x: 10, y: 20, angle: 7 } }],
      ['i2', { iid: 'i2', partId: 'right_forearm_bone', state: 'placed', placed: { x: 0, y: 0, angle: 0 } }],
      ['i3', { iid: 'i3', partId: 'xin', state: 'loose', placed: null }],
    ]),
    ...overrides,
  };
}

describe('setPlacedAngle（发条钥匙）', () => {
  const withTargets = (o = {}) => fakeSession({ targets: { gan: { x: 10, y: 20, angle: 30 }, right_forearm_bone: { x: 0, y: 0, angle: 0 } }, ...o });

  test('设定任意角度，位置不变', () => {
    const s = withTargets();
    setPlacedAngle(s, 'i1', 123.5);
    assert.equal(s.parts.get('i1').placed.angle, 123.5);
    assert.equal(s.parts.get('i1').placed.x, 10);
  });

  test('离目标角度 PERFECT_DETENT_DEG 以内吸到目标角度，并在进入的那一刻给出 perfect effect', () => {
    const s = withTargets();
    const fx = setPlacedAngle(s, 'i1', 30 + PERFECT_DETENT_DEG - 0.5);
    assert.equal(s.parts.get('i1').placed.angle, 30);
    assert.deepEqual(fx, [{ type: 'perfect', iid: 'i1' }]);
    // 已经完全对齐时再设同一区域内的角度，不重复给 effect
    assert.deepEqual(setPlacedAngle(s, 'i1', 31), []);
    // 转出去再转回来，会再次给 effect
    setPlacedAngle(s, 'i1', 80);
    assert.deepEqual(setPlacedAngle(s, 'i1', 28), [{ type: 'perfect', iid: 'i1' }]);
  });

  test('超出吸附范围不吸附；原始角度可以越过 360 度', () => {
    const s = withTargets();
    setPlacedAngle(s, 'i1', 30 + PERFECT_DETENT_DEG + 1);
    assert.equal(s.parts.get('i1').placed.angle, 30 + PERFECT_DETENT_DEG + 1);
    setPlacedAngle(s, 'i1', 395);
    assert.equal(s.parts.get('i1').placed.angle, 35);
    setPlacedAngle(s, 'i1', -330);
    assert.equal(s.parts.get('i1').placed.angle, 30);
  });

  test('区域未打开、不是 operating、不是 placed、角度非法时忽略', () => {
    const s = withTargets();
    setPlacedAngle(s, 'i3', 5);
    setPlacedAngle(s, 'i1', Number.NaN);
    setPlacedAngle(s, 'i2', 5); // 右前臂骨骼，肌肉未翻开
    assert.equal(s.parts.get('i1').placed.angle, 7);
    assert.equal(s.parts.get('i2').placed.angle, 0);
    const sewn = withTargets({ phase: 'sewn' });
    setPlacedAngle(sewn, 'i1', 99);
    assert.equal(sewn.parts.get('i1').placed.angle, 7);
  });
});

describe('rotatePlaced', () => {
  test('每步转 PLACED_ROTATE_STEP_DEG 度，正负方向相反，结果归一化到 [0, 360)', () => {
    const s = fakeSession();
    rotatePlaced(s, 'i1', 1);
    assert.equal(s.parts.get('i1').placed.angle, 7 + PLACED_ROTATE_STEP_DEG);
    rotatePlaced(s, 'i1', -3);
    assert.equal(s.parts.get('i1').placed.angle, ((7 + PLACED_ROTATE_STEP_DEG - 3 * PLACED_ROTATE_STEP_DEG) % 360 + 360) % 360);
    s.parts.get('i1').placed.angle = 2;
    rotatePlaced(s, 'i1', -1);
    assert.equal(s.parts.get('i1').placed.angle, 357);
  });

  test('只改角度，不动位置', () => {
    const s = fakeSession();
    rotatePlaced(s, 'i1', 2);
    assert.equal(s.parts.get('i1').placed.x, 10);
    assert.equal(s.parts.get('i1').placed.y, 20);
  });

  test('躯干没打开、不是 operating、不是 placed、步数非法时忽略', () => {
    const closed = fakeSession({ flaps: { chestL: false, chestR: true, bellyL: true, bellyR: true } });
    rotatePlaced(closed, 'i1', 1);
    assert.equal(closed.parts.get('i1').placed.angle, 7);

    const sewn = fakeSession({ phase: 'sewn' });
    rotatePlaced(sewn, 'i1', 1);
    assert.equal(sewn.parts.get('i1').placed.angle, 7);

    const s = fakeSession();
    rotatePlaced(s, 'i3', 1); // loose
    rotatePlaced(s, 'missing', 1);
    rotatePlaced(s, 'i1', 0);
    rotatePlaced(s, 'i1', 1.5);
    assert.equal(s.parts.get('i1').placed.angle, 7);
  });

  test('肢体骨骼要等该肢体的肌肉翻开才能转', () => {
    const s = fakeSession();
    rotatePlaced(s, 'i2', 1);
    assert.equal(s.parts.get('i2').placed.angle, 0);
    s.limbOpen.rArm = true;
    rotatePlaced(s, 'i2', 1);
    assert.equal(s.parts.get('i2').placed.angle, PLACED_ROTATE_STEP_DEG);
  });
});
