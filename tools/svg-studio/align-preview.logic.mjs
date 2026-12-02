// 候选部件人体预览与对齐的纯函数逻辑（无 DOM 依赖，可在 Node 下用 node:test 测试）。
// 浏览器端的 DOM 部分见 align-preview.js。面向用户的文案为英文。
//
// 坐标系与变换（与服务端 scripts/lib/align.mjs 一致）：
//   候选 path 位于 viewBox 0 0 560 920 中；(cx, cy) 为候选部件包围盒中心。
//   变换 = translate(tx, ty) · translate(cx, cy) · rotate(rotate°) · scale(scale) · translate(-cx, -cy)
//   即先绕包围盒中心统一缩放并旋转，再整体平移 (tx, ty)；包围盒中心最终落在 (cx + tx, cy + ty)。
import { validateJobId } from './job-panel.logic.mjs';

export const VIEW_W = 560;
export const VIEW_H = 920;

/** 与服务端 ALIGN_LIMITS 保持一致（测试里有交叉校验）。 */
export const ALIGN_LIMITS = Object.freeze({
  tx: Object.freeze({ min: -560, max: 560 }),
  ty: Object.freeze({ min: -920, max: 920 }),
  scale: Object.freeze({ min: 0.05, max: 20 }),
  rotate: Object.freeze({ min: -360, max: 360 }),
  cx: Object.freeze({ min: 0, max: 560 }),
  cy: Object.freeze({ min: 0, max: 920 }),
});
export const ALIGN_KEYS = Object.freeze(Object.keys(ALIGN_LIMITS));
/** 可由用户调整的字段（cx / cy 由包围盒决定）。 */
export const ADJUST_KEYS = Object.freeze(['tx', 'ty', 'scale', 'rotate']);
export const DECIMALS = Object.freeze({ tx: 2, ty: 2, scale: 4, rotate: 2, cx: 2, cy: 2 });
export const ALIGN_GENDERS = Object.freeze(['male', 'female']);
export const Z_MODES = Object.freeze(['top', 'bottom', 'before', 'after']);

/** 图层自下而上的堆叠顺序（皮肤在最底，不参与候选部件）。 */
export const LAYER_STACK = Object.freeze(['muscle', 'skeleton', 'organs', 'circulation']);

/** 未调整时的默认对齐（枢轴默认取画布中心，实际使用时用包围盒中心覆盖）。 */
export const DEFAULT_ALIGN = Object.freeze({
  tx: 0, ty: 0, scale: 1, rotate: 0, cx: VIEW_W / 2, cy: VIEW_H / 2,
});

// ---------------------------------------------------------------------------
// 数值裁剪与校验
// ---------------------------------------------------------------------------

export function roundTo(value, digits) {
  const f = 10 ** digits;
  const r = Math.round(value * f) / f;
  return r === 0 ? 0 : r; // 去掉 -0
}

/** 把值裁剪进字段范围并四舍五入；非有限数返回 fallback。 */
export function clampField(key, value, fallback = DEFAULT_ALIGN[key]) {
  const lim = ALIGN_LIMITS[key];
  if (!lim) throw new Error(`Unknown align field: ${key}`);
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback;
  return roundTo(Math.min(lim.max, Math.max(lim.min, n)), DECIMALS[key]);
}

/** 以 base 为底，用 patch 中的字段覆盖并逐项裁剪，返回完整的对齐对象。 */
export function clampAlign(patch = {}, base = DEFAULT_ALIGN) {
  const out = {};
  for (const key of ALIGN_KEYS) {
    const fallback = base && Number.isFinite(base[key]) ? base[key] : DEFAULT_ALIGN[key];
    out[key] = clampField(key, patch && patch[key] !== undefined ? patch[key] : fallback, fallback);
  }
  return out;
}

/** 严格校验（保存前使用）：每个字段必须是范围内的有限数。 */
export function validateAlign(align) {
  const errors = {};
  for (const key of ALIGN_KEYS) {
    const v = align ? align[key] : undefined;
    const { min, max } = ALIGN_LIMITS[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) errors[key] = `${key} must be a finite number`;
    else if (v < min || v > max) errors[key] = `${key} must be between ${min} and ${max}`;
  }
  return { ok: Object.keys(errors).length === 0, errors };
}

