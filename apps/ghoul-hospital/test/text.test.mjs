// Property 5：英文文案格式。
// 对应 .kiro/specs/clocktower-lab-game/tasks.md 任务 6.2，被测模块为 src/logic/text.js。
// **Validates: Requirements 4.11, 6.3, 15.3, 20.12**
// 运行：node --test apps/ghoul-hospital/test/text.test.mjs

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { forAll, g } from './pbt.mjs';
import { MONSTERS } from '../src/config.js';
import { monsterName, describeClause, patientLabel, partLabel, jarRow, pickReview, hintFor, coinsText } from '../src/logic/text.js';

const RUNS = 200;

const ATTRIBUTES = ['Common', 'Withered', 'Cursed', 'Cracked', 'Spectral'];
const MONSTER_TYPES = ['vampire', 'zombie', 'mummy', 'werewolf', 'ghost', 'witch'];
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const LETTERS = `${LOWER}ABCDEFGHIJKLMNOPQRSTUVWXYZ`;

/** 部件标签的分隔符：em dash（U+2014）两侧各一个空格（需求 15.3、20.12）。 */
const EM_DASH = '\u2014';
const SEPARATOR = ` ${EM_DASH} `;

/** 由字符表中的字符随机拼出长度在 [min, max] 内的字符串。 */
function genString(alphabet, min, max) {
  const chars = g.array(g.pick([...alphabet]), { min, max });
  return (rand) => chars(rand).join('');
}

const genPartId = genString(LOWER, 1, 8);
const genPatientName = genString(LETTERS, 1, 12);
/** 部件名只用 ASCII 字母与空格，保证输出可断言为 ASCII 可打印字符。 */
const genPartName = genString(`${LETTERS} `, 1, 16);
const genAttribute = g.pick(ATTRIBUTES);
const genMonsterType = g.pick(MONSTER_TYPES);
/** tiers 为 1 至 5 个 Attribute 的随机子集，顺序即生成顺序。 */
const genTiers = g.uniqueArray(g.pick(ATTRIBUTES), { min: 1, max: 5 });

const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** 去掉分隔符后，断言剩余文本全部为 ASCII 可打印字符（0x20–0x7E）。 */
function assertAsciiPrintable(text) {
  const rest = text.split(SEPARATOR).join('');
  assert.match(rest, /^[\x20-\x7E]*$/, `non-ASCII or control character in ${JSON.stringify(text)}`);
}

