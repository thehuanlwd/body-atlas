// 会话流程的性质测试。
// Property 3（拉链驱动缝合与重开）：对应需求 3.4（operating 中 Zipper_Progress 由大于 0 变为 0 时进入 sewn）
// 与 3.5（sewn 中变为大于 0 时回到 operating）。
// Property 4（锁定阶段忽略操作）：对应需求 3.13 与 11.2，见文件末尾。
// Property 7（接诊初始化）：对应需求 6.4 与 6.5，见文件末尾。
// Property 8（金币累加不变量）：对应需求 7.2 至 7.6，见文件末尾。
// Property 25（拉链未全开时皮瓣全合）：对应需求 17.7，见文件末尾。
// 夹具：用 fs 读取 packages/body-atlas-assets 中男性骨骼、脏腑与 base 图层（路径由 manifest 给出），
// 构建真实的部件表与病人轮廓 outerD；工单使用测试内的小型目录。
// 运行：node --test apps/ghoul-hospital/test/session-flow.test.mjs

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BODY_TRANSFORM,
  ECTO_MAX,
  FIXED_STEP,
  HANG_TORSO_HIT,
  HANG_X,
  HOIST_COST,
  HOOK_Y,
  PENALTY_RATE,
  STARTING_COINS,
} from '../src/config.js';
import { balanceOf, coinEvent } from '../src/logic/economy.js';
import { buildPartTable } from '../src/logic/parts.js';
import { LOCKED_PHASES } from '../src/logic/phase.js';
import {
  acceptJob,
  backToBoard,
  canInteract,
  createSession,
  dragZipper,
  grab,
  grabZipper,
  isBodyOpen,
  moveHeld,
  pullLever,
  release,
  releaseZipper,
  rotateHeld,
  slash,
  takeFromJar,
  throwSwitch,
  tick,
  toggleFlap,
} from '../src/logic/session.js';
import { bodyToScene } from '../src/logic/transform.js';
import { ZIPPER_A, ZIPPER_B } from '../src/logic/zipper.js';
import { forAll, g } from './pbt.mjs';

const RUNS = 100;
const SESSION_SEED = 0x5eed;
/** arriving 阶段约 1.0 秒，即 60 个 Fixed_Step，此处留出余量。 */
const MAX_ARRIVAL_TICKS = 120;
/** 性质开始前先把拉链拉开到的参数，使会话处于 operating 且 Zipper_Progress 大于 0。 */
const START_PARAM = 0.5;

// ---------- 夹具 ----------

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TEST_DIR, '..', '..', '..');
const ASSET_ROOT = join(REPO_ROOT, 'packages', 'body-atlas-assets');
const manifest = JSON.parse(readFileSync(join(ASSET_ROOT, 'manifest.json'), 'utf8'));

/** 按 manifest.assets.male[layer].path 读取男性图层 JSON；manifest 缺少条目时直接失败。 */
function readMaleLayer(layer) {
  const entry = manifest.assets?.male?.[layer];
  assert.ok(entry && typeof entry.path === 'string', `manifest 中缺少 male.${layer}`);
  return JSON.parse(readFileSync(join(ASSET_ROOT, entry.path), 'utf8'));
}

const MALE_TABLE = buildPartTable(readMaleLayer('skeleton'), readMaleLayer('organs'));
const OUTER_D = readMaleLayer('base').outerD;

/** 测试内的小型工单目录，字段与 jobs.json 中的 Job 一致。 */
const CATALOG = [
  {
    id: 'test-skull',
    patientName: 'Count Testula',
    monsterType: 'vampire',
    request: 'Swap the skull, please.',
    reward: 100,
    clauses: [{ type: 'replace', partId: 'skull' }],
  },
  {
    id: 'test-pelvis',
    patientName: 'Mummy Testi',
    monsterType: 'mummy',
    request: 'Keep the pelvis.',
    reward: 60,
    clauses: [{ type: 'keep', partId: 'pelvis' }],
  },
];

const REVIEWS = Object.fromEntries([0, 1, 2, 3, 4, 5].map((n) => [String(n), [`Review ${n} for {name}.`]]));

function newSession(seed = SESSION_SEED) {
  return createSession({
    assets: { maleTable: MALE_TABLE, outerD: OUTER_D },
    catalog: CATALOG,
    reviews: REVIEWS,
    names: {},
    seed,
  });
}

/** 接单并推进 arriving 计时，直到进入 operating。此时 Zipper_Progress 为 0。 */
function reachOperating(s) {
  acceptJob(s, s.boardJobs[0].id);
  assert.equal(s.phase, 'arriving');
  for (let i = 0; i < MAX_ARRIVAL_TICKS && s.phase === 'arriving'; i += 1) {
    tick(s, FIXED_STEP);
  }
  assert.equal(s.phase, 'operating');
}

// ---------- 鼠标位置 ----------

/**
 * 鼠标位置的 Body_Space 坐标：沿拉链 A→B 方向的参数 t，加上水平偏移 dx。
 * 投影只取纵向分量，因此 dx 不影响 Zipper_Progress。
 * t 是精确参数：t ≤ 0 时进度应精确为 0，t > 0 时进度应大于 0。
 */
function bodyPointOf({ t, dx }) {
  return {
    x: ZIPPER_A.x + dx,
    y: ZIPPER_A.y + t * (ZIPPER_B.y - ZIPPER_A.y),
  };
}

/** 鼠标位置的 Scene 坐标，即 dragZipper 实际接收的输入。 */
function scenePointOf(mouse) {
  return bodyToScene(BODY_TRANSFORM, bodyPointOf(mouse));
}

/**
 * 鼠标位置生成器。t 取三类值：精确的颈根 0、精确的耻骨上缘 1，以及 [-0.2, 1.2) 内的随机值（覆盖钳制区域）。
 * 随机值落在 0 附近的概率可以忽略，因此"进度是否精确为 0"只由 t ≤ 0 决定，不依赖浮点边界。
 */
const genMouse = g.record({
  t: g.oneOf(g.pick([0, 1]), g.float(-0.2, 1.2)),
  dx: g.float(-40, 40),
});
const genMouseSeq = g.array(genMouse, { min: 4, max: 30 });

// ---------- 参考模型与断言 ----------

/**
 * 参考模型：只跟踪阶段与 Zipper_Progress 是否大于 0。
 * operating 中由大于 0 变为 0 时进入 sewn（需求 3.4）；sewn 中变为大于 0 时回到 operating（需求 3.5）；其余情况阶段不变。
 * @param {{phase: string, open: boolean}} model
 * @param {boolean} open 本步之后 Zipper_Progress 是否大于 0
 * @returns {{phase: string, open: boolean}}
 */
