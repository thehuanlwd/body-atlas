/**
 * 任务对齐参数：POST /api/jobs/:id/align
 *
 * 作用：保存候选部件在人体预览上的位置、缩放、旋转与层级位置（需求 4.2）。
 * 写入 <root>/jobs/<jobId>/align.json，结构按性别分开：
 *   {
 *     "version": 1,
 *     "male":   { tx, ty, scale, rotate, cx, cy, z: { mode, ref? }, savedAt },
 *     "female": { ... }
 *   }
 *
 * 坐标系与变换（与 tools/svg-studio/align-preview.logic.mjs 一致）：
 *   候选 path 位于 viewBox 0 0 560 920 的坐标系中。(cx, cy) 是候选部件包围盒中心（未变换时），
 *   变换为  translate(tx, ty) · translate(cx, cy) · rotate(rotate°) · scale(scale) · translate(-cx, -cy)。
 *   即：先绕包围盒中心统一缩放并旋转，再整体平移 (tx, ty)。
 *
 * 这些参数与 assets-src/align/organ_align_params.json 的格式不兼容（那里的 x/y/sx/sy/r 针对部件自身的
 * vbW×vbH 局部坐标系），所以本模块只写 align.json，不触碰构建源数据，也不会影响 validate-assets。
 *
 * 面向用户的错误文案为英文。校验失败抛出 JobError（带 HTTP status）。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_ASSETS_ROOT,
  ALIGN_FILE,
  JobError,
  validateJobId,
  resolveJobDir,
  readJob,
  readJsonBody,
  readCandidateSvg,
  readJobAlign,
  writeFileAtomic,
} from './jobs.mjs';

export { ALIGN_FILE };

/** POST /api/jobs/:id/align 请求体大小上限（字节）。 */
export const MAX_ALIGN_BODY_BYTES = 4 * 1024;
export const ALIGN_VERSION = 1;
export const ALIGN_GENDERS = Object.freeze(['male', 'female']);
export const Z_MODES = Object.freeze(['top', 'bottom', 'before', 'after']);
/** 数值字段的闭区间范围。tx/ty 为平移量，cx/cy 为枢轴（包围盒中心，必须落在 viewBox 内）。 */
export const ALIGN_LIMITS = Object.freeze({
  tx: Object.freeze({ min: -560, max: 560 }),
  ty: Object.freeze({ min: -920, max: 920 }),
  scale: Object.freeze({ min: 0.05, max: 20 }),
  rotate: Object.freeze({ min: -360, max: 360 }),
  cx: Object.freeze({ min: 0, max: 560 }),
  cy: Object.freeze({ min: 0, max: 920 }),
});
/** 各字段保留的小数位数。 */
const DECIMALS = Object.freeze({ tx: 2, ty: 2, scale: 4, rotate: 2, cx: 2, cy: 2 });
const REF_RE = /^[a-z0-9_-]{1,64}$/;

function round(value, digits) {
  const f = 10 ** digits;
  const r = Math.round(value * f) / f;
  return r === 0 ? 0 : r; // 去掉 -0
}

function checkNumber(input, key) {
  const v = input[key];
  const { min, max } = ALIGN_LIMITS[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new JobError(`Invalid ${key}: expected a finite number between ${min} and ${max}`);
  }
  if (v < min || v > max) {
    throw new JobError(`Invalid ${key}: must be between ${min} and ${max}`);
  }
  return round(v, DECIMALS[key]);
}

/** 读取 organs 的 z-order（meta.json）；读不到时返回空数组。 */
export function readOrganZOrder(root = DEFAULT_ASSETS_ROOT) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(root, 'layers', 'organs', 'meta.json'), 'utf-8'));
    return Array.isArray(meta.zOrder) ? meta.zOrder.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * 校验层级位置。organs 图层支持 before / after（参照 meta.json 中已登记的器官）；
 * 其他图层只允许 top / bottom。缺省为 { mode: 'top' }。
 */
