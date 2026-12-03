// Property 13：拉杆不影响现有部件（需求 11.6）。
// 对随机生成的可拉杆会话（若干 Loose_Part、Held_Part、Placed_Part、Jarred_Part），在 operating 阶段调用 pullLever：
//   1. 每个 Part_Instance 的 iid、partId、attribute、origin、state、位姿（placed、held）与 spawnSeq 全部不变；
//   2. Specimen_Jars 的内容与顺序不变；
//   3. 每个 Loose_Part 的物理状态（x、y、vx、vy、angle、av、asleep 及其余物理字段）逐字段相等；
//   4. 会话其余顶层字段不变，只允许 batchIndex、hoist、coins、coinEvents 改动（吊装计数、补间状态与扣费）。
// 补间期间 Part_Instance 与 Specimen_Jars 同样不变，补间结束后旧 Batch 才替换为新 Batch。
//
// 夹具：用 fs 读取 packages/body-atlas-assets/manifest.json 指向的 male 图层，构建 parts 表与 outerD。
// 会话状态全部经由 session 命令构造（接单、拉链、皮瓣、切开、拾取、放下、取出、tick），不直接改写内部字段。
// 生成器只产出纯数据计划，全部随机量来自 pbt.mjs 的 rand，不使用 Math.random。
//
// **Validates: Requirements 11.6**

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { forAll, g } from './pbt.mjs';
import { buildPartTable } from '../src/logic/parts.js';
import { flattenPath, pointInPolygon, polylineLength, segmentIntersectsRect } from '../src/logic/geometry.js';
import { bodyAngleToScene, bodyToScene, normDeg, sceneToBody } from '../src/logic/transform.js';
import { throwVelocity } from '../src/logic/economy.js';
import { handlePoint } from '../src/logic/zipper.js';
import { batchSeedOf } from '../src/logic/rng.js';
import { rollAttribute, spawnKinematics } from '../src/logic/spares.js';
import {
  acceptJob,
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
  setLimbOpen,
  slash,
  takeFromJar,
  tick,
  throwSwitch,
  toggleFlap,
} from '../src/logic/session.js';
import { LIMB_IDS, limbOf } from '../src/logic/limbs.js';
import {
  ATTRIBUTE_WEIGHTS,
  BODY_TRANSFORM,
  FIXED_STEP,
  HANG_TORSO_HIT,
  HANG_X,
  HOIST_COST,
  HOOK_Y,
  JAR_CAPACITY,
  ROTATE_STEP_DEG,
  SPECIMEN_JARS_RECT,
  THROW_MAX_SPEED,
} from '../src/config.js';

const RUNS = 100;
/** 每种状态至少要出现在这么多组输入中，证明生成器没有退化成空转。 */
const MIN_COVERED_RUNS = 10;
const ARRIVAL_GUARD = 600;
const HOIST_GUARD = 300;
/** 命令之间的指针时间间隔，毫秒。 */
const STEP_MS = 16;
const FLAP_KEYS = ['chestL', 'chestR', 'bellyL', 'bellyR'];
/** 拉杆允许改动的顶层字段：吊装计数、补间状态、金币余额与账本。 */
const ALLOWED_CHANGES = new Set(['batchIndex', 'hoist', 'coins', 'coinEvents']);
/** 拉杆不应产生的部件相关 effect。 */
const PART_EFFECTS = new Set(['spawned', 'evicted', 'cut']);
/** 病人身体在 Scene 中的大致外接范围，用于生成轮廓内的松手点。 */
const BODY_BOX = { minX: 470, maxX: 1130, minY: 410, maxY: 810 };
/** 病人上方、吊尸下方的区域，松手后落在病人轮廓之外。 */
const TOP_BOX = { minX: 210, maxX: 1390, minY: 20, maxY: 380 };

// ---------- 夹具 ----------

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TEST_DIR, '..', '..', '..');
const ASSET_ROOT = join(REPO_ROOT, 'packages', 'body-atlas-assets');
const manifest = JSON.parse(readFileSync(join(ASSET_ROOT, 'manifest.json'), 'utf8'));

/** 按 manifest.assets.male[layer].path 读取男性图层 JSON；manifest 缺少条目时直接失败。 */
function readMaleLayer(layer) {
  const entry = manifest.assets?.male?.[layer];
  if (!entry || typeof entry.path !== 'string') throw new Error(`manifest 中缺少 male.${layer}`);
  return JSON.parse(readFileSync(join(ASSET_ROOT, entry.path), 'utf8'));
}

/** 男性 Body_Part_Set 的部件表（18 个骨骼与 12 个脏腑）与病人轮廓 outerD。 */
const MALE_TABLE = buildPartTable(readMaleLayer('skeleton'), readMaleLayer('organs'));
const OUTER_D = readMaleLayer('base').outerD;
const NAMES = Object.fromEntries(MALE_TABLE.order.map((id) => [id, id]));

function job(id, patientName, monsterType, reward, clauses) {
  return { id, patientName, monsterType, request: 'Fixture request for the lever test.', reward, clauses };
}

/** 测试用的小型工单目录，只需满足 selectBoard 取 3 张卡片；本性质不依赖具体条款。 */
const CATALOG = [
  job('job-a', 'Count Bonewick', 'vampire', 120, [{ type: 'keep', partId: 'xin' }]),
  job('job-b', 'Old Mortimer', 'zombie', 80, [{ type: 'replace', partId: 'gan' }]),
  job('job-c', 'Madame Wrathe', 'witch', 150, [{ type: 'forbid', tier: 'Withered' }]),
  job('job-d', 'Sir Howlington', 'werewolf', 60, [{ type: 'require', partId: 'shen', tiers: ['Cursed'] }]),
];

const REVIEWS = Object.fromEntries(
  ['0', '1', '2', '3', '4', '5'].map((stars) => [stars, [`{name} gives ${stars} stars.`]]),
);

// ---------- 生成器 ----------

const genMove = g.record({
  kind: g.pick(['move']),
  pick: g.float(0, 1),
  at: g.oneOf(g.point(BODY_BOX), g.point(TOP_BOX)),
  rot: g.int(0, 5),
  drop: g.pick(['world', 'jars', 'jars', 'hold']),
});

/** 一步会话操作。move 两次权重，使松手产生的 Loose_Part、Placed_Part 与罐中部件更常出现。 */
const genOp = g.oneOf(
  g.record({ kind: g.pick(['slash']), body: g.int(0, 2) }),
  genMove,
  genMove,
  g.record({ kind: g.pick(['take']), pick: g.float(0, 1) }),
  g.record({ kind: g.pick(['tick']), n: g.int(1, 90) }),
  g.record({ kind: g.pick(['pull']) }),
);

/**
 * 会话计划：种子、工单序号、拉链模式、操作序列，以及结尾是否保留一个 Held_Part。
 * mode 为 closed 时拉链保持 0；partial 时停在 (0, 1) 之间；open 时拉到 1，并按 flaps 翻开部分皮瓣。
 */
const genPlan = g.record({
  seed: g.int(0, 0xffffffff),
  board: g.int(0, 2),
  mode: g.pick(['closed', 'partial', 'open']),
  progress: g.float(0.1, 0.9),
  flaps: g.array(g.bool(), { min: 4, max: 4 }),
  ops: g.array(genOp, { min: 0, max: 12 }),
  tail: g.record({ hold: g.bool(), pick: g.float(0, 1), at: g.point(BODY_BOX) }),
});

// ---------- 会话构造（只经由 session 命令） ----------

/**
 * 命令观察回调，签名为 (s, effects)。执行器在每条命令返回后调用一次，默认不做任何事。
 * Property 21 通过它在每一步前后检查 Part_Instance 的身份字段。
 */
const NO_WATCH = () => {};

function runUntil(s, done, guard, label, watch = NO_WATCH) {
  for (let k = 0; k < guard && !done(s); k += 1) watch(s, tick(s, FIXED_STEP));
  assert.ok(done(s), `${label}：${guard} 步内未完成（当前阶段 ${s.phase}）`);
}

/** 拉开拉链：mode 为 open 时拖到 B 点之外，投影后钳制为恰好 1，避免坐标往返误差让进度停在 0.999…。 */
function openPatient(s, plan, watch = NO_WATCH) {
  if (plan.mode === 'closed') return;
  const target = plan.mode === 'open' ? 1.5 : plan.progress;
  dragZipperTo(s, target, watch);
  if (plan.mode === 'open') {
    assert.equal(s.zipper, 1, 'open 模式的 Zipper_Progress 应为 1');
    FLAP_KEYS.forEach((key, i) => {
      if (plan.flaps[i]) watch(s, toggleFlap(s, key));
    });
    // 肢体骨骼只在对应肢体的肌肉解开后才能抓取与放置，open 模式下四肢一并解开。
    for (const id of LIMB_IDS) watch(s, setLimbOpen(s, id, true));
  } else {
    assert.ok(s.zipper > 0 && s.zipper < 1, 'partial 模式的 Zipper_Progress 应介于 0 与 1 之间');
  }
}

const byIid = (a, b) => (a.iid < b.iid ? -1 : a.iid > b.iid ? 1 : 0);

/**
 * 可抓取的实例：Loose_Part 随时可抓。Placed_Part 的躯干部件仅在 Body_Open 时可抓，
 * 肢体骨骼仅在对应肢体的肌肉解开时可抓。按 iid 排序保证选择确定。
 */
function graspable(s) {
  const open = isBodyOpen(s);
  const placedOk = (inst) => {
    const limb = limbOf(inst.partId);
    return limb === null ? open : s.limbOpen[limb] === true;
  };
  return [...s.parts.values()]
    .filter((inst) => inst.state === 'loose' || (inst.state === 'placed' && placedOk(inst)))
    .sort(byIid);
}

function heldOf(s) {
  for (const inst of s.parts.values()) {
    if (inst.state === 'held') return inst;
  }
  return null;
}

/** 实例当前的 Scene 中心：Placed_Part 经 Body_Transform 换算，Loose_Part 取物理圆心。 */
function centerOf(s, inst) {
  if (inst.state === 'placed') return bodyToScene(BODY_TRANSFORM, inst.placed);
  const body = s.world.bodies.find((b) => b.iid === inst.iid);
  assert.ok(body, `Loose_Part ${inst.iid} 不在物理世界中`);
  return { x: body.x, y: body.y };
}

