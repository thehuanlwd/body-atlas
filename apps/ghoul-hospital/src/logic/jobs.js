// Job_Board 的工单选取与 Job_Catalog 校验（需求 4、5）。
// 纯函数：不修改入参，不访问 DOM，不使用 Math.random。
// 设计依据：.kiro/specs/clocktower-lab-game/design.md 的 logic/jobs.js 章节与 jobs.json 数据结构。
//
// 目录可以是 Job 数组，也可以是 data/jobs.json 的整体对象 { version, jobs }。
// Job 形状：{ id, patientName, monsterType, request, reward, clauses }
// Clause 形状（字段名与 design.md 的 jobs.json 示例一致）：
//   { type: 'replace', partId }
//   { type: 'require', partId, tiers: [Attribute, ...] }
//   { type: 'forbid', tier: Attribute }
//   { type: 'keep', partId }

import { MONSTERS } from '../config.js';
import { deriveSeed, mulberry32, shuffledPrefix } from './rng.js';

/**
 * Job_Catalog 的最少条数（需求 4.1）。
 * 这是目录级阈值：validateCatalog 检查传入目录的条数，selectBoard 不检查条数。
 */
export const MIN_JOBS = 30;

/** request 的最大字符数（需求 4.9）。 */
export const MAX_REQUEST_LENGTH = 140;

const REWARD_MIN = 20;
const REWARD_MAX = 200;
const CLAUSES_MIN = 1;
const CLAUSES_MAX = 4;

/** 每个模板、每种怪物至少出现在的 Job 数（需求 4.8）。 */
const COVERAGE_MIN = 3;

const CLAUSE_TYPES = Object.freeze(['replace', 'require', 'forbid', 'keep']);

/** Attribute 的五个取值（需求 4.5，与 requirements.md 的 Attribute 定义一致）。 */
const TIERS = Object.freeze(['Common', 'Withered', 'Cursed', 'Cracked', 'Spectral']);

const JOB_FIELDS = Object.freeze(['id', 'patientName', 'monsterType', 'request', 'reward', 'clauses']);

/** 可打印 ASCII（0x20 至 0x7E）。 */
const PRINTABLE_ASCII = /^[\x20-\x7E]+$/;

/**
 * 为 Job_Board 选出 boardSize 张工单（需求 5.1、5.3、5.5）。
 *
 * 规范顺序：先按 id 用字符串 `<` 比较排序，不使用 localeCompare，避免结果依赖运行环境的语言设置。
 * 随机量：rand = mulberry32(deriveSeed(sessionSeed, 'board', boardIndex))，对规范顺序做部分 Fisher–Yates。
 * 因此结果只取决于目录内容、种子和序号，与目录的原始排列顺序无关。
 *
 * 不变量（需求 5.5）：目录条目数不少于 boardSize 时，返回恰好 boardSize 条 id 互不相同的 Job。
 * 条目数少于 boardSize 时，shuffledPrefix 返回全部条目的确定性随机排列，不报错。
 *
 * 返回的数组元素是目录中的原对象引用，不做深拷贝。
 *
 * @param {readonly object[] | {jobs: object[]}} catalog Job 数组，或 jobs.json 的整体对象
 * @param {number} sessionSeed uint32
 * @param {number} boardIndex 非负整数
 * @param {number} [boardSize=3]
 * @returns {object[]}
 * @throws {TypeError} catalog 既不是数组也不是含 jobs 数组的对象
 * @throws {RangeError} 目录中出现重复 id。调用方应先用 validateCatalog 排除非法工单。
 */
export function selectBoard(catalog, sessionSeed, boardIndex, boardSize = 3) {
  const jobs = jobsOf(catalog);
  if (jobs === null) {
    throw new TypeError('selectBoard: catalog must be an array of jobs or an object with a "jobs" array');
  }

  const seen = new Set();
  for (const job of jobs) {
    if (seen.has(job.id)) {
      throw new RangeError(`selectBoard: duplicate job id "${job.id}"`);
    }
    seen.add(job.id);
  }

  const sorted = jobs.slice().sort(compareById);
  const rand = mulberry32(deriveSeed(sessionSeed, 'board', boardIndex));
  return shuffledPrefix(rand, sorted, boardSize);
}

