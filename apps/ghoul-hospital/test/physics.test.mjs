// 物理步进的性质测试（任务 5.2：Property 16 每帧步数上限）。
// 设计依据：.kiro/specs/clocktower-lab-game/design.md「Property 16: 每帧步数上限」；需求 13.1。
// 运行：node --test apps/ghoul-hospital/test/physics.test.mjs
//
// 文件结构（任务 5.3–5.6 的测试请追加到 describe('physics') 内，与下面的 5.2 块并列）：
//   describe('physics')
//     describe('5.2 Property 16: 每帧步数上限')
//     describe('5.3 Property 17: 物理边界不变量')

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { forAll, g } from './pbt.mjs';
import { addBody, allAsleep, createWorld, removeBody, step, stepsForFrame } from '../src/logic/physics.js';
import { spawnKinematics } from '../src/logic/spares.js';
import { shuffledPrefix } from '../src/logic/rng.js';
import {
  BODY_TRANSFORM,
  BOUNDS,
  DAMP_EARLY,
  FIXED_STEP,
  GRAVITY,
  HANG_TORSO_HIT,
  HANG_X,
  LOOSE_PART_CAP,
  MAX_STEPS_PER_FRAME,
  RESTING_SPEED,
  RESTITUTION,
  SLEEP_STEPS,
  SPAWN_AV,
  THROW_MAX_SPEED,
} from '../src/config.js';

const PBT_RUNS = 200;
/** 渲染帧长的上界（秒）。大于 0.25 的值覆盖"渲染帧过长"的情形。 */
const FRAME_DT_MAX = 10;
/** 短帧的上界（秒）。小于 6 个 Fixed_Step 时不会触发步数上限，用于覆盖"未触发上限"分支。 */
const SHORT_FRAME_MAX = 6 * FIXED_STEP;
/** 守恒式 steps·FIXED_STEP + acc' = acc + frameDt 的允许误差（秒）。 */
const CONSERVATION_TOL = 1e-9;
/** acc' 上界的数值容差，允许 1e-12 的浮点误差。 */
const ACC_TOL = 1e-12;

/**
 * frameDt 生成器：一半取 [0, 10] 的均匀值（含长帧），一半取 [0, 6·FIXED_STEP) 的短帧。
 * 只用均匀取值时，约 99% 的样本都会触发上限，"未触发"分支几乎测不到，因此混入短帧。
 */
const genFrameDt = g.oneOf(g.float(0, FRAME_DT_MAX), g.float(0, SHORT_FRAME_MAX));

