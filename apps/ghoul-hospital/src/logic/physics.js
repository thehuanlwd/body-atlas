// Physics_Engine：手写的二维圆形刚体近似（需求 13）。
// 依据 .kiro/specs/clocktower-lab-game/design.md 的 logic/physics.js 一节与「物理」设计决策。
// 纯 ES Module：不访问 DOM，不使用 Math.random。只用加减乘除与 Math.sqrt（IEEE 754 精确运算），
// 保证浏览器与 Node 中逐位一致（需求 13.9）。常量只从 config.js 读取。

import {
  ANG_DAMP_EARLY,
  ANG_DAMP_LATE,
  BOUNDS,
  DAMP_EARLY,
  DAMP_LATE,
  FIXED_STEP,
  FLOOR_ANG_FRICTION,
  FLOOR_FRICTION,
  FORCE_SLEEP_AGE,
  GRAVITY,
  LATE_AGE,
  MAX_STEPS_PER_FRAME,
  RESTITUTION,
  RESTING_SPEED,
  SLEEP_ANG,
  SLEEP_SPEED,
  SLEEP_STEPS,
  WAKE_SPEED,
} from '../config.js';

/** removeBody 唤醒邻居时使用的接触余量，Scene 单位（设计：中心距离 < rA + rB + 4）。 */
const WAKE_MARGIN = 4;
/** 判断越界时的容差，避免浮点舍入把恰好贴边的休眠部件误判为越界。 */
const BOUND_TOL = 1e-6;
/** stepsForFrame 返回的 acc 与 Fixed_Step 之间保留的最小余量，保证 acc < fixed。 */
const ACC_EPS = 1e-12;

/** 物理参数的默认值，全部来自 config.js。createWorld 的 params 可以逐项覆盖。 */
const DEFAULT_PARAMS = Object.freeze({
  gravity: GRAVITY,
  restitution: RESTITUTION,
  floorFriction: FLOOR_FRICTION,
  floorAngFriction: FLOOR_ANG_FRICTION,
  restingSpeed: RESTING_SPEED,
  wakeSpeed: WAKE_SPEED,
  sleepSpeed: SLEEP_SPEED,
  sleepAng: SLEEP_ANG,
  sleepSteps: SLEEP_STEPS,
  lateAge: LATE_AGE,
  forceSleepAge: FORCE_SLEEP_AGE,
  dampEarly: DAMP_EARLY,
  dampLate: DAMP_LATE,
  angDampEarly: ANG_DAMP_EARLY,
  angDampLate: ANG_DAMP_LATE,
});

/**
 * Body：一个 Loose_Part 的物理状态。角度单位为度，角速度单位为度每秒。
 * 线速度单位为 Scene 单位每秒，半径 r 为 Scene 单位。
 * @typedef {Object} Body
 * @property {string} iid       实例 ID，在世界内唯一
 * @property {number} x         圆心 x
 * @property {number} y         圆心 y
 * @property {number} vx        x 方向速度
 * @property {number} vy        y 方向速度（向下为正）
 * @property {number} angle     角度，度
 * @property {number} av        角速度，度每秒
 * @property {number} r         碰撞圆半径
 * @property {boolean} asleep   是否处于休眠状态
 * @property {number} calm      连续满足休眠阈值的步数
 * @property {number} age       醒着时经历的 Fixed_Step 数
 * @property {number} spawnSeq  生成顺序号，全部遍历按它升序进行
 */

/**
 * 创建空物理世界。
 * @param {{left:number, right:number, top:number, bottom:number}} [bounds=BOUNDS] Scene_Bounds
 * @param {Partial<typeof DEFAULT_PARAMS>} [params={}] 覆盖默认物理参数的项
 * @returns {{bodies: Body[], bounds: object, params: object}}
 */
export function createWorld(bounds = BOUNDS, params = {}) {
  return {
    bodies: [],
    bounds: { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom },
    params: { ...DEFAULT_PARAMS, ...params },
  };
}

