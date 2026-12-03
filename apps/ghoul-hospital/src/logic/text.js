// 英文文案格式化（需求 3.11、3.12、4.11、6.3、7.1、15.3、20.12、23.9）。
// 纯 ES Module：不访问 DOM，不使用 Math.random。
// 依据 .kiro/specs/clocktower-lab-game/design.md 的 logic/text.js 一节。
//
// 字符约定：partLabel 与 jarRow 的分隔符 " — " 为 em dash（U+2014），两侧各一个空格。
// 这是需求 15.3 与 20.12 明确指定的例外。除此之外，本模块输出的文本均为 ASCII 可打印字符。
// 源码中以 \u2014 转义书写，避免源文件编码问题。

import { MONSTERS } from '../config.js';
import { deriveSeed, mulberry32 } from './rng.js';

/** 部件名与属性之间的分隔符，em dash 两侧各一个空格（需求 15.3、20.12）。 */
const PART_SEPARATOR = ' \u2014 ';
/** Original_Instance 在 partLabel 末尾追加的后缀（需求 20.12）。 */
const ORIGINAL_SUFFIX = ' (original)';
/** 评语模板中的占位符，替换为 patientName（需求 23.9）。 */
const NAME_TOKEN = '{name}';
/** 某个星级没有可用模板时的回退文本（需求 23.9，设计文档错误处理表）。 */
const NO_WORDS_TEMPLATE = '{name} has no words.';

/** 已经发出过告警的键，保证同一缺失项只 console.warn 一次。 */
const warnedKeys = new Set();

/**
 * 发出一次告警。同一个 key 之后的调用不再输出。
 * @param {string} key
 * @param {string} message
 */
function warnOnce(key, message) {
  if (warnedKeys.has(key)) return;
  warnedKeys.add(key);
  console.warn(message);
}

/**
 * 判断 obj 是否自有属性 key。避免 'constructor' 之类的继承属性被误当作查表结果。
 * @param {object|null|undefined} obj
 * @param {string} key
 * @returns {boolean}
 */
