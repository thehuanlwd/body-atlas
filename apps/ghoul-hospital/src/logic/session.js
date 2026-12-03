// Session 会话模型：会话状态、阶段计时器、阶段进入副作用与公开命令（需求 3、5.4、6.4、6.5、7、8.1、9.3、9.4、10.2、10.9、23.5）。
// 依据 .kiro/specs/clocktower-lab-game/design.md 的「游戏阶段状态机」「进入阶段副作用」「会话状态」三节。
// 纯 ES Module：不访问 DOM、网络或本地存储，不调用随机数源。时间只通过 tick(s, dt) 传入，随机量只来自 rng.js。
//
// 结构约定：
// - 会话是普通对象。命令原地修改它，并返回本次产生的 effects 数组，UI 据此播放音效、切换浮层。
// - 阶段转换统一经过 fire()：先调用 transition()，成功后推入 phase effect，再执行 enterPhase() 中的副作用。
// - 后续任务在本文件内追加，接入点用 "== 9.x 接入点 ==" 标出。

import {
  ACTIVATION_S,
  ARRIVAL_S,
  ATTRIBUTE_WEIGHTS,
  BODY_TRANSFORM,
  BOARD_SIZE,
  BOUNDS,
  ECTO_DRAIN_RATE,
  ECTO_MAX,
  EVICT_FADE_S,
  FADE_S,
  HANG_TORSO_HIT,
  HANG_X,
  HOIST_COST,
  HOIST_DOWN_S,
  HOIST_LIFT,
  HOIST_UP_S,
  HOOK_Y,
  JAR_CAPACITY,
  JAR_EXIT_POINT,
  LOOSE_PART_CAP,
  MAX_DISTANCE,
  MAX_ROTATION,
  MIN_SLASH_LENGTH,
  PARTS_PER_BODY_RANGE,
  PENALTY_RATE,
  PERFECT_DETENT_DEG,
  PLACED_ROTATE_STEP_DEG,
  ROTATE_STEP_DEG,
  SATISFACTION_WEIGHTS,
  STARTING_COINS,
  THROW_WINDOW_MS,
  TIP_RATE,
} from '../config.js';
import { LOCKED_PHASES, transition } from './phase.js';
import { selectBoard } from './jobs.js';
import { evaluate } from './evaluator.js';
import { addBody, createWorld, removeBody, step } from './physics.js';
import { balanceOf, coinEvent, stepEcto, throwVelocity } from './economy.js';
import { distributeBatch, hoistTween, rollAttribute, spawnKinematics } from './spares.js';
import { batchSeedOf, deriveSeed } from './rng.js';
import { angleDiff, snapPose } from './snap.js';
import { selectEvictions } from './loose-cap.js';
import { flattenPath, pointInPolygon, polylineLength, segmentIntersectsRect } from './geometry.js';
import { jarPut, jarTake } from './jars.js';
import { LIMB_IDS, limbOf } from './limbs.js';
import { pickReview } from './text.js';
import { bodyAngleToScene, normDeg, sceneAngleToBody, sceneToBody } from './transform.js';
import { progressFromPoint } from './zipper.js';

/**
 * @typedef {'Common'|'Withered'|'Cursed'|'Cracked'|'Spectral'} Attribute
 * @typedef {{x: number, y: number, angle: number}} Pose  Body_Space 中心点与角度（度），或 Scene 位姿，由所在字段说明
 *
 * @typedef {Object} PartInstance
 * @property {string} iid            'i' + 6 位零填充序号，创建后不变
 * @property {string} partId         不变
 * @property {Attribute} attribute   不变
 * @property {string} origin         'patient:<runId>' 或 'spare'，不变
 * @property {number} crackSeed      Cracked 缺口种子，不变；Common 部件固定为 0
 * @property {number} spawnSeq       成为 Loose_Part 时分配的生成顺序号；Placed 与 Jarred 不使用
 * @property {'loose'|'held'|'placed'|'jarred'} state
 * @property {Pose|null} placed      state 为 placed 时的 Body_Space 位姿
 * @property {Pose|null} held        state 为 held 时的 Scene 位姿
 *
 * @typedef {Object} Batch
 * @property {number} index          Batch_Index
 * @property {number} seed           Batch_Seed
 * @property {{partIds: string[], cut: boolean, spawn: 'nothing'|'spawned', x: number, y: number}[]} bodies
 *   每具 Hanging_Body。spawn 初始为 'nothing'，切开并生成 spare 部件后由 9.4 改为 'spawned'。x、y 为挂点
 *
 * @typedef {Object} Session
 * @property {string} phase            当前 Game_Phase，取值见 phase.js 的 PHASES
 * @property {object} cfg              resolveConfig() 的结果，全部可调常量
 * @property {number} seed             Session_Seed，uint32，由调用方生成
 * @property {'male'} gender           Patient_Gender。9.1 固定为 male，18.1 接入女性
 * @property {{femalePatients: boolean}} features
 * @property {string[]} partOrder      Body_Part_Set 的规范顺序（male 的 buildPartTable.order）
 * @property {Record<string, Pose>} targets  Target_Pose 表，键集合即 Body_Part_Set
 * @property {Record<string, number>} radii  每个部件 ID 的 Scene 碰撞半径（radiusBody × Body_Transform.s）
 * @property {object[]} catalog        Job 数组（已由调用方校验）
 * @property {object} reviews          Review_Templates，键为星级字符串
 * @property {Record<string, string>} names  部件英文显示名
 * @property {number} boardIndex       Board_Index。进入 board 阶段时已加 1，表示下一次显示使用的序号
 * @property {object[]} boardJobs      当前 Job_Board 的卡片
 * @property {number} runId            当前 Job_Run_Id。尚未接单时为 -1，第一次接单后为 0
 * @property {object|null} currentJob  当前接诊的 Job，board 阶段清空
 * @property {number} zipper           Zipper_Progress，[0, 1]
 * @property {boolean} zipperDrag      玩家是否正按住拉头。grabZipper 置为 true，releaseZipper 置为 false
 * @property {{chestL: boolean, chestR: boolean, bellyL: boolean, bellyR: boolean}} flaps
 *   Major_Flap 开合状态，true 表示翻开
 * @property {{rArm: boolean, lArm: boolean, rLeg: boolean, lLeg: boolean}} limbOpen
 *   四肢肌肉是否已解开，true 表示该肢体的骨骼可以抓取与放置。肢体不需要拉链，离开 operating 阶段时全部合上
 * @property {number} ecto             Ecto_Level
 * @property {Map<string, PartInstance>} parts  全部 Part_Instance，键为 iid（不含 Jarred，Jarred 在 jars 中）
 * @property {PartInstance[]} jars     Specimen_Jars，按存入顺序
 * @property {object} world            Physics_Engine 世界。其 bodies 即全部 Loose_Part，不另存列表
 * @property {{active: boolean, t: number, oldBatch: Batch|null, newBatch: Batch|null}} hoist
 * @property {Batch} batch             当前 Batch。吊装补间进行中仍为旧 Batch，补间结束时替换为 hoist.newBatch
 * @property {number} batchIndex       Batch_Index，最近一次生成的 Batch 序号。拉杆时加 1，因此吊装中可能比 batch.index 大 1
 * @property {{kind: string, amount: number}[]} coinEvents  金币事件历史
 * @property {number} coins            Coin_Balance，恒等于 balanceOf(startingCoins, coinEvents)
 * @property {{name: 'arrival'|'activation'|'fade', t: number}|null} phaseTimer  阶段计时器，t 为剩余秒数
 * @property {boolean} fadeDone        fading 计时结束后为 true，UI 据此显示失败卡片
 * @property {Map<string, number>} evictFades  被淘汰部件的剩余淡出秒数，键为 iid
 * @property {{iid: string, partId: string, x: number, y: number, angle: number, attribute: string, original: boolean}[]|null} finalBody
 * @property {number|null} finalEcto   进入 activating 时的 Ecto_Level
 * @property {object|null} evaluation  evaluate() 的输出，外加 review 字段
 * @property {number} payout
 * @property {number} tip
 * @property {number} penalty          本次失败的罚金，正数，显示为 -N
 * @property {{x: number, y: number}[]} outerPolygon  病人轮廓，Body_Space 顶点列表，由 assets.outerD 拍平，用于松手落点判定
 * @property {{t: number, x: number, y: number}[]} throwSamples  Held_Part 最近 THROW_WINDOW_MS 内的指针样本，t 为毫秒，x、y 为 Scene 坐标
 * @property {'hand'|'knife'} tool
 * @property {boolean} muted
 * @property {number} iidCounter       iid 序号，会话内只增不减
 * @property {number} spawnSeqCounter  生成顺序号计数器，会话内只增不减
 */