function modelStep(model, open) {
  if (model.phase === 'operating' && model.open && !open) return { phase: 'sewn', open };
  if (model.phase === 'sewn' && !model.open && open) return { phase: 'operating', open };
  return { phase: model.phase, open };
}

/**
 * 逐步断言。只检查两种情况：进度精确为 0，或进度大于 0。
 * 另外检查阶段与 Zipper_Progress 的状态一致：zipper > 0 时不处于 sewn，zipper = 0 时处于 sewn。
 */
function assertStep(s, model, where) {
  assert.equal(s.phase, model.phase, `阶段与参考模型不一致（${where}）`);
  if (model.open) {
    assert.ok(s.zipper > 0, `Zipper_Progress 应大于 0，实际为 ${s.zipper}（${where}）`);
  } else {
    assert.equal(s.zipper, 0, `Zipper_Progress 应精确为 0，实际为 ${s.zipper}（${where}）`);
  }
  assert.equal(
    s.phase === 'sewn',
    s.zipper === 0,
    `zipper > 0 时不应处于 sewn，zipper = 0 时应处于 sewn（${where}）`,
  );
}

// ---------- 测试 ----------

describe('Property 3: 拉链驱动缝合与重开', () => {
  // **Validates: Requirements 3.4, 3.5**
  it('任意鼠标位置序列下，operating 与 sewn 的往返和 Zipper_Progress 的精确零判定一致', () => {
    forAll(
      genMouseSeq,
      (seq) => {
        const s = newSession();
        reachOperating(s);
        grabZipper(s);
        dragZipper(s, scenePointOf({ t: START_PARAM, dx: 0 }));
        let model = { phase: 'operating', open: true };
        assertStep(s, model, 'start');
        seq.forEach((mouse, i) => {
          dragZipper(s, scenePointOf(mouse));
          model = modelStep(model, mouse.t > 0);
          assertStep(s, model, `step ${i}, t=${mouse.t}`);
        });
        releaseZipper(s);
      },
      { runs: RUNS },
    );
  });
});

describe('Property 3 的确定性示例', () => {
  it('operating 中拉到颈根时 Zipper_Progress 精确为 0，进入 sewn 并发出 phase effect（需求 3.4）', () => {
    const s = newSession();
    reachOperating(s);
    grabZipper(s);
    dragZipper(s, scenePointOf({ t: START_PARAM, dx: 0 }));
    const effects = dragZipper(s, scenePointOf({ t: 0, dx: 0 }));
    assert.equal(s.zipper, 0);
    assert.equal(s.phase, 'sewn');
    assert.deepEqual(effects, [{ type: 'phase', from: 'operating', to: 'sewn' }]);
  });

  it('sewn 中拉开到大于 0 时回到 operating 并发出 phase effect（需求 3.5）', () => {
    const s = newSession();
    reachOperating(s);
    grabZipper(s);
    dragZipper(s, scenePointOf({ t: START_PARAM, dx: 0 }));
    dragZipper(s, scenePointOf({ t: 0, dx: 0 }));
    const effects = dragZipper(s, scenePointOf({ t: 0.3, dx: 0 }));
    assert.ok(s.zipper > 0);
    assert.equal(s.phase, 'operating');
    assert.deepEqual(effects, [{ type: 'phase', from: 'sewn', to: 'operating' }]);
  });
});

// ---------- Property 4：锁定阶段忽略操作 ----------
//
// 对应需求 3.13（board、arriving、activating、evaluation、fading 阶段忽略对 Zipper、Major_Flap、部件、
// Hanging_Body 和 Specimen_Jars 的操作）与需求 11.2（非 operating 或冷却中，Hoist_Lever 忽略操作）。
//
// 会话构造方式：
// - 五个锁定阶段都经由公开命令到达，不直接设置 s.phase。
// - 例外是 held = true 的用例。Held_Part 在公开命令路径下不可能与锁定阶段同时存在：进入 board、activating、
//   fading 时会话会把 Held_Part 转回 Loose_Part；arriving 只能从 board 到达，evaluation 只能从 activating 到达，
//   因此它们同样没有 Held_Part。这类用例先在 operating 中真实抓起一个部件，再只设置 s.phase 进入锁定阶段。
//   这是本文件中唯一绕过命令的做法，用来检验守卫对 Held_Part 是否生效。

const LOCKED_LIST = [...LOCKED_PHASES];
/** 不存在的实例 ID，用来覆盖"目标实例不存在"的分支。 */
const MISSING_IID = 'i999999';
/** activating 约 1.6 秒，即 96 个 Fixed_Step，此处留出余量。 */
const MAX_ACTIVATION_TICKS = 400;
/** Ecto_Level 满值 100、每秒流失 0.8，约 7500 步流尽，此处留出余量。 */
const MAX_FADE_TICKS = 9000;
const OP_KINDS = [
  'grabZipper',
  'dragZipper',
  'releaseZipper',
  'toggleFlap',
  'grab',
  'moveHeld',
  'rotateHeld',
  'release',
  'takeFromJar',
  'slash',
  'pullLever',
];
const FLAP_IDS = ['chestL', 'chestR', 'bellyL', 'bellyR'];
/** 指针落点范围：整个 Scene，包括两侧面板与地面。 */
const SCENE_AREA = { minX: 0, maxX: 1600, minY: 0, maxY: 900 };
/** 划刀范围：覆盖三具 Hanging_Body 躯干附近。 */
const SLASH_AREA = { minX: 250, maxX: 1350, minY: 0, maxY: 400 };
/** Specimen_Jars 区域内的一点（需求 15，区域见 config.js 的 SPECIMEN_JARS_RECT）。 */
const JAR_POINT = { x: 100, y: 500 };

const genScenePoint = g.point(SCENE_AREA);
const genZipperPoint = (rand) => scenePointOf(genMouse(rand));
const genFrac = g.float(0, 1);
const genTimeMs = g.float(0, 10000);
const genSlashLine = g.array(g.point(SLASH_AREA), { min: 2, max: 5 });

/**
 * 单个操作的生成器：先从 OP_KINDS 中选出操作种类，再生成该操作所需的参数。
 * 需要实例 ID 的操作只保存 frac（[0, 1) 内的比例），执行时由 resolveIid 映射到当前会话中真实存在的 ID，
 * 因此生成器本身不依赖会话状态。
 */