function hasOwn(obj, key) {
  return obj !== null && obj !== undefined && Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * 部件的英文显示名。names 中存在非空字符串时使用之，否则回退为部件 ID，并对同一 ID 只告警一次。
 * @param {Record<string, string>} names part-names 映射
 * @param {string} partId
 * @returns {string}
 */
function partNameOf(names, partId) {
  const name = hasOwn(names, partId) ? names[partId] : undefined;
  if (typeof name === 'string' && name !== '') return name;
  warnOnce(`part:${partId}`, `text: missing display name for part "${partId}", using the id instead.`);
  return String(partId);
}

/**
 * 把模板中全部 {name} 替换为 patientName。使用 split/join，不解释正则，也不会只替换第一处。
 * @param {string} template
 * @param {string} patientName
 * @returns {string}
 */
function fillName(template, patientName) {
  return String(template).split(NAME_TOKEN).join(String(patientName));
}

/**
 * 怪物类型的英文显示名（需求 5.2、6.3）。
 * 六种类型从 config.js 的 MONSTERS 表取名，例如 'vampire' 返回 'Vampire'。
 * 未知类型原样返回。
 * @param {string} type monsterType
 * @returns {string}
 */
export function monsterName(type) {
  return hasOwn(MONSTERS, type) ? MONSTERS[type].name : type;
}

/**
 * 一条条款的英文描述（需求 4.11）。格式固定如下：
 *   replace(partId)           → "Replace the <Part Name>"
 *   require(partId, tiers[])  → "Needs a <Tier1 / Tier2> <Part Name>"，tiers 用 " / " 连接，冠词统一为 "a"
 *   forbid(tier)              → "No <Tier> parts"
 *   keep(partId)              → "Keep the original <Part Name>"
 * 部件名取自 names[partId]，缺失时回退为部件 ID。
 * @param {{type: string, partId?: string, tiers?: string[], tier?: string}} clause
 * @param {Record<string, string>} names 部件英文显示名
 * @returns {string}
 * @throws {RangeError} clause.type 不是四种模板之一
 */
export function describeClause(clause, names) {
  switch (clause.type) {
    case 'replace':
      return `Replace the ${partNameOf(names, clause.partId)}`;
    case 'require':
      return `Needs a ${clause.tiers.join(' / ')} ${partNameOf(names, clause.partId)}`;
    case 'forbid':
      return `No ${clause.tier} parts`;
    case 'keep':
      return `Keep the original ${partNameOf(names, clause.partId)}`;
    default:
      throw new RangeError(`describeClause: unknown clause type ${String(clause.type)}`);
  }
}

/**
 * 名牌文字（需求 6.3），格式为 "<patientName> (<Monster Type>)"，例如 "Count Bonewick (Vampire)"。
 * @param {{patientName: string, monsterType: string}} job
 * @returns {string}
 */
export function patientLabel(job) {
  return `${job.patientName} (${monsterName(job.monsterType)})`;
}

/**
 * 标本罐的一行文字（需求 15.3）。格式为 "<Part Name> — <Attribute>"，不含 original 后缀。
 * @param {{partId: string, attribute: string}} inst Part_Instance
 * @param {Record<string, string>} names 部件英文显示名
 * @returns {string}
 */
export function jarRow(inst, names) {
  return `${partNameOf(names, inst.partId)}${PART_SEPARATOR}${inst.attribute}`;
}

/**
 * 悬停、抓取提示的文字（需求 20.12）。格式为 "<Part Name> — <Attribute>"。
 * 当 isOriginal 为真时，末尾追加 " (original)"，例如 "Liver — Cursed (original)"。
 * @param {{partId: string, attribute: string}} inst Part_Instance
 * @param {Record<string, string>} names 部件英文显示名
 * @param {boolean} isOriginal 是否为 Original_Instance
 * @returns {string}
 */
export function partLabel(inst, names, isOriginal) {
  const text = jarRow(inst, names);
  return isOriginal ? text + ORIGINAL_SUFFIX : text;
}

/**
 * 屏幕固定位置的提示行（需求 3.11、3.12）。返回 1 至 2 行英文文本组成的数组。
 *
 * view 字段（设计文档未固定字段名，此处即为约定）：
 *   phase          Game_Phase 字符串
 *   zipperProgress Zipper_Progress，取值 [0, 1]
 *   bodyOpen       Body_Open 是否为真
 *   allSpareCut    当前 Batch 的 3 具 Hanging_Body 是否均已切开
 *
 * 第一行按以下优先级选择：
 *   board                                  → "Pick a job from the board."
 *   operating 且 zipperProgress < 1         → "Unzip the patient to begin."
 *   operating 且 zipperProgress = 1 且 bodyOpen 为假 → "Open the flaps."
 *   operating 且 bodyOpen 为真              → "Swap the parts, then zip it up."
 *   sewn                                   → "Throw the switch!"
 * 当 phase 为 operating 且 allSpareCut 为真时，在第一行之后追加 "Pull the lever for fresh spares."。
 * 其他阶段（arriving、activating、evaluation、fading）返回空数组。
 *
 * @param {{phase: string, zipperProgress: number, bodyOpen: boolean, allSpareCut: boolean}} view
 * @returns {string[]}
 */
export function hintFor(view) {
  const { phase, zipperProgress, bodyOpen, allSpareCut } = view;
  switch (phase) {
    case 'board':
      return ['Pick a job from the board.'];
    case 'operating': {
      const lines = [];
      if (zipperProgress < 1) {
        lines.push('Unzip the patient to begin.');
      } else if (!bodyOpen) {
        lines.push('Open the flaps.');
      } else {
        lines.push('Swap the parts, then zip it up.');
      }
      if (allSpareCut) lines.push('Pull the lever for fresh spares.');
      return lines;
    }
    case 'sewn':
      return ['Throw the switch!'];
    default:
      return [];
  }
}

/**
 * 按确定性随机选出一条评语（需求 23.9）。
 *
 * 候选列表为 templates[stars]。JavaScript 对象的键统一为字符串，所以 templates[String(stars)] 与
 * templates[stars] 取到的是同一个值，两种写法都能用。
 * 选中下标 = floor(mulberry32(deriveSeed(sessionSeed, 'review', jobRunId))() × 候选数)，同样的参数得到同样的评语。
 * 选中的模板中全部 {name} 被替换为 patientName。
 * 候选列表缺失或为空时，返回 "<patientName> has no words."。
 *
 * @param {Record<string, string[]>} templates Review_Templates，键为 "0" 至 "5"
 * @param {number} stars 星级，0 至 5 的整数
 * @param {number} sessionSeed Session_Seed
 * @param {number} jobRunId Job_Run_Id，整数
 * @param {string} patientName
 * @returns {string}
 */
export function pickReview(templates, stars, sessionSeed, jobRunId, patientName) {
  const list = templates !== null && typeof templates === 'object' ? templates[String(stars)] : undefined;
  if (!Array.isArray(list) || list.length === 0) {
    warnOnce(`review:${stars}`, `text: no review templates for ${stars} stars, using the fallback line.`);
    return fillName(NO_WORDS_TEMPLATE, patientName);
  }
  const rand = mulberry32(deriveSeed(sessionSeed, 'review', jobRunId));
  const idx = Math.floor(rand() * list.length);
  return fillName(list[idx], patientName);
}

/**
 * 金币读数（需求 7.1），格式为 "Coins: N"。N 为整数，负数直接输出，例如 "Coins: -15"。
 * @param {number} n Coin_Balance，整数
 * @returns {string}
 * @throws {TypeError} n 不是整数
 */
export function coinsText(n) {
  if (!Number.isInteger(n)) {
    throw new TypeError(`coinsText: expected an integer, got ${String(n)}`);
  }
  return `Coins: ${n}`;
}