/**
 * 按 spawnSeq 升序插入一个 Body。会就地补全缺省字段（vx、vy、angle、av、asleep、calm、age）。
 * 实例 ID 重复时抛出错误，因为这是调用方的编程错误。
 * @param {{bodies: Body[]}} world
 * @param {Body} body
 */
export function addBody(world, body) {
  const bodies = world.bodies;
  for (const other of bodies) {
    if (other.iid === body.iid) throw new Error(`addBody: duplicate iid ${String(body.iid)}`);
  }
  body.vx ??= 0;
  body.vy ??= 0;
  body.angle ??= 0;
  body.av ??= 0;
  body.asleep ??= false;
  body.calm ??= 0;
  body.age ??= 0;

  let i = bodies.length;
  while (i > 0 && bodies[i - 1].spawnSeq > body.spawnSeq) i -= 1;
  bodies.splice(i, 0, body);
}

/**
 * 移除一个 Body，并唤醒与它接触（中心距离 < rA + rB + WAKE_MARGIN）的休眠邻居（需求 13.7 的配套规则）。
 * 唤醒年龄已达 forceSleepAge 的邻居时，年龄重置为 0。否则兜底规则会让它唤醒后立即重新休眠，无法下落。
 * @param {{bodies: Body[], params: object}} world
 * @param {string} iid
 * @returns {boolean} 找到并移除时为 true
 */
export function removeBody(world, iid) {
  const bodies = world.bodies;
  const idx = bodies.findIndex((b) => b.iid === iid);
  if (idx < 0) return false;
  const [gone] = bodies.splice(idx, 1);

  const forceAge = world.params.forceSleepAge;
  for (const n of bodies) {
    if (!n.asleep) continue;
    const dx = n.x - gone.x;
    const dy = n.y - gone.y;
    const reach = gone.r + n.r + WAKE_MARGIN;
    if (dx * dx + dy * dy < reach * reach) {
      wake(n);
      if (n.age >= forceAge) n.age = 0;
    }
  }
  return true;
}

/**
 * 原地推进一个 Fixed_Step（需求 13.1 至 13.9）。单步顺序如下，所有遍历都按 spawnSeq 升序：
 *   0. 把非有限数值的 Body 重置到边界内安全点（需求 13 的 NaN/Infinity 防御）。
 *   1. 积分：对醒着的 Body 施加重力、阻尼，推进位置与角度，age += 1。
 *   2. 部件间碰撞，共两轮，每轮遍历 i < j 的全部对。
 *   3. 边界：醒着的 Body 越界时钳回边界内并反弹朝向边界的速度分量。
 *   4. 休眠：速度与角速度低于阈值则 calm 加 1，连续满足 SLEEP_STEPS 步或 age 达到 FORCE_SLEEP_AGE 后休眠。
 * 休眠 Body 不积分、不受重力，也不被推动，只可能被醒者唤醒。
 * @param {{bodies: Body[], bounds: object, params: object}} world
 * @param {number} dt 时间步长，秒（一般为 FIXED_STEP）
 */
export function step(world, dt) {
  const p = world.params;
  const bounds = world.bounds;
  const bodies = world.bodies;

  sanitizeAll(world);

  // 1. 积分
  for (const b of bodies) {
    if (b.asleep) continue;
    const early = b.age < p.lateAge;
    b.vy += p.gravity * dt;
    const lin = early ? p.dampEarly : p.dampLate;
    b.vx *= lin;
    b.vy *= lin;
    b.av *= early ? p.angDampEarly : p.angDampLate;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.angle += b.av * dt;
    b.age += 1;
  }

  // 2. 部件间碰撞，两轮
  for (let round = 0; round < 2; round += 1) {
    for (let i = 0; i < bodies.length; i += 1) {
      for (let j = i + 1; j < bodies.length; j += 1) {
        collidePair(bodies[i], bodies[j], p);
      }
    }
  }

  // 3. 边界。越界的休眠体先被唤醒，再与醒着的 Body 一起钳回边界内。
  for (const b of bodies) {
    if (b.asleep && outsideBounds(b, bounds)) wake(b);
    if (!b.asleep) clampToBounds(b, bounds, p);
  }

  sanitizeAll(world);

  // 4. 休眠
  for (const b of bodies) {
    if (b.asleep) continue;
    const speed = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
    b.calm = speed < p.sleepSpeed && Math.abs(b.av) < p.sleepAng ? b.calm + 1 : 0;
    if (b.calm >= p.sleepSteps || b.age >= p.forceSleepAge) sleep(b);
  }
}

