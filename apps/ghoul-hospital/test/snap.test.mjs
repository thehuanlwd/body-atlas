// 放置吸附（snap.js 与 session.release 的接线）。
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { angleDiff, snapPose } from '../src/logic/snap.js';

const target = { x: 280, y: 300, angle: 10 };

describe('snapPose', () => {
  test('关闭（半径不大于 0）或超出半径时返回 null', () => {
    assert.equal(snapPose({ target, drop: { x: 280, y: 300 }, angle: 0, seed: 1, iid: 'i1', radius: 0 }), null);
    assert.equal(snapPose({ target, drop: { x: 400, y: 300 }, angle: 0, seed: 1, iid: 'i1', radius: 100 }), null);
  });

  test('半径内：位置对齐到目标，角度为目标加 5 至 14 度的偏转', () => {
    for (let k = 0; k < 40; k += 1) {
      const p = snapPose({ target, drop: { x: 330, y: 340 }, angle: 200 + k, seed: 7 + k, iid: `i${k}`, radius: 100 });
      assert.equal(p.x, target.x);
      assert.equal(p.y, target.y);
      const off = Math.abs(angleDiff(p.angle, target.angle));
      assert.ok(off >= 5 - 1e-9 && off <= 14 + 1e-9, `偏转 ${off} 应在 5 至 14 度之间`);
    }
  });

  test('玩家转到目标角度附近时保留玩家的角度', () => {
    const p = snapPose({ target, drop: { x: 300, y: 300 }, angle: 25, seed: 3, iid: 'i9', radius: 100 });
    assert.equal(p.angle, 25);
    assert.equal(p.x, target.x);
  });

  test('同一种子与实例结果相同，不同实例可以不同', () => {
    const a = snapPose({ target, drop: { x: 280, y: 300 }, angle: 180, seed: 5, iid: 'i1', radius: 100 });
    const b = snapPose({ target, drop: { x: 280, y: 300 }, angle: 180, seed: 5, iid: 'i1', radius: 100 });
    assert.deepEqual(a, b);
    const angles = new Set();
    for (let k = 0; k < 20; k += 1) angles.add(snapPose({ target, drop: { x: 280, y: 300 }, angle: 180, seed: 5, iid: `i${k}`, radius: 100 }).angle.toFixed(3));
    assert.ok(angles.size > 5, '不同实例应有不同的偏转');
  });
});

describe('angleDiff', () => {
  test('结果落在 [−180, 180)', () => {
    assert.equal(angleDiff(350, 10), -20);
    assert.equal(angleDiff(10, 350), 20);
    assert.equal(angleDiff(180, 0), -180);
    assert.equal(angleDiff(0, 0), 0);
  });
});