function genOp(rand) {
  const kind = g.pick(OP_KINDS)(rand);
  switch (kind) {
    case 'dragZipper':
      return { kind, point: genZipperPoint(rand) };
    case 'toggleFlap':
      return { kind, flap: g.pick(FLAP_IDS)(rand) };
    case 'grab':
      return { kind, frac: genFrac(rand), point: genScenePoint(rand) };
    case 'moveHeld':
      return { kind, point: genScenePoint(rand), timeMs: genTimeMs(rand) };
    case 'rotateHeld':
      return { kind, steps: g.pick([-1, 1])(rand) };
    case 'release':
      return {
        kind,
        point: genScenePoint(rand),
        timeMs: genTimeMs(rand),
        dropZone: g.pick(['jars', 'world'])(rand),
      };
    case 'takeFromJar':
      return { kind, frac: genFrac(rand) };
    case 'slash':
      return { kind, line: genSlashLine(rand) };
    default:
      return { kind };
  }
}

const genOps = g.array(genOp, { min: 1, max: 30 });
/** 锁定阶段的会话设定：阶段从 LOCKED_PHASES 中选取，是否带 Held_Part，以及 Session_Seed。 */
const genLockedSetup = g.record({
  phase: g.pick(LOCKED_LIST),
  held: g.bool(),
  seed: g.int(0, 0xffffffff),
});
const genCase = (rand) => ({ ...genLockedSetup(rand), ops: genOps(rand) });

/** 把 frac 映射到 pool 中的一个 ID。frac 落在最后一格时返回一个不存在的 ID。 */
function resolveIid(frac, pool) {
  const slot = Math.floor(frac * (pool.length + 1));
  return slot < pool.length ? pool[slot] : MISSING_IID;
}

/** 执行一个操作，返回该命令的 effects。 */
function applyOp(s, op) {
  switch (op.kind) {
    case 'grabZipper':
      return grabZipper(s);
    case 'dragZipper':
      return dragZipper(s, op.point);
    case 'releaseZipper':
      return releaseZipper(s);
    case 'toggleFlap':
      return toggleFlap(s, op.flap);
    case 'grab':
      return grab(s, resolveIid(op.frac, [...s.parts.keys()]), op.point);
    case 'moveHeld':
      return moveHeld(s, op.point, op.timeMs);
    case 'rotateHeld':
      return rotateHeld(s, op.steps);
    case 'release':
      return release(s, op.point, op.timeMs, op.dropZone);
    case 'takeFromJar':
      return takeFromJar(s, resolveIid(op.frac, s.jars.map((j) => j.iid)));
    case 'slash':
      return slash(s, op.line);
    case 'pullLever':
      return pullLever(s);
    default:
      throw new RangeError(`applyOp: 未知操作 ${String(op.kind)}`);
  }
}

// ---------- 会话构造辅助 ----------

/** 按住拉头，拖到拉链 A→B 方向参数 t 处，然后松开。 */
function moveZipperTo(s, t) {
  grabZipper(s);
  dragZipper(s, scenePointOf({ t, dx: 0 }));
  releaseZipper(s);
}

/** 拉开拉链到 START_PARAM，此时 operating 中 Zipper_Progress 大于 0。 */
const openPatient = (s) => moveZipperTo(s, START_PARAM);
/** 拉回到颈根以上，投影后 Zipper_Progress 精确钳制为 0，operating 进入 sewn。 */
const closePatient = (s) => moveZipperTo(s, -0.2);

/**
 * 把拉链拉到底（参数 1.2 投影后钳制为精确的 1），再翻开全部 4 片皮瓣，使 Body_Open 为真。
 * 只有 operating 中的会话能到达这一状态，fading 与带 Held_Part 的夹具会用到它。
 */
function openBody(s) {
  moveZipperTo(s, 1.2);
  for (const id of FLAP_IDS) toggleFlap(s, id);
  assert.ok(isBodyOpen(s), '前置条件：Body_Open 应为真');
}

/** 在第一具 Hanging_Body 的躯干上横向划一刀，切开它并生成 spare 类 Loose_Part。 */
function cutFirstHanging(s) {
  const x = HANG_X[0];
  const y = HOOK_Y + HANG_TORSO_HIT.cy;
  slash(s, [
    { x: x - 60, y: y - 20 },
    { x: x + 60, y: y + 20 },
  ]);
  assert.equal(s.batch.bodies[0].cut, true, '前置条件：Slash 应切开第一具 Hanging_Body');
}

/** 抓起物理世界中的第一个 Loose_Part，使其成为 Held_Part，返回其实例 ID。 */
function grabFirstLoose(s) {
  const body = s.world.bodies[0];
  assert.ok(body, '前置条件：切开后物理世界中应有 Loose_Part');
  grab(s, body.iid, { x: body.x, y: body.y });
  assert.equal(s.parts.get(body.iid).state, 'held', '前置条件：应抓起一个 Loose_Part');
  return body.iid;
}

/** 抓起第一个 Loose_Part，并在标本罐区域松手存入。 */
function stashFirstLoose(s) {
  grabFirstLoose(s);
  release(s, JAR_POINT, 0, 'jars');
  assert.equal(s.jars.length, 1, '前置条件：部件应存入标本罐');
}

/** 反复 tick，直到阶段离开 phase；超过 maxTicks 仍未离开则失败。 */
function tickWhile(s, phase, maxTicks) {
  for (let i = 0; i < maxTicks && s.phase === phase; i += 1) tick(s, FIXED_STEP);
  assert.notEqual(s.phase, phase, `阶段 ${phase} 在 ${maxTicks} 步内没有结束`);
}

/** 从 board 接单到达 operating，拉开再闭合拉链，进入 sewn。 */
function reachSewn(s) {
  reachOperating(s);
  openPatient(s);
  closePatient(s);
  assert.equal(s.phase, 'sewn', '前置条件：拉链闭合后应处于 sewn');
}

/**
 * 完整走完一张工单并回到 board。过程中留下 Loose_Part 与标本罐内容，使 board 不是空会话。
 */
function cycleToBoard(s) {
  reachOperating(s);
  openPatient(s);
  cutFirstHanging(s);
  stashFirstLoose(s);
  closePatient(s);
  assert.equal(s.phase, 'sewn', '前置条件：拉链闭合后应处于 sewn');
  throwSwitch(s);
  tickWhile(s, 'activating', MAX_ACTIVATION_TICKS);
  backToBoard(s);
  assert.equal(s.phase, 'board', '前置条件：应回到 board');
}