/**
 * 把真实时间累积为固定步数（需求 13.1）。
 * 返回的 steps 不超过 maxSteps。若积压超过 maxSteps，多出的时间直接丢弃，返回的 acc 接近 fixed。
 * 返回的 acc 始终位于 [0, fixed)。
 * @param {number} acc 上一帧剩余的时间，秒
 * @param {number} frameDt 本帧真实耗时，秒；非正数或 NaN 视为 0
 * @param {number} [fixed=FIXED_STEP] Fixed_Step，秒
 * @param {number} [maxSteps=MAX_STEPS_PER_FRAME] 每帧最多执行的步数
 * @returns {{steps: number, acc: number}}
 */
export function stepsForFrame(acc, frameDt, fixed = FIXED_STEP, maxSteps = MAX_STEPS_PER_FRAME) {
  const total = (acc >= 0 ? acc : 0) + (frameDt > 0 ? frameDt : 0);
  const due = Math.floor(total / fixed);
  const steps = Math.min(maxSteps, due);
  let rest = total - steps * fixed;
  if (due > maxSteps) rest = fixed - ACC_EPS;
  if (rest < 0) rest = 0;
  if (rest >= fixed) rest = fixed - ACC_EPS;
  return { steps, acc: rest };
}

/**
 * 世界内全部 Body 是否都已休眠。空世界返回 true。
 * @param {{bodies: Body[]}} world
 * @returns {boolean}
 */
export function allAsleep(world) {
  for (const b of world.bodies) {
    if (!b.asleep) return false;
  }
  return true;
}

// ---------- 内部辅助函数 ----------

/** 唤醒一个休眠 Body，计数器清零。 */
function wake(b) {
  b.asleep = false;
  b.calm = 0;
}

/** 让一个 Body 休眠，速度清零。 */
function sleep(b) {
  b.asleep = true;
  b.vx = 0;
  b.vy = 0;
  b.av = 0;
}

/** 把朝向边界的速度分量 v 反弹为 −e·v；|v| 低于 restingSpeed 时归零（设计：边界反弹规则）。 */
function reflect(v, p) {
  return Math.abs(v) < p.restingSpeed ? 0 : -p.restitution * v;
}

/** 圆是否超出边界（带 BOUND_TOL 容差）。 */
function outsideBounds(b, bounds) {
  return (
    b.x - b.r < bounds.left - BOUND_TOL ||
    b.x + b.r > bounds.right + BOUND_TOL ||
    b.y - b.r < bounds.top - BOUND_TOL ||
    b.y + b.r > bounds.bottom + BOUND_TOL
  );
}

/**
 * 把醒着的 Body 钳回边界内（需求 13.3、13.4）。
 * 只有朝向边界运动的速度分量会被反弹，已经远离边界的分量保持不变。
 * 触地（中心在底边的钳制位置）时，切向速度乘 floorFriction，角速度乘 floorAngFriction。
 */
function clampToBounds(b, bounds, p) {
  const r = b.r;
  const minX = bounds.left + r;
  const maxX = bounds.right - r;
  const minY = bounds.top + r;
  const maxY = bounds.bottom - r;

  if (b.x < minX) {
    b.x = minX;
    if (b.vx < 0) b.vx = reflect(b.vx, p);
  } else if (b.x > maxX) {
    b.x = maxX;
    if (b.vx > 0) b.vx = reflect(b.vx, p);
  }

  if (b.y < minY) {
    b.y = minY;
    if (b.vy < 0) b.vy = reflect(b.vy, p);
  } else if (b.y > maxY) {
    b.y = maxY;
    if (b.vy > 0) b.vy = reflect(b.vy, p);
  }

  if (b.y >= maxY) {
    b.vx *= p.floorFriction;
    b.av *= p.floorAngFriction;
  }
}