/**
 * 命令与 tick 返回的 effect。UI 消费这些事件，本模块不直接访问 UI。
 * - {type:'phase', from, to}          阶段转换成功
 * - {type:'sound', name}              name 取 'arrival' | 'zap'（9.4 加入 'slash'）
 * - {type:'evaluation'}               进入 evaluation，结果见 s.evaluation
 * - {type:'fading'}                   进入 fading
 * - {type:'fadeDone'}                 fading 计时结束
 * - {type:'spawned', iids}            新的 Loose_Part 已加入物理世界
 * - {type:'evicted', iids}            Loose_Part 被 Loose_Part_Cap 淘汰，已移出物理世界
 * - {type:'toast', text}              短提示（9.3 加入）
 * - {type:'cut', bodyIndex}           Hanging_Body 被切开（9.4 加入）
 */

const FLAP_KEYS = Object.freeze(['chestL', 'chestR', 'bellyL', 'bellyR']);

/** 计时器到期的容差，避免浮点累积误差让计时器晚一拍结束。 */
const TIMER_EPS = 1e-9;

/**
 * 可调常量的默认值，全部来自 config.js。
 * createSession 的 config 参数中提供的键会覆盖对应默认值。physics 未提供时，由 physics.js 的 createWorld 使用其默认参数。
 */
const DEFAULT_CONFIG = Object.freeze({
  startingCoins: STARTING_COINS,
  boardSize: BOARD_SIZE,
  hoistCost: HOIST_COST,
  ectoMax: ECTO_MAX,
  ectoDrainRate: ECTO_DRAIN_RATE,
  looseCap: LOOSE_PART_CAP,
  jarCapacity: JAR_CAPACITY,
  partsPerBodyRange: PARTS_PER_BODY_RANGE,
  attributeWeights: ATTRIBUTE_WEIGHTS,
  maxDistance: MAX_DISTANCE,
  maxRotation: MAX_ROTATION,
  satisfactionWeights: SATISFACTION_WEIGHTS,
  tipRate: TIP_RATE,
  penaltyRate: PENALTY_RATE,
  arrivalS: ARRIVAL_S,
  activationS: ACTIVATION_S,
  fadeS: FADE_S,
  evictFadeS: EVICT_FADE_S,
  hoistUpS: HOIST_UP_S,
  hoistDownS: HOIST_DOWN_S,
  hoistLift: HOIST_LIFT,
  bodyScale: BODY_TRANSFORM.s,
  // 放置吸附：snapRadius 为 0 表示关闭（默认）。开启后，部件放到自己的空位附近会自动对齐，见 snap.js。
  snapRadius: 0,
  snapJitterDeg: Object.freeze([5, 14]),
  snapAngleTolDeg: 20,
  physics: Object.freeze({}),
});

/**
 * 合并默认常量与调用方覆盖项。覆盖项中的 physics 逐项覆盖 physics.js 的默认参数。
 * @param {object|undefined|null} overrides
 * @returns {Readonly<typeof DEFAULT_CONFIG>}
 */
function resolveConfig(overrides) {
  const o = overrides ?? {};
  return Object.freeze({ ...DEFAULT_CONFIG, ...o, physics: o.physics ?? DEFAULT_CONFIG.physics });
}

// ---------- 创建会话 ----------

/**
 * 创建会话，并送达 Batch_Index 0、进入 board 阶段。
 *
 * assets 需要的字段：
 *   - maleTable：buildPartTable(skeletonJson, organsJson) 的输出 {order, defs}。order 为 Body_Part_Set 的规范顺序；
 *     defs[id].target 为 Target_Pose（{x, y, angle}），defs[id].radiusBody 为 Body_Space 碰撞半径。
 *   - outerD：male/base.json 的 outerD 字符串，用 flattenPath 拍平为病人轮廓（Body_Space），供松手落点判定。
 *   - femaleTable：可选，9.1 不使用，18.1 接入。
 * 本函数不读取文件。
 *
 * seed 必须由调用方生成，本函数不生成随机种子。
 *
 * @param {object} opts
 * @param {{maleTable: {order: string[], defs: Record<string, object>}, femaleTable?: object}} opts.assets
 * @param {object[] | {jobs: object[]}} opts.catalog  Job_Catalog。调用方应先用 validateCatalog 剔除非法工单
 * @param {Record<string, string[]>} opts.reviews    Review_Templates，键为星级 '0'–'5'
 * @param {Record<string, string>} opts.names        部件英文显示名
 * @param {number} opts.seed                         Session_Seed，uint32
 * @param {object} [opts.config]                     可调常量覆盖项，键见 DEFAULT_CONFIG
 * @param {{femalePatients?: boolean}} [opts.features]
 * @returns {Session}
 * @throws {TypeError} seed 不是 uint32，或 assets.maleTable、assets.outerD、catalog 的形状不合法
 */