describe('任务 6.2：英文文案格式（Property 5）', () => {
  it('describeClause(replace) 严格输出 "Replace the <Part Name>"（需求 4.11）', () => {
    forAll(
      g.record({ partId: genPartId, partName: genPartName }),
      ({ partId, partName }) => {
        const out = describeClause({ type: 'replace', partId }, { [partId]: partName });
        assert.equal(out, `Replace the ${partName}`);
      },
      { runs: RUNS },
    );
  });

  it('describeClause(require) 严格输出 "Needs a <Tier1 / Tier2> <Part Name>"，tiers 按输入顺序以 " / " 连接（需求 4.11）', () => {
    forAll(
      g.record({ partId: genPartId, partName: genPartName, tiers: genTiers }),
      ({ partId, partName, tiers }) => {
        const out = describeClause({ type: 'require', partId, tiers }, { [partId]: partName });
        assert.equal(out, `Needs a ${tiers.join(' / ')} ${partName}`);
      },
      { runs: RUNS },
    );
  });

  it('describeClause(forbid) 严格输出 "No <Tier> parts"（需求 4.11）', () => {
    forAll(
      genAttribute,
      (tier) => {
        assert.equal(describeClause({ type: 'forbid', tier }, {}), `No ${tier} parts`);
      },
      { runs: RUNS },
    );
  });

  it('describeClause(keep) 严格输出 "Keep the original <Part Name>"（需求 4.11）', () => {
    forAll(
      g.record({ partId: genPartId, partName: genPartName }),
      ({ partId, partName }) => {
        const out = describeClause({ type: 'keep', partId }, { [partId]: partName });
        assert.equal(out, `Keep the original ${partName}`);
      },
      { runs: RUNS },
    );
  });

  it('patientLabel 严格输出 "<patientName> (<Monster Type>)"，怪物名首字母大写（需求 6.3）', () => {
    forAll(
      g.record({ patientName: genPatientName, monsterType: genMonsterType }),
      ({ patientName, monsterType }) => {
        const out = patientLabel({ patientName, monsterType });
        assert.equal(out, `${patientName} (${capitalize(monsterType)})`);
      },
      { runs: RUNS },
    );
  });

  it('monsterName 首字母大写（如 vampire → Vampire），且六种类型与 config.js 的 MONSTERS 键一致（需求 6.3）', () => {
    assert.deepEqual([...MONSTER_TYPES].sort(), Object.keys(MONSTERS).sort());
    forAll(
      genMonsterType,
      (type) => {
        assert.equal(monsterName(type), capitalize(type));
      },
      { runs: RUNS },
    );
  });

  it('partLabel 严格输出 "<Part Name> — <Attribute>"；isOriginal 为真时追加 " (original)"，否则不含该后缀（需求 20.12）', () => {
    forAll(
      g.record({ partId: genPartId, partName: genPartName, attribute: genAttribute, isOriginal: g.bool() }),
      ({ partId, partName, attribute, isOriginal }) => {
        const out = partLabel({ partId, attribute }, { [partId]: partName }, isOriginal);
        const base = `${partName}${SEPARATOR}${attribute}`;
        assert.equal(out, isOriginal ? `${base} (original)` : base);
        assert.equal(out.endsWith(' (original)'), isOriginal);
      },
      { runs: RUNS },
    );
  });

  it('jarRow 与 partLabel(inst, names, false) 格式相同，严格输出 "<Part Name> — <Attribute>"（需求 15.3）', () => {
    forAll(
      g.record({ partId: genPartId, partName: genPartName, attribute: genAttribute }),
      ({ partId, partName, attribute }) => {
        const inst = { partId, attribute };
        const names = { [partId]: partName };
        const row = jarRow(inst, names);
        assert.equal(row, partLabel(inst, names, false));
        assert.equal(row, `${partName}${SEPARATOR}${attribute}`);
      },
      { runs: RUNS },
    );
  });

  it('部件名缺失时回退为部件 ID（names 中无该键），标签格式保持不变', () => {
    // 回退路径会对每个缺失的部件 ID 调用一次 console.warn。随机 ID 数量很多，这里静音以保持测试输出可读，断言不受影响。
    const warn = console.warn;
    console.warn = () => {};
    try {
      forAll(
        g.record({ partId: genPartId, attribute: genAttribute, tiers: genTiers, decoyName: genPartName }),
        ({ partId, attribute, tiers, decoyName }) => {
          // names 只含一个其他键 `${partId}x`，不含 partId 本身。
          const names = { [`${partId}x`]: decoyName };
          assert.equal(describeClause({ type: 'replace', partId }, names), `Replace the ${partId}`);
          assert.equal(describeClause({ type: 'keep', partId }, names), `Keep the original ${partId}`);
          assert.equal(
            describeClause({ type: 'require', partId, tiers }, names),
            `Needs a ${tiers.join(' / ')} ${partId}`,
          );
          const inst = { partId, attribute };
          assert.equal(partLabel(inst, names, false), `${partId}${SEPARATOR}${attribute}`);
          assert.equal(partLabel(inst, names, true), `${partId}${SEPARATOR}${attribute} (original)`);
          assert.equal(jarRow(inst, names), `${partId}${SEPARATOR}${attribute}`);
        },
        { runs: RUNS },
      );
    } finally {
      console.warn = warn;
    }
  });

  it('所有输出在去掉 " — " 后仅含 ASCII 可打印字符（0x20–0x7E），部件标签中的 em dash 恰好出现一次', () => {
    forAll(
      g.record({
        patientName: genPatientName,
        monsterType: genMonsterType,
        partId: genPartId,
        partName: genPartName,
        attribute: genAttribute,
        tier: genAttribute,
        tiers: genTiers,
        isOriginal: g.bool(),
      }),
      (c) => {
        const names = { [c.partId]: c.partName };
        const inst = { partId: c.partId, attribute: c.attribute };
        const texts = [
          describeClause({ type: 'replace', partId: c.partId }, names),
          describeClause({ type: 'require', partId: c.partId, tiers: c.tiers }, names),
          describeClause({ type: 'forbid', tier: c.tier }, names),
          describeClause({ type: 'keep', partId: c.partId }, names),
          patientLabel({ patientName: c.patientName, monsterType: c.monsterType }),
        ];
        for (const text of texts) assertAsciiPrintable(text);

        for (const text of [partLabel(inst, names, c.isOriginal), jarRow(inst, names)]) {
          assertAsciiPrintable(text);
          assert.equal(text.split(EM_DASH).length - 1, 1, `expected exactly one em dash in ${text}`);
        }
      },
      { runs: RUNS },
    );
  });
});