/** 经由公开命令把会话推进到指定的锁定阶段。 */
function reachLockedPhase(s, phase) {
  switch (phase) {
    case 'board':
      cycleToBoard(s);
      return;
    case 'arriving':
      cycleToBoard(s);
      acceptJob(s, s.boardJobs[0].id);
      return;
    case 'activating':
      reachSewn(s);
      throwSwitch(s);
      return;
    case 'evaluation':
      reachSewn(s);
      throwSwitch(s);
      tickWhile(s, 'activating', MAX_ACTIVATION_TICKS);
      return;
    case 'fading':
      reachOperating(s);
      openBody(s);
      // 玩家仍按着拉头时 Ecto 流尽，进入 fading 时拖动标记仍为真。
      grabZipper(s);
      tickWhile(s, 'operating', MAX_FADE_TICKS);
      return;
    default:
      throw new RangeError(`reachLockedPhase: ${phase} 不是锁定阶段`);
  }
}

/**
 * 构造处于指定锁定阶段的会话，并校验前置条件。
 * held = true 时，先在 operating 中切开尸体并抓起一个部件，再只设置 s.phase（见本节开头的说明）。
 */
function buildLockedSession({ phase, held, seed }) {
  const s = newSession(seed);
  if (held) {
    reachOperating(s);
    openBody(s);
    cutFirstHanging(s);
    grabFirstLoose(s);
    // 夹具：绕过命令，只设置阶段。Held_Part 保留在会话中，用来检验锁定守卫对它的作用。
    s.phase = phase;
  } else {
    reachLockedPhase(s, phase);
  }
  assert.equal(s.phase, phase, '前置条件：会话应处于指定的锁定阶段');
  assert.equal(canInteract(s), false, '前置条件：锁定阶段下 canInteract 应为 false');
  return s;
}

// ---------- Property 4 的测试 ----------

describe('Property 4: 锁定阶段忽略操作', () => {
  // **Validates: Requirements 3.13, 11.2**
  it('锁定阶段下，拉链、皮瓣、部件、吊尸与拉杆命令都不返回 effect，也不改变会话状态', () => {
    forAll(
      genCase,
      (c) => {
        const s = buildLockedSession(c);
        const before = structuredClone(s);
        for (const op of c.ops) {
          const effects = applyOp(s, op);
          assert.deepEqual(effects, [], `${c.phase} 阶段的 ${op.kind} 不应返回 effect`);
          assert.deepEqual(s, before, `${c.phase} 阶段的 ${op.kind} 改变了会话状态`);
        }
      },
      { runs: RUNS },
    );
  });
});

describe('Property 4: 拉杆在锁定阶段的守卫', () => {
  // **Validates: Requirements 3.13, 11.2**
  it('锁定阶段多次调用 pullLever 不扣费、不改 batchIndex，也不启动吊装', () => {
    forAll(
      (rand) => ({ ...genLockedSetup(rand), times: g.int(1, 5)(rand) }),
      ({ times, ...setup }) => {
        const s = buildLockedSession(setup);
        const coins = s.coins;
        const coinEvents = s.coinEvents.length;
        const batchIndex = s.batchIndex;
        const batchIndexOfBatch = s.batch.index;
        for (let i = 0; i < times; i += 1) {
          assert.deepEqual(pullLever(s), [], 'pullLever 在锁定阶段不应返回 effect');
        }
        assert.equal(s.coins, coins, '锁定阶段拉杆不应扣费');
        assert.equal(s.coinEvents.length, coinEvents, '锁定阶段拉杆不应记录金币事件');
        assert.equal(s.batchIndex, batchIndex, '锁定阶段拉杆不应改变 batchIndex');
        assert.equal(s.batch.index, batchIndexOfBatch, '锁定阶段拉杆不应更换当前 Batch');
        assert.equal(s.hoist.active, false, '锁定阶段拉杆不应启动吊装');
      },
      { runs: RUNS },
    );
  });
});

describe('Property 4 的对照示例', () => {
  it('operating 中同样的拉链与拉杆操作会生效，说明上面的断言不是空转', () => {
    const s = newSession();
    reachOperating(s);
    openPatient(s);
    assert.ok(s.zipper > 0, 'operating 中拉开拉链应使 Zipper_Progress 大于 0');
    const coins = s.coins;
    pullLever(s);
    assert.equal(s.coins, coins - s.cfg.hoistCost, 'operating 中拉杆应扣除 Hoist_Cost');
    assert.equal(s.batchIndex, 1, 'operating 中拉杆应使 batchIndex 加 1');
  });
});

describe('Property 4 的边界示例：拖动中进入锁定阶段', () => {
  it('按住拉头时 Ecto 流尽进入 fading，进入时清除拖动标记，解锁后不按下拉头移动不会拖动拉链', () => {
    const s = newSession();
    reachOperating(s);
    openPatient(s);
    grabZipper(s);
    tickWhile(s, 'operating', MAX_FADE_TICKS);
    assert.equal(s.phase, 'fading');
    assert.equal(s.zipperDrag, false, '进入锁定阶段时应清除拖动标记');

    releaseZipper(s);
    backToBoard(s);
    reachOperating(s);
    const zipperBefore = s.zipper;
    dragZipper(s, scenePointOf({ t: START_PARAM, dx: 0 }));
    assert.equal(s.zipper, zipperBefore, '解锁后未按下拉头时，移动鼠标不应拖动拉链');
  });
});

// ---------- Property 7：接诊初始化 ----------
//
// 对应需求 6.4（进入 arriving 时 Zipper_Progress 为 0、4 片 Major_Flap 合上、Ecto_Level 为 ECTO_MAX）
// 与 6.5（为 Body_Part_Set 每个部件 ID 生成 1 个 Common 的 Placed_Part，Origin 为 patient:<当前 Job_Run_Id>，
// 位姿等于 Target_Pose，iid 在本次接诊中互不相同）。
//
// 生成器：Session_Seed 任意，接单次数为 1 至 4 次。每轮接单前，上一轮先在 operating 中弄脏病人状态
// （拉开拉链、可选翻开皮瓣、经过若干步使 Ecto 下降、可选切开一具吊尸），使初始化要重置的字段处于非初始值。
// Job_Run_Id 由会话的计数器分配，无法从外部注入，因此第 k 次接单的期望值为 k。
// Job 从当前 Job_Board 中按随机比例选取，Job_Board 本身由随机 Session_Seed 与 Board_Index 决定。

/** 病人打开期间的最长步数。Ecto 每秒流失 0.8，240 步（4 秒）最多流失 3.2，不会在 operating 中流尽。 */
const MAX_PATIENT_TICKS = 240;