export function createSession({ assets, catalog, reviews, names, seed, config, features }) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new TypeError(`createSession: seed 必须是 uint32 整数，由调用方生成，当前为 ${String(seed)}`);
  }
  const maleTable = assets?.maleTable;
  if (!maleTable || !Array.isArray(maleTable.order) || maleTable.defs === null || typeof maleTable.defs !== 'object') {
    throw new TypeError('createSession: assets.maleTable 必须是 buildPartTable 的输出 {order, defs}');
  }
  const jobs = Array.isArray(catalog) ? catalog : catalog?.jobs;
  if (!Array.isArray(jobs)) {
    throw new TypeError('createSession: catalog 必须是 Job 数组，或含 jobs 数组的对象');
  }
  if (typeof assets.outerD !== 'string') {
    throw new TypeError('createSession: assets.outerD 必须是 base.json 中的 outerD 字符串');
  }

  const cfg = resolveConfig(config);
  const partOrder = maleTable.order.slice();
  const targets = {};
  const radii = {};
  for (const id of partOrder) {
    const def = maleTable.defs[id];
    if (!def) throw new Error(`createSession: 部件 ${id} 缺少定义`);
    targets[id] = { x: def.target.x, y: def.target.y, angle: def.target.angle };
    radii[id] = def.radiusBody * cfg.bodyScale;
  }

  const s = {
    phase: 'loading',
    cfg,
    seed,
    gender: 'male',
    features: { femalePatients: features?.femalePatients === true },
    partOrder,
    targets,
    radii,
    catalog: jobs,
    reviews,
    names,
    boardIndex: 0,
    boardJobs: [],
    runId: -1,
    currentJob: null,
    zipper: 0,
    zipperDrag: false,
    flaps: closedFlaps(),
    limbOpen: closedLimbs(),
    ecto: cfg.ectoMax,
    parts: new Map(),
    jars: [],
    world: createWorld(BOUNDS, cfg.physics),
    outerPolygon: flattenPath(assets.outerD),
    throwSamples: [],
    hoist: { active: false, t: 0, oldBatch: null, newBatch: null },
    batch: makeBatch(seed, 0, partOrder, cfg),
    batchIndex: 0,
    coinEvents: [],
    coins: balanceOf(cfg.startingCoins, []),
    phaseTimer: null,
    fadeDone: false,
    evictFades: new Map(),
    finalBody: null,
    finalEcto: null,
    evaluation: null,
    payout: 0,
    tip: 0,
    penalty: 0,
    tool: 'hand',
    muted: false,
    iidCounter: 0,
    spawnSeqCounter: 0,
  };

  // 加载完成：loading → board，进入 board 的副作用在 enterBoard 中执行。创建时的 effects 不返回，UI 直接读取 s.phase。
  fire(s, 'LOADED', []);
  return s;
}

// ---------- 公开命令 ----------

/**
 * 接单（需求 3.2、6.4、6.5）。仅在 board 阶段有效，找不到 id 时忽略。
 * @param {Session} s
 * @param {string} jobId
 * @returns {object[]} effects
 */
export function acceptJob(s, jobId) {
  const effects = [];
  if (s.phase !== 'board') return effects;
  const job = s.boardJobs.find((j) => j.id === jobId);
  if (!job) return effects;
  // enterArriving 中的 runId 递增与病人部件生成都依赖 currentJob，因此先设置再转换。
  s.currentJob = job;
  if (!fire(s, 'ACCEPT', effects)) s.currentJob = null;
  return effects;
}

/**
 * 拉下电闸（需求 3.6）。仅在 sewn 阶段有效。
 * @param {Session} s
 * @returns {object[]} effects
 */
export function throwSwitch(s) {
  const effects = [];
  if (s.phase !== 'sewn') return effects;
  fire(s, 'SWITCH', effects);
  return effects;
}

/**
 * 返回工单板（需求 3.9）。仅在 evaluation 与 fading 阶段有效，其他阶段由转换表忽略。
 * @param {Session} s
 * @returns {object[]} effects
 */
export function backToBoard(s) {
  const effects = [];
  fire(s, 'BACK', effects);
  return effects;
}

/**
 * 操作是否可用（需求 3.13）。LOCKED_PHASES 中的阶段返回 false，其余返回 true。
 * 参数 op 保留给各命令的附加条件（如吊装冷却）。当前规则只依赖阶段，附加条件在各命令内部判断。
 * @param {Session} s
 * @param {string} [op] 操作名
 * @returns {boolean}
 */
export function canInteract(s, op) {
  return !LOCKED_PHASES.has(s.phase);
}

/**
 * 病人是否处于打开状态：拉链全开且 4 片皮瓣全部翻开（需求 14.7、18.5）。
 * @param {Session} s
 * @returns {boolean}
 */
export function isBodyOpen(s) {
  return s.zipper === 1 && FLAP_KEYS.every((k) => s.flaps[k] === true);
}

// ---------- 拉链与皮瓣命令 ----------

/**
 * 按下拉头（需求 17.2）。锁定阶段或非 Hand_Tool 时忽略，否则设置拖动标记。
 * @param {Session} s
 * @returns {object[]} effects，本命令不产生 effect
 */
export function grabZipper(s) {
  const effects = [];
  if (!canInteract(s, 'zipper') || !isHandTool(s)) return effects;
  s.zipperDrag = true;
  return effects;
}

/**
 * 拖动拉头（需求 17.2、17.3）。仅在 grabZipper 之后、Hand_Tool 下、操作未锁定时有效。
 * scenePt 先经 sceneToBody 转为 Body_Space，再投影到拉链上得到进度，进度由 progressFromPoint 钳制到 [0, 1]。
 * @param {Session} s
 * @param {{x: number, y: number}} scenePt Scene 坐标
 * @returns {object[]} effects，可能包含 ZIP_CLOSED 或 ZIP_OPENED 带来的 phase effect
 */
export function dragZipper(s, scenePt) {
  const effects = [];
  if (!s.zipperDrag || !canInteract(s, 'zipper') || !isHandTool(s)) return effects;
  if (!isFinitePoint(scenePt)) return effects;
  const bodyPt = sceneToBody(BODY_TRANSFORM, scenePt);
  setZipper(s, progressFromPoint(bodyPt), effects);
  return effects;
}

/**
 * 松开拉头（需求 17.5）。只清除拖动标记，Zipper_Progress 保持不变。
 * 锁定阶段直接返回（需求 3.13）。进入锁定阶段时拖动标记已被清除（见 enterPhase），所以锁定期间不会残留标记。
 * @param {Session} s
 * @returns {object[]} effects，本命令不产生 effect
 */
export function releaseZipper(s) {
  const effects = [];
  if (!canInteract(s, 'zipper')) return effects;
  s.zipperDrag = false;
  return effects;
}

/**
 * 点击一片 Major_Flap 翻转其开合（需求 18.1、18.2）。
 * 合上 → 翻开：仅当 Zipper_Progress 等于 1 时有效。翻开 → 合上：始终有效。
 * flapId 不在 chestL、chestR、bellyL、bellyR 中、锁定阶段或非 Hand_Tool 时忽略。
 * @param {Session} s
 * @param {string} flapId
 * @returns {object[]} effects，本命令不产生 effect
 */
export function toggleFlap(s, flapId) {
  const effects = [];
  if (!FLAP_KEYS.includes(flapId)) return effects;
  if (!canInteract(s, 'flap') || !isHandTool(s)) return effects;
  if (s.flaps[flapId]) {
    s.flaps[flapId] = false;
  } else if (s.zipper === 1) {
    s.flaps[flapId] = true;
  }
  return effects;
}

/**
 * 解开或合上一条肢体的肌肉（四肢没有拉链，直接操作）。
 * 解开仅在 operating 阶段有效；合上始终有效。limbId 不是 rArm、lArm、rLeg、lLeg 之一时忽略。
 * 解开后，该肢体的骨骼才能被抓取，也才能把肢体骨骼放进病人（见 grab 与 release）。
 * @param {Session} s
 * @param {string} limbId
 * @param {boolean} open
 * @returns {object[]} effects，本命令不产生 effect
 */
