// 部件表：由骨骼与脏腑图层 JSON 生成 PartDef 表（Target_Pose、局部包围盒、碰撞半径、渲染数据）。
// 纯 ES Module：不访问 DOM，不使用随机数，不依赖外部包，可在 Node 中直接 import。
// 数据结构与计算规则见 .kiro/specs/clocktower-lab-game/design.md 的 logic/parts.js 章节与 Data Models / PartDef。

import { flattenPath, polylineBBox } from './geometry.js';

/** radiusBody 的下限与上限，Body_Space 单位（需求 13.6）。 */
const RADIUS_MIN = 8;
const RADIUS_MAX = 85;

/**
 * 匹配 SVG 元素上的 id 属性（含前导空白），属性值可为双引号或单引号。
 * 前导 \s+ 保证 data-id、xml:id 等不会被误删；url(#…) 引用不会被匹配。
 */
const ID_ATTR_RE = /\s+id\s*=\s*(?:"[^"]*"|'[^']*')/g;

/**
 * @typedef {{x: number, y: number, angle: number}} Pose  Body_Space 中心点，angle 单位为度
 * @typedef {{minX: number, minY: number, maxX: number, maxY: number}} LocalBBox  以 target 中心为原点
 * @typedef {{id: string, kind: 'bone'|'organ', target: Pose, localBBox: LocalBBox, radiusBody: number, render: object}} PartDef
 * @typedef {{order: string[], defs: Record<string, PartDef>}} PartTable
 */

function clamp(value, lo, hi) {
  return Math.min(hi, Math.max(lo, value));
}

function requireFinite(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`buildPartTable: ${label} 必须是有限数字，当前为 ${String(value)}`);
  }
  return value;
}

/** radiusBody = clamp(sqrt(w·h)/2, 8, 85)，w、h 为局部包围盒宽高。 */
function radiusOf(bbox) {
  const w = bbox.maxX - bbox.minX;
  const h = bbox.maxY - bbox.minY;
  return clamp(Math.sqrt(w * h) / 2, RADIUS_MIN, RADIUS_MAX);
}

/** 去掉 svg 片段中的全部 id 属性；其他属性（包括 url(#organ-shadow) 等引用）保持不变。 */
function stripIdAttributes(svg) {
  return svg.replace(ID_ATTR_RE, '');
}

/**
 * 取得某图层的规范顺序。explicitOrder（骨骼 partOrder、脏腑 zOrder）存在时优先使用，否则按 parts 对象的键序。
 * 同时校验顺序列表无重复，且与 parts 的键集合完全一致，避免部件被静默丢弃。
 * @param {object} layerJson 图层 JSON，其 parts 为以部件 ID 为键的对象
 * @param {unknown} explicitOrder 图层中的顺序字段，可能缺失
 * @param {string} label 用于错误信息的图层名
 * @returns {string[]}
 */
function orderOf(layerJson, explicitOrder, label) {
  const parts = layerJson.parts;
  if (parts === null || typeof parts !== 'object' || Array.isArray(parts)) {
    throw new TypeError(`buildPartTable: ${label} 的 parts 必须是以部件 ID 为键的对象`);
  }
  const keys = Object.keys(parts);
  const order = Array.isArray(explicitOrder) ? explicitOrder : keys;
  const unique = new Set(order);
  const matchesParts =
    unique.size === order.length &&
    order.length === keys.length &&
    order.every((id) => Object.hasOwn(parts, id));
  if (!matchesParts) {
    throw new Error(`buildPartTable: ${label} 的顺序列表与 parts 的部件 ID 不一致`);
  }
  return order;
}

/**
 * 骨骼 PartDef。target 为 {cx, cy, 0}；局部包围盒为 fillD 拍平后的包围盒减去 (cx, cy)。
 * @param {string} id
 * @param {object} raw skeleton.json 中的单个部件，字段含 fillD、inkD、cx、cy
 * @returns {PartDef}
 */