/** 沿挂点躯干中线横划一刀。已切开的挂点不会再生成部件。 */
function slashBody(s, body, watch = NO_WATCH) {
  const x = HANG_X[body];
  const y = HOOK_Y + HANG_TORSO_HIT.cy;
  watch(
    s,
    slash(s, [
      { x: x - 60, y },
      { x, y },
      { x: x + 60, y },
    ]),
  );
}

/** 抓取（若手上没有部件）、移动、旋转，然后松手或保留在手上。 */
function moveOp(s, op, clock, watch = NO_WATCH) {
  if (heldOf(s) === null) {
    const candidates = graspable(s);
    if (candidates.length === 0) return;
    const inst = candidates[Math.floor(op.pick * candidates.length)];
    watch(s, grab(s, inst.iid, centerOf(s, inst)));
  }
  const at = { x: op.at.x, y: op.at.y };
  watch(s, moveHeld(s, at, (clock.t += STEP_MS)));
  for (let k = 0; k < op.rot; k += 1) watch(s, rotateHeld(s, 1));
  if (op.drop !== 'hold') {
    watch(s, release(s, at, (clock.t += STEP_MS), op.drop === 'jars' ? 'jars' : 'world'));
  }
}

function takeOp(s, op, watch = NO_WATCH) {
  if (s.jars.length === 0) return;
  const inst = s.jars[Math.floor(op.pick * s.jars.length)];
  watch(s, takeFromJar(s, inst.iid));
}

/** 完整走一次吊装：拉杆后推进补间直到结束，使下一次操作仍处于 operating 且无冷却。 */
function pullAndSettle(s, watch = NO_WATCH) {
  watch(s, pullLever(s));
  for (let k = 0; s.hoist.active; k += 1) {
    assert.ok(k < HOIST_GUARD, '吊装补间未在预期步数内结束');
    watch(s, tick(s, FIXED_STEP));
  }
}

function applyOp(s, op, clock, watch = NO_WATCH) {
  switch (op.kind) {
    case 'slash':
      slashBody(s, op.body, watch);
      return;
    case 'move':
      moveOp(s, op, clock, watch);
      return;
    case 'take':
      takeOp(s, op, watch);
      return;
    case 'tick':
      for (let k = 0; k < op.n; k += 1) watch(s, tick(s, FIXED_STEP));
      return;
    case 'pull':
      pullAndSettle(s, watch);
      return;
    case 'zip':
      dragZipperTo(s, op.progress, watch);
      return;
    case 'flap':
      watch(s, toggleFlap(s, op.key));
      return;
    default:
      throw new Error(`未知操作 ${String(op.kind)}`);
  }
}

/**
 * 按计划构造会话并执行全部操作，每条命令之后调用 watch(s, effects)。
 * 不检查结束时的阶段；需要 operating 的调用方使用 buildOperatingSession。
 */
function runPlan(plan, config, watch = NO_WATCH) {
  const s = createSession({
    assets: { maleTable: MALE_TABLE, outerD: OUTER_D },
    catalog: CATALOG,
    reviews: REVIEWS,
    names: NAMES,
    seed: plan.seed,
    config,
  });
  watch(s, acceptJob(s, s.boardJobs[plan.board].id));
  runUntil(s, (x) => x.phase === 'operating', ARRIVAL_GUARD, '到达阶段', watch);

  openPatient(s, plan, watch);
  const clock = { t: 0 };
  for (const op of plan.ops) applyOp(s, op, clock, watch);
  if (plan.tail.hold) {
    applyOp(s, { kind: 'move', pick: plan.tail.pick, at: plan.tail.at, rot: 0, drop: 'hold' }, clock, watch);
  }
  return s;
}

/** 按计划构造一个处于 operating、无吊装冷却的会话。config 可选，用于覆盖可调常量（如 Ecto 流失速率）。 */
function buildOperatingSession(plan, config) {
  const s = runPlan(plan, config);
  assert.equal(s.phase, 'operating', '构造的会话应处于 operating');
  assert.equal(s.hoist.active, false, '构造的会话不应处于吊装冷却中');
  return s;
}

// ---------- 断言辅助 ----------

/** Part_Instance 的深拷贝，按 iid 排序。包含 iid、partId、attribute、origin、state、placed、held、spawnSeq、crackSeed。 */
function partsOf(s) {
  return [...s.parts.values()].map((inst) => structuredClone(inst)).sort(byIid);
}

function countStates(s, covered) {
  const states = new Set([...s.parts.values()].map((inst) => inst.state));
  if (states.has('loose')) covered.loose += 1;
  if (states.has('held')) covered.held += 1;
  if (states.has('placed')) covered.placed += 1;
  if (s.jars.length > 0) covered.jarred += 1;
}

/**
 * 吊装补间期间：每个 tick 之后，旧 Batch 仍在位，Part_Instance 与 Specimen_Jars 不变；
 * 补间结束时 Batch 替换为新 Batch，部件仍然不变。
 */
function checkTweenKeepsParts(s, before) {
  const newBatch = s.hoist.newBatch;
  const beforeParts = partsOf(before);
  for (let k = 0; s.hoist.active; k += 1) {
    assert.ok(k < HOIST_GUARD, '吊装补间未在预期步数内结束');
    tick(s, FIXED_STEP);
    if (s.hoist.active) {
      assert.deepStrictEqual(s.batch, before.batch, '补间进行中旧 Batch 不应被替换');
      assert.deepStrictEqual(partsOf(s), beforeParts, '补间进行中 Part_Instance 发生变化');
      assert.deepStrictEqual(s.jars, before.jars, '补间进行中 Specimen_Jars 发生变化');
    }
  }
  assert.equal(s.batch, newBatch, '补间结束后应以新 Batch 替换旧 Batch');
  assert.deepStrictEqual(partsOf(s), beforeParts, '补间结束后 Part_Instance 发生变化');
  assert.deepStrictEqual(s.jars, before.jars, '补间结束后 Specimen_Jars 发生变化');
}

/** 对一个可拉杆的会话执行 pullLever，并检查 Property 13 的全部断言。 */
function checkPullLever(s) {
  const before = structuredClone(s);
  const effects = pullLever(s);

  assert.deepStrictEqual(partsOf(s), partsOf(before), 'Part_Instance 的字段在拉杆后发生变化');
  assert.deepStrictEqual(s.jars, before.jars, 'Specimen_Jars 的内容或顺序在拉杆后发生变化');
  assert.deepStrictEqual(s.world.bodies, before.world.bodies, 'Loose_Part 的物理状态在拉杆后发生变化');
  assert.equal(
    effects.some((e) => PART_EFFECTS.has(e.type)),
    false,
    '拉杆不应生成、淘汰或切开部件',
  );
  for (const key of Object.keys(before)) {
    if (ALLOWED_CHANGES.has(key)) continue;
    assert.deepStrictEqual(s[key], before[key], `拉杆不应改动会话字段 ${key}`);
  }

  assert.equal(s.phase, 'operating', '拉杆不应改变 Game_Phase');
  assert.equal(s.hoist.active, true, '拉杆应启动吊装补间');
  assert.equal(s.batchIndex, before.batchIndex + 1, 'Batch_Index 应加 1');
  assert.equal(s.hoist.newBatch.index, s.batchIndex, '新 Batch 的序号应等于 batchIndex');
  assert.deepStrictEqual(s.hoist.oldBatch, before.batch, '补间期间旧 Batch 应保持为被吊出的对象');
  assert.equal(s.coins, before.coins - HOIST_COST, '应扣除 Hoist_Cost');

  checkTweenKeepsParts(s, before);
}

// ---------- 测试 ----------

// Feature: clocktower-lab-game, Property 13: 拉杆不影响现有部件
// **Validates: Requirements 11.6**
test('Property 13: 拉杆不影响现有部件', () => {
  const covered = { loose: 0, held: 0, placed: 0, jarred: 0 };
  forAll(
    genPlan,
    (plan) => {
      const s = buildOperatingSession(plan);
      countStates(s, covered);
      checkPullLever(s);
    },
    { runs: RUNS },
  );
  for (const [state, n] of Object.entries(covered)) {
    assert.ok(
      n >= MIN_COVERED_RUNS,
      `${state} 只出现在 ${n} 组输入中（至少需要 ${MIN_COVERED_RUNS} 组），生成器覆盖不足`,
    );
  }
});

// **Validates: Requirements 11.6**
test('示例：空台子上直接拉杆，部件与物理状态不变，余额扣除 Hoist_Cost', () => {
  const s = buildOperatingSession({
    seed: 1,
    board: 0,
    mode: 'closed',
    progress: 0.5,
    flaps: [false, false, false, false],
    ops: [],
    tail: { hold: false, pick: 0, at: { x: 0, y: 0 } },
  });
  const countBefore = s.parts.size;
  checkPullLever(s);
  assert.equal(s.parts.size, countBefore, '拉杆不应增减 Part_Instance');
  assert.equal(s.coins, 100 - HOIST_COST, '初始余额 100，扣一次 Hoist_Cost 后为 85');
});

// ============================================================================
// Property 14：Slash 命中判定且无旁路影响（需求 12.4、12.8、12.9）
//
// 参照实现只使用 requirements.md 与 design.md 中的数值（躯干矩形 110×150、中心 (挂点x, 挂点y+210)，阈值 40），
// 命中判定逐段调用 geometry.js 的 segmentIntersectsRect，不调用 session.js 的内部函数。
// 四组性质：
//   A  命中判定：折线与未切开挂点相交且长度不小于 40 时切开并生成对应数量的 spare，否则不标记、不生成。
//   B  无旁路影响：slash 只改变切开标记与新增 spare 的 Loose_Part；病人、金币、吊装、标本罐、既有实例与物理圆不变。
//   C  锁定与吊装：hoist 进行中，或处于 board / arriving / activating / evaluation / fading，slash 不产生任何变化。
//   D  已切开不重复：对已切开的挂点再次 slash，不新增部件，也不改变任何状态。
// ============================================================================