const genRound = g.record({
  pick: g.float(0, 1),                  // 在 Job_Board 上选哪张卡片
  zipperT: g.float(0.05, 1.2),          // 拉头拖到的参数位置，超过 1 时钳制为全开
  flapsOpen: g.bool(),                  // 全开后是否翻开 4 片皮瓣
  ticks: g.int(0, MAX_PATIENT_TICKS),   // 打开期间经过的步数
  cut: g.bool(),                        // 是否切开一具尚未切开的吊尸
});
const genJobRuns = g.record({
  seed: g.int(0, 0xffffffff),
  rounds: g.array(genRound, { min: 1, max: 4 }),
});

/** 按比例 frac ∈ [0, 1) 从当前 Job_Board 中选一张卡片。 */
function pickBoardJob(s, frac) {
  const n = s.boardJobs.length;
  assert.ok(n > 0, 'Job_Board 不应为空');
  return s.boardJobs[Math.min(n - 1, Math.floor(frac * n))];
}

/** 切开第一具尚未切开的 Hanging_Body。全部已切开时不做任何事。 */
function slashFirstUncut(s) {
  const i = s.batch.bodies.findIndex((b) => !b.cut);
  if (i < 0) return;
  const body = s.batch.bodies[i];
  const y = body.y + HANG_TORSO_HIT.cy;
  slash(s, [
    { x: body.x - 60, y: y - 20 },
    { x: body.x + 60, y: y + 20 },
  ]);
  assert.equal(s.batch.bodies[i].cut, true, `Slash 应切开第 ${i} 具 Hanging_Body`);
}

/** 在 operating 中弄脏病人状态：拉开拉链、可选翻开皮瓣、经过若干步、可选切开吊尸。 */
function dirtyPatient(s, round) {
  moveZipperTo(s, round.zipperT);
  if (round.flapsOpen) {
    moveZipperTo(s, 1.2);
    for (const id of FLAP_IDS) toggleFlap(s, id);
  }
  for (let i = 0; i < round.ticks; i += 1) tick(s, FIXED_STEP);
  assert.equal(s.phase, 'operating', 'operating 中的弄脏步骤不应让阶段离开 operating');
  if (round.cut) slashFirstUncut(s);
}

/** 从 operating 闭合拉链，经 sewn、activating、evaluation 回到 board。 */
function closeAndReturnToBoard(s) {
  closePatient(s);
  assert.equal(s.phase, 'sewn', '拉链闭合后应处于 sewn');
  throwSwitch(s);
  tickWhile(s, 'activating', MAX_ACTIVATION_TICKS);
  backToBoard(s);
  assert.equal(s.phase, 'board', '应回到 board');
}

/**
 * 断言刚进入 arriving 时的接诊初始化结果（需求 6.4、6.5）。
 * Body_Part_Set 取自 MALE_TABLE.order，Target_Pose 取自 MALE_TABLE.defs[id].target，二者都不经过会话内的副本。
 * @param {object} s 刚由 acceptJob 进入 arriving 的会话
 * @param {number} expectedRunId 本次接单应分配的 Job_Run_Id，即第 k 次接单为 k
 * @param {string} where 失败信息中的位置描述
 */
function assertArrivalInit(s, expectedRunId, where) {
  assert.equal(s.phase, 'arriving', `${where}：应进入 arriving`);
  assert.equal(s.runId, expectedRunId, `${where}：Job_Run_Id 应为 ${expectedRunId}`);

  // 需求 6.4：拉链归零、皮瓣全合、Ecto 充满
  assert.equal(s.zipper, 0, `${where}：Zipper_Progress 应为 0`);
  for (const id of FLAP_IDS) {
    assert.equal(s.flaps[id], false, `${where}：皮瓣 ${id} 应合上`);
  }
  assert.equal(s.ecto, ECTO_MAX, `${where}：Ecto_Level 应为 ECTO_MAX`);

  // 需求 6.5：Placed_Part 与 Body_Part_Set 一一对应
  assert.ok(MALE_TABLE.order.length > 0, 'Body_Part_Set 不应为空，否则下面的集合比较会空转');
  const placed = [...s.parts.values()].filter((inst) => inst.state === 'placed');
  assert.deepEqual(
    placed.map((inst) => inst.partId).sort(),
    [...MALE_TABLE.order].sort(),
    `${where}：Placed_Part 的部件 ID 应与 Body_Part_Set 逐一对应`,
  );
  assert.equal(
    new Set(placed.map((inst) => inst.iid)).size,
    placed.length,
    `${where}：Placed_Part 的 iid 在本次接诊中应互不相同`,
  );
  for (const inst of placed) {
    assert.equal(inst.attribute, 'Common', `${where}：${inst.partId} 的 Attribute 应为 Common`);
    assert.equal(inst.origin, `patient:${expectedRunId}`, `${where}：${inst.partId} 的 Origin 应为 patient:${expectedRunId}`);
    const target = MALE_TABLE.defs[inst.partId].target;
    assert.deepEqual(
      inst.placed,
      { x: target.x, y: target.y, angle: target.angle },
      `${where}：${inst.partId} 的位姿应等于 Target_Pose`,
    );
  }
}

describe('Property 7: 接诊初始化', () => {
  // **Validates: Requirements 6.4, 6.5**
  it('任意 Session_Seed 与任意接单序列下，每次进入 arriving 后拉链归零、皮瓣全合、Ecto 充满，且 Placed_Part 恰为 Body_Part_Set 各一个', () => {
    forAll(
      genJobRuns,
      ({ seed, rounds }) => {
        const s = newSession(seed);
        rounds.forEach((round, k) => {
          assert.equal(s.phase, 'board', `第 ${k} 次接单前应处于 board`);
          const job = pickBoardJob(s, round.pick);
          acceptJob(s, job.id);
          assertArrivalInit(s, k, `第 ${k} 次接单（${job.id}）`);
          tickWhile(s, 'arriving', MAX_ARRIVAL_TICKS);
          dirtyPatient(s, round);
          closeAndReturnToBoard(s);
        });
      },
      { runs: RUNS },
    );
  });
});

