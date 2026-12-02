// 任务 2.3 属性测试：任意保存与回滚序列后，版本数量单调不减。
// 零依赖：用带固定种子的 mulberry32 自行实现随机生成与迭代。
// 失败时会打印种子（可用 PROP_SEED=<种子> 复现，PROP_ITERATIONS 可调整迭代次数）与操作序列反例。
// 运行：node --test scripts/lib/versions.property.test.mjs
// **Validates: Requirements 3.1, 3.2, 3.3**
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveVersion, listVersions, readVersion, rollbackVersion, makeTimestamp, VersionError } from './versions.mjs';

const ITERATIONS = process.env.PROP_ITERATIONS ? Math.max(1, Number(process.env.PROP_ITERATIONS) | 0) : 250;
const BASE_SEED = process.env.PROP_SEED ? Number(process.env.PROP_SEED) >>> 0 : 0x5eed2023;
const MAX_OPS = 30;

// ---------------------------------------------------------------------------
// 伪随机数与生成器
// ---------------------------------------------------------------------------

/** mulberry32：32 位种子，返回 [0,1) 的生成函数。 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const randInt = (rnd, lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1)); // 闭区间
const pick = (rnd, arr) => arr[Math.floor(rnd() * arr.length)];

// 小部件池，使同一部件被反复操作（版本才会累积、时间才会碰撞）
const LAYER_POOL = ['organs', 'skeleton', 'circulation'];
const PART_POOL = ['gan', 'xin', 'a_1'];
const SOURCE_POOL = ['manual', 'job:j_20261203_001', 'upload', 'a.b-c_d'];

/** 随机 SVG：非空白，含数字、换行与中文，保证不同迭代内容大多不同。 */
function randomSvg(rnd) {
  const n = randInt(rnd, 1, 6);
  const cmds = [];
  for (let i = 0; i < n; i++) cmds.push(`${i === 0 ? 'M' : 'L'}${randInt(rnd, 0, 560)} ${randInt(rnd, 0, 920)}`);
  const extra = pick(rnd, ['', '\n', '\r\n', '<!-- 脏腑 -->', '<title>肝 ✓</title>']);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 920">${extra}<path d="${cmds.join(' ')}Z"/></svg>\n`;
}

/**
 * 随机时钟：相对上一个时刻，等同（同一秒）、小幅后退、小幅前进、大幅跳变，
 * 秒数落在很小的范围内，保证碰撞频繁。
 */
function nextClock(rnd, prev) {
  const r = rnd();
  let sec;
  if (prev === null || r < 0.15) sec = randInt(rnd, 0, 6);
  else if (r < 0.5) sec = prev; // 时间相同
  else if (r < 0.7) sec = prev - randInt(rnd, 1, 4); // 时间倒退
  else if (r < 0.95) sec = prev + randInt(rnd, 1, 3); // 前进
  else sec = prev + randInt(rnd, 3600, 90000); // 跨分/时/日
  if (sec < 0) sec = 0;
  return sec;
}
const clockToDate = (sec) => new Date(2026, 0, 1, 0, 0, sec);

/** 生成操作序列（只描述意图；回滚的目标版本在执行时从真实历史中选取）。 */
function generateOps(rnd) {
  const n = randInt(rnd, 1, MAX_OPS);
  const ops = [];
  let clock = null;
  for (let i = 0; i < n; i++) {
    clock = nextClock(rnd, clock);
    const layer = pick(rnd, LAYER_POOL);
    const partId = pick(rnd, PART_POOL);
    const r = rnd();
    if (r < 0.5) {
      ops.push({ kind: 'save', layer, partId, svg: randomSvg(rnd), source: pick(rnd, SOURCE_POOL), clock });
    } else if (r < 0.88) {
      ops.push({ kind: 'rollback', layer, partId, pickRatio: rnd(), clock });
    } else {
      ops.push({ kind: 'rollbackMissing', layer, partId, variant: randInt(rnd, 0, 2), pickRatio: rnd(), clock });
    }
  }
  return ops;
}

// ---------------------------------------------------------------------------
// 属性检查
// ---------------------------------------------------------------------------

const keyOf = (layer, partId) => `${layer}/${partId}`;