function boneDef(id, raw) {
  const cx = requireFinite(raw.cx, `${id}.cx`);
  const cy = requireFinite(raw.cy, `${id}.cy`);
  const bb = polylineBBox(flattenPath(raw.fillD));
  const localBBox = {
    minX: bb.minX - cx,
    minY: bb.minY - cy,
    maxX: bb.maxX - cx,
    maxY: bb.maxY - cy,
  };
  return {
    id,
    kind: 'bone',
    target: { x: cx, y: cy, angle: 0 },
    localBBox,
    radiusBody: radiusOf(localBBox),
    render: { fillD: raw.fillD, inkD: raw.inkD, cx, cy },
  };
}

/**
 * 脏腑 PartDef。target 为 {cx, cy, align.r}；局部包围盒为 [−vbW·sx/2, vbW·sx/2] × [−vbH·sy/2, vbH·sy/2]。
 * svg 片段在此处去掉全部 id 属性后缓存，使同一部件 ID 的多个实例不会产生重复 DOM id。
 * @param {string} id
 * @param {object} raw organs.json 中的单个部件，字段含 vbW、vbH、align{sx,sy,r}、cx、cy、svg
 * @returns {PartDef}
 */
function organDef(id, raw) {
  const align = raw.align ?? {};
  const vbW = requireFinite(raw.vbW, `${id}.vbW`);
  const vbH = requireFinite(raw.vbH, `${id}.vbH`);
  const sx = requireFinite(align.sx, `${id}.align.sx`);
  const sy = requireFinite(align.sy, `${id}.align.sy`);
  const r = requireFinite(align.r, `${id}.align.r`);
  const cx = requireFinite(raw.cx, `${id}.cx`);
  const cy = requireFinite(raw.cy, `${id}.cy`);
  if (typeof raw.svg !== 'string') {
    throw new TypeError(`buildPartTable: ${id}.svg 必须是字符串`);
  }
  const hw = (vbW * sx) / 2;
  const hh = (vbH * sy) / 2;
  const localBBox = { minX: -hw, minY: -hh, maxX: hw, maxY: hh };
  return {
    id,
    kind: 'organ',
    target: { x: cx, y: cy, angle: r },
    localBBox,
    radiusBody: radiusOf(localBBox),
    render: { svg: stripIdAttributes(raw.svg), vbW, vbH, sx, sy },
  };
}

/**
 * 由某性别的 skeleton 与 organs 图层 JSON 构建部件表。
 * order 为骨骼顺序（partOrder 优先）后接脏腑 zOrder，所有需要规范顺序的地方都使用它。
 * @param {object} skeletonJson `packages/body-atlas-assets/<gender>/skeleton.json`
 * @param {object} organsJson `packages/body-atlas-assets/<gender>/organs.json`
 * @returns {PartTable}
 */
export function buildPartTable(skeletonJson, organsJson) {
  const boneOrder = orderOf(skeletonJson, skeletonJson.partOrder, 'skeleton');
  const organOrder = orderOf(organsJson, organsJson.zOrder, 'organs');
  /** @type {Record<string, PartDef>} */
  const defs = {};
  for (const id of boneOrder) {
    defs[id] = boneDef(id, skeletonJson.parts[id]);
  }
  for (const id of organOrder) {
    if (Object.hasOwn(defs, id)) {
      throw new Error(`buildPartTable: 部件 ID "${id}" 同时出现在骨骼与脏腑中`);
    }
    defs[id] = organDef(id, organsJson.parts[id]);
  }
  return { order: [...boneOrder, ...organOrder], defs };
}

/**
 * 两张部件表的交集（Shared_Part_Set），按第一张表的 order 顺序返回。
 * @param {PartTable} tableMale
 * @param {PartTable} tableFemale
 * @returns {string[]}
 */
export function sharedPartIds(tableMale, tableFemale) {
  return tableMale.order.filter(
    (id) => Object.hasOwn(tableMale.defs, id) && Object.hasOwn(tableFemale.defs, id),
  );
}