export function validateZPlacement(z, { layer, root = DEFAULT_ASSETS_ROOT } = {}) {
  if (z === undefined || z === null) return { mode: 'top' };
  if (typeof z !== 'object' || Array.isArray(z)) throw new JobError('Invalid z: expected an object');
  if (typeof z.mode !== 'string' || !Z_MODES.includes(z.mode)) {
    throw new JobError(`Invalid z.mode: expected one of ${Z_MODES.join(', ')}`);
  }
  if (z.mode === 'top' || z.mode === 'bottom') {
    if (z.ref !== undefined && z.ref !== null) throw new JobError(`z.ref is not allowed when z.mode is "${z.mode}"`);
    return { mode: z.mode };
  }
  if (layer !== 'organs') {
    throw new JobError(`z.mode "${z.mode}" is only supported for the organs layer`);
  }
  if (typeof z.ref !== 'string' || !REF_RE.test(z.ref) || z.ref !== path.basename(z.ref)) {
    throw new JobError('Invalid z.ref: expected a registered organ ID');
  }
  if (!readOrganZOrder(root).includes(z.ref)) {
    throw new JobError('Invalid z.ref: that organ is not registered in the z-order');
  }
  return { mode: z.mode, ref: z.ref };
}

/**
 * 校验并规范化对齐请求体，返回 { gender, entry }（entry 不含 savedAt）。
 * @param {object} input
 * @param {{layer: string, gender?: string}} job  任务记录（用于 z 规则与性别兼容检查）
 */
export function validateAlignInput(input, job, { root = DEFAULT_ASSETS_ROOT } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new JobError('Request body must be a JSON object');
  }
  if (typeof input.gender !== 'string' || !ALIGN_GENDERS.includes(input.gender)) {
    throw new JobError(`Invalid gender: expected one of ${ALIGN_GENDERS.join(', ')}`);
  }
  if (job.gender && job.gender !== 'both' && job.gender !== input.gender) {
    throw new JobError(`This job is for the ${job.gender} body only`);
  }
  const entry = {};
  for (const key of Object.keys(ALIGN_LIMITS)) entry[key] = checkNumber(input, key);
  entry.z = validateZPlacement(input.z, { layer: job.layer, root });
  return { gender: input.gender, entry };
}

/**
 * 保存对齐参数：校验 → 合并到 align.json（只替换该性别的条目）→ 原子写入。
 * 需要任务与候选 SVG 都存在。返回公开形态的 align（{ male?, female? }）。
 */
export function saveJobAlign({ jobId, input, root = DEFAULT_ASSETS_ROOT, now = new Date() }) {
  validateJobId(jobId);
  const job = readJob(jobId, root);
  if (readCandidateSvg(jobId, root) === null) {
    throw new JobError('This job has no candidate SVG yet; upload a mask first', 409);
  }
  const { gender, entry } = validateAlignInput(input, job, { root });

  const file = path.join(resolveJobDir(jobId, root), ALIGN_FILE);
  let current = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) current = parsed;
  } catch {
    // 不存在或损坏：从空记录开始
  }
  const next = { ...current, version: ALIGN_VERSION, [gender]: { ...entry, savedAt: now.toISOString() } };
  writeFileAtomic(file, JSON.stringify(next, null, 2) + '\n');
  return readJobAlign(jobId, root);
}

/**
 * 处理 POST /api/jobs/:id/align，返回 { status, body }。
 * 顺序：校验 ID → 读取 JSON（415 / 413 / 400）→ 任务存在（404）→ 候选存在（409）→ 字段校验（400）→ 写入。
 * 成功：200 { ok: true, align }；失败：{ ok: false, error }。
 */
export async function handleSaveAlignRequest(req, jobId, { root = DEFAULT_ASSETS_ROOT, now = new Date() } = {}) {
  try {
    validateJobId(jobId);
    const input = await readJsonBody(req, MAX_ALIGN_BODY_BYTES);
    const align = saveJobAlign({ jobId, input, root, now });
    return { status: 200, body: { ok: true, align } };
  } catch (err) {
    if (err instanceof JobError) return { status: err.status, body: { ok: false, error: err.message } };
    console.error('[align] unexpected error:', err);
    return { status: 500, body: { ok: false, error: 'Internal server error' } };
  }
}