export function setLimbOpen(s, limbId, open) {
  if (!LIMB_IDS.includes(limbId)) return [];
  if (open) {
    if (s.phase === 'operating') s.limbOpen[limbId] = true;
  } else {
    s.limbOpen[limbId] = false;
  }
  return [];
}

/**
 * 原位已被占用的部件 ID 集合。某个部件 ID 不在集合里，说明它的"原位"是空的：
 * 界面据此画虚线轮廓，release 据此决定要不要吸附。
 *
 * 吸附开启（snapRadius 大于 0）时，只有放在原位吸附半径之内的 Placed_Part 才算占用，
 * 被放到别处的部件不占用原位，原位仍可吸附新的同 ID 部件。
 * 吸附关闭时，只要有同 ID 的 Placed_Part 就算占用。
 * @param {Session} s
 * @returns {Set<string>}
 */
export function occupiedParts(s) {
  const radius = s.cfg.snapRadius;
  const ids = new Set();
  for (const inst of s.parts.values()) {
    if (inst.state !== 'placed') continue;
    if (radius > 0) {
      const t = s.targets[inst.partId];
      if (Math.hypot(inst.placed.x - t.x, inst.placed.y - t.y) > radius) continue;
    }
    ids.add(inst.partId);
  }
  return ids;
}

/**
 * 一个 Placed_Part 当前能否被抓取或放置：肢体骨骼要求该肢体的肌肉已解开，其余部件要求 Body_Open。
 * @param {Session} s
 * @param {string} partId
 * @returns {boolean}
 */
function canHandlePlaced(s, partId) {
  const limb = limbOf(partId);
  return limb === null ? isBodyOpen(s) : s.limbOpen[limb] === true;
}

/**
 * 写入 Zipper_Progress，并处理与之相关的皮瓣合上与阶段转换。内部函数，不导出，只由 dragZipper 调用。
 *
 * 1. 新值钳制到 [0, 1]。
 * 2. 新值小于 1 且有任一皮瓣翻开时，全部皮瓣合上（需求 17.7）。
 * 3. operating 中由大于 0 变为 0 时经 ZIP_CLOSED 进入 sewn（需求 3.4）。
 * 4. sewn 中变为大于 0 时经 ZIP_OPENED 回到 operating（需求 3.5）。
 * ecto 不在此处理：tick 中的 stepEcto 按 zipper > 0 自行判断。
 *
 * @param {Session} s
 * @param {number} newValue 新的 Zipper_Progress，可能超出 [0, 1]
 * @param {object[]} effects 阶段转换成功时，phase effect 被推入此数组
 */
function setZipper(s, newValue, effects) {
  const next = clamp01(newValue);
  const prev = s.zipper;

  if (next < 1 && FLAP_KEYS.some((k) => s.flaps[k])) {
    for (const k of FLAP_KEYS) s.flaps[k] = false;
  }
  s.zipper = next;

  if (s.phase === 'operating' && prev > 0 && next === 0) {
    fire(s, 'ZIP_CLOSED', effects);
  } else if (s.phase === 'sewn' && next > 0) {
    fire(s, 'ZIP_OPENED', effects);
  }
}

/** Hand_Tool 是否生效。tool 字段缺失时视为 'hand'。工具命令在 9.3 完善。 */
function isHandTool(s) {
  return (s.tool ?? 'hand') === 'hand';
}

/** 把数值钳制到 [0, 1]。NaN 视为 0，与 zipper.js 中 progressFromPoint 的钳制规则一致。 */
function clamp01(v) {
  if (!(v > 0)) return 0;
  if (v >= 1) return 1;
  return v;
}

/** 检查 scenePt 是否为两个有限数字坐标。避免 NaN 经钳制后被当作进度 0 而误合上拉链。 */
function isFinitePoint(p) {
  return p !== null && typeof p === 'object' && Number.isFinite(p.x) && Number.isFinite(p.y);
}

// ---------- 部件命令（9.3） ----------

/**
 * 切换工具（需求 12.1、12.2）。只接受 'hand' 或 'knife'，其他取值忽略。
 * 不受操作锁定限制（需求 3.13）。切换工具不会放下 Held_Part，它保持抓在手上。
 * @param {Session} s
 * @param {'hand'|'knife'} tool
 * @returns {object[]} effects，本命令不产生 effect
 */
export function setTool(s, tool) {
  if (tool === 'hand' || tool === 'knife') s.tool = tool;
  return [];
}

/**
 * 拾取部件并转为 Held_Part（需求 14.1、14.2、14.3）。
 * - Loose_Part：从物理世界移除（Held_Part 不参与模拟），位姿取该部件当前的圆心与角度。
 * - Placed_Part：仅在 Body_Open 为真时允许，角度由 Body_Space 经 Body_Transform 换算到 Scene。
 * 拾取后 Held_Part 的中心立即移到 scenePt，之后 moveHeld 持续跟随鼠标。
 * 需要 Hand_Tool。已有 Held_Part、找不到 iid 或状态不是 loose / placed 时忽略。
 * @param {Session} s
 * @param {string} iid
 * @param {{x: number, y: number}} scenePt 按下鼠标时的 Scene 坐标
 * @returns {object[]} effects，本命令不产生 effect
 */
export function grab(s, iid, scenePt) {
  const effects = [];
  if (!canInteract(s, 'grab') || !isHandTool(s) || !isFinitePoint(scenePt)) return effects;
  if (findHeld(s) !== null) return effects;
  const inst = s.parts.get(iid);
  if (inst === undefined) return effects;

  if (inst.state === 'loose') {
    const body = s.world.bodies.find((b) => b.iid === iid);
    if (body === undefined) return effects;
    removeBody(s.world, iid);
    inst.held = { x: scenePt.x, y: scenePt.y, angle: normDeg(body.angle) };
  } else if (inst.state === 'placed') {
    if (!canHandlePlaced(s, inst.partId)) return effects;
    inst.held = {
      x: scenePt.x,
      y: scenePt.y,
      angle: bodyAngleToScene(BODY_TRANSFORM, inst.placed.angle),
    };
  } else {
    return effects;
  }

  inst.state = 'held';
  inst.placed = null;
  s.throwSamples = [];
  return effects;
}

/**
 * 鼠标移动：Held_Part 的中心跟随 scenePt，并记录一个带时间戳的位置样本（需求 14.3、14.6）。
 * 样本只保留最近 THROW_WINDOW_MS 毫秒，供 release 推算松手速度。没有 Held_Part 时忽略。
 * @param {Session} s
 * @param {{x: number, y: number}} scenePt Scene 坐标
 * @param {number} timeMs 指针事件时间戳，毫秒
 * @returns {object[]} effects，本命令不产生 effect
 */
export function moveHeld(s, scenePt, timeMs) {
  const effects = [];
  if (!canInteract(s, 'moveHeld') || !isFinitePoint(scenePt) || !Number.isFinite(timeMs)) return effects;
  const inst = findHeld(s);
  if (inst === null) return effects;
  inst.held.x = scenePt.x;
  inst.held.y = scenePt.y;
  recordThrowSample(s, timeMs, scenePt);
  return effects;
}

/**
 * 旋转 Held_Part（需求 14.4、14.5）。每步 ROTATE_STEP_DEG 度，正数为屏幕顺时针，负数为逆时针。
 * 滚轮和 Q / E 键都经由此命令，步数为 ±1。steps 不是非零整数或没有 Held_Part 时忽略。
 * @param {Session} s
 * @param {number} steps
 * @returns {object[]} effects，本命令不产生 effect
 */
