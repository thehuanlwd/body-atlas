// 拉链进度性质测试（Property 24：拉链进度钳制且单调）。
// 对应需求 17.2（投影定义）、17.3（钳制）、17.4（单调）。
// 运行：node --test apps/ghoul-hospital/test/zipper.test.mjs

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { forAll, g } from './pbt.mjs';
import {
  ZIPPER_A,
  ZIPPER_B,
  progressFromPoint,
  handlePoint,
  slitPath,
  skinClipD,
} from '../src/logic/zipper.js';

const RUNS = 100;

/** 性质 B 的序列长度范围（需求 17.4 的单调序列）。 */
const SEQ_MIN = 2;
const SEQ_MAX = 20;
/** 性质 B 与性质 C 的参数范围，覆盖 [0, 1] 两侧的钳制区域。 */
const T_LO = -0.2;
const T_HI = 1.2;

/** 宽范围的 Body_Space 点，远超 viewBox，用于检验钳制。 */
const WIDE_BOUNDS = { minX: -2000, maxX: 2600, minY: -2000, maxY: 2600 };

const genPoint = g.point(WIDE_BOUNDS);
const genParam = g.float(T_LO, T_HI);
const genParamSeq = g.array(genParam, { min: SEQ_MIN, max: SEQ_MAX });
const genSortedParams = (rand) => genParamSeq(rand).sort((a, b) => a - b);

/** A + t·(B − A)。只使用导出的 ZIPPER_A、ZIPPER_B，不调用被测的 handlePoint，避免测试自己验证自己。 */
function alongAB(t) {
  return {
    x: ZIPPER_A.x + t * (ZIPPER_B.x - ZIPPER_A.x),
    y: ZIPPER_A.y + t * (ZIPPER_B.y - ZIPPER_A.y),
  };
}

describe('Property 24: 拉链进度钳制且单调', () => {
  it('性质 A（钳制，需求 17.3）：任意 Body_Space 点的进度位于 [0, 1] 且不为 NaN', () => {
    forAll(
      genPoint,
      (p) => {
        const r = progressFromPoint(p);
        assert.ok(!Number.isNaN(r), `progress is NaN for ${JSON.stringify(p)}`);
        assert.ok(r >= 0 && r <= 1, `progress ${r} is outside [0, 1] for ${JSON.stringify(p)}`);
      },
      { runs: RUNS },
    );
  });

  it('性质 B（单调，需求 17.4）：沿 A→B 升序排列的点，进度序列单调不减', () => {
    forAll(
      genSortedParams,
      (ts) => {
        const ps = ts.map((t) => progressFromPoint(alongAB(t)));
        for (let i = 1; i < ps.length; i++) {
          assert.ok(
            ps[i] >= ps[i - 1],
            `progress decreased at index ${i}: ${ps[i - 1]} -> ${ps[i]} (t: ${ts[i - 1]} -> ${ts[i]})`,
          );
        }
      },
      { runs: RUNS },
    );
  });

  it('性质 C（投影定义，需求 17.2）：progressFromPoint(handlePoint(t)) 与 clamp(t, 0, 1) 的误差小于 1e-9', () => {
    forAll(
      genParam,
      (t) => {
        const r = progressFromPoint(handlePoint(t));
        const expected = Math.min(1, Math.max(0, t));
        assert.ok(
          Math.abs(r - expected) < 1e-9,
          `t=${t}: progress ${r} differs from clamp(t) ${expected}`,
        );
      },
      { runs: RUNS },
    );
  });
});

/**
 * 从绝对坐标的 M / L / Z 路径串中取出全部顶点。按命令字母拆分，每段必须恰好含一对有限数字。
 * @param {string} d SVG path 的 d 字符串
 * @returns {{x: number, y: number}[]}
 */
function verticesOf(d) {
  return d
    .split(/[MLZ]/)
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0)
    .map((seg) => {
      const nums = seg.split(/\s+/).map(Number);
      assert.equal(nums.length, 2, `expected an "x y" pair, got "${seg}"`);
      assert.ok(nums.every(Number.isFinite), `non-finite coordinate in "${seg}"`);
      return { x: nums[0], y: nums[1] };
    });
}

/** 浮点比较的容差。 */
const EPS = 1e-6;

/** 位于开区间 (0, 1) 内的进度样例，覆盖靠近两端与中部。 */
const OPEN_PROGRESS_SAMPLES = [0.001, 0.25, 0.5, 0.75, 0.999];

describe('3.3 拉链单元测试', () => {
  it('slitPath(0) 严格等于空串（需求 17.6）', () => {
    assert.strictEqual(slitPath(0), '');
  });

  it('progressFromPoint(ZIPPER_B) === 1，progressFromPoint(ZIPPER_A) === 0（需求 17.3）', () => {
    assert.strictEqual(progressFromPoint(ZIPPER_B), 1);
    assert.strictEqual(progressFromPoint(ZIPPER_A), 0);
  });

  it('skinClipD(0) 只返回外框矩形：以 M 开头、不含 L 命令、无尾随空格，且两次调用相等（需求 17.6）', () => {
    const d = skinClipD(0);
    assert.ok(d.startsWith('M'), `outer rect should start with M, got "${d}"`);
    assert.ok(!d.includes('L'), `outer rect should contain no L command, got "${d}"`);
    assert.strictEqual(d, d.trim(), `outer rect should have no surrounding whitespace, got "${d}"`);
    assert.strictEqual(skinClipD(0), d);
  });

  it('slitPath(1) 以 M 开头、以 Z 结尾，且 handlePoint(1) 等于 ZIPPER_B（需求 17.6）', () => {
    const d = slitPath(1);
    assert.ok(d.startsWith('M'), `full slit should start with M, got "${d}"`);
    assert.ok(d.endsWith('Z'), `full slit should end with Z, got "${d}"`);
    assert.deepStrictEqual(handlePoint(1), ZIPPER_B);
  });

  it('progressFromPoint 钳制：y 超出拉链范围时分别钳到 0 和 1（需求 17.3）', () => {
    assert.strictEqual(progressFromPoint({ x: 280, y: -1000 }), 0);
    assert.strictEqual(progressFromPoint({ x: 280, y: 5000 }), 1);
  });

  it('handlePoint(0) 等于 ZIPPER_A，handlePoint(0.5).y 为 (166 + 404) / 2 = 285（需求 17.2）', () => {
    assert.deepStrictEqual(handlePoint(0), ZIPPER_A);
    assert.strictEqual(handlePoint(0.5).y, (166 + 404) / 2);
  });

  it('slitPath 在 progress ∈ (0, 1) 时返回非空串，且所有顶点 y 位于 [ZIPPER_A.y, ZIPPER_B.y] 内（需求 17.6）', () => {
    for (const t of OPEN_PROGRESS_SAMPLES) {
      const d = slitPath(t);
      assert.notStrictEqual(d, '', `progress ${t} should open a slit`);
      const vertices = verticesOf(d);
      assert.ok(vertices.length > 2, `progress ${t} should yield a polygon, got ${vertices.length} vertices`);
      for (const { y } of vertices) {
        assert.ok(
          y >= ZIPPER_A.y - EPS && y <= ZIPPER_B.y + EPS,
          `vertex y=${y} is outside [${ZIPPER_A.y}, ${ZIPPER_B.y}] at progress ${t}`,
        );
      }
    }
  });
});
