// Ecto 流失性质测试（Property 9：Ecto 流失有界且单调）与满量流尽步数用例。
// 对应需求 8.1（流失公式）、8.2（不流失条件）、8.3（有界与单调）。
// 文件结构（任务 7.3、7.4 的测试请追加到 describe('economy') 内，与下面的 7.2 块并列）：
//   describe('economy')
//     describe('7.2 Property 9: Ecto 流失有界且单调')
// 运行：node --test apps/ghoul-hospital/test/economy.test.mjs

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { forAll, g } from './pbt.mjs';
import { ectoDisplay, stepEcto, throwVelocity } from '../src/logic/economy.js';
import { ECTO_MAX, ECTO_DRAIN_RATE, FIXED_STEP, THROW_MAX_SPEED, THROW_WINDOW_MS } from '../src/config.js';

const RUNS = 100;

/** 步序列长度范围，对应任务要求的 1–500 步。 */
const SEQ_MIN = 1;
const SEQ_MAX = 500;

/** 全部 Game_Phase 取值，允许在同一序列中任意混合（任务 7.2 的要求）。 */
const PHASES = ['board', 'arriving', 'operating', 'sewn', 'activating', 'evaluation', 'fading'];

/** 初始 Ecto_Level：约半数样本取边界 0 或 Ecto_Max，其余为 [0, Ecto_Max) 内的均匀值。 */
const genLevel = g.oneOf(g.pick([0, ECTO_MAX]), g.float(0, ECTO_MAX));

/** Zipper_Progress：约半数样本取边界 0 或 1，其余为 [0, 1) 内的均匀值。 */
const genZipper = g.oneOf(g.pick([0, 1]), g.float(0, 1));

const genStep = g.record({ phase: g.pick(PHASES), zipper: genZipper });

const genCase = g.record({
  level0: genLevel,
  steps: g.array(genStep, { min: SEQ_MIN, max: SEQ_MAX }),
});

/**
 * 从 level0 开始按顺序推进整条步序列，每一步检查性质 9 的全部断言。
 * dt 固定为 FIXED_STEP。断言失败时抛出 AssertionError，由 forAll 包装为带 seed 与输入的错误。
 */
function checkEctoSequence({ level0, steps }) {
  let prev = level0;
  steps.forEach(({ phase, zipper }, i) => {
    const opts = { phase, zipper, dt: FIXED_STEP, rate: ECTO_DRAIN_RATE, max: ECTO_MAX };
    const before = JSON.stringify(opts);
    const next = stepEcto(prev, opts);

    // 纯函数：同一输入两次调用结果相等，且入参未被修改。
    assert.equal(
      stepEcto(prev, opts),
      next,
      `step ${i}: stepEcto returned different results for the same input`,
    );
    assert.equal(JSON.stringify(opts), before, `step ${i}: stepEcto mutated its options`);

    // 1. 有界（需求 8.3）：每一步都位于 [0, Ecto_Max]。NaN 与越界值都会使该比较为 false。
    assert.ok(
      next >= 0 && next <= ECTO_MAX,
      `step ${i}: level ${next} is outside [0, ${ECTO_MAX}]`,
    );

    // 2. 单调不增（需求 8.3）。
    assert.ok(next <= prev, `step ${i}: level increased from ${prev} to ${next}`);

    if (zipper === 0 || phase !== 'operating') {
      // 3. 不流失（需求 8.2）：zipper 为 0 或阶段不是 operating 时保持不变。
      assert.equal(
        next,
        prev,
        `step ${i}: level changed from ${prev} to ${next} while not draining (phase ${phase}, zipper ${zipper})`,
      );
    } else {
      // 4. 流失（需求 8.1）：operating 且 zipper > 0 时 level' = clamp(level − rate·dt, 0, max)。
      const expected = Math.min(ECTO_MAX, Math.max(0, prev - ECTO_DRAIN_RATE * FIXED_STEP));
      assert.equal(
        next,
        expected,
        `step ${i}: expected ${expected} after draining from ${prev}, got ${next}`,
      );
    }
    prev = next;
  });
}