/** 躯干命中矩形（design.md）：以 (挂点 x, 挂点 y + 210) 为中心，宽 110、高 150。 */
const TORSO_W = 110;
const TORSO_H = 150;
const TORSO_CY = 210;
/** 需求 12.4：Slash 总长度不小于 40 Scene 单位才有效。 */
const SLASH_MIN_LENGTH = 40;
/** Scene 全域，用于自由起点与折线坐标钳制。 */
const SCENE_BOX = Object.freeze({ minX: 0, maxX: 1600, minY: 0, maxY: 900 });
/** C 组覆盖的锁定场景。hoist 指 operating 阶段内吊装补间进行中。 */
const LOCKED_SCENARIOS = ['hoist', 'board', 'arriving', 'activating', 'evaluation', 'fading'];
/** 通电与消散计时的最大步数，远大于 1.6 s 与 1.2 s 对应的步数。 */
const ACTIVATION_GUARD = 300;
const FADE_GUARD = 100;
/** C 组每个场景至少出现的次数。 */
const SCENARIO_MIN_RUNS = 5;

/** 每一步的原始长度 0–320。tiny 折线再乘以 TINY_SCALE，使总长度大多落在 40 以下。 */
const TINY_SCALE = 0.05;
const genStep = g.record({ len: g.float(0, 320), ang: g.angle() });

/**
 * 任意折线的描述。起点可以是 Scene 中的自由点（约 1/3），也可以锚定在某个挂点躯干内（约 2/3）。
 * tiny 为真时各步长度缩小，使折线长度多数小于 40；为假时长度多数大于 40。steps 为 1 至 5 步，合起来得到 2 至 6 个点。
 */
const genStroke = g.record({
  free: g.point(SCENE_BOX),
  anchored: g.pick([true, true, false]),
  body: g.int(0, 2),
  dx: g.float(-50, 50),
  dy: g.float(-70, 70),
  tiny: g.bool(),
  steps: g.array(genStep, { min: 1, max: 5 }),
});

/** 从某挂点躯干内一点出发、水平划出 reach（不小于 60）的折线。C 组用它保证"未锁定时会切开"。 */
const genHitLine = g.record({
  body: g.int(0, 2),
  dx: g.float(-50, 50),
  dy: g.float(-70, 70),
  reach: g.float(60, 200),
  sign: g.pick([-1, 1]),
});

/** 限定在同一挂点躯干 x 范围（±50）内的折线，两端都在躯干内，不会触及相邻挂点。D 组的再次 slash 使用。 */
const genRecut = g.record({
  dy0: g.float(-70, 70),
  dy1: g.float(-70, 70),
  mid: g.array(g.record({ dx: g.float(-50, 50), dy: g.float(-70, 70) }), { min: 0, max: 3 }),
});

const genCaseA = g.record({
  seed: g.int(0, 0xffffffff),
  board: g.int(0, 2),
  preCut: g.array(g.bool(), { min: 3, max: 3 }),
  stroke: genStroke,
});

const genCaseB = g.record({ plan: genPlan, stroke: genStroke });

const genCaseC = g.record({
  scenario: g.pick(LOCKED_SCENARIOS),
  seed: g.int(0, 0xffffffff),
  board: g.int(0, 2),
  hit: genHitLine,
});

const genCaseD = g.record({
  seed: g.int(0, 0xffffffff),
  board: g.int(0, 2),
  first: genHitLine,
  recut: genRecut,
});

// ---------- 夹具与几何辅助 ----------

/** 空的 operating 会话，无吊装冷却。 */
function freshOperating(seed, board, config) {
  return buildOperatingSession(
    {
      seed,
      board,
      mode: 'closed',
      progress: 0.5,
      flaps: [false, false, false, false],
      ops: [],
      tail: { hold: false, pick: 0, at: { x: 0, y: 0 } },
    },
    config,
  );
}

/** 刚接诊前的会话，phase 为 board。 */
function createFresh(seed, config) {
  return createSession({
    assets: { maleTable: MALE_TABLE, outerD: OUTER_D },
    catalog: CATALOG,
    reviews: REVIEWS,
    names: NAMES,
    seed,
    config,
  });
}

/** 拉头拖到 progress 对应的位置（经 Body_Transform 换回 Scene 坐标后再拖动）。 */
function dragZipperTo(s, progress, watch = NO_WATCH) {
  watch(s, grabZipper(s));
  watch(s, dragZipper(s, bodyToScene(BODY_TRANSFORM, handlePoint(progress))));
  watch(s, releaseZipper(s));
}

/** 从 operating 推进到 activating：拉开到 0.5，拉回 0 进入 sewn，再拉下电闸。 */
function toActivating(s) {
  dragZipperTo(s, 0.5);
  // 负进度投影后钳制为恰好 0，避免坐标往返误差让 Zipper_Progress 停在一个极小的正数。
  dragZipperTo(s, -0.5);
  assert.equal(s.phase, 'sewn', '拉回拉链后应进入 sewn');
  throwSwitch(s);
  assert.equal(s.phase, 'activating', '拉下电闸后应进入 activating');
  return s;
}

/** 构造处于指定场景的会话。hoist 为 operating 中已拉杆；其余名称即 Game_Phase。 */
function sessionInScenario({ scenario, seed, board }) {
  switch (scenario) {
    case 'board':
      return createFresh(seed);
    case 'arriving': {
      const s = createFresh(seed);
      acceptJob(s, s.boardJobs[board].id);
      return s;
    }
    case 'hoist': {
      const s = freshOperating(seed, board);
      pullLever(s);
      return s;
    }
    case 'activating':
      return toActivating(freshOperating(seed, board));
    case 'evaluation': {
      const s = toActivating(freshOperating(seed, board));
      runUntil(s, (x) => x.phase === 'evaluation', ACTIVATION_GUARD, '通电到评价');
      return s;
    }
    case 'fading': {
      // ectoDrainRate 调大，使 Ecto 在几步内流尽，避免用 125 秒的真实流失时间。
      const s = freshOperating(seed, board, { ectoDrainRate: 1000 });
      dragZipperTo(s, 0.5);
      runUntil(s, (x) => x.phase === 'fading', FADE_GUARD, 'Ecto 流尽');
      return s;
    }
    default:
      throw new Error(`未知场景 ${String(scenario)}`);
  }
}

/** 折线起点：自由点，或挂点躯干内的锚点（挂点 x + dx，挂点 y + 210 + dy）。 */
function strokeStart(stroke, batch) {
  if (!stroke.anchored) return stroke.free;
  const b = batch.bodies[stroke.body];
  return { x: b.x + stroke.dx, y: b.y + TORSO_CY + stroke.dy };
}

function clampScene(p) {
  return {
    x: Math.min(SCENE_BOX.maxX, Math.max(SCENE_BOX.minX, p.x)),
    y: Math.min(SCENE_BOX.maxY, Math.max(SCENE_BOX.minY, p.y)),
  };
}

/** 把 genStroke 的结果展开为折线，2 至 6 个点，全部位于 Scene 内。 */
function strokePolyline(stroke, batch) {
  const scale = stroke.tiny ? TINY_SCALE : 1;
  const pts = [clampScene(strokeStart(stroke, batch))];
  for (const { len, ang } of stroke.steps) {
    const rad = (ang * Math.PI) / 180;
    const prev = pts[pts.length - 1];
    const L = len * scale;
    pts.push(clampScene({ x: prev.x + L * Math.cos(rad), y: prev.y + L * Math.sin(rad) }));
  }
  return pts;
}

/** 起点在挂点躯干内、水平延伸 reach 的折线，长度不小于 60。 */
function hitLinePolyline(batch, { body, dx, dy, reach, sign }) {
  const b = batch.bodies[body];
  const x = b.x + dx;
  const y = b.y + TORSO_CY + dy;
  return [
    { x, y },
    { x: x + sign * reach, y },
  ];
}

/** 只触及挂点 body 的折线，两端都落在该挂点躯干的 x 范围内，长度不小于 100。 */
function recutPolyline(batch, body, { dy0, dy1, mid }) {
  const b = batch.bodies[body];
  const cx = b.x;
  const cy = b.y + TORSO_CY;
  return [
    { x: cx - 50, y: cy + dy0 },
    ...mid.map((m) => ({ x: cx + m.dx, y: cy + m.dy })),
    { x: cx + 50, y: cy + dy1 },
  ];
}

/**
 * 参照实现（需求 12.4）：独立计算折线长度是否达到 40，以及它是否与每具挂点的躯干矩形相交。
 * 逐段调用 segmentIntersectsRect。返回的 hit 不考虑挂点是否已切开。
 * @returns {{long: boolean, hit: boolean[]}}
 */
function referenceHits(batch, polyline) {
  const long = polylineLength(polyline) >= SLASH_MIN_LENGTH;
  const hit = batch.bodies.map((b) => {
    const rect = {
      left: b.x - TORSO_W / 2,
      right: b.x + TORSO_W / 2,
      top: b.y + TORSO_CY - TORSO_H / 2,
      bottom: b.y + TORSO_CY + TORSO_H / 2,
    };
    for (let k = 0; k + 1 < polyline.length; k += 1) {
      if (segmentIntersectsRect(polyline[k], polyline[k + 1], rect)) return true;
    }
    return false;
  });
  return { long, hit };
}

/** 参照结论：未切开、相交、且长度达到 40 的挂点会被切开。必须在 slash 之前计算。 */
function expectedCuts(batch, polyline) {
  const { long, hit } = referenceHits(batch, polyline);
  return batch.bodies.map((b, i) => !b.cut && long && hit[i]);
}

const indicesOf = (flags) => flags.flatMap((on, i) => (on ? [i] : []));
const iidsOf = (effects, type) => effects.filter((e) => e.type === type).flatMap((e) => e.iids);

/** 病人、金币、吊装与标本罐的状态。slash 不应改动这些字段。 */
function stateOf(s) {
  return {
    phase: s.phase,
    zipper: s.zipper,
    flaps: { ...s.flaps },
    ecto: s.ecto,
    coins: s.coins,
    runId: s.runId,
    batchIndex: s.batchIndex,
    hoistActive: s.hoist.active,
    jars: structuredClone(s.jars),
  };
}