export function rotateHeld(s, steps) {
  const effects = [];
  if (!canInteract(s, 'rotateHeld') || !Number.isInteger(steps) || steps === 0) return effects;
  const inst = findHeld(s);
  if (inst === null) return effects;
  inst.held.angle = normDeg(inst.held.angle + steps * ROTATE_STEP_DEG);
  return effects;
}

/**
 * 直接旋转已放好的部件，不用先拿起来。每步 PLACED_ROTATE_STEP_DEG 度，正数为屏幕顺时针。
 * 仅在 operating 阶段、该部件处于 placed 状态且所在区域已打开（见 canHandlePlaced）时有效，其余情况忽略。
 * @param {Session} s
 * @param {string} iid
 * @param {number} steps 非零整数
 * @returns {object[]} effects，本命令不产生 effect
 */
export function rotatePlaced(s, iid, steps) {
  if (!canInteract(s, 'rotatePlaced') || s.phase !== 'operating' || !Number.isInteger(steps) || steps === 0) return [];
  const inst = s.parts.get(iid);
  if (inst === undefined || inst.state !== 'placed' || !canHandlePlaced(s, inst.partId)) return [];
  inst.placed.angle = normDeg(inst.placed.angle + steps * PLACED_ROTATE_STEP_DEG);
  return [];
}

/**
 * 把已放好的部件的角度设为 angle（Body_Space，度），供发条钥匙连续拧动使用。
 * 角度离目标角度不超过 PERFECT_DETENT_DEG 时吸到目标角度，视为完全对齐。
 * 从"没对齐"进入"完全对齐"的那一刻返回一个 {type: 'perfect', iid} effect，界面据此弹出 PERFECT 提示。
 * 守卫与 rotatePlaced 相同。
 * @param {Session} s
 * @param {string} iid
 * @param {number} angle 期望角度，可以是任意实数（调用方累计的原始角度）
 * @returns {object[]} effects
 */
export function setPlacedAngle(s, iid, angle) {
  if (!canInteract(s, 'setPlacedAngle') || s.phase !== 'operating' || !Number.isFinite(angle)) return [];
  const inst = s.parts.get(iid);
  if (inst === undefined || inst.state !== 'placed' || !canHandlePlaced(s, inst.partId)) return [];
  const target = s.targets[inst.partId];
  const wasPerfect = angleDiff(inst.placed.angle, target.angle) === 0;
  let next = normDeg(angle);
  if (Math.abs(angleDiff(next, target.angle)) <= PERFECT_DETENT_DEG) next = normDeg(target.angle);
  inst.placed.angle = next;
  const isPerfect = angleDiff(next, target.angle) === 0;
  return !wasPerfect && isPerfect ? [{ type: 'perfect', iid }] : [];
}

/**
 * 松开 Held_Part，并按落点决定去向（需求 14.6 至 14.8、15.1、15.2）。判定顺序如下：
 *   1. dropZone 为 'jars' 且 operating：标本罐未满则存入（jarPut），已满则转 Loose 并发 toast "The jars are full."。
 *   2. 松手点在病人轮廓内（pointInPolygon）：Body_Open 为真则转 Placed_Part，记录 Body_Space 中心与角度；
 *      否则转 Loose 并发 toast "Open the patient first."。
 *   3. 其余情况转 Loose。
 * 转 Loose 的部件以 throwVelocity 推算的速度经 spawnLoose 生成。没有 Held_Part、锁定阶段或参数非法时忽略。
 * @param {Session} s
 * @param {{x: number, y: number}} scenePt 松手位置，Scene 坐标
 * @param {number} timeMs 松手时间戳，毫秒
 * @param {'jars'|'world'} dropZone 由 UI 依据 Specimen_Jars 面板矩形给出；非 'jars' 一律按 'world' 处理
 * @returns {object[]} effects，可能含 toast、evicted、spawned
 */
export function release(s, scenePt, timeMs, dropZone) {
  const effects = [];
  if (!canInteract(s, 'release') || !isFinitePoint(scenePt) || !Number.isFinite(timeMs)) return effects;
  const inst = findHeld(s);
  if (inst === null) return effects;

  const velocity = throwVelocity(s.throwSamples, timeMs);
  s.throwSamples = [];
  inst.held.x = scenePt.x;
  inst.held.y = scenePt.y;
  const angle = inst.held.angle;
  const asLoose = () => ({ inst, x: scenePt.x, y: scenePt.y, angle, vx: velocity.vx, vy: velocity.vy, av: 0 });

  if (dropZone === 'jars' && s.phase === 'operating') {
    const put = jarPut(s.jars, inst, s.cfg.jarCapacity);
    if (put.ok) {
      s.jars = put.jars;
      s.parts.delete(inst.iid);
      inst.state = 'jarred';
      inst.held = null;
      return effects;
    }
    effects.push({ type: 'toast', text: 'The jars are full.' });
    spawnLoose(s, [asLoose()], effects);
    return effects;
  }

  const bodyPt = sceneToBody(BODY_TRANSFORM, scenePt);
  if (pointInPolygon(bodyPt, s.outerPolygon)) {
    if (canHandlePlaced(s, inst.partId)) {
      const bodyAngle = sceneAngleToBody(BODY_TRANSFORM, angle);
      // 同 ID 的部件已有别的实例在位时，没有空位可吸附，按松手点自由放置。
      const snapped = occupiedParts(s).has(inst.partId)
        ? null
        : snapPose({
          target: s.targets[inst.partId],
          drop: bodyPt,
          angle: bodyAngle,
          seed: s.seed,
          iid: inst.iid,
          radius: s.cfg.snapRadius,
          jitter: s.cfg.snapJitterDeg,
          tol: s.cfg.snapAngleTolDeg,
        });
      inst.state = 'placed';
      inst.placed = snapped ?? { x: bodyPt.x, y: bodyPt.y, angle: bodyAngle };
      inst.held = null;
      return effects;
    }
    effects.push({ type: 'toast', text: limbOf(inst.partId) === null ? 'Open the patient first.' : 'Unwrap the muscle first.' });
  }
  spawnLoose(s, [asLoose()], effects);
  return effects;
}

/**
 * 从标本罐取出一个部件，在固定出件点以零速度生成为 Loose_Part（需求 15.4）。
 * 仅在 operating 阶段有效。iid 不在标本罐中时忽略。
 * @param {Session} s
 * @param {string} iid
 * @returns {object[]} effects，可能含 evicted、spawned
 */
export function takeFromJar(s, iid) {
  const effects = [];
  if (!canInteract(s, 'takeFromJar') || s.phase !== 'operating') return effects;
  const taken = jarTake(s.jars, iid);
  if (taken.inst === null) return effects;
  s.jars = taken.jars;
  const inst = taken.inst;
  s.parts.set(inst.iid, inst);
  spawnLoose(s, [{ inst, x: JAR_EXIT_POINT.x, y: JAR_EXIT_POINT.y, angle: 0, vx: 0, vy: 0, av: 0 }], effects);
  return effects;
}