// Property 38：评语确定性选择。
// 对应 .kiro/specs/clocktower-lab-game/tasks.md 任务 6.3，被测函数为 src/logic/text.js 的 pickReview。
// **Validates: Requirements 23.9**

describe('6.3 Property 38: 评语确定性选择', () => {
  /** 模板后缀：其中一种含第二个 {name}，用于检验 {name} 全部替换。 */
  const genSuffix = g.pick(['.', ' again.', ' {name} again.']);
  const genSessionSeed = g.int(0, 0xffffffff);
  const genJobRunId = g.int(0, 10000);
  const genStars = g.int(0, 5);
  const genCount = g.int(2, 6);

  /** 独立的 {name} 替换实现，作为测试预言机，不复用被测模块的内部函数。 */
  const fill = (template, name) => template.split('{name}').join(name);

  /**
   * 生成 stars 级的 count 条模板。每条含唯一标记 "S<stars>-T<j>:" 与至少一个 {name}。
   * 标记互不相同，因此任意两条模板替换后的字符串也互不相同。
   */
  const makeList = (stars, count, rand) => {
    const list = [];
    for (let j = 0; j < count; j++) {
      list.push(`S${stars}-T${j}: {name}${genSuffix(rand)}`);
    }
    return list;
  };

  /** 六个星级各一张表，每级 2 至 6 条模板。 */
  const genTable = (rand) => {
    const table = {};
    for (let s = 0; s <= 5; s++) table[s] = makeList(s, genCount(rand), rand);
    return table;
  };

  /** 只含一个星级的表，该星级有 k 条模板（k ∈ [2, 6]）。 */
  const genCoverageCase = (rand) => {
    const stars = genStars(rand);
    const k = genCount(rand);
    return {
      templates: { [stars]: makeList(stars, k, rand) },
      stars,
      sessionSeed: genSessionSeed(rand),
      patientName: genPatientName(rand),
    };
  };

  /** 返回满足 fill(list[i], name) === out 的唯一下标 i，匹配数不为 1 时断言失败。 */
  const chosenIndex = (list, out, name) => {
    const hits = [];
    list.forEach((t, i) => {
      if (fill(t, name) === out) hits.push(i);
    });
    assert.equal(hits.length, 1, `expected exactly one template to produce ${JSON.stringify(out)}, got ${hits.length}`);
    return hits[0];
  };

  it('确定性：相同 (templates, stars, sessionSeed, jobRunId, patientName) 两次调用的结果严格相等（需求 23.9）', () => {
    forAll(
      g.record({
        templates: genTable,
        stars: genStars,
        sessionSeed: genSessionSeed,
        jobRunId: genJobRunId,
        patientName: genPatientName,
      }),
      ({ templates, stars, sessionSeed, jobRunId, patientName }) => {
        const first = pickReview(templates, stars, sessionSeed, jobRunId, patientName);
        const second = pickReview(templates, stars, sessionSeed, jobRunId, patientName);
        assert.equal(first, second);
      },
      { runs: RUNS },
    );
  });

  it('输出来源：结果等于该星级某条模板替换 {name} 后的字符串，且不含残留占位符（需求 23.9）', () => {
    forAll(
      g.record({
        templates: genTable,
        stars: genStars,
        sessionSeed: genSessionSeed,
        jobRunId: genJobRunId,
        patientName: genPatientName,
      }),
      ({ templates, stars, sessionSeed, jobRunId, patientName }) => {
        const out = pickReview(templates, stars, sessionSeed, jobRunId, patientName);
        const candidates = templates[stars].map((t) => fill(t, patientName));
        assert.ok(candidates.includes(out), `${JSON.stringify(out)} is not one of the filled candidates`);
        assert.ok(!out.includes('{name}'), `unreplaced placeholder in ${JSON.stringify(out)}`);
      },
      { runs: RUNS },
    );
  });

  it('覆盖：固定 Session_Seed 下，jobRunId 取 0 至 199 时至少出现 2 种不同输出（需求 23.9）', () => {
    forAll(
      genCoverageCase,
      ({ templates, stars, sessionSeed, patientName }) => {
        const outputs = new Set();
        for (let jobRunId = 0; jobRunId <= 199; jobRunId++) {
          outputs.add(pickReview(templates, stars, sessionSeed, jobRunId, patientName));
        }
        assert.ok(outputs.size >= 2, `only ${outputs.size} distinct output(s) across 200 job runs`);
      },
      { runs: RUNS },
    );
  });

  it('无关输入不影响选择：同一 (sessionSeed, jobRunId) 下更换 patientName，所选模板索引不变（需求 23.9）', () => {
    forAll(
      g.record({
        templates: genTable,
        stars: genStars,
        sessionSeed: genSessionSeed,
        jobRunId: genJobRunId,
        nameA: genPatientName,
        nameB: genPatientName,
      }),
      ({ templates, stars, sessionSeed, jobRunId, nameA, nameB }) => {
        const list = templates[stars];
        const outA = pickReview(templates, stars, sessionSeed, jobRunId, nameA);
        const outB = pickReview(templates, stars, sessionSeed, jobRunId, nameB);
        assert.equal(chosenIndex(list, outA, nameA), chosenIndex(list, outB, nameB));
      },
      { runs: RUNS },
    );
  });

  it('星级回退：该星级键缺失或数组为空时返回替换后的 "{name} has no words."（需求 23.9）', () => {
    // 回退路径会对同一星级 console.warn 一次，这里静音以保持测试输出可读，断言不受影响。
    const warn = console.warn;
    console.warn = () => {};
    try {
      forAll(
        g.record({
          templates: genTable,
          stars: genStars,
          emptied: g.bool(),
          sessionSeed: genSessionSeed,
          jobRunId: genJobRunId,
          patientName: genPatientName,
        }),
        ({ templates, stars, emptied, sessionSeed, jobRunId, patientName }) => {
          const broken = { ...templates };
          if (emptied) broken[stars] = [];
          else delete broken[stars];
          assert.equal(
            pickReview(broken, stars, sessionSeed, jobRunId, patientName),
            `${patientName} has no words.`,
          );
        },
        { runs: RUNS },
      );
    } finally {
      console.warn = warn;
    }
  });
});