/** slash 前后整体比较的快照：stateOf 加切开标记、全部 Part_Instance 与全部物理圆。 */
function snapshotOf(s) {
  return {
    ...stateOf(s),
    cuts: s.batch.bodies.map((b) => b.cut),
    parts: partsOf(s),
    bodies: structuredClone(s.world.bodies),
  };
}

/** cut 效果与 slash 音效必须与参照结论一致（需求 12.4）。 */
function assertCutEffects(effects, expectedCut) {
  assert.deepStrictEqual(
    effects.filter((e) => e.type === 'cut').map((e) => e.bodyIndex),
    indicesOf(expectedCut),
    '切开效果的挂点序号与参照实现不一致',
  );
  assert.equal(
    effects.some((e) => e.type === 'sound' && e.name === 'slash'),
    expectedCut.some(Boolean),
    '切开音效与参照结论不一致',
  );
}

/** 切开标记：参照结论为真的挂点被标记，其余保持 slash 前的状态（需求 12.4、12.6）。 */
function assertCutFlags(s, cutsBefore, expectedCut) {
  assert.deepStrictEqual(
    s.batch.bodies.map((b) => b.cut),
    cutsBefore.map((was, i) => was || expectedCut[i]),
    '切开标记与参照实现不一致',
  );
}

/**
 * Property 14-B 的核心断言。slash 只允许改变切开标记与新增 spare 的 Loose_Part。
 * 病人、金币、吊装、标本罐、既有 Part_Instance 与物理圆都必须保持不变。
 * 唯一例外是 Loose_Part_Cap 的淘汰（需求 19.1）：被淘汰的只能是 Loose_Part，其余部分仍须不变。
 *
 * @param {Session} s slash 之后的会话
 * @param {ReturnType<typeof snapshotOf>} before slash 之前的快照
 * @param {object[]} effects slash 返回的 effects
 * @param {boolean[]} expectedCut 参照结论
 * @param {string[][]} partIdsBefore slash 之前每个挂点的 partIds
 */
function assertSlashIsolated(s, before, effects, expectedCut, partIdsBefore) {
  const { cuts, parts, bodies, ...stateBefore } = before;

  // 1. 阶段、拉链、皮瓣、Ecto、金币、吊装与标本罐不变
  assert.deepStrictEqual(stateOf(s), stateBefore, 'slash 改动了病人、金币、吊装或标本罐');

  // 2. 切开标记与效果
  assertCutFlags(s, cuts, expectedCut);
  assertCutEffects(effects, expectedCut);

  // 3. 淘汰：只有 Loose_Part 可能因容量被淘汰。本次新生成的 spare 也可能在同一次 slash 中被淘汰。
  const evicted = new Set(iidsOf(effects, 'evicted'));
  const created = iidsOf(effects, 'spawned');
  const createdSet = new Set(created);
  const beforeById = new Map(parts.map((p) => [p.iid, p]));
  for (const iid of evicted) {
    const was = beforeById.get(iid);
    assert.ok(
      createdSet.has(iid) || (was !== undefined && was.state === 'loose'),
      `被淘汰的 ${iid} 既不是本次生成的 spare，也不是 Loose_Part`,
    );
  }

  // 4. 既有 Part_Instance 的全部字段不变；只有被淘汰的 Loose_Part 可以消失
  for (const [iid, inst] of beforeById) {
    const now = s.parts.get(iid);
    if (now === undefined) {
      assert.ok(evicted.has(iid), `Part_Instance ${iid} 消失，但不是容量淘汰`);
      continue;
    }
    assert.deepStrictEqual(now, inst, `既有 Part_Instance ${iid} 在 slash 后发生变化`);
  }

  // 5. 新增实例只能是本次生成的 spare Loose_Part，数量等于参照部件数（需求 12.5）
  const expectedIds = indicesOf(expectedCut).flatMap((i) => partIdsBefore[i]);
  assert.equal(created.length, expectedIds.length, 'spare 实例数应等于切开挂点的 Part_Distribution 部件数');
  const added = [...s.parts.keys()].filter((iid) => !beforeById.has(iid));
  for (const iid of added) {
    assert.ok(createdSet.has(iid), `新增的 ${iid} 不是本次 slash 生成的实例`);
    const inst = s.parts.get(iid);
    assert.equal(inst.origin, 'spare', `${iid} 的 Origin 应为 spare`);
    assert.equal(inst.state, 'loose', `${iid} 应为 Loose_Part`);
  }
  if (evicted.size === 0) {
    assert.deepStrictEqual(
      added.map((iid) => s.parts.get(iid).partId).sort(),
      [...expectedIds].sort(),
      'spare 的部件 ID 与 Part_Distribution 不一致',
    );
  }

  // 6. 物理：既有 Loose_Part 的圆心、角度、半径与生成序号不变。无淘汰时整个物理圆不变。
  const nowBodies = new Map(s.world.bodies.map((b) => [b.iid, b]));
  for (const b of bodies) {
    if (evicted.has(b.iid)) {
      assert.equal(nowBodies.has(b.iid), false, `被淘汰的 ${b.iid} 仍在物理世界中`);
      continue;
    }
    const now = nowBodies.get(b.iid);
    assert.ok(now !== undefined, `Loose_Part ${b.iid} 不应从物理世界中消失`);
    for (const key of ['x', 'y', 'angle', 'r', 'spawnSeq']) {
      assert.equal(now[key], b[key], `Loose_Part ${b.iid} 的 ${key} 在 slash 后发生变化`);
    }
    if (evicted.size === 0) {
      assert.deepStrictEqual(now, b, `Loose_Part ${b.iid} 的物理状态在 slash 后发生变化`);
    }
  }

  // 7. 物理世界中的圆与 Loose_Part 集合一致
  assert.deepStrictEqual(
    s.world.bodies.map((b) => b.iid).sort(),
    [...s.parts.values()]
      .filter((p) => p.state === 'loose')
      .map((p) => p.iid)
      .sort(),
    '物理世界中的圆与 Loose_Part 集合不一致',
  );
}

/** 每个计数项都不少于 min，否则说明生成器覆盖不足。 */
function assertCoverage(covered, min) {
  for (const [key, n] of Object.entries(covered)) {
    assert.ok(n >= min, `${key} 只出现在 ${n} 组输入中（至少需要 ${min} 组），生成器覆盖不足`);
  }
}

// ---------- 测试 ----------

// Feature: clocktower-lab-game, Property 14: Slash 命中判定且无旁路影响
// **Validates: Requirements 12.4, 12.8, 12.9**
test('Property 14 (A): 折线与未切开挂点相交且长度不小于 40 时切开并生成对应 spare，否则不变', () => {
  const covered = { cut: 0, shortHit: 0, missLong: 0 };
  forAll(
    genCaseA,
    (c) => {
      const s = freshOperating(c.seed, c.board);
      c.preCut.forEach((on, i) => {
        if (on) slashBody(s, i);
      });
      const batch = s.batch;
      const cutsBefore = batch.bodies.map((b) => b.cut);
      const partIdsBefore = batch.bodies.map((b) => [...b.partIds]);
      const sizeBefore = s.parts.size;
      const polyline = strokePolyline(c.stroke, batch);
      const { long, hit } = referenceHits(batch, polyline);
      const expectedCut = expectedCuts(batch, polyline);
      const uncutHit = hit.some((h, i) => h && !cutsBefore[i]);

      const effects = slash(s, polyline);

      assertCutFlags(s, cutsBefore, expectedCut);
      assertCutEffects(effects, expectedCut);
      // 本用例最多生成 3 × 12 = 36 个 spare，低于 Loose_Part_Cap（60），不应触发淘汰。
      assert.equal(iidsOf(effects, 'evicted').length, 0, '本用例不应触发 Loose_Part 淘汰');

      const created = iidsOf(effects, 'spawned');
      const expectedIds = indicesOf(expectedCut).flatMap((i) => partIdsBefore[i]);
      assert.equal(created.length, expectedIds.length, 'spare 实例数应等于切开挂点的 Part_Distribution 部件数');
      assert.equal(s.parts.size - sizeBefore, expectedIds.length, 'Part_Instance 增量应等于 spare 数');
      const createdInsts = created.map((iid) => s.parts.get(iid));
      for (const inst of createdInsts) {
        assert.ok(inst, '新生成的 spare 应留在 s.parts 中');
        assert.equal(inst.origin, 'spare');
        assert.equal(inst.state, 'loose');
      }
      assert.deepStrictEqual(
        createdInsts.map((p) => p.partId).sort(),
        [...expectedIds].sort(),
        'spare 的部件 ID 应与参照一致',
      );

      if (expectedCut.some(Boolean)) covered.cut += 1;
      else if (!long && uncutHit) covered.shortHit += 1;
      else if (long && !uncutHit) covered.missLong += 1;
    },
    { runs: RUNS },
  );
  assertCoverage(covered, MIN_COVERED_RUNS);
});

// Feature: clocktower-lab-game, Property 14: Slash 命中判定且无旁路影响
// **Validates: Requirements 12.4, 12.8, 12.9**
test('Property 14 (B): slash 只改变切开标记与新增 spare，病人与既有 Part_Instance 不受影响', () => {
  const covered = { cut: 0 };
  forAll(
    genCaseB,
    (c) => {
      const s = buildOperatingSession(c.plan);
      const batch = s.batch;
      const partIdsBefore = batch.bodies.map((b) => [...b.partIds]);
      const polyline = strokePolyline(c.stroke, batch);
      const expectedCut = expectedCuts(batch, polyline);
      const before = snapshotOf(s);

      const effects = slash(s, polyline);

      assertSlashIsolated(s, before, effects, expectedCut, partIdsBefore);
      if (expectedCut.some(Boolean)) covered.cut += 1;
    },
    { runs: RUNS },
  );
  assertCoverage(covered, MIN_COVERED_RUNS);
});