/** 模型：每个部件曾出现过的版本 -> { svg, source }，以及最近一次提交使用过的最大时钟。 */
function newModel() {
  return { history: new Map(), maxClock: new Map(), counts: new Map() };
}

function snapshotCounts(root) {
  const counts = new Map();
  for (const layer of LAYER_POOL) {
    for (const partId of PART_POOL) counts.set(keyOf(layer, partId), listVersions({ layer, partId, root }).length);
  }
  return counts;
}

/** (2)(3)：对单个部件检查历史完整性与排序。 */
function checkPart(root, model, layer, partId) {
  const key = keyOf(layer, partId);
  const list = listVersions({ layer, partId, root });
  const hist = model.history.get(key) ?? new Map();

  // 数量：列表恰好等于模型记录的版本数（不丢、不多）
  assert.equal(list.length, hist.size, `${key} 版本数量与历史记录不一致`);

  // (3) 无重复且严格按版本号倒序（版本号字典序即时间顺序）
  const versions = list.map((v) => v.version);
  assert.equal(new Set(versions).size, versions.length, `${key} 版本号出现重复`);
  for (let i = 1; i < versions.length; i++) {
    assert.ok(versions[i - 1] > versions[i], `${key} 列表未按倒序排列: ${versions[i - 1]} 之后是 ${versions[i]}`);
  }

  // (2) 此前出现过的所有版本仍在，且内容与来源未变
  for (const [version, rec] of hist) {
    assert.ok(versions.includes(version), `${key} 历史版本 ${version} 丢失`);
    const now = readVersion({ layer, partId, version, root });
    assert.equal(now.svg, rec.svg, `${key} 历史版本 ${version} 的 SVG 内容被改动`);
    assert.equal(now.source, rec.source, `${key} 历史版本 ${version} 的 source 被改动`);
    const entry = list.find((v) => v.version === version);
    assert.equal(entry.source, rec.source, `${key} 列表中版本 ${version} 的 source 与记录不一致`);
  }
}

function applyOp(root, model, op, log) {
  const { layer, partId } = op;
  const key = keyOf(layer, partId);
  const now = clockToDate(op.clock);
  const before = snapshotCounts(root);
  const hist = model.history.get(key) ?? new Map();
  const prevVersions = new Set(hist.keys());
  const prevMaxClock = model.maxClock.get(key); // undefined 表示尚无版本

  let created = null; // { version, svg, source }

  if (op.kind === 'save') {
    const info = saveVersion({ layer, partId, svg: op.svg, source: op.source, root, now });
    created = { version: info.version, svg: op.svg, source: op.source };
    log.push(`save ${key} source=${op.source} now=${makeTimestamp(now)} -> ${info.version}`);
  } else if (op.kind === 'rollback') {
    const existing = [...hist.keys()];
    if (existing.length === 0) {
      // 没有任何版本可回滚：按“不存在的版本”处理，满足 (5)
      return applyMissing(root, model, { ...op, kind: 'rollbackMissing', variant: 0 }, log, before, now);
    }
    const target = existing[Math.min(existing.length - 1, Math.floor(op.pickRatio * existing.length))];
    const info = rollbackVersion({ layer, partId, version: target, root, now });
    // (4) 回滚新版本的内容等于所选版本，source 为 rollback:<version>
    assert.equal(info.source, `rollback:${target}`, 'rollbackVersion 返回的 source 不正确');
    created = { version: info.version, svg: hist.get(target).svg, source: `rollback:${target}` };
    log.push(`rollback ${key} target=${target} now=${makeTimestamp(now)} -> ${info.version}`);
  } else {
    return applyMissing(root, model, op, log, before, now);
  }

  // 记录新版本
  assert.ok(!prevVersions.has(created.version), `${key} 新版本号 ${created.version} 与已有版本重复（覆盖了历史）`);
  assert.ok(created.version.startsWith(makeTimestamp(now)), `${key} 新版本号 ${created.version} 不以注入时间 ${makeTimestamp(now)} 开头`);
  if (!model.history.has(key)) model.history.set(key, hist);
  hist.set(created.version, { svg: created.svg, source: created.source });
  model.maxClock.set(key, prevMaxClock === undefined ? op.clock : Math.max(prevMaxClock, op.clock));

  // (1) 当前部件恰好 +1，其他部件不变
  const after = snapshotCounts(root);
  for (const [k, c] of before) {
    const expected = k === key ? c + 1 : c;
    assert.equal(after.get(k), expected, `${k} 版本数量应为 ${expected}（操作前 ${c}），实际 ${after.get(k)}`);
    assert.ok(after.get(k) >= c, `${k} 版本数量减少`);
  }

  // (4) 读回新版本：内容与 source
  const readBack = readVersion({ layer, partId, version: created.version, root });
  assert.equal(readBack.svg, created.svg, `新版本 ${created.version} 的内容与预期不符`);
  assert.equal(readBack.source, created.source, `新版本 ${created.version} 的 source 与预期不符`);

  // 时间未倒退（不早于此前任何一次提交）时，新版本必须排在最前
  const list = listVersions({ layer, partId, root });
  if (prevMaxClock === undefined || op.clock >= prevMaxClock) {
    assert.equal(list[0].version, created.version, `${key} 时间未倒退时最新版本应排在最前，实际首项 ${list[0].version}`);
  }

  checkPart(root, model, layer, partId);
}

