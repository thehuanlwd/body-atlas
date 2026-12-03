// jobs.js 的性质测试：工单板选取（Property 6）。
// **Validates: Requirements 5.1, 5.3, 5.5**
//
// 对应需求：
// - 5.1：每次显示 Board_Size 张工单，id 互不相同，且来自 Job_Catalog。
// - 5.3：相同 (目录, Session_Seed, Board_Index, Board_Size) 得到相同的 id 序列；目录原始顺序不影响结果。
// - 5.5：目录条目数不少于 Board_Size 时，输出恰好 Board_Size 条 id 互不相同的工单（不变量）。
// 另含入参不被修改的检查，以及条目数恰为 Board_Size 时返回全部条目的用例。
//
// 目录全部由 pbt.mjs 的生成器合成，不读取 data/jobs.json。
// 运行：node --test apps/ghoul-hospital/test/jobs.test.mjs

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { forAll, g } from './pbt.mjs';
import { selectBoard } from '../src/logic/jobs.js';
import { BOARD_SIZE, MONSTERS } from '../src/config.js';

const RUNS = 200;
const UINT32_MAX = 0xffffffff;

/** 合成目录的条目数上限；下限为 BOARD_SIZE（需求 5.5 的前提）。 */
const CATALOG_MAX = 40;
/** 合成 id 的随机尾部长度范围。 */
const ID_TAIL_MIN = 4;
const ID_TAIL_MAX = 8;
const ID_ALPHABET = [...'abcdefghijklmnopqrstuvwxyz0123456789-'];

const REWARD_MIN = 20;
const REWARD_MAX = 200;
const PATIENT_NAMES = [
  'Count Bonewick',
  'Madame Crypt',
  'Old Mr. Mire',
  'Sister Veil',
  'Doctor Lichen',
  'Baron Gravelhaus',
];
const REQUESTS = [
  'My left arm keeps wandering off.',
  'Please give me a steadier heart.',
  'Something that does not smell like the cellar.',
];
const MONSTER_TYPES = Object.keys(MONSTERS);

const genUint32 = g.int(0, UINT32_MAX);
const genIdTail = g.array(g.pick(ID_ALPHABET), { min: ID_TAIL_MIN, max: ID_TAIL_MAX });
/** 合成 id 形如 job-k3x9-0a。两两不同由 g.uniqueArray 保证。 */
const genJobId = (rand) => `job-${genIdTail(rand).join('')}`;
/** 条目数在 [BOARD_SIZE, CATALOG_MAX] 内、id 两两不同的 id 列表。 */
const genCatalogIds = g.uniqueArray(genJobId, { min: BOARD_SIZE, max: CATALOG_MAX });
/** 条目数恰为 BOARD_SIZE、id 两两不同的 id 列表。 */
const genExactIds = g.uniqueArray(genJobId, { min: BOARD_SIZE, max: BOARD_SIZE });
const genJobFields = g.record({
  patientName: g.pick(PATIENT_NAMES),
  monsterType: g.pick(MONSTER_TYPES),
  request: g.pick(REQUESTS),
  reward: g.int(REWARD_MIN, REWARD_MAX),
});

/** 由 id 列表生成 Job 对象。clauses 为空数组，selectBoard 不校验内容。 */
function jobsFrom(ids, rand) {
  return ids.map((id) => ({ id, ...genJobFields(rand), clauses: [] }));
}

/**
 * 独立的 Fisher–Yates 置换，返回新数组。
 * 不复用被测模块中的 shuffledPrefix，避免测试与实现共用同一段随机化代码。
 */