describe('physics', () => {
  describe('5.2 Property 16: 每帧步数上限', () => {
    test('对任意 acc ∈ [0, FIXED_STEP) 与 frameDt ∈ [0, 10]，steps 与返回的 acc 满足上限、整数、区间和守恒约束', () => {
      let uncapped = 0;
      let capped = 0;
      forAll(
        g.record({ acc: g.float(0, FIXED_STEP), frameDt: genFrameDt }),
        ({ acc, frameDt }) => {
          const { steps, acc: rest } = stepsForFrame(acc, frameDt);

          // 性质 1：需求 13.1，steps ≤ MAX_STEPS_PER_FRAME。
          assert.ok(
            steps <= MAX_STEPS_PER_FRAME,
            `steps ${steps} exceeds MAX_STEPS_PER_FRAME ${MAX_STEPS_PER_FRAME}`,
          );
          // 性质 2：steps 为非负整数。
          assert.ok(Number.isInteger(steps) && steps >= 0, `steps ${steps} is not a non-negative integer`);
          // 性质 3：返回的 acc 位于 [0, FIXED_STEP)，允许 ACC_TOL 的数值误差。
          assert.ok(
            rest >= 0 && rest < FIXED_STEP + ACC_TOL,
            `returned acc ${rest} is outside [0, FIXED_STEP)`,
          );

          // 性质 4：未触发上限时，steps 等于 floor((acc + frameDt) / FIXED_STEP)，且守恒。
          const total = acc + frameDt;
          const due = Math.floor(total / FIXED_STEP);
          if (due <= MAX_STEPS_PER_FRAME) {
            uncapped += 1;
            assert.equal(steps, due, `steps ${steps} != floor((acc + frameDt) / FIXED_STEP) = ${due}`);
            const residual = Math.abs(steps * FIXED_STEP + rest - total);
            assert.ok(
              residual < CONSERVATION_TOL,
              `conservation violated: steps·FIXED_STEP + acc = ${steps * FIXED_STEP + rest}, acc + frameDt = ${total}`,
            );
          } else {
            capped += 1;
            assert.equal(steps, MAX_STEPS_PER_FRAME, `capped frame returned ${steps} steps`);
          }
          return true;
        },
        { runs: PBT_RUNS },
      );
      // 防止生成器退化后某一分支几乎没有样本而空洞地通过。
      assert.ok(
        uncapped >= PBT_RUNS * 0.2,
        `only ${uncapped} of ${PBT_RUNS} samples exercised the uncapped branch`,
      );
      assert.ok(
        capped >= PBT_RUNS * 0.2,
        `only ${capped} of ${PBT_RUNS} samples exercised the capped branch`,
      );
    });

    test('确定性用例：stepsForFrame(0, 0.25) 得到 5 步；0.25 s 对应 15 个 Fixed_Step，被 MAX_STEPS_PER_FRAME = 5 截断', () => {
      const { steps, acc } = stepsForFrame(0, 0.25);
      assert.equal(steps, 5);
      // 截断后多出的时间直接丢弃，返回的 acc 接近 FIXED_STEP 但仍位于 [0, FIXED_STEP)。
      assert.ok(acc >= 0 && acc < FIXED_STEP, `returned acc ${acc} is outside [0, FIXED_STEP)`);
      assert.ok(FIXED_STEP - acc < CONSERVATION_TOL, `returned acc ${acc} should be close to FIXED_STEP`);
    });

    test('防御：frameDt 为 NaN 时不抛错，返回 0 步', () => {
      const { steps, acc } = stepsForFrame(0, NaN);
      assert.equal(steps, 0);
      assert.ok(Number.isFinite(acc) && acc >= 0 && acc < FIXED_STEP, `returned acc ${acc} is invalid`);
    });

    test('防御：frameDt 为 Infinity 时不抛错，返回上限步数 MAX_STEPS_PER_FRAME', () => {
      const { steps, acc } = stepsForFrame(0, Infinity);
      assert.equal(steps, MAX_STEPS_PER_FRAME);
      assert.ok(Number.isFinite(acc) && acc >= 0 && acc < FIXED_STEP, `returned acc ${acc} is invalid`);
    });
  });

  describe('5.3 Property 17: 物理边界不变量', () => {
    // 需求 13.3、13.4。每次 step 之后，每个 Body 的碰撞圆都位于 Scene_Bounds 内（允许 1e-6 容差，与 physics.js 一致）；
    // 贴在边界上的醒着的 Body，其垂直于该边界的速度分量不指向外侧。

    const { left, right, top, bottom } = BOUNDS;
    const MAX_BODIES = 60;
    const MAX_STEPS = 120;
    /** 初始圆心相对 Scene_Bounds 向外延伸的最大距离，用于生成越界初始状态。 */
    const POS_MARGIN = 100;
    /** 越界判断的容差，与 physics.js 的 BOUND_TOL（任务 5.1）相同。 */
    const BOUND_TOL = 1e-6;
    /** 圆边缘到边界的距离在此范围内视为贴边。physics.js 钳回后为精确贴边，因此用很小的容差。 */
    const CONTACT_TOL = 1e-9;
    /** 法向速度的符号容差。 */
    const VEL_TOL = 1e-9;
    /** 贴边时法向速度超过该值才计为一次真实反弹，用于确认反弹分支被测到。 */
    const BOUNCE_MIN = 1e-6;

    const genBody = g.record({
      x: g.float(left - POS_MARGIN, right + POS_MARGIN),
      y: g.float(top - POS_MARGIN, bottom + POS_MARGIN),
      vx: g.float(-1500, 1500),
      vy: g.float(-1500, 1500),
      angle: g.angle(),
      av: g.float(-720, 720),
      r: g.float(8, 85),
    });

    const genCase = g.record({
      steps: g.int(1, MAX_STEPS),
      // 唯一的 spawnSeq 以随机顺序分配给各 Body，使 addBody 的有序插入与 step 的 spawnSeq 遍历顺序都被覆盖。
      spawnSeqs: g.uniqueArray(g.int(0, 1000000), { min: MAX_BODIES, max: MAX_BODIES }),
      bodies: g.array(genBody, { min: 1, max: MAX_BODIES }),
    });

    /** 断言失败时才构造错误信息，避免每次检查都拼接字符串。 */
    function ensure(cond, message) {
      if (!cond) assert.fail(message());
    }

    /** 用输入的副本构造世界，保持输入对象不变，失败时打印的仍是初始状态。 */
    function buildWorld({ bodies, spawnSeqs }) {
      const world = createWorld(BOUNDS);
      bodies.forEach((b, i) => {
        addBody(world, { ...b, iid: `b${i}`, spawnSeq: spawnSeqs[i] });
      });
      return world;
    }

    function startsOutside(b) {
      return (
        b.x - b.r < left - BOUND_TOL ||
        b.x + b.r > right + BOUND_TOL ||
        b.y - b.r < top - BOUND_TOL ||
        b.y + b.r > bottom + BOUND_TOL
      );
    }

    /**
     * 检查醒着的 Body 在某面墙上的法向速度（需求 13.3）。
     * gap 为圆边缘到该墙的距离；贴墙即视为本步被钳回。
     * inward 为速度指向场景内部的分量：左墙 vx，右墙 −vx，上墙 vy，下墙 −vy。贴墙时必须 ≥ −VEL_TOL。
     */
    function checkWall(b, s, wall, gap, inward, counts) {
      if (Math.abs(gap) > CONTACT_TOL) return;
      counts.contacts[wall] += 1;
      if (inward > BOUNCE_MIN) counts.bounces += 1;
      ensure(
        inward >= -VEL_TOL,
        () => `step ${s}, body ${b.iid}: touches ${wall} wall with outward velocity component ${inward}`,
      );
    }

    /** 每个 Fixed_Step 之后执行：全部 Body 的位置不变量（13.4），以及醒着的 Body 的贴墙速度方向（13.3）。 */
    function checkAfterStep(world, s, counts) {
      for (const b of world.bodies) {
        ensure(b.x - b.r >= left - BOUND_TOL, () => `step ${s}, body ${b.iid}: left edge ${b.x - b.r} < ${left}`);
        ensure(b.x + b.r <= right + BOUND_TOL, () => `step ${s}, body ${b.iid}: right edge ${b.x + b.r} > ${right}`);
        ensure(b.y - b.r >= top - BOUND_TOL, () => `step ${s}, body ${b.iid}: top edge ${b.y - b.r} < ${top}`);
        ensure(b.y + b.r <= bottom + BOUND_TOL, () => `step ${s}, body ${b.iid}: bottom edge ${b.y + b.r} > ${bottom}`);
        if (b.asleep) continue;
        checkWall(b, s, 'left', b.x - b.r - left, b.vx, counts);
        checkWall(b, s, 'right', right - (b.x + b.r), -b.vx, counts);
        checkWall(b, s, 'top', b.y - b.r - top, b.vy, counts);
        checkWall(b, s, 'bottom', bottom - (b.y + b.r), -b.vy, counts);
      }
    }

    test('对任意 1–60 个 Body（含越界初始位置与最高 1500 速度）及 1–120 步，每步之后圆心都位于 Scene_Bounds 内，且贴墙的醒着 Body 法向速度不指向外侧', (t) => {
      const counts = {
        contacts: { left: 0, right: 0, top: 0, bottom: 0 },
        bounces: 0,
        outsideStart: 0,
        steps: 0,
      };
      forAll(
        genCase,
        (input) => {
          const world = buildWorld(input);
          for (const b of world.bodies) {
            if (startsOutside(b)) counts.outsideStart += 1;
          }
          for (let s = 1; s <= input.steps; s += 1) {
            step(world, FIXED_STEP);
            checkAfterStep(world, s, counts);
          }
          counts.steps += input.steps;
          return true;
        },
        { runs: PBT_RUNS },
      );

      // 防止生成器退化后测试空洞地通过：四面墙都必须被实际接触，反弹分支与越界初始状态都必须出现。
      for (const wall of ['left', 'right', 'top', 'bottom']) {
        assert.ok(counts.contacts[wall] > 0, `no body touched the ${wall} wall in ${PBT_RUNS} cases`);
      }
      assert.ok(counts.bounces > 0, 'no wall contact produced an inward bounce');
      assert.ok(
        counts.outsideStart >= PBT_RUNS,
        `only ${counts.outsideStart} bodies started outside Scene_Bounds in ${PBT_RUNS} cases`,
      );
      t.diagnostic(
        `cases=${PBT_RUNS} steps=${counts.steps} wallContacts=${JSON.stringify(counts.contacts)} ` +
          `inwardBounces=${counts.bounces} outsideStartBodies=${counts.outsideStart}`,
      );
    });
  });

  describe('5.4 Property 18: 物理收敛', () => {
    // 需求 13.8。对任意由 seed 生成、Body 数不超过 LOOSE_PART_CAP 的初始状态，在建好世界后不再调用 addBody、
    // 不调用 removeBody、没有玩家输入时，连续执行 900 次 step 后 allAsleep(world) 为真。
    // 初始状态取两类分布：散落在 Scene_Bounds 内的随机位置；从三个吊尸挂点附近落下（位置与速度由 spawnKinematics 生成）。

    /** 收敛步数上限：900 个 Fixed_Step，即 15 秒模拟时间（需求 13.8）。 */
    const CONVERGE_STEPS = 900;
    /** 样本数。需求 25.2 要求每条性质至少 100 组。 */
    const CONVERGE_RUNS = 100;
    /** 每种分布所占样本数的下界（比例），防止生成器退化后某一分布几乎没有样本而空洞地通过。 */
    const MIN_KIND_SHARE = 0.2;
    /**
     * Scene 碰撞半径范围。parts.js 把 radiusBody 限制在 [8, 85]（Body_Space 单位），
     * session.js 再乘以 bodyScale（即 BODY_TRANSFORM.s）得到 Scene 半径。
     */
    const R_MIN = 8 * BODY_TRANSFORM.s;
    const R_MAX = 85 * BODY_TRANSFORM.s;
    /** 吊尸躯干中心的 y 坐标，与 HANG_TORSO_HIT.cy 一致。 */
    const TORSO_CY = HANG_TORSO_HIT.cy;

    /** 散落部件：整个圆位于 Scene_Bounds 内，速度取投掷的实际范围（模长不超过 THROW_MAX_SPEED）。 */
    function genScatterBody(rand) {
      const r = g.float(R_MIN, R_MAX)(rand);
      const x = g.float(BOUNDS.left + r, BOUNDS.right - r)(rand);
      const y = g.float(BOUNDS.top + r, BOUNDS.bottom - r)(rand);
      const speed = g.float(0, THROW_MAX_SPEED)(rand);
      const dir = rand() * 2 * Math.PI;
      return {
        x,
        y,
        r,
        vx: speed * Math.cos(dir),
        vy: speed * Math.sin(dir),
        angle: g.angle()(rand),
        av: g.float(SPAWN_AV[0], SPAWN_AV[1])(rand),
      };
    }

    /** 散落分布的一个样本：1 至 LOOSE_PART_CAP 个散落部件。 */
    function genScatterCase(rand) {
      const n = g.int(1, LOOSE_PART_CAP)(rand);
      const bodies = [];
      for (let i = 0; i < n; i += 1) bodies.push(genScatterBody(rand));
      return { kind: 'scatter', bodies };
    }

    /** 吊尸分布的一个样本：每个部件从随机挂点由 spawnKinematics 生成位置与速度，半径随机。 */
    function genHangCase(rand) {
      const batchSeed = g.int(0, 0xffffffff)(rand);
      const n = g.int(1, LOOSE_PART_CAP)(rand);
      const bodies = [];
      for (let i = 0; i < n; i += 1) {
        const hook = g.int(0, HANG_X.length - 1)(rand);
        const kin = spawnKinematics(batchSeed, hook, `part${i}`, { x: HANG_X[hook], y: TORSO_CY });
        bodies.push({ ...kin, r: g.float(R_MIN, R_MAX)(rand) });
      }
      return { kind: 'hang', bodies };
    }

    const genConvergeCase = g.oneOf(genScatterCase, genHangCase);

    /** 按样本构造世界，spawnSeq 取插入顺序。 */
    function buildConvergeWorld({ bodies }) {
      const world = createWorld(BOUNDS);
      bodies.forEach((b, i) => {
        addBody(world, { ...b, iid: `c${i}`, spawnSeq: i });
      });
      return world;
    }

    test('对任意 1–LOOSE_PART_CAP 个 Loose_Part 的初始状态（散落或吊尸落下），没有玩家输入时 900 步内全部入睡', (t) => {
      /** 每个样本的入睡步数：首次 allAsleep 为真时的步数（1 起算）。 */
      const sleepSteps = [];
      const byKind = { scatter: [], hang: [] };
      forAll(
        genConvergeCase,
        (input) => {
          const world = buildConvergeWorld(input);
          let sleptAt = null;
          for (let s = 1; s <= CONVERGE_STEPS; s += 1) {
            step(world, FIXED_STEP);
            if (sleptAt === null && allAsleep(world)) sleptAt = s;
          }
          const awake = world.bodies.filter((b) => !b.asleep).length;
          assert.ok(
            allAsleep(world),
            `after ${CONVERGE_STEPS} steps, ${awake} of ${world.bodies.length} bodies are still awake`,
          );
          sleepSteps.push(sleptAt);
          byKind[input.kind].push(sleptAt);
          return true;
        },
        { runs: CONVERGE_RUNS },
      );

      // 入睡步数的统计断言：最大值不超过 900。
      const slowest = Math.max(...sleepSteps);
      assert.ok(slowest <= CONVERGE_STEPS, `slowest sample fell asleep at step ${slowest}, above ${CONVERGE_STEPS}`);
      // 防止生成器退化后某一分布几乎没有样本。
      for (const kind of ['scatter', 'hang']) {
        assert.ok(
          byKind[kind].length >= CONVERGE_RUNS * MIN_KIND_SHARE,
          `only ${byKind[kind].length} of ${CONVERGE_RUNS} samples used the ${kind} distribution`,
        );
      }
      const sorted = [...sleepSteps].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      t.diagnostic(
        `samples=${sleepSteps.length} scatter=${byKind.scatter.length} hang=${byKind.hang.length} ` +
          `sleepStep: max=${slowest} median=${median} ` +
          `scatterMax=${Math.max(...byKind.scatter)} hangMax=${Math.max(...byKind.hang)}`,
      );
    });
  });

  describe('5.5 Property 19: 物理确定性', () => {
    // **Validates: Requirements 13.9**
    // 性质：对任意由 Seed 生成的初始世界（Body 数不超过 LOOSE_PART_CAP）和任意 Fixed_Step 序列，
    // 两份独立构造、初始状态相同的世界按相同操作序列推进后，每一步之后全部 Body 字段逐位相等。
    // 操作序列由帧时长经 stepsForFrame 换算为 Fixed_Step 数，并在中途穿插 addBody / removeBody。
    // 比较使用 Object.is，因此 +0 与 -0、NaN 都按位判断。

    const PROP_RUNS = 100;
    /** 每个样本的帧数上限。每帧最多 MAX_STEPS_PER_FRAME 步，一个样本最多约 200 步。 */
    const FRAMES_MAX = 40;
    /** 长帧上界（秒），超过 0.25 s 的帧会触发 MAX_STEPS_PER_FRAME 截断。 */
    const FRAME_DT_MAX = 10;
    /** 短帧上界（秒），小于 6 个 Fixed_Step，覆盖未触发截断的分支。 */
    const SHORT_FRAME_MAX = 6 * FIXED_STEP;
    /** 每帧发生一次 addBody 或 removeBody 的概率。 */
    const EDIT_ADD_P = 0.08;
    const EDIT_REMOVE_P = 0.08;
    /** 逐步比较的字段：需求 13.9 所列全部字段，另加 iid 以确认 Body 的顺序一致。 */
    const BODY_FIELDS = Object.freeze([
      'iid', 'x', 'y', 'vx', 'vy', 'angle', 'av', 'asleep', 'calm', 'age', 'spawnSeq',
    ]);
    /** Scene 碰撞半径范围，与 5.4 相同（parts.js 的 [8, 85] 乘以 BODY_TRANSFORM.s）。 */
    const R_MIN = 8 * BODY_TRANSFORM.s;
    const R_MAX = 85 * BODY_TRANSFORM.s;
    const TORSO_CY = HANG_TORSO_HIT.cy;

    /** 散落部件：圆心位于 Scene_Bounds 内，速度模长不超过投掷上限，方向均匀。 */
    function genScatterBody(rand) {
      const r = g.float(R_MIN, R_MAX)(rand);
      const x = g.float(BOUNDS.left + r, BOUNDS.right - r)(rand);
      const y = g.float(BOUNDS.top + r, BOUNDS.bottom - r)(rand);
      const speed = g.float(0, THROW_MAX_SPEED)(rand);
      const dir = g.float(0, 2 * Math.PI)(rand);
      return {
        x,
        y,
        r,
        vx: speed * Math.cos(dir),
        vy: speed * Math.sin(dir),
        angle: g.angle()(rand),
        av: g.float(SPAWN_AV[0], SPAWN_AV[1])(rand),
      };
    }

    /** 吊尸落下：从随机挂点由 spawnKinematics 生成位置与速度，半径随机。 */
    function genHangBody(rand, batchSeed, i) {
      const hook = g.int(0, HANG_X.length - 1)(rand);
      const kin = spawnKinematics(batchSeed, hook, `part${i}`, { x: HANG_X[hook], y: TORSO_CY });
      return { ...kin, r: g.float(R_MIN, R_MAX)(rand) };
    }

    /**
     * 一个样本：初始 Body 列表与帧序列。初始 Body 取散落或吊尸落下两种分布之一，
     * spawnSeq 为随机排列，使 addBody 的有序插入路径也被覆盖。每帧带一个可选编辑。
     */
    function genCase(rand) {
      const kind = rand() < 0.5 ? 'scatter' : 'hang';
      const n = g.int(1, LOOSE_PART_CAP)(rand);
      const batchSeed = g.int(0, 0xffffffff)(rand);
      const seqs = shuffledPrefix(rand, Array.from({ length: n }, (_, i) => i), n);
      const bodies = [];
      for (let i = 0; i < n; i += 1) {
        const base = kind === 'scatter' ? genScatterBody(rand) : genHangBody(rand, batchSeed, i);
        bodies.push({ ...base, iid: `p${i}`, spawnSeq: seqs[i] });
      }
      const frameCount = g.int(1, FRAMES_MAX)(rand);
      const frames = [];
      for (let f = 0; f < frameCount; f += 1) {
        const dt = g.oneOf(g.float(0, FRAME_DT_MAX), g.float(0, SHORT_FRAME_MAX))(rand);
        const roll = rand();
        let edit = { kind: 'none' };
        if (roll < EDIT_ADD_P) {
          edit = { kind: 'add', body: genScatterBody(rand) };
        } else if (roll < EDIT_ADD_P + EDIT_REMOVE_P) {
          edit = { kind: 'remove', pick: g.int(0, 0x7fffffff)(rand) };
        }
        frames.push({ dt, edit });
      }
      return { kind, bodies, frames };
    }

    /** 复制一个 Body 描述。reversed 为 true 时字段以相反的键顺序创建，用于验证结果不依赖对象键顺序。 */
    function copyBody(b, reversed) {
      const entries = Object.entries(b);
      if (reversed) entries.reverse();
      return Object.fromEntries(entries);
    }

    /** 按初始 Body 列表构造世界。每个 Body 都是新建对象，两个世界之间不共享对象。 */
    function buildWorld(bodies, reversed) {
      const world = createWorld(BOUNDS);
      for (const b of bodies) addBody(world, copyBody(b, reversed));
      return world;
    }

    /** 返回两个世界第一处不一致的描述，全部一致时返回 null。 */
    function firstMismatch(A, B) {
      const a = A.bodies;
      const b = B.bodies;
      if (a.length !== b.length) return `body count ${a.length} vs ${b.length}`;
      for (let i = 0; i < a.length; i += 1) {
        for (const field of BODY_FIELDS) {
          if (!Object.is(a[i][field], b[i][field])) {
            return `body[${i}] ${String(a[i].iid)}.${field}: ${String(a[i][field])} vs ${String(b[i][field])}`;
          }
        }
      }
      return null;
    }

    function expectSame(A, B, where) {
      const mismatch = firstMismatch(A, B);
      assert.equal(mismatch, null, `${where}: ${mismatch}`);
    }

    /**
     * 把同一操作序列依次作用到两个世界，每个操作之后比较全部字段。
     * 世界 A 的 Body 键顺序为正常顺序，世界 B 为相反顺序。
     * @returns {{steps: number, adds: number, removes: number, sleepers: number}}
     */
    function runLockstep({ bodies, frames }) {
      const A = buildWorld(bodies, false);
      const B = buildWorld(bodies, true);
      for (let i = 0; i < A.bodies.length; i += 1) {
        assert.ok(A.bodies[i] !== B.bodies[i], 'the two worlds must not share body objects');
      }

      const stats = { steps: 0, adds: 0, removes: 0, sleepers: 0 };
      let accA = 0;
      let accB = 0;
      let nextSeq = bodies.length;
      expectSame(A, B, 'initial state');

      frames.forEach((frame, f) => {
        const { edit } = frame;
        if (edit.kind === 'add' && A.bodies.length < LOOSE_PART_CAP) {
          const spec = { ...edit.body, iid: `m${f}`, spawnSeq: nextSeq };
          nextSeq += 1;
          addBody(A, copyBody(spec, false));
          addBody(B, copyBody(spec, true));
          stats.adds += 1;
        } else if (edit.kind === 'remove' && A.bodies.length > 0) {
          const iid = A.bodies[edit.pick % A.bodies.length].iid;
          assert.ok(removeBody(A, iid), `removeBody(A, ${iid}) found no body`);
          assert.ok(removeBody(B, iid), `removeBody(B, ${iid}) found no body`);
          stats.removes += 1;
        }
        expectSame(A, B, `frame ${f} after edit`);

        // 步数由各自的累加器算出，两边应当一致。
        const ra = stepsForFrame(accA, frame.dt);
        const rb = stepsForFrame(accB, frame.dt);
        accA = ra.acc;
        accB = rb.acc;
        assert.equal(ra.steps, rb.steps, `frame ${f}: step counts differ`);

        for (let s = 1; s <= ra.steps; s += 1) {
          step(A, FIXED_STEP);
          step(B, FIXED_STEP);
          stats.steps += 1;
          expectSame(A, B, `frame ${f}, step ${s}`);
        }
      });

      stats.sleepers = A.bodies.filter((b) => b.asleep).length;
      return stats;
    }

    test('对任意 1–LOOSE_PART_CAP 个 Body 的初始世界与任意 Fixed_Step 序列（含中途 addBody / removeBody），两份世界每一步之后全部字段逐位相等', () => {
      const totals = { steps: 0, adds: 0, removes: 0, runsWithSleepers: 0 };
      forAll(
        genCase,
        (input) => {
          const s = runLockstep(input);
          totals.steps += s.steps;
          totals.adds += s.adds;
          totals.removes += s.removes;
          if (s.sleepers > 0) totals.runsWithSleepers += 1;
          return true;
        },
        { runs: PROP_RUNS },
      );
      // 防止生成器退化后测试空洞地通过：步进、两类编辑与休眠路径都必须被实际执行。
      assert.ok(totals.steps >= PROP_RUNS, `only ${totals.steps} Fixed_Steps executed in ${PROP_RUNS} cases`);
      assert.ok(totals.adds > 0, 'no addBody was executed');
      assert.ok(totals.removes > 0, 'no removeBody was executed');
      assert.ok(totals.runsWithSleepers > 0, 'no run reached the sleeping state');
    });

    test('比较器能分辨单个 ULP 级的字段差异，逐位相等断言不会因比较器失效而空洞通过', () => {
      const bodies = [{ iid: 'p0', x: 800, y: 300, vx: 0, vy: 0, angle: 0, av: 0, r: 20, spawnSeq: 0 }];
      const A = buildWorld(bodies, false);
      const B = buildWorld(bodies, true);
      assert.equal(firstMismatch(A, B), null);
      // Number.EPSILON × 800 约为 800 处 ULP 的 1.5 倍，加上后必然得到不同的浮点数。
      B.bodies[0].x = A.bodies[0].x + Number.EPSILON * 800;
      assert.notEqual(firstMismatch(A, B), null);
    });
  });

  describe('5.6 物理单元测试', () => {
    // 期望值由 design.md「logic/physics.js」的单步顺序推导，并使用 config.js 的实际常量。
    // 单步顺序：积分（vy += g·dt，随后 vy、vx 各乘 damp(age)，再推进位置）→ 部件间碰撞 → 边界钳制 → 休眠判定。
    // EPS 只吸收 IEEE 754 舍入误差。阻尼与重力已写入期望值，因此不使用宽松容差掩盖模型误差。
    const EPS = 1e-9;
    /** 需求 13.7 规定的休眠步数，要求与 config.js 的 SLEEP_STEPS 一致。 */
    const REQUIRED_SLEEP_STEP = 30;

    test('单体自由落体：一步 step 后 vy 增量等于 GRAVITY × FIXED_STEP（阻尼置 1 时）；默认阻尼下等于 DAMP_EARLY × GRAVITY × FIXED_STEP', () => {
      const makeFaller = () => ({ iid: 'fall', x: 800, y: 100, vx: 0, vy: 0, angle: 0, av: 0, r: 20, spawnSeq: 0 });

      // (a) 把早期阻尼设为 1，使 vy 的增量只来自重力（需求 13.2）。
      const pure = createWorld(BOUNDS, { dampEarly: 1 });
      const pureBody = makeFaller();
      addBody(pure, pureBody);
      const pureVy0 = pureBody.vy;
      step(pure, FIXED_STEP);
      const pureDelta = pureBody.vy - pureVy0;
      assert.ok(
        Math.abs(pureDelta - GRAVITY * FIXED_STEP) < EPS,
        `vy increment ${pureDelta} != GRAVITY * FIXED_STEP ${GRAVITY * FIXED_STEP}`,
      );

      // (b) 默认参数：age = 0 < LATE_AGE，阻尼系数为 DAMP_EARLY。期望值包含该系数，即 vy = DAMP_EARLY·(vy0 + g·dt)。
      const world = createWorld(BOUNDS);
      const body = makeFaller();
      addBody(world, body);
      const vy0 = body.vy;
      step(world, FIXED_STEP);
      const expected = DAMP_EARLY * (vy0 + GRAVITY * FIXED_STEP);
      assert.ok(
        Math.abs(body.vy - expected) < EPS,
        `vy after one step ${body.vy} != DAMP_EARLY * (vy0 + GRAVITY * FIXED_STEP) ${expected}`,
      );
    });

    test('两圆相向碰撞：step 后分离，法向速度交换并乘 RESTITUTION（期望值计入 DAMP_EARLY）', () => {
      // 布局：两圆圆心在同一水平线上，中心距 30 小于半径和 40，速度为 ±V0 的相向运动。
      // 同一水平线使两圆的 dy 恒为 0，碰撞法向恰为 x 轴。竖直重力对两圆相同，不改变法向分量。
      // 碰撞前（积分之后）法向速度为 ±DAMP_EARLY·V0，相向速度为 2·DAMP_EARLY·V0。
      const V0 = 100;
      const world = createWorld(BOUNDS);
      const a = { iid: 'A', x: 600, y: 400, vx: V0, vy: 0, angle: 0, av: 0, r: 20, spawnSeq: 0 };
      const b = { iid: 'B', x: 630, y: 400, vx: -V0, vy: 0, angle: 0, av: 0, r: 20, spawnSeq: 1 };
      addBody(world, a);
      addBody(world, b);

      const approach = 2 * DAMP_EARLY * V0;
      assert.ok(
        approach > RESTING_SPEED,
        `precondition: closing speed ${approach} must exceed RESTING_SPEED ${RESTING_SPEED} so the exchange branch runs`,
      );

      step(world, FIXED_STEP);

      // 法向速度交换：A 获得 B 碰前法向速度的 e 倍，B 获得 A 碰前法向速度的 e 倍。
      const expectedA = RESTITUTION * (-DAMP_EARLY * V0);
      const expectedB = RESTITUTION * (DAMP_EARLY * V0);
      assert.ok(
        Math.abs(a.vx - expectedA) < EPS,
        `A.vx ${a.vx} != RESTITUTION * (-DAMP_EARLY * V0) ${expectedA}`,
      );
      assert.ok(
        Math.abs(b.vx - expectedB) < EPS,
        `B.vx ${b.vx} != RESTITUTION * (DAMP_EARLY * V0) ${expectedB}`,
      );

      // 分离：碰撞后 B 相对 A 的法向速度为正，两圆彼此远离。
      assert.ok(b.vx - a.vx > 0, `relative normal velocity ${b.vx - a.vx} is not separating`);
      // 分离距离：中心距不小于半径和（允许 EPS 的浮点误差）。
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      assert.ok(dist >= a.r + b.r - EPS, `distance ${dist} < radius sum ${a.r + b.r}`);
    });

    test('地面静止体：贴地静止的 Body 在第 30 步进入休眠，第 1 至 29 步保持醒着', () => {
      assert.equal(SLEEP_STEPS, REQUIRED_SLEEP_STEP, 'config SLEEP_STEPS must match requirement 13.7');

      // 圆心置于地面 y = BOUNDS.bottom − r，速度为零。
      // 每步积分后 vy ≈ DAMP_EARLY·GRAVITY·FIXED_STEP ≈ 29.94，低于 RESTING_SPEED，边界钳回时被置为 0。
      // 触地时 vx 与 av 乘以摩擦系数后仍为 0。每步结束时速度均为 0，calm 逐步累加，第 30 步时达到 SLEEP_STEPS。
      const r = 20;
      const groundY = BOUNDS.bottom - r;
      const world = createWorld(BOUNDS);
      const body = { iid: 'floor', x: 800, y: groundY, vx: 0, vy: 0, angle: 0, av: 0, r, spawnSeq: 0 };
      addBody(world, body);

      for (let s = 1; s < REQUIRED_SLEEP_STEP; s += 1) {
        step(world, FIXED_STEP);
        assert.equal(body.asleep, false, `body fell asleep at step ${s}, before step ${REQUIRED_SLEEP_STEP}`);
      }

      step(world, FIXED_STEP);
      assert.equal(body.asleep, true, `body still awake after step ${REQUIRED_SLEEP_STEP}`);
      assert.equal(body.vx, 0, 'vx must be zeroed on sleep');
      assert.equal(body.vy, 0, 'vy must be zeroed on sleep');
      assert.equal(body.av, 0, 'av must be zeroed on sleep');
      assert.ok(Math.abs(body.y - groundY) < EPS, `body left the ground: y ${body.y} != ${groundY}`);
    });
  });
});