/** (5) 回滚到不存在的版本：抛 404，且各部件数量不变。 */
function applyMissing(root, model, op, log, before, now) {
  const { layer, partId } = op;
  const key = keyOf(layer, partId);
  const hist = model.history.get(key) ?? new Map();
  let missing;
  const existing = [...hist.keys()];
  if (op.variant === 1 && existing.length > 0) {
    // 在已有版本号后追加不存在的后缀
    const base = existing[Math.min(existing.length - 1, Math.floor(op.pickRatio * existing.length))].slice(0, 15);
    missing = `${base}_999`;
    if (hist.has(missing)) missing = '19990101_000000';
  } else if (op.variant === 2) {
    missing = '20991231_235959';
  } else {
    missing = '19990101_000000';
  }
  assert.ok(!hist.has(missing), '生成器给出的“不存在版本”实际存在');
  log.push(`rollback-missing ${key} target=${missing}`);
  assert.throws(
    () => rollbackVersion({ layer, partId, version: missing, root, now }),
    (err) => err instanceof VersionError && err.status === 404,
    `回滚到不存在的版本 ${missing} 应抛 404`
  );
  const after = snapshotCounts(root);
  for (const [k, c] of before) assert.equal(after.get(k), c, `${k} 在失败回滚后数量发生变化`);
  checkPart(root, model, layer, partId);
}

function runIteration(seed) {
  const rnd = mulberry32(seed);
  const ops = generateOps(rnd);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-versions-prop-'));
  const model = newModel();
  const log = [];
  try {
    for (const op of ops) applyOp(root, model, op, log);
    // 终局：所有部件再完整检查一遍
    for (const layer of LAYER_POOL) for (const partId of PART_POOL) checkPart(root, model, layer, partId);
  } catch (err) {
    const detail = [
      `属性被违反。种子: ${seed}（复现: PROP_SEED=${(seed - 0) >>> 0} PROP_ITERATIONS=1 node --test scripts/lib/versions.property.test.mjs ）`,
      `操作序列（已执行到失败步）:`,
      ...log.map((l, i) => `  ${i + 1}. ${l}`),
      `完整生成序列: ${JSON.stringify(ops.map(({ svg, ...rest }) => rest))}`,
      `原因: ${err && err.message}`,
    ].join('\n');
    const wrapped = new Error(detail, { cause: err });
    wrapped.stack = `${detail}\n${err && err.stack}`;
    throw wrapped;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  return root;
}

test(`属性：任意保存/回滚序列下版本数量单调不减且历史不变 (${ITERATIONS} 次, 基础种子 ${BASE_SEED})`, () => {
  const roots = [];
  for (let i = 0; i < ITERATIONS; i++) {
    // 每次迭代使用独立种子；PROP_ITERATIONS=1 时迭代 0 的种子即 PROP_SEED，便于复现
    const seed = (BASE_SEED + Math.imul(i, 0x9e3779b1)) >>> 0;
    roots.push(runIteration(seed));
  }
  // 临时目录均已清理
  for (const r of roots) assert.equal(fs.existsSync(r), false, `临时目录未清理: ${r}`);
});