// ---------------------------------------------------------------------------
// 变换矩阵
// ---------------------------------------------------------------------------

/** 2D 仿射矩阵 { a, b, c, d, e, f }，与 SVG matrix(a b c d e f) 同义。 */
export function multiply(m, n) {
  return {
    a: m.a * n.a + m.c * n.b,
    b: m.b * n.a + m.d * n.b,
    c: m.a * n.c + m.c * n.d,
    d: m.b * n.c + m.d * n.d,
    e: m.a * n.e + m.c * n.f + m.e,
    f: m.b * n.e + m.d * n.f + m.f,
  };
}

const translateM = (x, y) => ({ a: 1, b: 0, c: 0, d: 1, e: x, f: y });
const scaleM = (s) => ({ a: s, b: 0, c: 0, d: s, e: 0, f: 0 });
function rotateM(deg) {
  const r = (deg * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  return { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 };
}

/** 对齐参数 → 矩阵。 */
export function buildMatrix({ tx = 0, ty = 0, scale = 1, rotate = 0, cx = 0, cy = 0 } = {}) {
  let m = translateM(tx, ty);
  m = multiply(m, translateM(cx, cy));
  m = multiply(m, rotateM(rotate));
  m = multiply(m, scaleM(scale));
  return multiply(m, translateM(-cx, -cy));
}

export function applyMatrix(m, x, y) {
  return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}

const fmt = (n, d = 4) => String(roundTo(n, d));

/** 对齐参数 → SVG transform 属性值（与 buildMatrix 等价，便于阅读与调试）。 */
export function alignToTransform(align) {
  const a = clampAlign(align);
  return (
    `translate(${fmt(a.tx, 2)} ${fmt(a.ty, 2)}) translate(${fmt(a.cx, 2)} ${fmt(a.cy, 2)}) ` +
    `rotate(${fmt(a.rotate, 2)}) scale(${fmt(a.scale, 4)}) translate(${fmt(-a.cx, 2)} ${fmt(-a.cy, 2)})`
  );
}

/** 拖拽：起始参数加上 SVG 坐标系中的位移，得到裁剪后的新 tx / ty。 */
export function dragTranslate(start, dx, dy) {
  return {
    tx: clampField('tx', (start.tx || 0) + dx),
    ty: clampField('ty', (start.ty || 0) + dy),
  };
}

// ---------------------------------------------------------------------------
// z-order 与图层位置
// ---------------------------------------------------------------------------

/**
 * 在已渲染的部件 ID 顺序（自下而上）中计算候选部件的插入位置。
 * @param {string[]} order  当前渲染顺序，下标 0 在最底层
 * @param {{mode?: string, ref?: string}} z
 * @returns {{where: 'start'|'end'|'before'|'after', anchorId: string|null}}
 *   before：插到 anchorId 之前（画在它下面）；after：插到 anchorId 之后（画在它上面）。
 *   mode 未知、或 before/after 的参照不在 order 中时，退回到最上层。
 */
export function computeInsertion(order, z) {
  const ids = Array.isArray(order) ? order : [];
  const mode = z && z.mode;
  if (mode === 'bottom') return { where: 'start', anchorId: null };
  if ((mode === 'before' || mode === 'after') && typeof z.ref === 'string' && ids.includes(z.ref)) {
    return { where: mode, anchorId: z.ref };
  }
  return { where: 'end', anchorId: null };
}

/**
 * 新部件的默认层级位置。organs 图层中，若部件 ID 已登记（替换已有器官），默认放在它的正上方，
 * 方便对比；未登记的新部件默认放在最上层，用户可改为插到某个器官之前或之后。
 */
export function defaultPlacement({ layer, partId, zOrder = [] } = {}) {
  if (layer === 'organs' && typeof partId === 'string' && zOrder.includes(partId)) {
    return { mode: 'after', ref: partId };
  }
  return { mode: 'top' };
}

/** 层级位置选项在当前图层 / 性别下是否合法：before / after 仅用于 organs。 */
export function normalizePlacement(z, { layer, zOrder = [] } = {}) {
  const mode = z && Z_MODES.includes(z.mode) ? z.mode : 'top';
  if (mode === 'top' || mode === 'bottom') return { mode };
  if (layer !== 'organs') return { mode: 'top' };
  if (typeof z.ref === 'string' && zOrder.includes(z.ref)) return { mode, ref: z.ref };
  return { mode: 'top' };
}

/** 可作为参照的器官：在 meta.json 的 zOrder 中，且适用于当前性别。保持 z-order 顺序。 */
export function placementRefs(meta, gender) {
  const zOrder = meta && Array.isArray(meta.zOrder) ? meta.zOrder : [];
  const organs = (meta && meta.organs) || {};
  return zOrder.filter((id) => {
    const m = organs[id];
    return m && (m.gender === 'both' || m.gender === gender);
  });
}

/**
 * 候选部件在 studio 画布（nodes-layer）中的最终位置。
 * studio 一次只渲染一个图层（预设）。候选所属图层与当前预设不同时，按图层堆叠顺序放到所有节点之下或之上；
 * 同一图层时，organs 按 z-order 插入，其他图层放在层组的最上层或最底层。
 * @param {{layer: string, activeLayer: string, order: string[], z: object}} p
 */
export function resolveDomPlacement({ layer, activeLayer, order, z }) {
  const rank = (l) => LAYER_STACK.indexOf(l);
  if (layer !== activeLayer) {
    const lr = rank(layer);
    const ar = rank(activeLayer);
    if (lr >= 0 && ar >= 0 && lr < ar) return { where: 'start', anchorId: null };
    return { where: 'end', anchorId: null };
  }
  if (layer === 'organs') return computeInsertion(order, z);
  return computeInsertion(order, { mode: z && z.mode === 'bottom' ? 'bottom' : 'top' });
}

// ---------------------------------------------------------------------------
// 请求与响应
// ---------------------------------------------------------------------------

export function alignUrl(jobId) {
  const v = validateJobId(jobId);
  if (!v.ok) throw new Error(v.error);
  return `/api/jobs/${encodeURIComponent(v.value)}/align`;
}

/** 生成 POST /api/jobs/:id/align 的请求体；校验失败时抛出带原因的 Error。 */
export function buildSavePayload({ gender, align, z }) {
  if (!ALIGN_GENDERS.includes(gender)) throw new Error('Choose the male or female body to save an alignment');
  const a = clampAlign(align);
  const check = validateAlign(a);
  if (!check.ok) throw new Error(Object.values(check.errors)[0]);
  const zz = z && Z_MODES.includes(z.mode) ? z : { mode: 'top' };
  const payload = { gender, ...a, z: zz.ref && (zz.mode === 'before' || zz.mode === 'after') ? { mode: zz.mode, ref: zz.ref } : { mode: zz.mode } };
  return payload;
}

/** job.align[gender]（服务端公开形态）→ 本地编辑状态 { align, z }；没有有效条目时返回 null。 */
export function fromSavedEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (!ALIGN_KEYS.every((k) => Number.isFinite(entry[k]))) return null;
  const align = clampAlign(entry);
  const z = entry.z && Z_MODES.includes(entry.z.mode) ? { mode: entry.z.mode, ...(entry.z.ref ? { ref: entry.z.ref } : {}) } : { mode: 'top' };
  return { align, z };
}

/** 两组对齐参数与层级位置是否相同（用于判断未保存的修改）。 */
export function sameAlign(a, b) {
  if (!a || !b) return false;
  const pa = a.align || {};
  const pb = b.align || {};
  if (!ALIGN_KEYS.every((k) => pa[k] === pb[k])) return false;
  const za = a.z || { mode: 'top' };
  const zb = b.z || { mode: 'top' };
  return za.mode === zb.mode && (za.ref || null) === (zb.ref || null);
}

/** 候选 path 列表的指纹，用来判断候选是否变化（重新上传掩膜后会变）。 */
export function pathsSignature(paths) {
  if (!Array.isArray(paths)) return '';
  let h = 0;
  let len = 0;
  for (const p of paths) {
    const s = `${p.fillRule || ''}|${p.d || ''};`;
    len += s.length;
    for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  }
  return `${paths.length}:${len}:${(h >>> 0).toString(16)}`;
}