function randomPermutation(rand, items) {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const idsOf = (jobs) => jobs.map((job) => job.id);

/**
 * 一组输入：原始顺序的目录、打乱顺序后的同一目录，以及随机的 Session_Seed 与 Board_Index。
 * 两个 uint32 均取自 [0, 2^32)。
 */
const genCase = (rand) => {
  const catalog = jobsFrom(genCatalogIds(rand), rand);
  return {
    catalog,
    shuffled: randomPermutation(rand, catalog),
    sessionSeed: genUint32(rand),
    boardIndex: genUint32(rand),
  };
};

const genExactCase = (rand) => ({
  catalog: jobsFrom(genExactIds(rand), rand),
  sessionSeed: genUint32(rand),
  boardIndex: genUint32(rand),
});

describe('jobs', () => {
  describe('8.2 Property 6: 工单板选取', () => {
    it('返回恰好 Board_Size 条 id 互不相同且均来自目录的工单（需求 5.1、5.5）', () => {
      let runsWithChoice = 0;

      forAll(
        genCase,
        ({ catalog, sessionSeed, boardIndex }) => {
          const board = selectBoard(catalog, sessionSeed, boardIndex, BOARD_SIZE);
          assert.equal(board.length, BOARD_SIZE, `expected ${BOARD_SIZE} jobs, got ${board.length}`);

          const ids = idsOf(board);
          assert.equal(new Set(ids).size, BOARD_SIZE, `board ids are not pairwise distinct: ${ids.join(', ')}`);

          const catalogIds = new Set(idsOf(catalog));
          for (const id of ids) {
            assert.ok(catalogIds.has(id), `board id ${id} is not in the catalog`);
          }

          if (catalog.length > BOARD_SIZE) runsWithChoice += 1;
          return true;
        },
        { runs: RUNS },
      );

      // 生成器必须产生条目数大于 Board_Size 的目录，否则"从中挑选"的分支没有被检验。
      assert.ok(runsWithChoice > 0, 'no run had more jobs than Board_Size; selection was never exercised');
    });

    it('相同参数重复调用得到相同 id 序列，打乱目录原始顺序后结果不变（需求 5.3）', () => {
      let reorderedRuns = 0;

      forAll(
        genCase,
        ({ catalog, shuffled, sessionSeed, boardIndex }) => {
          const first = idsOf(selectBoard(catalog, sessionSeed, boardIndex, BOARD_SIZE));
          const again = idsOf(selectBoard(catalog, sessionSeed, boardIndex, BOARD_SIZE));
          assert.deepStrictEqual(again, first, 'same arguments produced a different board');

          const reordered = idsOf(selectBoard(shuffled, sessionSeed, boardIndex, BOARD_SIZE));
          assert.deepStrictEqual(reordered, first, 'reordering the catalog changed the board');

          const catalogIds = idsOf(catalog);
          const shuffledIds = idsOf(shuffled);
          if (shuffledIds.some((id, i) => id !== catalogIds[i])) reorderedRuns += 1;
          return true;
        },
        { runs: RUNS },
      );

      // 生成器必须真的改变过目录顺序，否则"顺序无关"没有被检验。
      assert.ok(reorderedRuns > 0, 'no run reordered the catalog; order independence was never exercised');
    });

    it('不修改入参目录（深拷贝比较，需求 5.3）', () => {
      forAll(
        genCase,
        ({ catalog, sessionSeed, boardIndex }) => {
          const snapshot = structuredClone(catalog);
          selectBoard(catalog, sessionSeed, boardIndex, BOARD_SIZE);
          assert.deepStrictEqual(catalog, snapshot, 'selectBoard mutated its catalog argument');
          return true;
        },
        { runs: RUNS },
      );
    });

    it('条目数恰为 Board_Size 时返回全部条目（集合相等，需求 5.1）', () => {
      forAll(
        genExactCase,
        ({ catalog, sessionSeed, boardIndex }) => {
          const board = selectBoard(catalog, sessionSeed, boardIndex, BOARD_SIZE);
          assert.equal(board.length, BOARD_SIZE, `expected ${BOARD_SIZE} jobs, got ${board.length}`);
          assert.deepStrictEqual(
            idsOf(board).sort(),
            idsOf(catalog).sort(),
            'board is not the full catalog when the catalog size equals Board_Size',
          );
          return true;
        },
        { runs: RUNS },
      );
    });
  });
});