describe('Property 7 的对照示例', () => {
  it('上一轮结束后 Ecto_Level 仍保留残值，只有进入 arriving 才恢复为 ECTO_MAX', () => {
    const s = newSession();
    reachOperating(s);
    openPatient(s);
    for (let i = 0; i < 120; i += 1) tick(s, FIXED_STEP);
    closeAndReturnToBoard(s);
    assert.ok(s.ecto < ECTO_MAX, `board 阶段 Ecto_Level 应保留残值，实际为 ${s.ecto}`);
    acceptJob(s, s.boardJobs[0].id);
    assert.equal(s.ecto, ECTO_MAX);
  });

  it('fading 中留下的全开拉链与翻开皮瓣，在进入 arriving 时被重置（需求 6.4）', () => {
    const s = newSession();
    reachLockedPhase(s, 'fading');
    backToBoard(s);
    assert.equal(s.phase, 'board');
    assert.ok(s.zipper === 1 && FLAP_IDS.every((id) => s.flaps[id] === true), 'board 前应残留全开拉链与翻开皮瓣');
    acceptJob(s, s.boardJobs[0].id);
    assertArrivalInit(s, 1, 'fading 之后的接诊');
  });
});

// ---------- Property 8：金币累加不变量 ----------
//
// 对应需求 7.2（拉杆扣除 Hoist_Cost）、7.3（进入 evaluation 时加入 Payout 与 Tip）、7.4（进入 fading 时扣除 Failure_Penalty）、
// 7.5（余额允许为负，且负数不阻止操作）与 7.6（Coin_Balance 等于 Starting_Coins 加上全部事件金额之和）。
// 纯函数层面直接调用 coinEvent 与 balanceOf。会话层面经由 pullLever、throwSwitch 与 Ecto 流失驱动真实的阶段转换，
// 每一步都同时检查变化量，以及 coinEvents 的独立求和与 coins 是否一致。

const COIN_KINDS = Object.freeze(['hoist', 'payout', 'tip', 'penalty']);
/** 一次吊装补间的步数上限。补间总长 1.3 秒，约 78 个 Fixed_Step，此处留出余量。 */
const MAX_HOIST_TICKS = 300;
/** 会话层面拉杆次数的上限（任务要求 n 取 1 至 10）。 */
const MAX_PULLS = 10;
/** 拉链打开期间的最长步数。Ecto 每步流失 0.8 / 60，7000 步约流失 93.3，不会在 operating 中流尽。 */
const MAX_DRAIN_TICKS = 7000;

/** 纯函数层面的生成器：kind 取四种之一，原始金额符号任意，由 coinEvent 按 kind 定号。 */
const genCoinEvent = g.record({
  kind: g.pick(COIN_KINDS),
  raw: g.int(-500, 500),
});
const genCoinEvents = g.array(genCoinEvent, { min: 0, max: 40 });

const genPulls = g.record({
  seed: g.int(0, 0xffffffff),
  n: g.int(1, MAX_PULLS),
});
const genSettle = g.record({
  seed: g.int(0, 0xffffffff),
  jobIndex: g.int(0, CATALOG.length - 1),
  drainTicks: g.int(0, MAX_DRAIN_TICKS),
});
const genFail = g.record({
  seed: g.int(0, 0xffffffff),
  jobIndex: g.int(0, CATALOG.length - 1),
  priorSettled: g.bool(),
  flapsOpen: g.bool(),
});

/** coinEvent 的约定符号：hoist 与 penalty 为负，payout 与 tip 为正。 */
function signOfKind(kind) {
  return kind === 'hoist' || kind === 'penalty' ? -1 : 1;
}

/** 按 coinEvent 约定的期望金额。原始金额为 0 时返回 0，不取负零，避免 assert.equal 把 -0 与 0 区分开。 */
function expectedAmount(kind, raw) {
  return raw === 0 ? 0 : signOfKind(kind) * Math.abs(raw);
}

/** 账本检查（需求 7.6）：coins 等于 START 加上 coinEvents 的独立求和，且与 balanceOf 的结果一致。 */
function assertLedgerMatches(s, where) {
  const sum = s.coinEvents.reduce((acc, e) => acc + e.amount, 0);
  assert.equal(s.coins, STARTING_COINS + sum, `${where}：coins 应等于 START 加上事件金额之和`);
  assert.equal(balanceOf(STARTING_COINS, s.coinEvents), s.coins, `${where}：balanceOf 应与 coins 一致`);
}

/** 在 board 阶段按 id 接单，推进到达计时直到进入 operating。工单必须在当前 Job_Board 上。 */
function startJob(s, jobId) {
  assert.ok(s.boardJobs.some((j) => j.id === jobId), `前置条件：${jobId} 应在 Job_Board 上`);
  acceptJob(s, jobId);
  tickWhile(s, 'arriving', MAX_ARRIVAL_TICKS);
  assert.equal(s.phase, 'operating');
}

/** 拉开拉链并保持 drainTicks 步，Ecto 随时间流失。 */
function drainWhileOpen(s, drainTicks) {
  moveZipperTo(s, START_PARAM);
  for (let i = 0; i < drainTicks; i += 1) tick(s, FIXED_STEP);
  assert.equal(s.phase, 'operating', '前置条件：拉链打开期间不应离开 operating');
}

/** 推进 Hoist_Animation 直到结束。 */
function finishHoistTween(s) {
  for (let i = 0; i < MAX_HOIST_TICKS && s.hoist.active; i += 1) tick(s, FIXED_STEP);
  assert.equal(s.hoist.active, false, '吊装补间应在上限内结束');
}

/** 完整结算一张工单：拉开、等待、闭合、电闸、通电结束，进入 evaluation。 */
function settleRound(s, jobId, drainTicks) {
  startJob(s, jobId);
  drainWhileOpen(s, drainTicks);
  closePatient(s);
  assert.equal(s.phase, 'sewn', '拉链闭合后应处于 sewn');
  throwSwitch(s);
  tickWhile(s, 'activating', MAX_ACTIVATION_TICKS);
  assert.equal(s.phase, 'evaluation', '通电结束后应进入 evaluation');
}

// ---------- Property 8：纯函数层面 ----------

describe('Property 8: 金币累加不变量（纯函数）', () => {
  // **Validates: Requirements 7.2, 7.3, 7.4, 7.5, 7.6**
  it('任意金币事件序列下，balanceOf(START, events) 等于 START 加上金额之和，且每条事件的符号与金额符合 coinEvent 约定', () => {
    forAll(
      genCoinEvents,
      (specs) => {
        const events = specs.map(({ kind, raw }) => coinEvent(kind, raw));
        const sum = events.reduce((acc, e) => acc + e.amount, 0);
        assert.equal(balanceOf(STARTING_COINS, events), STARTING_COINS + sum);
        events.forEach((e, i) => {
          const { kind, raw } = specs[i];
          assert.equal(e.kind, kind);
          assert.equal(e.amount, expectedAmount(kind, raw), `${kind} 的原始金额 ${raw} 应按 coinEvent 约定定号`);
        });
      },
      { runs: RUNS },
    );
  });
});

