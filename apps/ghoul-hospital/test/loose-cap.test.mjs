// Loose_Part 淘汰选择性质测试（Property 26：Loose_Part 淘汰选择）。
// 对应需求 19.1（先休眠、后醒着，均按生成顺序号从旧到新）、19.2（醒着的部件只在休眠部件全部选完后才被选）、
// 19.3（只从 Loose_Part 中选，且 iid 唯一）、19.5（上限不变量）、19.6（最少移除）。
// 运行：node --test apps/ghoul-hospital/test/loose-cap.test.mjs

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { forAll, g } from './pbt.mjs';
import { selectEvictions } from '../src/logic/loose-cap.js';
import { LOOSE_PART_CAP } from '../src/config.js';

const RUNS = 200;

/** Loose_Part 数量的上限（生成器长度范围）。 */
const LOOSE_MAX = 80;
/** 待生成数量的上限。 */
const INCOMING_MAX = 20;
/** cap 的覆盖范围：除 config 默认值外，另取 [1, 80] 以检验其他上限。 */
const CAP_MIN = 1;
const CAP_MAX = 80;

const genBool = g.bool();
const genSpawnSeqs = g.uniqueArray(g.int(0, 100000), { min: 0, max: LOOSE_MAX });

/**
 * 生成随机顺序的 Loose_Part 数组：iid 唯一，spawnSeq 唯一，asleep 为随机布尔值。
 * 不对输出排序，使被测函数必须自己按 spawnSeq 判断次序，而不是依赖输入顺序。
 */
const genLoose = (rand) =>
  genSpawnSeqs(rand).map((spawnSeq, i) => ({
    iid: `part-${i}`,
    spawnSeq,
    asleep: genBool(rand),
  }));

const genIncoming = g.int(0, INCOMING_MAX);
const genCap = g.oneOf(g.pick([LOOSE_PART_CAP]), g.int(CAP_MIN, CAP_MAX));
const genCase = g.record({ loose: genLoose, incoming: genIncoming, cap: genCap });

const bySpawnSeq = (a, b) => a.spawnSeq - b.spawnSeq;

/**
 * 检查次序（需求 19.1、19.2）：
 * - 选中的休眠部件，按 spawnSeq 升序恰为全部休眠部件的前 k 个；醒着的部件同理。
 * - 若选中了任一醒着的部件，则全部休眠部件都已被选中。
 */
function assertAgeOrder(loose, removed) {
  const removedSet = new Set(removed);
  // filter 生成新数组，sort 只作用于新数组，不改动 loose。
  const sleepers = loose.filter((p) => p.asleep).sort(bySpawnSeq);
  const awake = loose.filter((p) => !p.asleep).sort(bySpawnSeq);
  const pickedSleepers = sleepers.filter((p) => removedSet.has(p.iid));
  const pickedAwake = awake.filter((p) => removedSet.has(p.iid));

  pickedSleepers.forEach((p, i) => {
    assert.equal(
      p.iid,
      sleepers[i].iid,
      `sleeping part ${p.iid} (spawnSeq ${p.spawnSeq}) was picked, but older sleeping part ${sleepers[i].iid} was not`,
    );
  });
  pickedAwake.forEach((p, i) => {
    assert.equal(
      p.iid,
      awake[i].iid,
      `awake part ${p.iid} (spawnSeq ${p.spawnSeq}) was picked, but older awake part ${awake[i].iid} was not`,
    );
  });
  if (pickedAwake.length > 0) {
    assert.equal(
      pickedSleepers.length,
      sleepers.length,
      'an awake part was evicted while some sleeping parts were kept',
    );
  }
}

describe('Property 26: Loose_Part 淘汰选择', () => {
  it('返回值合法、数量最少、上限成立、次序正确，且入参 loose 不被修改（需求 19.1、19.2、19.3、19.5、19.6）', () => {
    let evictionRuns = 0;
    let awakeEvictionRuns = 0;

    forAll(
      genCase,
      ({ loose, incoming, cap }) => {
        const snapshot = structuredClone(loose);
        const removed = selectEvictions(loose, incoming, cap);
        const need = Math.max(0, loose.length + incoming - cap);
        const byIid = new Map(loose.map((p) => [p.iid, p]));

        // 19.3：返回的 iid 全部属于 loose，且互不相同。
        for (const iid of removed) {
          assert.ok(byIid.has(iid), `removed iid ${iid} is not a Loose_Part`);
        }
        assert.equal(new Set(removed).size, removed.length, 'removed iids contain duplicates');

        // 19.6：移除数量 = min(need, loose.length)。need 超过 loose.length 时返回全部 Loose_Part。
        assert.equal(
          removed.length,
          Math.min(need, loose.length),
          `removed ${removed.length}, expected min(need=${need}, loose=${loose.length})`,
        );

        // 19.5：need ≤ loose.length 等价于 incoming ≤ cap（即 19.5 的前提）。此时移除后加上待生成数量不超过 cap。
        if (need <= loose.length) {
          assert.ok(
            loose.length - removed.length + incoming <= cap,
            `after eviction ${loose.length - removed.length} + incoming ${incoming} exceeds cap ${cap}`,
          );
        }

        // 19.1、19.2：次序。
        assertAgeOrder(loose, removed);

        // 入参 loose 与其中的对象均不被修改。
        assert.deepStrictEqual(loose, snapshot, 'selectEvictions mutated its loose argument');

        if (removed.length > 0) evictionRuns += 1;
        if (removed.some((iid) => !byIid.get(iid).asleep)) awakeEvictionRuns += 1;
        return true;
      },
      { runs: RUNS },
    );

    // 生成器必须真的覆盖"淘汰"与"淘汰醒着部件"两个分支，否则次序断言没有被检验。
    assert.ok(evictionRuns > 0, 'no run produced any eviction; generator does not exercise 19.1');
    assert.ok(awakeEvictionRuns > 0, 'no run evicted an awake part; generator does not exercise 19.2');
  });
});
