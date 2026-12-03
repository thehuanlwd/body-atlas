// Property 22：标本罐有界与往返。
// **Validates: Requirements 15.1, 15.2, 15.6**
//
// 对任意由 jarPut / jarTake 组成的随机操作序列（长度 1–60，操作类型随机），每一步检查：
//   1. 罐长位于 [0, capacity]（有界）；
//   2. jarPut 在罐满时返回 ok = false 且内容不变；未满时返回 ok = true，且新实例位于末尾；
//   3. 用 iid 取出的实例与存入时的 iid、partId、attribute、origin 相同，取出后罐中不再含该 iid（往返）；
//   4. jarTake 取一个不存在的 iid 时 inst 为 null 且内容不变；
//   5. 罐内顺序与参考列表模型（按存入顺序追加、按 iid 删除）一致；
//   6. 每次调用前后，入参 jars 深度相等（不被修改）。
// 运行：node --test apps/ghoul-hospital/test/jars.test.mjs

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { forAll, g } from './pbt.mjs';
import { jarPut, jarTake } from '../src/logic/jars.js';
import { JAR_CAPACITY } from '../src/config.js';

const RUNS = 200;
const MAX_OPS = 60;
/** 容量覆盖范围：除 config 的默认值外，取 [0, 16]，包含 0 这一边界。 */
const CAPACITY_MAX = 16;

const PART_IDS = ['gan', 'fei', 'xin', 'shen', 'pi', 'wei', 'dan'];
const ATTRIBUTES = ['Common', 'Withered', 'Cursed', 'Cracked', 'Spectral'];
const ORIGINS = ['spare', 'patient:0', 'patient:3'];
/** 往返断言比较的字段（需求 15.6）。 */
const ROUND_TRIP_FIELDS = ['iid', 'partId', 'attribute', 'origin'];

// 单步操作。isPut 决定存入或取出；slot ∈ [0, 1) 按当前罐长换算成要取出的位置；
// miss 为真时改为取一个从未存入过的 iid。
const genOp = g.record({
  isPut: g.bool(),
  partId: g.pick(PART_IDS),
  attribute: g.pick(ATTRIBUTES),
  origin: g.pick(ORIGINS),
  slot: g.float(0, 1),
  miss: g.bool(),
});
const genCapacity = g.oneOf(g.pick([JAR_CAPACITY]), g.int(0, CAPACITY_MAX));
const genCase = g.record({
  capacity: genCapacity,
  ops: g.array(genOp, { min: 1, max: MAX_OPS }),
});

const pickFields = (inst) => Object.fromEntries(ROUND_TRIP_FIELDS.map((k) => [k, inst[k]]));

/**
 * 按顺序执行一个操作序列，并在每一步检查 Property 22 的断言。
 * stats 累计各分支的触发次数，供测试末尾确认生成器确实覆盖了罐满与取空缺两种路径。
 */
function runSequence({ capacity, ops }, stats) {
  let jars = [];
  // 参考列表模型：存入时追加，取出时按 iid 删除。
  const model = [];
  // 每个已存入实例在存入时的字段快照，用于往返比较。
  const stored = new Map();

  ops.forEach((op, i) => {
    const before = structuredClone(jars);

    if (op.isPut) {
      // iid 由操作下标生成，在一个序列内唯一。
      const inst = { iid: `inst-${i}`, partId: op.partId, attribute: op.attribute, origin: op.origin };
      const result = jarPut(jars, inst, capacity);

      assert.deepStrictEqual(jars, before, 'jarPut mutated its jars argument');
      if (model.length >= capacity) {
        assert.equal(result.ok, false, `jarPut returned ok=true while full (${model.length}/${capacity})`);
        assert.deepStrictEqual(result.jars, before, 'jarPut changed the contents while full');
        stats.rejectedPuts += 1;
      } else {
        assert.equal(result.ok, true, `jarPut returned ok=false while not full (${model.length}/${capacity})`);
        assert.deepStrictEqual(result.jars, [...before, inst], 'jarPut did not append the instance at the end');
        model.push(inst);
        stored.set(inst.iid, pickFields(inst));
        stats.acceptedPuts += 1;
      }
      jars = result.jars;
    } else {
      // 罐中存在且未选择"缺失"时，取出一个当前在罐中的 iid；否则取一个不存在的 iid。
      const present = !op.miss && model.length > 0;
      const iid = present
        ? model[Math.min(model.length - 1, Math.floor(op.slot * model.length))].iid
        : `absent-${i}`;
      const result = jarTake(jars, iid);

      assert.deepStrictEqual(jars, before, 'jarTake mutated its jars argument');
      const idx = model.findIndex((p) => p.iid === iid);
      if (idx < 0) {
        assert.equal(result.inst, null, `jarTake returned an instance for missing iid ${iid}`);
        assert.deepStrictEqual(result.jars, before, 'jarTake changed the contents for a missing iid');
        stats.missingTakes += 1;
      } else {
        assert.notEqual(result.inst, null, `jarTake returned null for stored iid ${iid}`);
        assert.deepStrictEqual(
          pickFields(result.inst),
          stored.get(iid),
          'taken instance differs from the stored instance',
        );
        assert.equal(
          result.jars.some((p) => p.iid === iid),
          false,
          `iid ${iid} is still in the jars after jarTake`,
        );
        model.splice(idx, 1);
        stats.takes += 1;
      }
      jars = result.jars;
    }

    assert.ok(
      jars.length >= 0 && jars.length <= capacity,
      `jars.length ${jars.length} is outside [0, ${capacity}]`,
    );
    assert.deepStrictEqual(jars, model, 'jar contents diverged from the reference list model');
  });
}

describe('Property 22: 标本罐有界与往返', () => {
  it('任意 jarPut / jarTake 操作序列满足有界、满罐拒绝、往返、缺失 iid、顺序与入参不变（需求 15.1、15.2、15.6）', () => {
    const stats = { acceptedPuts: 0, rejectedPuts: 0, takes: 0, missingTakes: 0 };

    forAll(
      genCase,
      (c) => {
        runSequence(c, stats);
        return true;
      },
      { runs: RUNS },
    );

    // 生成器必须真的覆盖每条分支，否则对应断言没有被检验。
    assert.ok(stats.acceptedPuts > 0, 'no run stored an instance');
    assert.ok(stats.rejectedPuts > 0, 'no run hit a full jar; generator does not exercise 15.2');
    assert.ok(stats.takes > 0, 'no run took a stored instance; generator does not exercise 15.6');
    assert.ok(stats.missingTakes > 0, 'no run took a missing iid');
  });
});