// Feature: clocktower-lab-game, Property 14: Slash 命中判定且无旁路影响
// **Validates: Requirements 12.8, 3.13**
test('Property 14 (C): 吊装进行中或锁定阶段，slash 不产生任何变化', () => {
  const covered = Object.fromEntries(LOCKED_SCENARIOS.map((name) => [name, 0]));
  forAll(
    genCaseC,
    (c) => {
      const s = sessionInScenario(c);
      const expectPhase = c.scenario === 'hoist' ? 'operating' : c.scenario;
      assert.equal(s.phase, expectPhase, `${c.scenario} 场景的 Game_Phase 不符`);
      assert.equal(s.hoist.active, c.scenario === 'hoist', `${c.scenario} 场景的吊装状态不符`);

      const batch = s.batch;
      const body = c.hit.body;
      const polyline = hitLinePolyline(batch, c.hit);
      const { long, hit } = referenceHits(batch, polyline);
      assert.ok(long && hit[body] && !batch.bodies[body].cut, '前提：这一刀在未锁定时会切开该挂点');
      const before = snapshotOf(s);

      const effects = slash(s, polyline);

      assert.deepStrictEqual(effects, [], `${c.scenario} 场景下 slash 不应产生 effect`);
      assert.deepStrictEqual(snapshotOf(s), before, `${c.scenario} 场景下 slash 不应改变任何状态`);
      covered[c.scenario] += 1;
    },
    { runs: RUNS },
  );
  assertCoverage(covered, SCENARIO_MIN_RUNS);
});

// Feature: clocktower-lab-game, Property 14: Slash 命中判定且无旁路影响
// **Validates: Requirements 12.6**
test('Property 14 (D): 已切开的挂点再次被 slash 命中时，不新增部件，也不改变任何状态', () => {
  forAll(
    genCaseD,
    (c) => {
      const s = freshOperating(c.seed, c.board);
      const body = c.first.body;
      const firstFx = slash(s, hitLinePolyline(s.batch, c.first));
      assert.ok(s.batch.bodies[body].cut, '前提：第一刀应切开该挂点');
      assert.ok(iidsOf(firstFx, 'spawned').length > 0, '前提：第一刀应生成该挂点的部件');

      const again = recutPolyline(s.batch, body, c.recut);
      const { long, hit } = referenceHits(s.batch, again);
      assert.ok(long && hit[body], '前提：若挂点未切开，这一刀会切开它');
      assert.ok(
        !hit.some((h, i) => h && i !== body),
        '前提：这一刀只触及已切开的挂点，避免顺带切开其他挂点',
      );
      const before = snapshotOf(s);

      const effects = slash(s, again);

      assert.deepStrictEqual(effects, [], '再次 slash 不应产生 effect');
      assert.deepStrictEqual(snapshotOf(s), before, '再次 slash 不应改变任何状态');
    },
    { runs: RUNS },
  );
});

// **Validates: Requirements 12.4**
test('示例：折线长度恰为 40 时切开，为 39 时不切开', () => {
  const s = freshOperating(7, 0);
  const body = s.batch.bodies[1];
  const y = body.y + TORSO_CY;
  const short = [
    { x: body.x - 19.5, y },
    { x: body.x + 19.5, y },
  ];
  const exact = [
    { x: body.x - 20, y },
    { x: body.x + 20, y },
  ];
  assert.equal(polylineLength(short), 39);
  assert.equal(polylineLength(exact), 40);

  assert.deepStrictEqual(slash(s, short), []);
  assert.equal(s.batch.bodies[1].cut, false, '长度 39 不应切开');

  const effects = slash(s, exact);
  assert.equal(s.batch.bodies[1].cut, true, '长度 40 应切开');
  assert.ok(iidsOf(effects, 'spawned').length > 0, '切开后应生成 spare');
});

// ============================================================================
// Property 15：切开生成且幂等（需求 12.5、12.6、20.1）
//
// 三组性质：
//   A  生成：对一具未切开的挂点做一次只命中它的 Slash 后，新增的 spare Loose_Part 与该挂点的 Part_Distribution
//      按 partId 一一对应（同一挂点内 partId 互不相同），数量相等，Origin 为 spare，且全部进入物理世界。
//   B  确定性：同一 Batch_Seed、挂点序号与 partId 得到的 Attribute 与 rollAttribute 直接调用一致；初始位姿与速度
//      与 spawnKinematics 直接调用一致；另起一个同种子的会话，经同样操作后实例与物理状态完全相同。
//   C  幂等：对已切开的挂点再次 Slash，Part_Instance 集合与数量不变，不产生 spawned 或 cut 效果，Batch 与物理世界不变。
//
// 生成器：拉杆次数 pulls 决定 Batch_Index（0 为初始 Batch，之后每次拉杆推进一个 Batch，见 pullAndSettle）。
// 命中折线沿用 genRecut：两端点位于目标挂点躯干中心 x ±50，只命中该挂点，长度不少于 100。
// ============================================================================

/** 拉杆次数上限，使 Batch_Index 覆盖 0 至 4。 */
const MAX_PULLS = 4;

const genCut = g.record({
  seed: g.int(0, 0xffffffff),
  board: g.int(0, 2),
  pulls: g.int(0, MAX_PULLS),
  body: g.int(0, 2),
  cut: genRecut,
  recuts: g.array(genRecut, { min: 1, max: 3 }),
});

/** 挂点躯干的 Scene 中心，与 session 的 cutBody 取值一致。 */
function torsoCenterOf(bodyIndex) {
  return { x: HANG_X[bodyIndex], y: HOOK_Y + HANG_TORSO_HIT.cy };
}

/**
 * 经 pullLever 推进 pulls 次，得到 Batch_Index 为 pulls 的 Batch。
 * 每次拉杆都等补间结束，结束后仍处于 operating 且无冷却；新 Batch 的挂点全部未切开。
 */
function operatingWithBatch(seed, board, pulls) {
  const s = freshOperating(seed, board);
  for (let k = 0; k < pulls; k += 1) pullAndSettle(s);
  assert.equal(s.batch.index, pulls, 'Batch_Index 应等于拉杆次数');
  assert.equal(s.batch.seed, batchSeedOf(seed, pulls), 'Batch_Seed 应由 Session_Seed 与 Batch_Index 推导');
  assert.equal(s.hoist.active, false, '补间结束后不应仍处于冷却中');
  assert.ok(s.batch.bodies.every((b) => b.cut === false), '新 Batch 的挂点应全部未切开');
  return s;
}

// Feature: clocktower-lab-game, Property 15: 切开生成且幂等
// **Validates: Requirements 12.5, 20.1**
test('Property 15 (A): 切开未切开的挂点时，每个 Part_Distribution 部件生成一个 origin 为 spare 的 Loose_Part', () => {
  const covered = { laterBatch: 0 };
  forAll(
    genCut,
    (c) => {
      const s = operatingWithBatch(c.seed, c.board, c.pulls);
      const expectedIds = [...s.batch.bodies[c.body].partIds].sort();
      assert.equal(new Set(expectedIds).size, expectedIds.length, 'Part_Distribution 内 partId 应互不相同');
      const iidsBefore = new Set(s.parts.keys());
      const polyline = recutPolyline(s.batch, c.body, c.cut);
      const { long, hit } = referenceHits(s.batch, polyline);
      assert.ok(long && hit[c.body], '前提：这一刀应切开目标挂点');
      assert.ok(!hit.some((h, i) => h && i !== c.body), '前提：这一刀只命中目标挂点');

      const effects = slash(s, polyline);

      assert.equal(s.batch.bodies[c.body].cut, true, '目标挂点应被标记为已切开');
      assert.deepStrictEqual(iidsOf(effects, 'evicted'), [], '本用例不应触发 Loose_Part 淘汰');
      const created = iidsOf(effects, 'spawned');
      assert.equal(created.length, expectedIds.length, 'spare 数量应等于 Part_Distribution 的部件数');
      const added = [...s.parts.keys()].filter((iid) => !iidsBefore.has(iid));
      assert.deepStrictEqual([...added].sort(), [...created].sort(), '新增的 Part_Instance 应与 spawned 效果一致');

      const bodyIids = new Set(s.world.bodies.map((b) => b.iid));
      for (const iid of created) {
        const inst = s.parts.get(iid);
        assert.equal(inst.origin, 'spare', `${iid} 的 Origin 应为 spare`);
        assert.equal(inst.state, 'loose', `${iid} 应为 Loose_Part`);
        assert.ok(bodyIids.has(iid), `${iid} 应进入物理世界`);
      }
      assert.deepStrictEqual(
        created.map((iid) => s.parts.get(iid).partId).sort(),
        expectedIds,
        'spare 的 partId 集合应与 Part_Distribution 一致',
      );
      if (c.pulls > 0) covered.laterBatch += 1;
    },
    { runs: RUNS },
  );
  assertCoverage(covered, MIN_COVERED_RUNS);
});

// Feature: clocktower-lab-game, Property 15: 切开生成且幂等
// **Validates: Requirements 12.5, 20.1**
test('Property 15 (B): Attribute 与初速度、角速度由 Batch_Seed、挂点序号和 partId 确定', () => {
  const attributes = new Set();
  forAll(
    genCut,
    (c) => {
      const s = operatingWithBatch(c.seed, c.board, c.pulls);
      const polyline = recutPolyline(s.batch, c.body, c.cut);
      const batchSeed = s.batch.seed;
      const center = torsoCenterOf(c.body);

      const effects = slash(s, polyline);

      // 同种子、同序号的另一个会话，经同样操作后应得到完全相同的实例与物理状态。
      const mirror = operatingWithBatch(c.seed, c.board, c.pulls);
      slash(mirror, polyline);
      assert.deepStrictEqual(partsOf(mirror), partsOf(s), '同种子的会话应得到相同的 Part_Instance');
      assert.deepStrictEqual(mirror.world.bodies, s.world.bodies, '同种子的会话应得到相同的物理状态');

      for (const iid of iidsOf(effects, 'spawned')) {
        const inst = s.parts.get(iid);
        const body = s.world.bodies.find((b) => b.iid === iid);
        assert.ok(body, `${iid} 应在物理世界中`);

        const attribute = rollAttribute(batchSeed, c.body, inst.partId, ATTRIBUTE_WEIGHTS);
        assert.equal(inst.attribute, attribute, `${inst.partId} 的 Attribute 应与 rollAttribute 直接调用的结果一致`);

        const kin = spawnKinematics(batchSeed, c.body, inst.partId, center);
        assert.deepStrictEqual(
          { x: body.x, y: body.y, vx: body.vx, vy: body.vy, angle: body.angle, av: body.av },
          kin,
          `${inst.partId} 的初始位姿与速度应与 spawnKinematics 直接调用的结果一致`,
        );
        attributes.add(inst.attribute);
      }
    },
    { runs: RUNS },
  );
  assert.ok(attributes.size >= 3, `覆盖到的 Attribute 只有 ${attributes.size} 种，生成器覆盖不足`);
});