describe('economy', () => {
  describe('7.2 Property 9: Ecto 流失有界且单调', () => {
    // **Validates: Requirements 8.1, 8.2, 8.3**
    test('对任意初始 level 与任意长 1–500 的 (phase, zipper) 步序列，level 有界、单调不增，且仅在 operating 且 zipper > 0 时按 rate·dt 流失', () => {
      forAll(genCase, checkEctoSequence, { runs: RUNS });
    });

    // 满量流尽的确定性用例：从 Ecto_Max 开始、operating 且 zipper = 1 时连续推进，
    // 实际步数与理论值 ceil(ECTO_MAX / (rate·FIXED_STEP)) 的误差不超过 1 步。
    test('从 Ecto_Max 连续推进到归零，level 不为负（钳制），步数与理论值相差不超过 1 步', (t) => {
      const expected = Math.ceil(ECTO_MAX / (ECTO_DRAIN_RATE * FIXED_STEP));
      // 上限只用于防止死循环，远大于理论步数。
      const cap = 2 * expected + 10;
      let level = ECTO_MAX;
      let steps = 0;
      while (level > 0 && steps < cap) {
        level = stepEcto(level, {
          phase: 'operating',
          zipper: 1,
          dt: FIXED_STEP,
          rate: ECTO_DRAIN_RATE,
          max: ECTO_MAX,
        });
        steps += 1;
        assert.ok(level >= 0, `step ${steps}: level ${level} went negative`);
      }
      t.diagnostic(`实际步数 ${steps}，理论步数 ${expected}，差值 ${steps - expected}`);
      assert.equal(level, 0, `level did not reach 0 within ${cap} steps`);
      assert.ok(
        Math.abs(steps - expected) <= 1,
        `steps ${steps} differs from expected ${expected} by more than 1`,
      );
    });
  });

  describe('7.3 Property 20: 投掷速度上限', () => {
    /**
     * 由间隔还原时间递增的样本序列：第一个样本时间为 t0，之后每个样本加上自己的 gap。
     * position(step, t) 给出样本坐标；now 取末样本时间加上 lag（即 [0, 30) ms 的“略大”偏移）。
     */
    function buildCase({ t0, lag, steps }, position) {
      const samples = [];
      let t = t0;
      steps.forEach((st, i) => {
        if (i > 0) t += st.gap;
        samples.push({ t, ...position(st, t) });
      });
      const now = (samples.length > 0 ? samples[samples.length - 1].t : t0) + lag;
      return { samples, now };
    }

    const ownPosition = (st) => ({ x: st.x, y: st.y });

    /**
     * 任务指定的均匀区域：x 取 [-200, 1800)，y 取 [-200, 1000)，间隔取 [0, maxGap) ms。
     * 间隔为 [0, 50) 时覆盖极快移动，超过上限的样本占绝大多数。
     */
    const genScatteredCase = (maxGap) => {
      const genRaw = g.record({
        t0: g.float(0, 10000),
        lag: g.float(0, 30),
        steps: g.array(
          g.record({ gap: g.float(0, maxGap), x: g.float(-200, 1800), y: g.float(-200, 1000) }),
          { min: 0, max: 30 },
        ),
      });
      return (rand) => buildCase(genRaw(rand), ownPosition);
    };

    /**
     * 平稳移动区域：起点与速度分量各取 [-1000, 1000]，使原始速度低于上限 1500，
     * 另加 ±1 Scene 单位的抖动。均匀区域几乎不产生未触发上限的样本，因此需要这一区域覆盖方向保持与未钳制分支。
     */
    const genSlowRaw = g.record({
      t0: g.float(0, 10000),
      lag: g.float(0, 30),
      x0: g.float(-200, 1800),
      y0: g.float(-200, 1000),
      vx: g.float(-1000, 1000),
      vy: g.float(-1000, 1000),
      steps: g.array(g.record({ gap: g.float(0, 50), jx: g.float(-1, 1), jy: g.float(-1, 1) }), {
        min: 0,
        max: 30,
      }),
    });
    const genSlowCase = (rand) => {
      const raw = genSlowRaw(rand);
      return buildCase(raw, (st, t) => {
        const sec = (t - raw.t0) / 1000;
        return { x: raw.x0 + raw.vx * sec + st.jx, y: raw.y0 + raw.vy * sec + st.jy };
      });
    };

    /**
     * 连续密集采样区域：间隔取 [0, 0.1) ms，使窗口内首末样本时间差常小于 1 ms，覆盖零速度分支。
     * 均匀区域中这种情形几乎不出现（约 0%），所以单独生成。
     */
    const genDenseCase = genScatteredCase(0.1);

    // 三个区域等概率选取。均匀区域仍是任务指定的输入空间的主体。
    const genCase = g.oneOf(genScatteredCase(50), genSlowCase, genDenseCase);

    /**
     * 与 Property 20 的窗口语义一致：只保留时间落在 [now − 100 ms, now] 内的样本，取其首、末样本。
     * 样本少于 2 个，或首末时间差小于 1 ms 时返回 null，对应零速度分支。
     */
    function windowEnds(samples, now) {
      const from = now - THROW_WINDOW_MS;
      const inWindow = samples.filter((s) => s.t >= from && s.t <= now);
      if (inWindow.length < 2) return null;
      const first = inWindow[0];
      const last = inWindow[inWindow.length - 1];
      const dtMs = last.t - first.t;
      if (!(dtMs >= 1)) return null;
      return { dx: last.x - first.x, dy: last.y - first.y, dtMs };
    }

    /** 余弦检验：速度方向与首末位移方向一致（夹角余弦 ≥ 1 − 1e-9）。调用方需保证位移非零。 */
    function assertSameDirection(vx, vy, dx, dy) {
      const mag = Math.hypot(vx, vy);
      const dispMag = Math.hypot(dx, dy);
      const cos = (vx * dx + vy * dy) / (mag * dispMag);
      assert.ok(cos >= 1 - 1e-9, `direction differs from displacement: cos = ${cos}`);
    }

    // **Validates: Requirements 14.6**
    test('模长上限：对任意样本序列，返回速度的模长不超过 1500 + 1e-9', () => {
      forAll(
        genCase,
        ({ samples, now }) => {
          const { vx, vy } = throwVelocity(samples, now);
          const speed = Math.hypot(vx, vy);
          assert.ok(speed <= THROW_MAX_SPEED + 1e-9, `speed ${speed} exceeds cap ${THROW_MAX_SPEED}`);
        },
        { runs: RUNS },
      );
    });

    // **Validates: Requirements 14.6**
    test('有限性：返回的 vx、vy 均为有限数（非 NaN、非 Infinity）', () => {
      forAll(
        genCase,
        ({ samples, now }) => {
          const { vx, vy } = throwVelocity(samples, now);
          assert.ok(Number.isFinite(vx), `vx is not finite: ${vx}`);
          assert.ok(Number.isFinite(vy), `vy is not finite: ${vy}`);
        },
        { runs: RUNS },
      );
    });

    // **Validates: Requirements 14.6**
    test('零向量条件：窗口内样本少于 2 个，或首末样本时间差小于 1 ms 时返回 (0, 0)', () => {
      forAll(
        genCase,
        ({ samples, now }) => {
          if (windowEnds(samples, now) !== null) return;
          const { vx, vy } = throwVelocity(samples, now);
          assert.equal(vx, 0);
          assert.equal(vy, 0);
        },
        { runs: RUNS },
      );
    });

    // **Validates: Requirements 14.6**
    test('方向与大小保持：未触发上限时，方向与首末位移一致，模长等于位移 / 时间差（误差 1e-6）', () => {
      forAll(
        genCase,
        ({ samples, now }) => {
          const ends = windowEnds(samples, now);
          if (ends === null) return;
          const rawSpeed = (Math.hypot(ends.dx, ends.dy) * 1000) / ends.dtMs;
          if (rawSpeed >= THROW_MAX_SPEED) return;
          const { vx, vy } = throwVelocity(samples, now);
          const speed = Math.hypot(vx, vy);
          assert.ok(
            Math.abs(speed - rawSpeed) <= 1e-6,
            `speed ${speed} differs from displacement / dt ${rawSpeed}`,
          );
          if (Math.hypot(ends.dx, ends.dy) > 0) {
            assertSameDirection(vx, vy, ends.dx, ends.dy);
          }
        },
        { runs: RUNS },
      );
    });

    // **Validates: Requirements 14.6**
    test('上限缩放：原始速度超过上限时，结果模长恰为上限（误差 1e-9），方向不变', () => {
      forAll(
        genCase,
        ({ samples, now }) => {
          const ends = windowEnds(samples, now);
          if (ends === null) return;
          const rawSpeed = (Math.hypot(ends.dx, ends.dy) * 1000) / ends.dtMs;
          if (rawSpeed <= THROW_MAX_SPEED) return;
          const { vx, vy } = throwVelocity(samples, now);
          const speed = Math.hypot(vx, vy);
          assert.ok(
            Math.abs(speed - THROW_MAX_SPEED) <= 1e-9,
            `speed ${speed} is not the cap ${THROW_MAX_SPEED}`,
          );
          assertSameDirection(vx, vy, ends.dx, ends.dy);
        },
        { runs: RUNS },
      );
    });

    // **Validates: Requirements 14.6**
    test('确定性：相同输入两次调用结果相等，且 samples 未被修改', () => {
      forAll(
        genCase,
        ({ samples, now }) => {
          const snapshot = JSON.parse(JSON.stringify(samples));
          const first = throwVelocity(samples, now);
          const second = throwVelocity(samples, now);
          assert.deepStrictEqual(second, first);
          assert.deepStrictEqual(samples, snapshot);
        },
        { runs: RUNS },
      );
    });
  });

  describe('7.4 Ecto_Meter 显示值（ectoDisplay）', () => {
    // **Validates: Requirements 8.4, 8.5**
    test('level 为 100、max 为 100 时 ratio 为 1、text 为 "100"、不进入警示', () => {
      assert.deepStrictEqual(ectoDisplay(100, 100), { ratio: 1, text: '100', warn: false });
    });

    // **Validates: Requirements 8.4, 8.5**
    test('level 为 24.9、max 为 100 时 text 向下取整为 "24"，低于 25% 进入警示', () => {
      const display = ectoDisplay(24.9, 100);
      assert.equal(display.text, '24');
      assert.equal(display.warn, true);
    });

    // **Validates: Requirements 8.4, 8.5**
    test('level 为 0、max 为 100 时 ratio 为 0、text 为 "0"，进入警示', () => {
      assert.deepStrictEqual(ectoDisplay(0, 100), { ratio: 0, text: '0', warn: true });
    });
  });
});