/**
 * 校验 Job_Catalog，返回错误字符串列表。空数组表示通过。覆盖需求 4.1 至 4.9 中可机器检查的条目。
 *
 * 错误格式：
 * - 单条 Job 错误：`jobs[<下标>] (id "<id>"): <说明>`
 * - 单个 Clause 错误：`jobs[<下标>] (id "<id>") clauses[<下标>]: <说明>`
 * - 目录级错误：`catalog: <说明>`
 * 下标从 0 开始，对应 catalog.jobs 的数组下标。id 不是字符串时省略括号部分。
 *
 * 阈值的作用范围：
 * - 条数下限 MIN_JOBS（需求 4.1）对任何传入的目录都检查。
 * - 模板覆盖与怪物覆盖（需求 4.8）只在条目数不少于 MIN_JOBS 时检查。
 *   条目数不足时每条 Job 只带一种 monsterType，六种怪物各 3 条的要求在数学上无法满足，继续检查只会产生重复噪声。
 *   条目数不足本身已经是一条错误，因此这个门槛不会掩盖真正的问题。
 * - 其余规则都是单条 Job 级检查，对每条 Job 都执行。
 *
 * @param {readonly object[] | {jobs: object[]}} catalog Job 数组，或 jobs.json 的整体对象
 * @param {Set<string> | readonly string[]} sharedPartSet Shared_Part_Set（需求 4.5），数组会转为 Set
 * @returns {string[]}
 * @throws {TypeError} sharedPartSet 既不是 Set 也不是数组
 */
export function validateCatalog(catalog, sharedPartSet) {
  const shared = toSet(sharedPartSet);
  const jobs = jobsOf(catalog);
  if (jobs === null) {
    return ['catalog: expected an array of jobs or an object with a "jobs" array'];
  }

  const errors = [];
  if (jobs.length < MIN_JOBS) {
    errors.push(`catalog: expected at least ${MIN_JOBS} jobs, found ${jobs.length} (requirement 4.1)`);
  }

  const firstIndexById = new Map();
  const jobsPerTemplate = new Map(CLAUSE_TYPES.map((t) => [t, 0]));
  const jobsPerMonster = new Map(Object.keys(MONSTERS).map((m) => [m, 0]));

  jobs.forEach((job, index) => {
    const { templates, monsterType } = checkJob(job, index, shared, firstIndexById, errors);
    for (const t of templates) {
      jobsPerTemplate.set(t, jobsPerTemplate.get(t) + 1);
    }
    if (jobsPerMonster.has(monsterType)) {
      jobsPerMonster.set(monsterType, jobsPerMonster.get(monsterType) + 1);
    }
  });

  if (jobs.length >= MIN_JOBS) {
    for (const [t, n] of jobsPerTemplate) {
      if (n < COVERAGE_MIN) {
        errors.push(`catalog: clause template "${t}" appears in ${n} jobs, needs at least ${COVERAGE_MIN} (requirement 4.8)`);
      }
    }
    for (const [m, n] of jobsPerMonster) {
      if (n < COVERAGE_MIN) {
        errors.push(`catalog: monsterType "${m}" appears in ${n} jobs, needs at least ${COVERAGE_MIN} (requirement 4.8)`);
      }
    }
  }

  return errors;
}

/**
 * 检查单条 Job，并把问题追加到 errors。
 * @returns {{templates: Set<string>, monsterType: unknown}} 用于目录级覆盖统计
 */
function checkJob(job, index, shared, firstIndexById, errors) {
  if (!isRecord(job)) {
    errors.push(`jobs[${index}]: job must be an object`);
    return { templates: new Set(), monsterType: undefined };
  }

  const label = jobLabel(index, job);
  const fail = (message) => errors.push(`${label}: ${message}`);
  const has = (field) => job[field] !== undefined;

  for (const field of JOB_FIELDS) {
    if (!has(field)) fail(`missing field "${field}" (requirement 4.2)`);
  }

  if (has('id')) {
    if (typeof job.id !== 'string' || job.id === '') {
      fail('id must be a non-empty string (requirement 4.2)');
    } else if (firstIndexById.has(job.id)) {
      fail(`duplicate id, first used at jobs[${firstIndexById.get(job.id)}] (requirement 4.2)`);
    } else {
      firstIndexById.set(job.id, index);
    }
  }

  if (has('patientName')) {
    const problem = textProblem(job.patientName);
    if (problem) fail(`patientName ${problem} (requirement 4.9)`);
  }

  if (has('request')) {
    const problem = textProblem(job.request);
    if (problem) {
      fail(`request ${problem} (requirement 4.9)`);
    } else if (job.request.length > MAX_REQUEST_LENGTH) {
      fail(`request has ${job.request.length} characters, limit is ${MAX_REQUEST_LENGTH} (requirement 4.9)`);
    }
  }

  if (has('monsterType') && !ownKey(MONSTERS, job.monsterType)) {
    fail(`monsterType ${show(job.monsterType)} is not a key of config MONSTERS`);
  }

  if (has('reward') && !(Number.isInteger(job.reward) && job.reward >= REWARD_MIN && job.reward <= REWARD_MAX)) {
    fail(`reward must be an integer from ${REWARD_MIN} to ${REWARD_MAX}, got ${show(job.reward)} (requirement 4.3)`);
  }

  const templates = new Set();
  if (has('clauses')) {
    if (!Array.isArray(job.clauses)) {
      fail('clauses must be an array (requirement 4.2)');
    } else {
      if (job.clauses.length < CLAUSES_MIN || job.clauses.length > CLAUSES_MAX) {
        fail(`clauses must have ${CLAUSES_MIN} to ${CLAUSES_MAX} entries, found ${job.clauses.length} (requirement 4.3)`);
      }
      const valid = [];
      job.clauses.forEach((clause, k) => {
        if (isRecord(clause) && CLAUSE_TYPES.includes(clause.type)) {
          templates.add(clause.type);
        }
        const parsed = checkClause(clause, `${label} clauses[${k}]`, shared, errors);
        if (parsed) valid.push({ k, clause: parsed });
      });
      checkClauseConflicts(label, valid, errors);
    }
  }

  return { templates, monsterType: job.monsterType };
}