// 6.4 文案单元测试。
// 对应 .kiro/specs/clocktower-lab-game/tasks.md 任务 6.4，被测函数为 src/logic/text.js 的 hintFor 与 coinsText。
// **Validates: Requirements 3.11, 3.12, 7.1**

describe('6.4 文案单元测试', () => {
  /** 以默认值（board 阶段、未拉链、未翻皮瓣、无已切开尸体）构造 hintFor 的 view，再覆盖指定字段。 */
  const viewOf = (fields) => ({
    phase: 'board',
    zipperProgress: 0,
    bodyOpen: false,
    allSpareCut: false,
    ...fields,
  });

  describe('hintFor：需求 3.11 各分支', () => {
    it('board 阶段返回 ["Pick a job from the board."]', () => {
      assert.deepEqual(hintFor(viewOf({ phase: 'board' })), ['Pick a job from the board.']);
    });

    it('operating、zipperProgress = 0.5、bodyOpen = false 返回 ["Unzip the patient to begin."]', () => {
      assert.deepEqual(
        hintFor(viewOf({ phase: 'operating', zipperProgress: 0.5, bodyOpen: false })),
        ['Unzip the patient to begin.'],
      );
    });

    it('operating、zipperProgress = 1、bodyOpen = false 返回 ["Open the flaps."]', () => {
      assert.deepEqual(
        hintFor(viewOf({ phase: 'operating', zipperProgress: 1, bodyOpen: false })),
        ['Open the flaps.'],
      );
    });

    it('operating、zipperProgress = 1、bodyOpen = true 返回 ["Swap the parts, then zip it up."]', () => {
      assert.deepEqual(
        hintFor(viewOf({ phase: 'operating', zipperProgress: 1, bodyOpen: true })),
        ['Swap the parts, then zip it up.'],
      );
    });

    it('sewn 阶段返回 ["Throw the switch!"]', () => {
      assert.deepEqual(hintFor(viewOf({ phase: 'sewn' })), ['Throw the switch!']);
    });

    for (const phase of ['arriving', 'activating', 'evaluation', 'fading']) {
      it(`${phase} 阶段返回空数组，即使 allSpareCut = true 也不追加行`, () => {
        assert.deepEqual(
          hintFor(viewOf({ phase, zipperProgress: 1, bodyOpen: true, allSpareCut: true })),
          [],
        );
      });
    }
  });

  describe('hintFor：需求 3.12 追加行', () => {
    it('operating、bodyOpen = true、allSpareCut = true 返回两行，第一行 "Swap the parts, then zip it up."，第二行 "Pull the lever for fresh spares."', () => {
      assert.deepEqual(
        hintFor(viewOf({ phase: 'operating', zipperProgress: 1, bodyOpen: true, allSpareCut: true })),
        ['Swap the parts, then zip it up.', 'Pull the lever for fresh spares.'],
      );
    });

    it('operating、zipperProgress = 0.5、allSpareCut = true 仍在第一行之后追加第二行', () => {
      assert.deepEqual(
        hintFor(viewOf({ phase: 'operating', zipperProgress: 0.5, allSpareCut: true })),
        ['Unzip the patient to begin.', 'Pull the lever for fresh spares.'],
      );
    });

    it('operating、allSpareCut = false 时只返回第一行，不追加', () => {
      assert.deepEqual(
        hintFor(viewOf({ phase: 'operating', zipperProgress: 1, bodyOpen: true, allSpareCut: false })),
        ['Swap the parts, then zip it up.'],
      );
    });

    it('sewn 且 allSpareCut = true 时不追加，仍只返回 ["Throw the switch!"]', () => {
      assert.deepEqual(hintFor(viewOf({ phase: 'sewn', allSpareCut: true })), ['Throw the switch!']);
    });
  });

  describe('coinsText：需求 7.1', () => {
    it('coinsText(-15) === "Coins: -15"（负数原样输出）', () => {
      assert.equal(coinsText(-15), 'Coins: -15');
    });

    it('coinsText(0) === "Coins: 0"', () => {
      assert.equal(coinsText(0), 'Coins: 0');
    });

    it('coinsText(100) === "Coins: 100"', () => {
      assert.equal(coinsText(100), 'Coins: 100');
    });
  });
});