// ---------- Property 8：会话层面，拉杆扣费 ----------

describe('Property 8: 金币累加不变量（会话，拉杆扣费）', () => {
  // **Validates: Requirements 7.2, 7.5, 7.6**
  it('n 次有效拉杆（每次等补间结束再拉）后，coins 每步恰减 HOIST_COST，最终为 START − n × HOIST_COST，账本累加与 coins 一致', () => {
    forAll(
      genPulls,
      ({ seed, n }) => {
        const s = newSession(seed);
        reachOperating(s);
        assert.equal(s.coins, STARTING_COINS, '前置条件：接诊前 coins 应为 STARTING_COINS');
        for (let k = 1; k <= n; k += 1) {
          const before = s.coins;
          pullLever(s);
          // 余额可能已经为负（需求 7.5），此时拉杆仍须生效。
          assert.equal(s.hoist.active, true, `第 ${k} 次拉杆应启动吊装`);
          assert.equal(s.coins, before - HOIST_COST, `第 ${k} 次拉杆应立即扣除 HOIST_COST`);
          finishHoistTween(s);
          assert.equal(s.coins, before - HOIST_COST, `第 ${k} 次补间结束后 coins 不应再变化`);
          assert.equal(s.batchIndex, k, `第 ${k} 次拉杆后 batchIndex 应为 ${k}`);
          assertLedgerMatches(s, `第 ${k} 次拉杆后`);
        }
        assert.equal(s.coins, STARTING_COINS - n * HOIST_COST);
        assert.equal(s.coinEvents.length, n);
        for (const e of s.coinEvents) assert.deepEqual(e, { kind: 'hoist', amount: -HOIST_COST });
      },
      { runs: RUNS },
    );
  });
});

// ---------- Property 8：会话层面，接单结算 ----------

describe('Property 8: 金币累加不变量（会话，接单结算）', () => {
  // **Validates: Requirements 7.3, 7.6**
  it('进入 evaluation 前 coins 保持不变，进入后变化量等于 payout + tip，且两笔金币按 payout、tip 顺序记入账本', () => {
    forAll(
      genSettle,
      ({ seed, jobIndex, drainTicks }) => {
        const s = newSession(seed);
        startJob(s, CATALOG[jobIndex].id);
        drainWhileOpen(s, drainTicks);
        closePatient(s);
        assert.equal(s.phase, 'sewn');
        const before = s.coins;
        const eventsBefore = s.coinEvents.length;
        throwSwitch(s);
        assert.equal(s.phase, 'activating');
        assert.equal(s.coins, before, '通电期间 coins 不应变化');
        tickWhile(s, 'activating', MAX_ACTIVATION_TICKS);
        assert.equal(s.phase, 'evaluation');
        assert.equal(s.payout, s.evaluation.payout);
        assert.equal(s.tip, s.evaluation.tip);
        assert.ok(s.payout >= 0 && s.tip >= 0, 'payout 与 tip 不应为负');
        assert.equal(s.coins - before, s.payout + s.tip, 'coins 变化量应等于 payout + tip');
        assert.deepEqual(s.coinEvents.slice(eventsBefore), [
          { kind: 'payout', amount: s.payout },
          { kind: 'tip', amount: s.tip },
        ]);
        assertLedgerMatches(s, '进入 evaluation 之后');
      },
      { runs: RUNS },
    );
  });
});

// ---------- Property 8：会话层面，失败罚金 ----------

describe('Property 8: 金币累加不变量（会话，失败罚金）', () => {
  // **Validates: Requirements 7.4, 7.6**
  it('进入 fading 时 coins 变化量恰为 −Failure_Penalty，payout 与 tip 被置为 0 且不计入，即使前一张工单已结算', () => {
    forAll(
      genFail,
      ({ seed, jobIndex, priorSettled, flapsOpen }) => {
        const s = newSession(seed);
        if (priorSettled) {
          settleRound(s, CATALOG[0].id, 0);
          backToBoard(s);
          assert.equal(s.phase, 'board');
        }
        const job = CATALOG[jobIndex];
        startJob(s, job.id);
        if (flapsOpen) openBody(s);
        else moveZipperTo(s, START_PARAM);
        const before = s.coins;
        const eventsBefore = s.coinEvents.length;
        tickWhile(s, 'operating', MAX_FADE_TICKS);
        assert.equal(s.phase, 'fading');
        const penalty = Math.round(job.reward * PENALTY_RATE);
        assert.equal(s.penalty, penalty);
        assert.equal(s.payout, 0, '进入 fading 后 payout 应为 0');
        assert.equal(s.tip, 0, '进入 fading 后 tip 应为 0');
        assert.equal(s.coins - before + penalty, 0, 'coins 变化量应恰为 −Failure_Penalty');
        assert.deepEqual(s.coinEvents.slice(eventsBefore), [{ kind: 'penalty', amount: -penalty }]);
        assertLedgerMatches(s, '进入 fading 之后');

        backToBoard(s);
        assert.equal(s.coins, before - penalty, '返回 board 不应再改变 coins');
      },
      { runs: RUNS },
    );
  });
});

// ---------- Property 8 的示例 ----------

describe('Property 8 的示例', () => {
  it('满分结算：keep(pelvis) 工单在 Ecto 满值且部件归位时得 5 星，payout 60 与 tip 15 计入，coins 为 175', () => {
    const s = newSession();
    settleRound(s, 'test-pelvis', 0);
    assert.equal(s.evaluation.stars, 5);
    assert.equal(s.payout, 60);
    assert.equal(s.tip, 15);
    assert.equal(s.coins, STARTING_COINS + 60 + 15);
  });

  it('未达 5 星：replace(skull) 未通过，tip 为 0，只计入 payout，coins 为 140', () => {
    const s = newSession();
    settleRound(s, 'test-skull', 0);
    assert.equal(s.evaluation.stars, 2);
    assert.equal(s.payout, 40);
    assert.equal(s.tip, 0);
    assert.equal(s.coins, STARTING_COINS + 40);
  });

  it('失败：Ecto 流尽进入 fading 时扣除 round(100 × 0.2) = 20，coins 为 80，payout 与 tip 为 0', () => {
    const s = newSession();
    startJob(s, 'test-skull');
    moveZipperTo(s, START_PARAM);
    tickWhile(s, 'operating', MAX_FADE_TICKS);
    assert.equal(s.phase, 'fading');
    assert.equal(s.penalty, 20);
    assert.equal(s.payout, 0);
    assert.equal(s.tip, 0);
    assert.equal(s.coins, STARTING_COINS - 20);
  });

  it('余额为负仍可拉杆（需求 7.5）：8 次拉杆后 coins 为 −20，第 9 次拉杆仍然生效', () => {
    const s = newSession();
    reachOperating(s);
    for (let k = 0; k < 8; k += 1) {
      pullLever(s);
      finishHoistTween(s);
    }
    assert.equal(s.coins, -20);
    pullLever(s);
    assert.equal(s.hoist.active, true, '余额为负时拉杆仍应启动吊装');
    assert.equal(s.coins, -35);
    assert.equal(s.batchIndex, 9);
  });
});