// Feature: clocktower-lab-game, Property 15: 切开生成且幂等
// **Validates: Requirements 12.6**
test('Property 15 (C): 对已切开的挂点再次 Slash，Part_Instance 集合与数量不变且不生成新的 Loose_Part', () => {
  const covered = { repeated: 0 };
  forAll(
    genCut,
    (c) => {
      const s = operatingWithBatch(c.seed, c.board, c.pulls);
      slash(s, recutPolyline(s.batch, c.body, c.cut));
      assert.equal(s.batch.bodies[c.body].cut, true, '前提：第一刀应切开目标挂点');
      const idsAfterCut = [...s.parts.keys()].sort();
      const partsBefore = partsOf(s);
      const bodiesBefore = structuredClone(s.world.bodies);
      const batchBefore = structuredClone(s.batch);

      for (const line of c.recuts) {
        const again = recutPolyline(s.batch, c.body, line);
        const { long, hit } = referenceHits(s.batch, again);
        assert.ok(long && hit[c.body], '前提：该刀会命中目标挂点');
        const effects = slash(s, again);
        assert.equal(iidsOf(effects, 'spawned').length, 0, '已切开的挂点不应生成新的 Loose_Part');
        assert.equal(effects.some((e) => e.type === 'cut'), false, '已切开的挂点不应再次产生切开效果');
        assert.deepStrictEqual([...s.parts.keys()].sort(), idsAfterCut, 'Part_Instance 集合不应变化');
        assert.equal(s.parts.size, idsAfterCut.length, 'Part_Instance 数量不应变化');
      }

      assert.deepStrictEqual(partsOf(s), partsBefore, '再次 Slash 不应改变任何 Part_Instance');
      assert.deepStrictEqual(s.world.bodies, bodiesBefore, '再次 Slash 不应改变物理世界');
      assert.deepStrictEqual(s.batch, batchBefore, '再次 Slash 不应改变 Batch');
      if (c.recuts.length >= 2) covered.repeated += 1;
    },
    { runs: RUNS },
  );
  assertCoverage(covered, MIN_COVERED_RUNS);
});

// ============================================================================
// Property 21：实例身份不变（需求 14.12，并支撑 15.6）
//
// genIdentityPlan 的操作与 genPlan 同类（切开、移动、取罐、拉杆、推进时间），并增加拉链拖动与皮瓣开合，
// 使 Body_Open 会开会关；放下点偏向病人身体，使病人部件与散件都会经过 held、placed、jarred 等状态。
// identityRecorder 在每条命令返回后检查四项：
//   1. 每个存活实例（s.parts 中的 Loose / Held / Placed，s.jars 中的 Jarred）的 partId、attribute、origin
//      与首次出现时完全相同；
//   2. iid 在会话内唯一：新出现的 iid 从未出现过，消失的 iid 不会再次出现；
//   3. 存活集合只因淘汰而减少：消失的 iid 必须列在本条命令的 evicted effect 中；
//   4. s.parts 的键等于实例 iid；jarred 实例只在 s.jars 中，其余状态只在 s.parts 中。
// 另有三个示例：散件与病人原装部件的往返中 iid 与身份字段不变；一个真正触发 Loose_Part 淘汰的会话，
// 确认淘汰之后的存活实例身份仍然不变。
// ============================================================================

/** 覆盖度统计的状态转换，覆盖 loose、held、placed、jarred 之间的主要路径。 */
const IDENTITY_TRANSITIONS = [
  'loose->held',
  'held->loose',
  'held->placed',
  'placed->held',
  'held->jarred',
  'jarred->loose',
];
/** 病人身体内部的一点（Body_Space），位于 outerD 轮廓之内。 */
const BODY_INTERIOR = Object.freeze({ x: 280, y: 300 });
const OPEN_PLAN = Object.freeze({ mode: 'open', progress: 1, flaps: [true, true, true, true] });
/** 淘汰示例最多切开并拉杆的轮数。每轮约新增 24 个部件，3 轮通常已超过 Loose_Part_Cap，留余量以防随机性。 */
const MAX_EVICTION_ROUNDS = 8;
const OUTER_POLYGON = flattenPath(OUTER_D);

const genSlashOp = g.record({ kind: g.pick(['slash']), body: g.int(0, 2) });
const genTakeOp = g.record({ kind: g.pick(['take']), pick: g.float(0, 1) });
const genTickOp = g.record({ kind: g.pick(['tick']), n: g.int(1, 90) });
const genPullOp = g.record({ kind: g.pick(['pull']) });
const genZipOp = g.record({ kind: g.pick(['zip']), progress: g.float(-0.2, 1.2) });
const genFlapOp = g.record({ kind: g.pick(['flap']), key: g.pick(FLAP_KEYS) });

/**
 * 躯干区域内的 Body_Space 点，约 86% 落在 outerD 轮廓之内（已用 20000 个样本核对）。
 * 换算到 Scene 后作为放下点，使 held → placed 路径有足够覆盖；其余 14% 落在轮廓外，覆盖"轮廓外松手"。
 */
const torsoPoint = g.point({ minX: 200, maxX: 360, minY: 200, maxY: 600 });
const genTorsoScene = (rand) => bodyToScene(BODY_TRANSFORM, torsoPoint(rand));

/**
 * Property 21 专用的移动。放下点有三分之二来自躯干区域，松手去向中世界与标本罐各占一定比例，
 * 使 held → placed 与 placed → held 路径有足够的覆盖（genMove 的放下点落在身体内的概率太低）。
 */
const genIdentityMove = g.record({
  kind: g.pick(['move']),
  pick: g.float(0, 1),
  at: g.oneOf(genTorsoScene, genTorsoScene, g.point(TOP_BOX)),
  rot: g.int(0, 5),
  drop: g.pick(['world', 'world', 'world', 'jars', 'hold']),
});

/**
 * 单步操作。切开与移动的权重较高，使 Loose_Part 与病人部件更常被抓起、放下；
 * 拉链拖动的目标可超出 [0, 1]，由投影钳制；皮瓣操作可在拉链未全开时出现，检验合上后身份仍不变。
 */
const genIdentityOp = g.oneOf(
  genSlashOp,
  genSlashOp,
  genIdentityMove,
  genIdentityMove,
  genIdentityMove,
  genIdentityMove,
  genIdentityMove,
  genTakeOp,
  genTickOp,
  genPullOp,
  genZipOp,
  genFlapOp,
);

const genIdentityPlan = g.record({
  seed: g.int(0, 0xffffffff),
  board: g.int(0, 2),
  // open 占 3/5，之后的拉链与皮瓣操作仍会反复开合。
  mode: g.pick(['closed', 'partial', 'open', 'open', 'open']),
  progress: g.float(0.1, 0.9),
  // 2/3 的计划以四片皮瓣全开开始，与 open 模式合起来，计划开始时 Body_Open 约为 3/5 × 2/3 = 0.4；其余保持随机开合。
  flaps: g.oneOf(
    () => [true, true, true, true],
    () => [true, true, true, true],
    g.array(g.bool(), { min: 4, max: 4 }),
  ),
  ops: g.array(genIdentityOp, { min: 0, max: 16 }),
  tail: g.record({ hold: g.bool(), pick: g.float(0, 1), at: g.point(BODY_BOX) }),
});

/** 不拉开拉链、不执行任何操作的计划，供需要干净会话的示例使用。 */
function closedPlan(seed, board) {
  return {
    seed,
    board,
    mode: 'closed',
    progress: 0.5,
    flaps: [false, false, false, false],
    ops: [],
    tail: { hold: false, pick: 0, at: { x: 0, y: 0 } },
  };
}

/** 实例的身份字段。state、placed、held、spawnSeq 等随状态变化的字段不计入。 */
const identityOf = (inst) => ({
  iid: inst.iid,
  partId: inst.partId,
  attribute: inst.attribute,
  origin: inst.origin,
});

/** 按 iid 找到存活实例：Loose / Held / Placed 在 s.parts 中，Jarred 在 s.jars 中；不存在时返回 null。 */
function locatePart(s, iid) {
  return s.parts.get(iid) ?? s.jars.find((inst) => inst.iid === iid) ?? null;
}

/** 断言实例仍然存在、处于指定状态，且身份字段与记录的 identity 完全相同。 */
function expectIdentityAt(s, iid, identity, state) {
  const inst = locatePart(s, iid);
  assert.ok(inst, `${iid} 应仍然存在`);
  assert.equal(inst.state, state, `${iid} 的状态应为 ${state}`);
  assert.deepStrictEqual(identityOf(inst), identity, `${iid} 在 ${state} 时身份字段发生变化`);
}

/** 会话中全部存活实例，以 iid 为键：s.parts（Loose / Held / Placed）与 s.jars（Jarred）。 */
function liveInstances(s) {
  const live = new Map();
  for (const [key, inst] of s.parts) {
    assert.equal(key, inst.iid, `s.parts 的键 ${key} 与实例 iid ${inst.iid} 不一致`);
    assert.notEqual(inst.state, 'jarred', `${inst.iid} 处于 jarred 却仍在 s.parts 中`);
    live.set(inst.iid, inst);
  }
  for (const inst of s.jars) {
    assert.equal(inst.state, 'jarred', `${inst.iid} 位于标本罐中，状态却是 ${inst.state}`);
    assert.ok(!live.has(inst.iid), `${inst.iid} 同时出现在 s.parts 与 s.jars 中`);
    live.set(inst.iid, inst);
  }
  return live;
}

/**
 * Property 21 的观察器。每条命令返回后调用 observe(s, effects)，检查上文四项性质，
 * 并记录观察到的状态转换与淘汰次数。每个会话使用一个新的 recorder。
 * 失败时抛出的断言信息包含 iid 与字段名，便于定位。
 */