/** 当前 Held_Part，没有则返回 null。同一时间最多只抓一个部件，因此返回第一个匹配项即可。 */
function findHeld(s) {
  for (const inst of s.parts.values()) {
    if (inst.state === 'held') return inst;
  }
  return null;
}

/**
 * 记录一个指针样本，并丢弃早于 timeMs − THROW_WINDOW_MS 的旧样本，使数组长度保持有界。
 * @param {Session} s
 * @param {number} timeMs
 * @param {{x: number, y: number}} pt
 */
function recordThrowSample(s, timeMs, pt) {
  const samples = s.throwSamples;
  samples.push({ t: timeMs, x: pt.x, y: pt.y });
  const floor = timeMs - THROW_WINDOW_MS;
  let drop = 0;
  while (drop < samples.length && samples[drop].t < floor) drop += 1;
  if (drop > 0) samples.splice(0, drop);
}

// ---------- Hanging_Body 切开与吊装（9.4） ----------

/**
 * Slash：用一条折线切开挂着的备用尸体（需求 12.4、12.5、12.6、12.8、12.9）。
 *
 * 直接返回、不改变任何状态的情况：
 *   - 操作被锁定（canInteract 为假，需求 3.13）；
 *   - Hoist_Animation 播放中（需求 12.8）；
 *   - 折线不是至少两个有限点的数组，或总长度小于 MIN_SLASH_LENGTH（需求 12.4）。
 * 否则按挂点顺序检查当前 Batch 中每具未切开的 Hanging_Body：折线任一线段与其躯干命中矩形相交即切开。
 * 切开后标记 cut = true，并为其 partIds 中每个部件生成一个 Origin 为 spare 的 Loose_Part（需求 12.5）。
 * 已切开的 Hanging_Body 不再参与判定，也不再生成部件（需求 12.6）。
 *
 * 本命令不读取或修改病人的 Placed_Part，也不改动已有 Part_Instance 的状态（需求 12.9）。
 * 唯一的副作用是新建 spare 实例；若新增部件使 Loose_Part 超过 Loose_Part_Cap，spawnLoose 会按规则淘汰旧的 Loose_Part。
 * 同一次 Slash 命中至少一具时，只发出一次 sound:slash。
 *
 * @param {Session} s
 * @param {{x: number, y: number}[]} polyline Scene 坐标折线，按采样顺序排列
 * @returns {object[]} effects，可能含 cut、spawned、evicted、sound
 */
export function slash(s, polyline) {
  const effects = [];
  if (!canInteract(s, 'slash') || s.hoist.active) return effects;
  if (!isPolyline(polyline) || polylineLength(polyline) < MIN_SLASH_LENGTH) return effects;

  const hits = [];
  s.batch.bodies.forEach((body, i) => {
    if (body.cut) return;
    if (polylineHitsRect(polyline, torsoHitRect(body))) hits.push(i);
  });
  if (hits.length === 0) return effects;

  for (const i of hits) cutBody(s, i, effects);
  effects.push({ type: 'sound', name: 'slash' });
  return effects;
}

/**
 * 拉下吊装拉杆（需求 11.1 至 11.3、11.7）。
 *
 * 仅在 operating 阶段且没有进行中的吊装（即未处于 Hoist_Cooldown）时有效，其余情况直接忽略。
 * 有效时依次执行：生成新 Batch（序号为 batchIndex + 1，部件由 batchSeedOf 推导的种子分配）、
 * 扣除 Hoist_Cost 并记入金币账本、batchIndex 加 1、启动 Hoist_Animation。
 * 旧 Batch 保持为 s.batch，由补间吊出，补间结束时由 finishHoist 移除（需求 11.5）。
 *
 * 不改动任何已存在的 Loose_Part、Held_Part、Placed_Part 或 Jarred_Part（需求 11.6）。
 * 允许在同一工单中不限次数地拉下（需求 11.7）。
 *
 * @param {Session} s
 * @returns {object[]} effects，本命令不产生 effect；吊装状态通过 s.hoist 读取
 */
export function pullLever(s) {
  const effects = [];
  if (!canInteract(s, 'pullLever') || s.phase !== 'operating' || s.hoist.active) return effects;

  const nextIndex = s.batchIndex + 1;
  const newBatch = makeBatch(s.seed, nextIndex, s.partOrder, s.cfg);
  s.batchIndex = nextIndex;
  addCoins(s, 'hoist', s.cfg.hoistCost);
  s.hoist = { active: true, t: 0, oldBatch: s.batch, newBatch };
  return effects;
}

/** 折线是否为至少两个有限坐标点组成的数组。 */
function isPolyline(points) {
  return Array.isArray(points) && points.length >= 2 && points.every(isFinitePoint);
}

/** 折线的任一线段与矩形相交即返回 true。 */
function polylineHitsRect(points, rect) {
  for (let k = 0; k + 1 < points.length; k += 1) {
    if (segmentIntersectsRect(points[k], points[k + 1], rect)) return true;
  }
  return false;
}

/**
 * 挂点 body 的躯干命中矩形（Scene 坐标，需求 12.4）：横向以挂点 x 为中心、宽 HANG_TORSO_HIT.w，
 * 纵向以 body.y + HANG_TORSO_HIT.cy 为中心、高 HANG_TORSO_HIT.h。body.y 为 HOOK_Y，即静止时的 0。
 * 返回的字段与 geometry.js 的 segmentIntersectsRect 约定一致。
 * @param {{x: number, y: number}} body
 * @returns {{left: number, right: number, top: number, bottom: number}}
 */
function torsoHitRect(body) {
  const { w, h, cy } = HANG_TORSO_HIT;
  const centerY = body.y + cy;
  return {
    left: body.x - w / 2,
    right: body.x + w / 2,
    top: centerY - h / 2,
    bottom: centerY + h / 2,
  };
}

/**
 * 切开一具 Hanging_Body（需求 12.5、20.1）：标记 cut 与 spawn，并为 partIds 中每个部件生成 spare 实例。
 * 属性由 rollAttribute 抽取，运动初值由 spawnKinematics 给出，两者都只依赖 Batch_Seed、挂点序号与部件 ID，
 * 因此同一 Batch 的结果确定（需求 20.3）。Cracked 实例的缺口种子由 deriveSeed 推导，其他属性固定为 0。
 * 新实例先登记到 s.parts，再交给 spawnLoose，使其与其他 Loose_Part 共用生成与淘汰规则（需求 19.8）。
 * @param {Session} s
 * @param {number} bodyIndex 当前 Batch 中的挂点序号（0–2）
 * @param {object[]} effects
 */
function cutBody(s, bodyIndex, effects) {
  const batch = s.batch;
  const body = batch.bodies[bodyIndex];
  const center = { x: body.x, y: body.y + HANG_TORSO_HIT.cy };
  const entries = [];
  for (const partId of body.partIds) {
    const attribute = rollAttribute(batch.seed, bodyIndex, partId, s.cfg.attributeWeights);
    const kin = spawnKinematics(batch.seed, bodyIndex, partId, center);
    const inst = newInstance(s, { partId, attribute, origin: 'spare', state: 'loose' });
    inst.crackSeed = attribute === 'Cracked' ? deriveSeed(batch.seed, 'crack', bodyIndex, partId) : 0;
    s.parts.set(inst.iid, inst);
    entries.push({ inst, x: kin.x, y: kin.y, angle: kin.angle, vx: kin.vx, vy: kin.vy, av: kin.av });
  }
  body.cut = true;
  body.spawn = 'spawned';
  effects.push({ type: 'cut', bodyIndex });
  spawnLoose(s, entries, effects);
}