// ---------- Property 25：拉链未全开时皮瓣全合 ----------
//
// 对应需求 17.7：Zipper_Progress 小于 1 且有任一 Major_Flap 翻开时，全部 Major_Flap 置为合上。
// 对应设计 Property 25：setZipper(p) 之后，p < 1 时四片皮瓣全部合上；p = 1 时皮瓣状态保持不变。
// 随机序列由 grabZipper、releaseZipper、dragZipper（目标位置在全开与未全开之间往返）和 toggleFlap 组成，
// 每一步之后逐步断言。会话不产生皮瓣相关的 effect，因此这里只断言状态。

const FLAP_OP_KINDS = ['grabZipper', 'releaseZipper', 'dragZipper', 'toggleFlap'];

/**
 * 拖动目标的生成器。genMouse 的 t 取 pick([0, 1]) 时，经过坐标往返后 Zipper_Progress 很少恰好等于 1，
 * 设计中 p = 1 的分支几乎不会被随机序列覆盖。这里让 t 取越界值 −0.2 与 1.2（钳制后分别为精确的 0 与 1），
 * 并加入 [1, 1.2) 的随机值，使全开分支被充分覆盖。
 */
const genFlapMouse = g.record({
  t: g.oneOf(g.pick([-0.2, 0, 1.2]), g.float(-0.2, 1.2), g.float(1, 1.2)),
  dx: g.float(-40, 40),
});

/** 单步操作。拖动的点由 scenePointOf 换算，与 Property 3、4 使用同一套坐标。 */
const genFlapOp = (rand) => {
  const kind = g.pick(FLAP_OP_KINDS)(rand);
  if (kind === 'dragZipper') return { kind, point: scenePointOf(genFlapMouse(rand)) };
  if (kind === 'toggleFlap') return { kind, flap: g.pick(FLAP_IDS)(rand) };
  return { kind };
};
const genFlapOps = g.array(genFlapOp, { min: 4, max: 30 });

/**
 * 每一步之后的皮瓣断言。
 * - zipper < 1：四片皮瓣全部合上（需求 17.7）。toggleFlap 在 zipper < 1 时不能翻开皮瓣，这一条也由此覆盖。
 * - 拖动后 zipper 为 1：皮瓣状态与拖动前相同（设计 Property 25 中 p = 1 的分支）。
 * - 未全开时点击皮瓣：皮瓣状态与点击前相同。
 * @param {object} s 执行本步之后的会话
 * @param {{zipper: number, flaps: object}} before 执行本步之前的快照
 * @param {{kind: string}} op 本步操作
 * @param {string} where 失败信息中的位置描述
 */
function assertFlapStep(s, before, op, where) {
  if (s.zipper < 1) {
    assert.deepEqual(
      FLAP_IDS.map((id) => s.flaps[id]),
      FLAP_IDS.map(() => false),
      `${where}：zipper 为 ${s.zipper}（未全开）时四片皮瓣应全部合上`,
    );
  }
  if (op.kind === 'dragZipper' && s.zipper === 1) {
    assert.deepEqual(s.flaps, before.flaps, `${where}：拖动到全开时皮瓣状态不应改变`);
  }
  if (op.kind === 'toggleFlap' && before.zipper < 1) {
    assert.deepEqual(s.flaps, before.flaps, `${where}：zipper 为 ${before.zipper}（未全开）时点击皮瓣不应改变皮瓣`);
  }
}

describe('Property 25: 拉链未全开时皮瓣全合', () => {
  // **Validates: Requirements 17.7**
  it('operating 中任意拉链拖动（全开与未全开之间往返）与皮瓣点击的序列，每一步之后 zipper < 1 时四片皮瓣全部合上', () => {
    const hits = { closing: 0 };
    forAll(
      genFlapOps,
      (ops) => {
        const s = newSession();
        reachOperating(s);
        ops.forEach((op, i) => {
          const before = { zipper: s.zipper, flaps: { ...s.flaps } };
          applyOp(s, op);
          assertFlapStep(s, before, op, `第 ${i} 步（${op.kind}）`);
          const hadOpen = FLAP_IDS.some((id) => before.flaps[id]);
          if (before.zipper === 1 && s.zipper < 1 && hadOpen) hits.closing += 1;
        });
      },
      { runs: RUNS },
    );
    // 覆盖检查：确保随机序列确实出现过"全开且有皮瓣翻开，随后拉离全开"的步骤，避免断言空转。
    assert.ok(hits.closing > 0, '随机序列应至少出现一次"全开且有皮瓣翻开、随后拉离全开"的步骤');
  });
});

describe('Property 25 的对照示例', () => {
  it('未全开时点击皮瓣不会打开；拉到全开后翻开的皮瓣保持打开；拉离全开时四片皮瓣全部合上（需求 17.7）', () => {
    const s = newSession();
    reachOperating(s);

    moveZipperTo(s, START_PARAM);
    toggleFlap(s, 'chestL');
    assert.equal(s.flaps.chestL, false, 'zipper 为 0.5 时点击皮瓣不应打开');

    moveZipperTo(s, 1.2);
    assert.equal(s.zipper, 1, '拖到末端应钳制为精确的全开');
    for (const id of FLAP_IDS) toggleFlap(s, id);
    assert.ok(FLAP_IDS.every((id) => s.flaps[id] === true), '全开时四片皮瓣应能翻开');

    moveZipperTo(s, 1.2);
    assert.ok(FLAP_IDS.every((id) => s.flaps[id] === true), '全开状态下再次拖到末端，皮瓣应保持打开');

    moveZipperTo(s, START_PARAM);
    assert.ok(s.zipper < 1, '拉离全开后 zipper 应小于 1');
    assert.deepEqual(
      FLAP_IDS.map((id) => s.flaps[id]),
      FLAP_IDS.map(() => false),
      '拉离全开后四片皮瓣应全部合上',
    );
  });
});