function identityRecorder() {
  const ledger = new Map(); // iid → 首次出现时的身份字段
  let lastLive = new Map(); // iid → 上一次观察到的 state
  let lastCounter = 0;
  const transitions = new Set();
  const seen = { evicted: 0 };

  function observe(s, effects) {
    assert.ok(s.iidCounter >= lastCounter, 'iidCounter 不应减少');
    lastCounter = s.iidCounter;

    const live = liveInstances(s);
    const evicted = new Set(iidsOf(effects, 'evicted'));
    seen.evicted += evicted.size;
    for (const iid of evicted) assert.ok(!live.has(iid), `被淘汰的 ${iid} 仍然存在`);
    for (const iid of lastLive.keys()) {
      if (!live.has(iid)) assert.ok(evicted.has(iid), `${iid} 从会话中消失，但本条命令没有淘汰它`);
    }

    const nextLive = new Map();
    for (const [iid, inst] of live) {
      const prevState = lastLive.get(iid);
      const first = ledger.get(iid);
      if (first === undefined) {
        ledger.set(iid, identityOf(inst));
      } else {
        assert.ok(prevState !== undefined, `${iid} 消失后重新出现，iid 不唯一`);
        const now = identityOf(inst);
        if (now.partId !== first.partId || now.attribute !== first.attribute || now.origin !== first.origin) {
          assert.fail(
            `${iid} 的身份字段被改写：首次出现为 ${JSON.stringify(first)}，现在为 ${JSON.stringify(now)}`,
          );
        }
      }
      if (prevState !== undefined && prevState !== inst.state) {
        transitions.add(`${prevState}->${inst.state}`);
      }
      nextLive.set(iid, inst.state);
    }
    lastLive = nextLive;
  }

  return { observe, transitions, seen };
}

// Feature: clocktower-lab-game, Property 21: 实例身份不变
// **Validates: Requirements 14.12**
test('Property 21: 实例身份不变', () => {
  const covered = Object.fromEntries(IDENTITY_TRANSITIONS.map((t) => [t, 0]));
  forAll(
    genIdentityPlan,
    (plan) => {
      const rec = identityRecorder();
      const s = runPlan(plan, undefined, rec.observe);
      assert.ok(
        s.phase === 'operating' || s.phase === 'sewn',
        `操作序列不应把阶段推进到 ${s.phase}（拉链操作只会在 operating 与 sewn 之间切换）`,
      );
      for (const t of IDENTITY_TRANSITIONS) {
        if (rec.transitions.has(t)) covered[t] += 1;
      }
    },
    { runs: RUNS },
  );
  assertCoverage(covered, MIN_COVERED_RUNS);
});

// **Validates: Requirements 14.12, 15.6**
test('示例：散件经 loose → held → placed → held → jarred → 取出的往返中，iid 与身份字段全程不变', () => {
  const rec = identityRecorder();
  const s = runPlan(closedPlan(2026, 1), undefined, rec.observe);
  slashBody(s, 1, rec.observe);
  const spare = graspable(s)[0];
  assert.ok(spare && spare.origin === 'spare', '前提：切开挂点后应有 spare Loose_Part');
  assert.ok(pointInPolygon(BODY_INTERIOR, OUTER_POLYGON), '前提：BODY_INTERIOR 应位于病人轮廓内');
  const { iid } = spare;
  const identity = identityOf(spare);
  const inBody = bodyToScene(BODY_TRANSFORM, BODY_INTERIOR);

  openPatient(s, OPEN_PLAN, rec.observe);
  expectIdentityAt(s, iid, identity, 'loose');
  rec.observe(s, grab(s, iid, centerOf(s, spare)));
  expectIdentityAt(s, iid, identity, 'held');
  rec.observe(s, release(s, inBody, 0, 'world'));
  expectIdentityAt(s, iid, identity, 'placed');
  rec.observe(s, grab(s, iid, inBody));
  expectIdentityAt(s, iid, identity, 'held');
  rec.observe(s, release(s, inBody, 0, 'jars'));
  expectIdentityAt(s, iid, identity, 'jarred');
  assert.ok(s.jars.some((inst) => inst.iid === iid), '标本罐中应保存该实例');
  rec.observe(s, takeFromJar(s, iid));
  expectIdentityAt(s, iid, identity, 'loose');
  assert.ok(s.world.bodies.some((b) => b.iid === iid), '取出后应回到物理世界');

  for (const t of ['loose->held', 'held->placed', 'placed->held', 'held->jarred', 'jarred->loose']) {
    assert.ok(rec.transitions.has(t), `往返中应观察到 ${t}`);
  }
});

// **Validates: Requirements 14.12, 15.6**
test('示例：病人原装部件经标本罐往返后仍是同一实例，origin 仍为 patient:<runId>', () => {
  const rec = identityRecorder();
  const s = runPlan(closedPlan(2026, 1), undefined, rec.observe);
  openPatient(s, OPEN_PLAN, rec.observe);
  const original = graspable(s)[0];
  assert.ok(original && original.state === 'placed', '前提：开腹后应可抓取病人原装部件');
  assert.equal(original.origin, `patient:${s.runId}`, '前提：病人原装部件的 origin 为 patient:<runId>');
  const { iid } = original;
  const identity = identityOf(original);
  const inBody = bodyToScene(BODY_TRANSFORM, BODY_INTERIOR);

  rec.observe(s, grab(s, iid, inBody));
  expectIdentityAt(s, iid, identity, 'held');
  rec.observe(s, release(s, inBody, 0, 'jars'));
  expectIdentityAt(s, iid, identity, 'jarred');
  rec.observe(s, takeFromJar(s, iid));
  expectIdentityAt(s, iid, identity, 'loose');
  assert.equal(locatePart(s, iid).origin, `patient:${s.runId}`, '取出后仍应是 Original_Instance');
});

// **Validates: Requirements 14.12, 19.1**
test('示例：Loose_Part 被淘汰时，其余实例的身份字段不变，被淘汰的 iid 不再出现', () => {
  const rec = identityRecorder();
  const s = runPlan(closedPlan(2026, 0), undefined, rec.observe);
  for (let round = 0; round < MAX_EVICTION_ROUNDS && rec.seen.evicted === 0; round += 1) {
    for (let body = 0; body < 3; body += 1) slashBody(s, body, rec.observe);
    pullAndSettle(s, rec.observe);
  }
  assert.ok(rec.seen.evicted > 0, `${MAX_EVICTION_ROUNDS} 轮切开与拉杆内未触发 Loose_Part 淘汰，示例失去意义`);
});

// ============================================================================
// 9.15 部件命令单元测试（需求 14.4、14.5、14.6、14.7、14.8、15.1、15.2）
//
// 每个场景一个 test。所有状态变化都通过公开命令完成：openPatient（内部由 dragZipper 与 toggleFlap 完成）、
// slash、grab、moveHeld、rotateHeld、release。松手落点的 dropZone 由 dropZoneAt 依据 SPECIMEN_JARS_RECT 判定，
// 与输入层的做法一致。浮点比较使用 EPS 容差。
// ============================================================================

/** 浮点比较容差。 */
const EPS = 1e-9;

/** 标本罐矩形的中心（Scene 坐标），位于 Left_Panel 的罐口区域内。 */
const JAR_MOUTH = Object.freeze({
  x: (SPECIMEN_JARS_RECT.x0 + SPECIMEN_JARS_RECT.x1) / 2,
  y: (SPECIMEN_JARS_RECT.y0 + SPECIMEN_JARS_RECT.y1) / 2,
});

/** 病人轮廓内的一点（Scene 坐标），由 BODY_INTERIOR 经 Body_Transform 换算。 */
const BODY_SCENE_INTERIOR = bodyToScene(BODY_TRANSFORM, BODY_INTERIOR);

/** 病人上方、标本罐之外的一点（Scene 坐标），松手后应转为 Loose_Part。 */
const OUTSIDE_SCENE = Object.freeze({ x: 480, y: 200 });

/** 与输入层一致：松手点落在 SPECIMEN_JARS_RECT 内时 dropZone 为 'jars'，否则为 'world'。 */
function dropZoneAt(pt) {
  const r = SPECIMEN_JARS_RECT;
  const inside = pt.x >= r.x0 && pt.x <= r.x1 && pt.y >= r.y0 && pt.y <= r.y1;
  return inside ? 'jars' : 'world';
}

/** effects 中的 toast 文案，按出现顺序排列。 */
function toastsOf(effects) {
  return effects.filter((e) => e.type === 'toast').map((e) => e.text);
}

/** 按 iid 排序后的第一个 Loose_Part，没有则返回 null。 */
function firstLoose(s) {
  return [...s.parts.values()].filter((inst) => inst.state === 'loose').sort(byIid)[0] ?? null;
}

/** 断言两个数的差不超过 EPS。 */
function assertClose(actual, expected, label) {
  assert.ok(Math.abs(actual - expected) <= EPS, `${label}：期望 ${expected}，实际 ${actual}`);
}

/** 断言两个点的 x、y 分量分别在 EPS 内相等。 */
function assertPointClose(actual, expected, label) {
  assertClose(actual.x, expected.x, `${label}.x`);
  assertClose(actual.y, expected.y, `${label}.y`);
}

/** 有向角度差，结果位于 (−180, 180]，用于比较 rotateHeld 前后的角度变化。 */
function signedDelta(from, to) {
  const d = normDeg(to - from);
  return d > 180 ? d - 360 : d;
}

/**
 * 按 SVG rotate(deg) 的约定旋转一点：y 轴向下，正角度在屏幕上为顺时针。
 * 设计文档中 Held_Part 的 transform 使用同一约定，因此 held.angle 的正方向与之对应。
 */
function svgRotate(deg, p) {
  const r = (deg * Math.PI) / 180;
  return { x: p.x * Math.cos(r) - p.y * Math.sin(r), y: p.x * Math.sin(r) + p.y * Math.cos(r) };
}