/**
 * 检查单个 Clause 的模板类型与参数（需求 4.4、4.5、4.7）。
 * @returns {object | null} 合法时返回原 Clause，否则返回 null（错误已写入 errors）
 */
function checkClause(clause, where, shared, errors) {
  const fail = (message) => errors.push(`${where}: ${message}`);

  if (!isRecord(clause)) {
    fail('clause must be an object');
    return null;
  }

  const { type } = clause;
  if (!CLAUSE_TYPES.includes(type)) {
    fail(`unknown template ${show(type)}, expected replace, require, forbid or keep (requirement 4.4)`);
    return null;
  }

  if (type === 'forbid') {
    if (!TIERS.includes(clause.tier)) {
      fail(`forbid tier ${show(clause.tier)} is not an Attribute value (requirement 4.5)`);
      return null;
    }
    if (clause.tier === 'Common') {
      fail('forbid("Common") is not allowed (requirement 4.7)');
      return null;
    }
    return clause;
  }

  if (!shared.has(clause.partId)) {
    fail(`partId ${show(clause.partId)} is not in Shared_Part_Set (requirement 4.5)`);
    return null;
  }

  if (type === 'require') {
    if (!Array.isArray(clause.tiers) || clause.tiers.length === 0) {
      fail('require tiers must be a non-empty array (requirement 4.5)');
      return null;
    }
    const unknown = clause.tiers.filter((t) => !TIERS.includes(t));
    if (unknown.length > 0) {
      fail(`require tiers contain ${unknown.map((t) => show(t)).join(', ')}, which are not Attribute values (requirement 4.5)`);
      return null;
    }
  }

  return clause;
}

/**
 * 检查同一 Job 内 Clause 之间的冲突（需求 4.6、4.7）。
 * @param {string} label Job 的标签
 * @param {{k: number, clause: object}[]} valid 通过单条检查的 Clause 及其下标
 */
function checkClauseConflicts(label, valid, errors) {
  const replaceIndex = new Map();
  for (const { k, clause } of valid) {
    if (clause.type === 'replace' && !replaceIndex.has(clause.partId)) {
      replaceIndex.set(clause.partId, k);
    }
  }
  for (const { k, clause } of valid) {
    if (clause.type === 'keep' && replaceIndex.has(clause.partId)) {
      errors.push(
        `${label} clauses[${k}]: keep("${clause.partId}") conflicts with clauses[${replaceIndex.get(clause.partId)}] replace("${clause.partId}") (requirement 4.6)`,
      );
    }
  }

  const forbids = valid.filter(({ clause }) => clause.type === 'forbid');
  for (const { k, clause } of valid) {
    if (clause.type !== 'require') continue;
    for (const f of forbids) {
      if (clause.tiers.every((t) => t === f.clause.tier)) {
        errors.push(
          `${label} clauses[${k}]: require tiers contain only "${f.clause.tier}", which conflicts with clauses[${f.k}] forbid("${f.clause.tier}") (requirement 4.7)`,
        );
      }
    }
  }
}

/** 返回 null 表示合法，否则返回问题描述（不含字段名）。 */
function textProblem(value) {
  if (typeof value !== 'string') return `must be a string, got ${show(value)}`;
  if (value.trim() === '') return 'must not be empty';
  if (!PRINTABLE_ASCII.test(value)) return 'must contain only printable ASCII';
  return null;
}

/** 接受 Job 数组，或含 jobs 数组的 jobs.json 整体对象；其他输入返回 null。 */
function jobsOf(catalog) {
  if (Array.isArray(catalog)) return catalog;
  if (isRecord(catalog) && Array.isArray(catalog.jobs)) return catalog.jobs;
  return null;
}

/** 接受 Set 或数组，统一为 Set。 */
function toSet(sharedPartSet) {
  if (sharedPartSet instanceof Set) return sharedPartSet;
  if (Array.isArray(sharedPartSet)) return new Set(sharedPartSet);
  throw new TypeError('validateCatalog: sharedPartSet must be a Set or an array of partIds');
}

function compareById(a, b) {
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function jobLabel(index, job) {
  const id = typeof job.id === 'string' ? job.id : null;
  return id === null ? `jobs[${index}]` : `jobs[${index}] (id "${id}")`;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function ownKey(obj, key) {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(obj, key);
}

/** 用于错误信息的值展示。undefined 与函数等无法 JSON 化的值退回 String()。 */
function show(value) {
  return JSON.stringify(value) ?? String(value);
}