// ---------- 计时器与逐步推进 ----------

/**
 * 推进一个固定步（需求 8.1、13.1）。按以下顺序执行，所有计时都以 dt 为单位累计：
 *   (a) 阶段计时器：到期时 arrival → ARRIVAL_DONE，activation → ACTIVATION_DONE，fade 则记录 fadeDone。
 *   (b) Ecto 流失：仅 operating 且 zipper > 0 时减少。由正变为 0 且仍在 operating 时发出 ECTO_EMPTY。
 *   (c) 物理：Physics_Engine 推进一步。
 *   (d) 淘汰淡出：被淘汰部件的 evictFades 递减，归零后移除。
 *   (e) 吊装补间：hoist 激活时推进 t，补间完成后调用 finishHoist。
 * @param {Session} s
 * @param {number} dt 秒，一般为 FIXED_STEP
 * @returns {object[]} 本次 tick 产生的 effects
 * @throws {RangeError} dt 不是非负有限数
 */
export function tick(s, dt) {
  if (!Number.isFinite(dt) || dt < 0) {
    throw new RangeError(`tick: dt 必须是非负有限数，当前为 ${String(dt)}`);
  }
  const effects = [];

  // (a) 阶段计时器
  tickPhaseTimer(s, dt, effects);

  // (b) Ecto 流失
  const before = s.ecto;
  s.ecto = stepEcto(s.ecto, {
    phase: s.phase,
    zipper: s.zipper,
    dt,
    rate: s.cfg.ectoDrainRate,
    max: s.cfg.ectoMax,
  });
  if (before > 0 && s.ecto === 0 && s.phase === 'operating') {
    fire(s, 'ECTO_EMPTY', effects);
  }

  // (c) 物理
  step(s.world, dt);

  // (d) 淘汰淡出
  tickEvictFades(s, dt);

  // (e) 吊装补间
  tickHoist(s, dt);

  return effects;
}

/** (a) 阶段计时器递减。到期后清空计时器，再发出对应事件。 */
function tickPhaseTimer(s, dt, effects) {
  const timer = s.phaseTimer;
  if (timer === null) return;
  timer.t -= dt;
  if (timer.t > TIMER_EPS) return;
  s.phaseTimer = null;
  switch (timer.name) {
    case 'arrival':
      fire(s, 'ARRIVAL_DONE', effects);
      break;
    case 'activation':
      fire(s, 'ACTIVATION_DONE', effects);
      break;
    case 'fade':
      s.fadeDone = true;
      effects.push({ type: 'fadeDone' });
      break;
    default:
      break;
  }
}

/** (d) 被淘汰部件的淡出计时递减，归零后移除记录。 */
function tickEvictFades(s, dt) {
  for (const [iid, left] of s.evictFades) {
    const next = left - dt;
    if (next > TIMER_EPS) s.evictFades.set(iid, next);
    else s.evictFades.delete(iid);
  }
}

/** (e) 吊装补间推进。 */
function tickHoist(s, dt) {
  if (!s.hoist.active) return;
  s.hoist.t += dt;
  const tween = hoistTween(s.hoist.t, {
    up: s.cfg.hoistUpS,
    down: s.cfg.hoistDownS,
    lift: s.cfg.hoistLift,
  });
  if (tween.done) finishHoist(s);
}

/**
 * 吊装补间结束：旧 Batch 随补间移出，新 Batch 成为当前 Batch，并解除冷却（需求 11.5）。
 * 9.4 的拉杆命令负责设置 oldBatch 与 newBatch。
 * @param {Session} s
 */
function finishHoist(s) {
  if (s.hoist.newBatch !== null) s.batch = s.hoist.newBatch;
  s.hoist = { active: false, t: 0, oldBatch: null, newBatch: null };
}

// ---------- 阶段转换 ----------

/**
 * 统一的阶段转换入口。表中没有该组合时返回 false，不产生任何副作用（需求 3.10）。
 * @param {Session} s
 * @param {string} eventType
 * @param {object[]} effects 转换成功时向其中推入 phase effect 与进入阶段的 effect
 * @returns {boolean} 是否发生了转换
 */
function fire(s, eventType, effects) {
  const from = s.phase;
  const to = transition(from, eventType);
  if (to === from) return false;
  s.phase = to;
  effects.push({ type: 'phase', from, to });
  enterPhase(s, to, effects);
  return true;
}

/**
 * 进入阶段时的副作用，依据设计文档「进入阶段副作用」表。
 * 每次进入都先清空阶段计时器，由具体阶段再设置。
 */
function enterPhase(s, phase, effects) {
  s.phaseTimer = null;
  // 进入锁定阶段时结束拖动。若拖动标记保留到解锁之后，锁定期间松开鼠标的事件会被守卫忽略，
  // 解锁后的第一次鼠标移动就会被当成拖拽拉链。
  if (LOCKED_PHASES.has(phase)) s.zipperDrag = false;
  // 肢体肌肉只在 operating 阶段保持解开；缝合、通电、评价、消散、换单时全部合上。
  if (phase !== 'operating') s.limbOpen = closedLimbs();
  switch (phase) {
    case 'board':
      enterBoard(s, effects);
      break;
    case 'arriving':
      enterArriving(s, effects);
      break;
    case 'activating':
      enterActivating(s, effects);
      break;
    case 'evaluation':
      enterEvaluation(s, effects);
      break;
    case 'fading':
      enterFading(s, effects);
      break;
    default:
      // operating、sewn 没有额外副作用。loading、error 只出现在 createSession 与加载失败路径。
      break;
  }
}

/** board：移除 Placed_Part，Held 转 Loose，清空当前 Job，选卡片并使 Board_Index 加 1（需求 3.9、5.1、5.4）。 */
function enterBoard(s, effects) {
  for (const [iid, inst] of s.parts) {
    if (inst.state === 'placed') s.parts.delete(iid);
  }
  returnHeldToLoose(s, effects);

  s.currentJob = null;
  s.finalBody = null;
  s.finalEcto = null;
  s.evaluation = null;
  s.payout = 0;
  s.tip = 0;
  s.penalty = 0;

  s.boardJobs = selectBoard(s.catalog, s.seed, s.boardIndex, s.cfg.boardSize);
  s.boardIndex += 1;
  // Batch 保持不变（需求 10.9）。
}

/**
 * arriving：分配新的 Job_Run_Id，拉链归零、皮瓣全合、Ecto 充满，为 Body_Part_Set 每个部件生成一个 Common 的 Placed_Part，
 * 并启动到达计时器（需求 6.1 至 6.5）。
 */
function enterArriving(s, effects) {
  s.runId += 1;
  s.zipper = 0;
  s.flaps = closedFlaps();
  s.ecto = s.cfg.ectoMax;

  const origin = patientOrigin(s.runId);
  for (const partId of s.partOrder) {
    const target = s.targets[partId];
    const inst = newInstance(s, { partId, attribute: 'Common', origin, state: 'placed' });
    inst.placed = { x: target.x, y: target.y, angle: target.angle };
    s.parts.set(inst.iid, inst);
  }

  s.phaseTimer = { name: 'arrival', t: s.cfg.arrivalS };
  effects.push({ type: 'sound', name: 'arrival' });
}