// **Validates: Requirements 15.1**
test('标本罐未满时松手于罐口：Held_Part 转为 jarred 并存入 s.jars，iid 与身份字段不变', () => {
  const s = freshOperating(2026, 0);
  openPatient(s, OPEN_PLAN);
  assert.equal(s.jars.length, 0, '前提：标本罐为空');

  const inst = graspable(s)[0];
  const { iid, partId, attribute, origin } = inst;
  grab(s, iid, centerOf(s, inst));
  assert.equal(inst.state, 'held', '前提：抓取后应为 held');

  const effects = release(s, JAR_MOUTH, 0, dropZoneAt(JAR_MOUTH));

  assert.equal(inst.state, 'jarred', '存入后应为 jarred');
  assert.equal(s.jars.length, 1, '标本罐中应有 1 个部件');
  assert.equal(s.jars[0].iid, iid, '存入后的 iid 应不变');
  assert.equal(s.jars[0].partId, partId, '存入后的部件 ID 应不变');
  assert.equal(s.jars[0].attribute, attribute, '存入后的 Attribute 应不变');
  assert.equal(s.jars[0].origin, origin, '存入后的 Origin 应不变');
  assert.equal(s.parts.has(iid), false, 'Jarred_Part 不应再留在 s.parts 中');
  assert.equal(
    s.world.bodies.some((b) => b.iid === iid),
    false,
    'Jarred_Part 不应参与物理模拟',
  );
  assert.deepStrictEqual(toastsOf(effects), [], '存入成功时不应有提示');
});

// **Validates: Requirements 15.2**
test('标本罐已满时松手于罐口：转回 Loose_Part，提示 "The jars are full."，且仍在物理世界中', () => {
  const s = freshOperating(2026, 0);
  openPatient(s, OPEN_PLAN);
  for (let n = 0; n < JAR_CAPACITY; n += 1) {
    const filler = graspable(s)[0];
    grab(s, filler.iid, centerOf(s, filler));
    release(s, JAR_MOUTH, 0, dropZoneAt(JAR_MOUTH));
  }
  assert.equal(s.jars.length, JAR_CAPACITY, `前提：标本罐已填满 ${JAR_CAPACITY} 个部件`);

  const inst = graspable(s)[0];
  const { iid } = inst;
  grab(s, iid, centerOf(s, inst));
  const effects = release(s, JAR_MOUTH, 0, dropZoneAt(JAR_MOUTH));

  assert.deepStrictEqual(toastsOf(effects), ['The jars are full.'], '满罐时应提示 "The jars are full."');
  assert.equal(inst.state, 'loose', '满罐时应转回 Loose_Part');
  assert.equal(s.jars.length, JAR_CAPACITY, '满罐时标本罐数量不应超过容量');
  assert.equal(s.jars.some((j) => j.iid === iid), false, '被拒绝的部件不应进入标本罐');
  const body = s.world.bodies.find((b) => b.iid === iid);
  assert.ok(body, 'Loose_Part 应仍在物理世界中');
  assertPointClose(body, JAR_MOUTH, '转回的 Loose_Part 应位于松手点');
});

// **Validates: Requirements 14.8**
test('病人轮廓内且 Body_Open 关闭时松手：转为 Loose_Part，提示 "Open the patient first."，不成为 Placed_Part', () => {
  const s = freshOperating(2026, 0);
  slashBody(s, 0);
  const inst = firstLoose(s);
  assert.ok(inst, '前提：切开挂点后应有 spare Loose_Part');
  grab(s, inst.iid, centerOf(s, inst));

  assert.equal(isBodyOpen(s), false, '前提：Body_Open 关闭');
  assert.equal(
    pointInPolygon(sceneToBody(BODY_TRANSFORM, BODY_SCENE_INTERIOR), OUTER_POLYGON),
    true,
    '前提：松手点位于病人轮廓内',
  );

  const effects = release(s, BODY_SCENE_INTERIOR, 0, dropZoneAt(BODY_SCENE_INTERIOR));

  assert.deepStrictEqual(toastsOf(effects), ['Open the patient first.'], '应提示 "Open the patient first."');
  assert.equal(inst.state, 'loose', '应转为 Loose_Part');
  assert.equal(inst.placed, null, '不应记录 Body_Space 位姿，即不成为 Placed_Part');
  assert.ok(
    s.world.bodies.some((b) => b.iid === inst.iid),
    'Loose_Part 应在物理世界中',
  );
});

// **Validates: Requirements 14.7**
test('Body_Open 打开时松手于病人轮廓内：转为 Placed_Part，记录的 Body_Space 位置与角度经 Body_Transform 还原为松手点（容差 1e-9）', () => {
  const s = freshOperating(2026, 0);
  openPatient(s, OPEN_PLAN);
  slashBody(s, 0);
  const inst = firstLoose(s);
  assert.ok(inst, '前提：切开挂点后应有 spare Loose_Part');
  grab(s, inst.iid, centerOf(s, inst));
  rotateHeld(s, 1);
  const heldAngle = heldOf(s).held.angle;

  assert.equal(isBodyOpen(s), true, '前提：Body_Open 打开');
  assert.equal(
    pointInPolygon(sceneToBody(BODY_TRANSFORM, BODY_SCENE_INTERIOR), OUTER_POLYGON),
    true,
    '前提：松手点位于病人轮廓内',
  );

  const effects = release(s, BODY_SCENE_INTERIOR, 0, dropZoneAt(BODY_SCENE_INTERIOR));

  assert.deepStrictEqual(toastsOf(effects), [], 'Body_Open 打开时不应有提示');
  assert.equal(inst.state, 'placed', '应转为 Placed_Part');
  assert.equal(heldOf(s), null, '松手后不应再有 Held_Part');
  assert.equal(
    s.world.bodies.some((b) => b.iid === inst.iid),
    false,
    'Placed_Part 不应留在物理世界中',
  );
  assertPointClose(inst.placed, sceneToBody(BODY_TRANSFORM, BODY_SCENE_INTERIOR), 'Body_Space 中心点');
  assertPointClose(bodyToScene(BODY_TRANSFORM, inst.placed), BODY_SCENE_INTERIOR, '换回 Scene 后的中心点');
  assertClose(
    signedDelta(bodyAngleToScene(BODY_TRANSFORM, inst.placed.angle), heldAngle),
    0,
    '角度经 Body_Transform 换回后与松手时的角度一致',
  );
});

// **Validates: Requirements 14.4, 14.5**
test('rotateHeld 两次（每次一步）：正向累计 +30°，反向累计 −30°；正向一步在 SVG 约定下为屏幕顺时针', () => {
  const s = freshOperating(2026, 0);
  slashBody(s, 0);
  const inst = firstLoose(s);
  assert.ok(inst, '前提：切开挂点后应有 spare Loose_Part');
  grab(s, inst.iid, centerOf(s, inst));
  const start = heldOf(s).held.angle;

  rotateHeld(s, 1);
  const oneStep = signedDelta(start, heldOf(s).held.angle);
  assertClose(oneStep, ROTATE_STEP_DEG, '正向一步的角度变化');
  const dir = svgRotate(oneStep, { x: 1, y: 0 });
  assert.ok(dir.y > 0, '正向一步应使 +x 方向转向 +y（SVG 中 y 向下，即屏幕顺时针）');

  rotateHeld(s, 1);
  const forward = heldOf(s).held.angle;
  assertClose(signedDelta(start, forward), 2 * ROTATE_STEP_DEG, '正向两步的累计变化');

  rotateHeld(s, -1);
  rotateHeld(s, -1);
  const backward = heldOf(s).held.angle;
  assertClose(signedDelta(forward, backward), -2 * ROTATE_STEP_DEG, '反向两步的累计变化');
});

// **Validates: Requirements 14.6**
test('松手于病人轮廓与标本罐之外：转为 Loose_Part，速度由 throwVelocity 计算，非零且不超过 THROW_MAX_SPEED', () => {
  const s = freshOperating(2026, 0);
  slashBody(s, 0);
  const inst = firstLoose(s);
  assert.ok(inst, '前提：切开挂点后应有 spare Loose_Part');
  grab(s, inst.iid, centerOf(s, inst));

  assert.equal(dropZoneAt(OUTSIDE_SCENE), 'world', '前提：松手点不在标本罐内');
  assert.equal(
    pointInPolygon(sceneToBody(BODY_TRANSFORM, OUTSIDE_SCENE), OUTER_POLYGON),
    false,
    '前提：松手点不在病人轮廓内',
  );

  // 每 16 毫秒沿 x 轴正向移动 30 个 Scene 单位，最后一个样本即松手点。
  // 首末样本相距 150 单位、间隔 80 毫秒，换算约 1875 单位/秒，超过上限，应被截断为 THROW_MAX_SPEED。
  const samples = [];
  for (let k = 0; k < 6; k += 1) {
    const pt = { x: OUTSIDE_SCENE.x - 150 + 30 * k, y: OUTSIDE_SCENE.y };
    const t = 16 * (k + 1);
    samples.push({ t, x: pt.x, y: pt.y });
    moveHeld(s, pt, t);
  }
  const releaseT = samples[samples.length - 1].t;

  const effects = release(s, OUTSIDE_SCENE, releaseT, dropZoneAt(OUTSIDE_SCENE));

  assert.deepStrictEqual(toastsOf(effects), [], '松手于区域之外不应有提示');
  assert.equal(inst.state, 'loose', '应转为 Loose_Part');
  const body = s.world.bodies.find((b) => b.iid === inst.iid);
  assert.ok(body, 'Loose_Part 应在物理世界中');
  assertPointClose(body, OUTSIDE_SCENE, '落点');

  const expected = throwVelocity(samples, releaseT);
  assertClose(expected.vx, THROW_MAX_SPEED, '样本的 throwVelocity 应被上限截断（前提）');
  assertClose(body.vx, expected.vx, '物理世界中的 vx 应等于 throwVelocity 的结果');
  assertClose(body.vy, expected.vy, '物理世界中的 vy 应等于 throwVelocity 的结果');
  const speed = Math.hypot(body.vx, body.vy);
  assert.ok(speed > 0, '速度应非零');
  assert.ok(speed <= THROW_MAX_SPEED + EPS, `速度不应超过 THROW_MAX_SPEED（${THROW_MAX_SPEED}）`);
  assert.ok(body.vx > 0, '速度方向应与鼠标移动方向（+x）一致');
});