/**
 * 一对 Body 的碰撞处理（需求 13.5），n 为从 a 指向 b 的单位向量，重叠量为 reach − d。
 * 两者都醒：各推开一半重叠量，接近时法向速度按 RESTING_SPEED 选择平均（非弹性）或交换后乘恢复系数。
 * 一醒一睡：接近速度超过 WAKE_SPEED 且睡者 age 小于 FORCE_SLEEP_AGE 时唤醒睡者，按"两者都醒"处理；
 *           否则睡者视为静态，醒者推开全部重叠量，朝睡者的法向速度反弹或归零。
 */
function collidePair(a, b, p) {
  if (a.asleep && b.asleep) return;

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const reach = a.r + b.r;
  const d2 = dx * dx + dy * dy;
  if (!(d2 < reach * reach)) return; // 含 NaN 在内都不接触

  const d = Math.sqrt(d2);
  const nx = d > 0 ? dx / d : 1;
  const ny = d > 0 ? dy / d : 0;
  const overlap = reach - d;

  if (a.asleep || b.asleep) {
    const sleeper = a.asleep ? a : b;
    const awake = a.asleep ? b : a;
    // (ux, uy) 指向从睡者到醒者的方向
    const s = awake === b ? 1 : -1;
    const ux = s * nx;
    const uy = s * ny;
    const vu = awake.vx * ux + awake.vy * uy; // 负值表示朝睡者运动
    const approach = -vu;

    if (approach > p.wakeSpeed && sleeper.age < p.forceSleepAge) {
      wake(sleeper); // 落入下方"两者都醒"的处理
    } else {
      awake.x += ux * overlap;
      awake.y += uy * overlap;
      if (vu < 0) {
        const target = approach < p.restingSpeed ? 0 : p.restitution * approach;
        awake.vx += (target - vu) * ux;
        awake.vy += (target - vu) * uy;
      }
      return;
    }
  }

  const vAn = a.vx * nx + a.vy * ny;
  const vBn = b.vx * nx + b.vy * ny;
  const half = overlap / 2;
  a.x -= nx * half;
  a.y -= ny * half;
  b.x += nx * half;
  b.y += ny * half;

  const closing = vAn - vBn;
  if (closing > 0) {
    let newA;
    let newB;
    if (closing < p.restingSpeed) {
      newA = (vAn + vBn) / 2;
      newB = newA;
    } else {
      newA = p.restitution * vBn;
      newB = p.restitution * vAn;
    }
    a.vx += (newA - vAn) * nx;
    a.vy += (newA - vAn) * ny;
    b.vx += (newB - vBn) * nx;
    b.vy += (newB - vBn) * ny;
  }
}

/**
 * 把非有限数值的 Body 重置到边界中心并清零速度（需求 13 的 NaN/Infinity 防御，不抛错）。
 * 重置后的 Body 会被唤醒，以便重新参与模拟。
 */
function sanitizeAll(world) {
  const bounds = world.bounds;
  for (const b of world.bodies) {
    const finite =
      Number.isFinite(b.x) &&
      Number.isFinite(b.y) &&
      Number.isFinite(b.vx) &&
      Number.isFinite(b.vy) &&
      Number.isFinite(b.angle) &&
      Number.isFinite(b.av);
    if (finite) continue;
    b.x = (bounds.left + bounds.right) / 2;
    b.y = (bounds.top + bounds.bottom) / 2;
    b.vx = 0;
    b.vy = 0;
    b.av = 0;
    if (!Number.isFinite(b.angle)) b.angle = 0;
    wake(b);
  }
}