/** activating：记录 Final_Body 与 Ecto_Level，Held 转 Loose，启动通电计时（需求 3.6）。 */
function enterActivating(s, effects) {
  s.finalBody = snapshotFinalBody(s);
  s.finalEcto = s.ecto;
  returnHeldToLoose(s, effects);
  s.phaseTimer = { name: 'activation', t: s.cfg.activationS };
  effects.push({ type: 'sound', name: 'zap' });
}

/** evaluation：调用 evaluate，记录 payout 与 tip，并把两笔金币写入账本（需求 7.3、22、23.5）。 */
function enterEvaluation(s, effects) {
  const job = s.currentJob;
  const result = evaluate(job, s.finalBody, s.targets, {
    ecto: s.finalEcto,
    ectoMax: s.cfg.ectoMax,
    maxDistance: s.cfg.maxDistance,
    maxRotation: s.cfg.maxRotation,
    weights: s.cfg.satisfactionWeights,
    tipRate: s.cfg.tipRate,
  });
  s.evaluation = {
    ...result,
    review: pickReview(s.reviews, result.stars, s.seed, s.runId, job.patientName),
  };
  s.payout = result.payout;
  s.tip = result.tip;
  addCoins(s, 'payout', s.payout);
  addCoins(s, 'tip', s.tip);
  effects.push({ type: 'evaluation' });
}

/** fading：报酬与小费清零，记录罚金，Held 转 Loose，启动消散计时（需求 9.1 至 9.4、7.4）。 */
function enterFading(s, effects) {
  s.payout = 0;
  s.tip = 0;
  s.penalty = Math.round(s.currentJob.reward * s.cfg.penaltyRate);
  addCoins(s, 'penalty', s.penalty);
  returnHeldToLoose(s, effects);
  s.fadeDone = false;
  s.phaseTimer = { name: 'fade', t: s.cfg.fadeS };
  effects.push({ type: 'fading' });
}

// ---------- 内部辅助 ----------

/** 生成新的金币事件并刷新余额，余额始终等于 balanceOf（需求 7.6）。 */
function addCoins(s, kind, amount) {
  s.coinEvents.push(coinEvent(kind, amount));
  s.coins = balanceOf(s.cfg.startingCoins, s.coinEvents);
}

/** 生成一个 Batch：Batch_Seed 由 Session_Seed 与 Batch_Index 推导，部件分配由 distributeBatch 完成（需求 10.2、10.7、10.8）。 */
function makeBatch(sessionSeed, index, partOrder, cfg) {
  const seed = batchSeedOf(sessionSeed, index);
  const sets = distributeBatch(seed, partOrder, cfg.partsPerBodyRange);
  return {
    index,
    seed,
    bodies: sets.map((partIds, i) => ({
      partIds,
      cut: false,
      spawn: 'nothing',
      x: HANG_X[i],
      y: HOOK_Y,
    })),
  };
}

/** 新建 Part_Instance 的骨架，iid 为会话内递增的 6 位序号。 */
function newInstance(s, { partId, attribute, origin, state }) {
  s.iidCounter += 1;
  return {
    iid: `i${String(s.iidCounter).padStart(6, '0')}`,
    partId,
    attribute,
    origin,
    crackSeed: 0,
    spawnSeq: 0,
    state,
    placed: null,
    held: null,
  };
}

/** 病人自带部件的 Origin 字符串。Origin 与当前 runId 对应的字符串相等即为 Original_Instance（需求文档术语表）。 */
function patientOrigin(runId) {
  return `patient:${runId}`;
}

function closedFlaps() {
  return { chestL: false, chestR: false, bellyL: false, bellyR: false };
}

function closedLimbs() {
  return { rArm: false, lArm: false, rLeg: false, lLeg: false };
}

/**
 * 进入 activating 时的 Final_Body 快照：全部 Placed_Part 的位姿、属性与 Original 标记。
 * @returns {object[]}
 */
function snapshotFinalBody(s) {
  const origin = patientOrigin(s.runId);
  const out = [];
  for (const inst of s.parts.values()) {
    if (inst.state !== 'placed') continue;
    out.push({
      iid: inst.iid,
      partId: inst.partId,
      x: inst.placed.x,
      y: inst.placed.y,
      angle: inst.placed.angle,
      attribute: inst.attribute,
      original: inst.origin === origin,
    });
  }
  return out;
}

/**
 * 把全部 Held_Part 转为 Loose_Part，初速度为零（需求 9.4、3.6）。
 * 松手时的投掷速度由 9.3 的 release 命令单独处理，这里只服务于阶段切换。
 */
function returnHeldToLoose(s, effects) {
  const entries = [];
  for (const inst of s.parts.values()) {
    if (inst.state !== 'held') continue;
    if (inst.held === null) throw new Error(`returnHeldToLoose: ${inst.iid} 处于 held 状态但缺少位姿`);
    entries.push({ inst, x: inst.held.x, y: inst.held.y, angle: inst.held.angle, vx: 0, vy: 0, av: 0 });
  }
  if (entries.length > 0) spawnLoose(s, entries, effects);
}

/**
 * 把部件加入物理世界，成为 Loose_Part（需求 19.1、19.8）。
 * 生成前先用 selectEvictions 选出淘汰对象，从物理世界移除并启动淡出计时，再为新部件分配 spawnSeq 并加入物理世界。
 * 候选集合直接取物理世界中的 bodies，因此 Loose_Part 的集合只有一个来源。
 *
 * 调用方：release（松手转 Loose）、takeFromJar（出罐）、returnHeldToLoose（阶段切换时的 Held 转回），
 * 切开吊尸掉出的部件（9.4）也经由此函数。
 *
 * @param {Session} s
 * @param {{inst: PartInstance, x: number, y: number, angle: number, vx?: number, vy?: number, av?: number}[]} entries
 * @param {object[]} effects
 */
function spawnLoose(s, entries, effects) {
  if (entries.length === 0) return;

  const candidates = s.world.bodies.map((b) => ({ iid: b.iid, spawnSeq: b.spawnSeq, asleep: b.asleep }));
  const evicted = selectEvictions(candidates, entries.length, s.cfg.looseCap);
  for (const iid of evicted) {
    removeBody(s.world, iid);
    s.parts.delete(iid);
    s.evictFades.set(iid, s.cfg.evictFadeS);
  }
  if (evicted.length > 0) effects.push({ type: 'evicted', iids: evicted });

  const iids = [];
  for (const e of entries) {
    const inst = e.inst;
    s.spawnSeqCounter += 1;
    inst.state = 'loose';
    inst.spawnSeq = s.spawnSeqCounter;
    inst.held = null;
    inst.placed = null;
    addBody(s.world, {
      iid: inst.iid,
      x: e.x,
      y: e.y,
      vx: e.vx ?? 0,
      vy: e.vy ?? 0,
      angle: e.angle,
      av: e.av ?? 0,
      r: s.radii[inst.partId],
      spawnSeq: inst.spawnSeq,
    });
    iids.push(inst.iid);
  }
  effects.push({ type: 'spawned', iids });
}
