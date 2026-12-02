/**
 * 生成任务：创建、校验与持久化。
 *
 * 状态机：created → masked → vectorized → needs_review | ready → published
 * （ready → published 由 build.mjs 的发布流程完成；发布失败时任务保持 ready，并记录 publishError，可重试）
 *
 * 存储布局（相对 assets-src/，该目录由 .gitignore 忽略，不入库）：
 *   jobs/<jobId>/job.json      任务记录
 *   jobs/<jobId>/...           后续任务（掩膜图、中间结果、候选 SVG）也放在同一目录
 *
 * jobId 形如 j_YYYYMMDD_NNN（本地日期 + 当日序号）。任务目录用非递归 mkdir 原子创建，
 * 同一天内并发创建也不会拿到相同 ID。
 *
 * 面向用户的错误文案为英文。校验失败抛出 JobError（带 HTTP status）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DEFAULT_ASSETS_ROOT, LAYERS, validateLayer, validatePartId, listVersions } from './versions.mjs';
import { decodeMask, extractContours, maskToPath, maskToSvg } from './vectorize.mjs';

export { DEFAULT_ASSETS_ROOT };

/** 任务状态（状态机顺序）。 */
export const JOB_STATUSES = Object.freeze(['created', 'masked', 'vectorized', 'needs_review', 'ready', 'published']);
export const STYLES = Object.freeze(['realistic', 'minimal']);
export const GENDERS = Object.freeze(['male', 'female', 'both']);
export const DEFAULT_GENDER = 'both';
export const DEFAULT_EXPECTED_PARTS = 1;
export const MAX_EXPECTED_PARTS = 64;
/** POST /api/jobs 请求体大小上限（字节）。 */
export const MAX_JOB_BODY_BYTES = 16 * 1024;
/** POST /api/jobs/:id/mask 请求体（原始 PNG）大小上限（字节）。 */
export const MAX_MASK_BYTES = 5 * 1024 * 1024;
/** 掩膜图像素数上限（宽 × 高），防止小体积 PNG 解压成巨大位图。 */
export const MAX_MASK_PIXELS = 4096 * 4096;
/** 未指定时抠取的颜色与容差（RGB 欧氏距离，0–255 的整数）。 */
export const DEFAULT_MASK_COLOR = '#ffffff';
export const DEFAULT_MASK_TOLERANCE = 30;
export const MAX_MASK_TOLERANCE = 255;
/** 任务目录内的固定文件名（不使用客户端提供的文件名）。 */
export const MASK_FILE = 'mask.png';
export const MASK_REJECTED_FILE = 'mask.rejected.png';
export const CANDIDATE_FILE = 'candidate.svg';
export const PNG_SIGNATURE = Object.freeze([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 图层名到 assets-src/layers/ 下目录名的映射（muscle 的源数据目录叫 flesh）。 */
export const LAYER_DIRS = Object.freeze({
  skeleton: 'skeleton',
  organs: 'organs',
  circulation: 'circulation',
  muscle: 'flesh',
});

const JOB_ID_RE = /^j_\d{8}_\d{3,}$/;
const MAX_SAME_DAY = 100000;

export const EXISTING_NOTICE = 'will create a new version instead of overwriting';

export class JobError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'JobError';
    this.status = status;
  }
}

function show(value) {
  return String(value).slice(0, 40);
}

// ---------------------------------------------------------------------------
// 校验
// ---------------------------------------------------------------------------

/** 校验部件名：去首尾空白后必须是纯文件名且仅含小写字母、数字、下划线、连字符（最长 64 位）。 */
export function validateJobName(name) {
  if (typeof name !== 'string' || name.trim() === '') {
    throw new JobError('Part name is required');
  }
  const trimmed = name.trim();
  try {
    return validatePartId(trimmed);
  } catch {
    throw new JobError('Invalid part name: use only lowercase letters, digits, "_" and "-" (max 64 characters)');
  }
}

export function validateJobLayer(layer) {
  try {
    return validateLayer(layer);
  } catch {
    throw new JobError(`Unknown layer "${show(layer)}": expected one of ${LAYERS.join(', ')}`);
  }
}

export function validateJobStyle(style) {
  if (typeof style !== 'string' || !STYLES.includes(style)) {
    throw new JobError(`Invalid style: expected one of ${STYLES.join(', ')}`);
  }
  return style;
}

export function validateJobGender(gender) {
  if (gender === undefined || gender === null) return DEFAULT_GENDER;
  if (typeof gender !== 'string' || !GENDERS.includes(gender)) {
    throw new JobError(`Invalid gender: expected one of ${GENDERS.join(', ')}`);
  }
  return gender;
}

export function validateExpectedParts(n) {
  if (n === undefined || n === null) return DEFAULT_EXPECTED_PARTS;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_EXPECTED_PARTS) {
    throw new JobError(`Invalid expectedParts: expected an integer between 1 and ${MAX_EXPECTED_PARTS}`);
  }
  return n;
}

/** 校验任务 ID 格式（用于后续按 ID 读写任务目录，防止路径穿越）。 */
export function validateJobId(id) {
  if (typeof id !== 'string' || id !== path.basename(id) || !JOB_ID_RE.test(id)) {
    throw new JobError('Invalid job ID');
  }
  return id;
}

/** 校验并规范化创建任务的输入，返回 { name, layer, style, gender, expectedParts }。 */
export function validateCreateJobInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new JobError('Request body must be a JSON object');
  }
  return {
    name: validateJobName(input.name),
    layer: validateJobLayer(input.layer),
    style: validateJobStyle(input.style),
    gender: validateJobGender(input.gender),
    expectedParts: validateExpectedParts(input.expectedParts),
  };
}

// ---------------------------------------------------------------------------
// 路径与 ID
// ---------------------------------------------------------------------------

/** 任务根目录 <root>/jobs。 */
export function resolveJobsDir(root = DEFAULT_ASSETS_ROOT) {
  return path.resolve(root, 'jobs');
}

/** 解析任务目录 <root>/jobs/<jobId>，并确认其位于 jobs 目录之内。 */
export function resolveJobDir(jobId, root = DEFAULT_ASSETS_ROOT) {
  validateJobId(jobId);
  const base = resolveJobsDir(root);
  const dir = path.resolve(base, jobId);
  if (!dir.startsWith(base + path.sep)) throw new JobError('Invalid job ID');
  return dir;
}

export function resolveJobFile(jobId, root = DEFAULT_ASSETS_ROOT) {
  return path.join(resolveJobDir(jobId, root), 'job.json');
}

/** 本地日期 YYYYMMDD。 */
export function makeDateStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

/** 格式化任务 ID：j_YYYYMMDD_NNN。 */
export function formatJobId(date, seq) {
  return `j_${makeDateStamp(date)}_${String(seq).padStart(3, '0')}`;
}

/** 列出已有任务 ID（仅格式合法的目录名），字典序升序。 */
export function listJobIds(root = DEFAULT_ASSETS_ROOT) {
  let names;
  try {
    names = fs.readdirSync(resolveJobsDir(root));
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return [];
    throw err;
  }
  return names.filter((n) => JOB_ID_RE.test(n)).sort();
}

/**
 * 原子分配一个新任务 ID 并创建任务目录。
 * 起始序号为当日已有最大序号 + 1；目录已存在（并发抢占）时顺延。
 * @returns {{id: string, dir: string}}
 */
export function allocateJobId({ root = DEFAULT_ASSETS_ROOT, now = new Date() } = {}) {
  const jobsDir = resolveJobsDir(root);
  fs.mkdirSync(jobsDir, { recursive: true });
  const prefix = `j_${makeDateStamp(now)}_`;
  let seq = 1;
  for (const id of listJobIds(root)) {
    if (id.startsWith(prefix)) seq = Math.max(seq, Number(id.slice(prefix.length)) + 1);
  }
  for (let tries = 0; tries < MAX_SAME_DAY; tries++, seq++) {
    const id = formatJobId(now, seq);
    const dir = path.join(jobsDir, id);
    try {
      fs.mkdirSync(dir); // 非递归：已存在则抛 EEXIST
      return { id, dir };
    } catch (err) {
      if (err && err.code === 'EEXIST') continue;
      throw err;
    }
  }
  throw new JobError('Too many jobs created today', 429);
}

// ---------------------------------------------------------------------------
// 读写
// ---------------------------------------------------------------------------

/** 写入（覆盖）任务记录 job.json。任务目录必须已存在。 */
export function writeJob(job, root = DEFAULT_ASSETS_ROOT) {
  const file = resolveJobFile(job.id, root);
  fs.writeFileSync(file, JSON.stringify(job, null, 2) + '\n', 'utf-8');
  return job;
}

/** 读取任务记录。任务不存在时抛 404 的 JobError。 */
export function readJob(jobId, root = DEFAULT_ASSETS_ROOT) {
  const file = resolveJobFile(jobId, root);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf-8');
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) throw new JobError('Job not found', 404);
    throw err;
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new JobError('Job record is corrupted', 500);
  }
}

// ---------------------------------------------------------------------------
// 创建
// ---------------------------------------------------------------------------

/**
 * 同一图层是否已存在该部件：layers/<dir>/<id>.svg 存在，或 versions 下已有版本。
 * circulation 等没有源目录的图层视为不存在（仍会检查 versions）。
 */
export function partExists({ layer, name, root = DEFAULT_ASSETS_ROOT }) {
  validateLayer(layer);
  validatePartId(name);
  const svg = path.join(root, 'layers', LAYER_DIRS[layer], `${name}.svg`);
  try {
    if (fs.statSync(svg).isFile()) return true;
  } catch {
    // 不存在，继续检查版本
  }
  return listVersions({ layer, partId: name, root }).length > 0;
}

/**
 * 校验输入并创建任务。
 * @param {object} opts
 * @param {string} opts.name
 * @param {string} opts.layer
 * @param {string} opts.style
 * @param {string} [opts.gender]         默认 both
 * @param {number} [opts.expectedParts]  默认 1，上限 MAX_EXPECTED_PARTS
 * @param {string} [opts.root]           assets-src 根目录，默认仓库 assets-src
 * @param {Date}   [opts.now]            当前时间，便于测试
 * @returns {{job: object, existing: boolean, message?: string}}
 *   existing 为 true 时 message 为 EXISTING_NOTICE：保存将生成新版本，而不是覆盖。
 */
export function createJob({ root = DEFAULT_ASSETS_ROOT, now = new Date(), ...input } = {}) {
  const v = validateCreateJobInput(input);
  const existing = partExists({ layer: v.layer, name: v.name, root });
  const { id } = allocateJobId({ root, now });
  const job = {
    id,
    name: v.name,
    layer: v.layer,
    style: v.style,
    gender: v.gender,
    status: 'created',
    expectedParts: v.expectedParts,
    createdAt: now.toISOString(),
  };
  writeJob(job, root);
  return existing ? { job, existing: true, message: EXISTING_NOTICE } : { job, existing: false };
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

/** 读取 JSON 请求体：校验 Content-Type 与大小上限。失败抛 JobError（415 / 413 / 400）。 */
export async function readJsonBody(req, limit = MAX_JOB_BODY_BYTES) {
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw new JobError('Content-Type must be application/json', 415);
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) throw new JobError('Request body too large', 413);

  const raw = await new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (c) => {
      if (settled) return;
      size += c.length;
      if (size > limit) {
        settled = true;
        reject(new JobError('Request body too large', 413));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks).toString('utf-8'));
      }
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
  try {
    return JSON.parse(raw);
  } catch {
    throw new JobError('Request body must be valid JSON');
  }
}

/**
 * 处理 POST /api/jobs，返回 { status, body }，由调用方写响应（沿用 dev-server 的 sendJson）。
 * 成功：201 { ok: true, job, existing, message? }；失败：{ ok: false, error }。
 */
export async function handleCreateJobRequest(req, { root = DEFAULT_ASSETS_ROOT, now = new Date() } = {}) {
  try {
    const body = await readJsonBody(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new JobError('Request body must be a JSON object');
    }
    // root / now 放在最后，请求体里的同名字段不能覆盖它们
    const result = createJob({ ...body, root, now });
    return { status: 201, body: { ok: true, ...result } };
  } catch (err) {
    if (err instanceof JobError) return { status: err.status, body: { ok: false, error: err.message } };
    console.error('[jobs] unexpected error:', err);
    return { status: 500, body: { ok: false, error: 'Internal server error' } };
  }
}

// ---------------------------------------------------------------------------
// 掩膜上传：POST /api/jobs/:id/mask
//
// 请求体为原始 PNG 二进制（Content-Type: image/png）。可选参数（查询参数优先于请求头）：
//   ?color=%23ff0000 或 X-Mask-Color: #ff0000      要抠取的颜色，#rrggbb，默认 DEFAULT_MASK_COLOR
//   ?tolerance=30    或 X-Mask-Tolerance: 30       容差，0–255 的整数，默认 DEFAULT_MASK_TOLERANCE
// 状态流转：created → masked → vectorized → ready | needs_review（色块数与 expectedParts 不一致）。
// ready 只表示候选 SVG 就绪，尚未发布入库。
// ---------------------------------------------------------------------------

/** 校验抠取颜色：#rrggbb（大小写均可），返回小写形式；未给出时返回默认值。 */
export function validateMaskColor(color) {
  if (color === undefined || color === null) return DEFAULT_MASK_COLOR;
  if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) {
    throw new JobError('Invalid color: expected #rrggbb');
  }
  return color.toLowerCase();
}

/** 校验容差：0–255 的整数（接受十进制整数字符串）；未给出时返回默认值。 */
export function validateMaskTolerance(tolerance) {
  if (tolerance === undefined || tolerance === null) return DEFAULT_MASK_TOLERANCE;
  let n = tolerance;
  if (typeof n === 'string') {
    if (!/^\d{1,3}$/.test(n)) throw new JobError(`Invalid tolerance: expected an integer between 0 and ${MAX_MASK_TOLERANCE}`);
    n = Number(n);
  }
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX_MASK_TOLERANCE) {
    throw new JobError(`Invalid tolerance: expected an integer between 0 and ${MAX_MASK_TOLERANCE}`);
  }
  return n;
}

/** 是否以 PNG 签名（8 字节魔数）开头。 */
export function hasPngSignature(buf) {
  return buf.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((b, i) => buf[i] === b);
}

/**
 * 读取 IHDR 声明的宽高，超过 MAX_MASK_PIXELS 时抛 413。
 * 只在 IHDR 位于首块（PNG 规范要求）时检查；其余格式问题交给 decodePng 报 400。
 */
export function assertMaskDimensions(buf, maxPixels = MAX_MASK_PIXELS) {
  if (buf.length < 24 || buf.toString('latin1', 12, 16) !== 'IHDR') return;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width * height > maxPixels) {
    throw new JobError(`Mask image is too large: ${width}x${height} pixels exceeds the limit of ${maxPixels}`, 413);
  }
}

/**
 * 读取原始二进制请求体，并强制大小上限。
 * 声明的 Content-Length 超限时不读取任何数据；未声明（chunked）或谎报时，累计超限的瞬间
 * 释放已缓冲的数据、停止缓冲，其余数据只丢弃不保存，因此内存占用不会超过 limit + 一个数据块。
 * 失败抛 JobError（413 / 400）。
 */
export async function readBinaryBody(req, limit = MAX_MASK_BYTES) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) throw new JobError('Request body too large', 413);

  return new Promise((resolve, reject) => {
    let chunks = [];
    let size = 0;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      req.off('data', onData);
      fn(value);
    };
    const onData = (c) => {
      size += c.length;
      if (size > limit) {
        chunks = [];
        req.resume(); // 丢弃剩余数据，让响应能正常发出
        finish(reject, new JobError('Request body too large', 413));
        return;
      }
      chunks.push(c);
    };
    req.on('data', onData);
    req.on('end', () => finish(resolve, Buffer.concat(chunks)));
    req.on('error', (err) => finish(reject, err));
    req.on('close', () => finish(reject, new JobError('Upload was aborted before it completed')));
  });
}

/** 原子写文件：先写同目录临时文件再重命名，读者不会看到写了一半的文件。 */
export function writeFileAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** ready 的任务已有可用候选 SVG，不再接受新的掩膜（需要重来请新建任务）。 */
export function assertMaskUploadable(job) {
  if (job.status === 'ready') {
    throw new JobError('Job is already ready; create a new job to upload a different mask', 409);
  }
  if (job.status === 'published') {
    throw new JobError('Job is already published; create a new job to upload a different mask', 409);
  }
}

/** 重新上传时清掉上一轮流水线的结果字段。 */
function resetPipelineFields(job) {
  const { detectedParts, review, error, maskColor, maskTolerance, maskSize, maskedAt, vectorizedAt, ...rest } = job;
  return rest;
}

/**
 * 保存掩膜并执行矢量化流水线（同步），返回最终的任务记录。
 *
 * 1. 先在内存里解码并按颜色抠图。解码失败：不改动任务，保留上传内容为 mask.rejected.png 便于排查，抛 400。
 * 2. 解码成功：写 mask.png，created → masked。
 * 3. 去噪填孔、轮廓追踪、拟合，写 candidate.svg，masked → vectorized。
 * 4. 色块数与 expectedParts 一致 → ready；不一致 → needs_review（中间结果全部保留，需求 2.3）。
 *
 * @param {object} opts
 * @param {string} opts.jobId
 * @param {Buffer} opts.buffer       已校验为 PNG 的二进制
 * @param {string} [opts.color]      #rrggbb
 * @param {number|string} [opts.tolerance]
 */
export function saveMaskAndVectorize({ jobId, buffer, color, tolerance, root = DEFAULT_ASSETS_ROOT, now = new Date() }) {
  const maskColor = validateMaskColor(color);
  const maskTolerance = validateMaskTolerance(tolerance);
  const job = readJob(jobId, root);
  assertMaskUploadable(job);
  const dir = resolveJobDir(jobId, root);

  let mask;
  try {
    assertMaskDimensions(buffer);
    mask = decodeMask(buffer, maskColor, { tolerance: maskTolerance });
  } catch (err) {
    if (err instanceof JobError) throw err;
    writeFileAtomic(path.join(dir, MASK_REJECTED_FILE), buffer);
    throw new JobError(`Could not decode the PNG: ${String(err?.message || err).slice(0, 120)}`);
  }

  // created → masked
  fs.rmSync(path.join(dir, CANDIDATE_FILE), { force: true });
  fs.rmSync(path.join(dir, MASK_REJECTED_FILE), { force: true });
  writeFileAtomic(path.join(dir, MASK_FILE), buffer);
  let current = writeJob(
    {
      ...resetPipelineFields(job),
      status: 'masked',
      maskColor,
      maskTolerance,
      maskSize: { width: mask.width, height: mask.height },
      maskedAt: now.toISOString(),
    },
    root,
  );

  try {
    const contours = extractContours(mask);
    const result = maskToPath(mask, { contours, expectedParts: job.expectedParts });
    writeFileAtomic(path.join(dir, CANDIDATE_FILE), maskToSvg(mask, { contours }));

    // masked → vectorized
    current = writeJob(
      { ...current, status: 'vectorized', detectedParts: result.componentCount, vectorizedAt: now.toISOString() },
      root,
    );

    // vectorized → ready | needs_review
    const { needsReview, reason, detected, expected } = result.review;
    current = writeJob(
      {
        ...current,
        status: needsReview ? 'needs_review' : 'ready',
        ...(needsReview ? { review: { reason, detected, expected } } : {}),
      },
      root,
    );
    return current;
  } catch (err) {
    console.error('[jobs] vectorize failed:', err);
    writeJob({ ...current, error: 'Vectorization failed' }, root);
    throw new JobError('Vectorization failed; the uploaded mask is kept for inspection', 500);
  }
}

/**
 * 处理 POST /api/jobs/:id/mask，返回 { status, body }。
 * 顺序：校验 ID → 任务存在与状态（404 / 409）→ 校验 Content-Type（415）→ 校验可选参数（400）
 * → 读取并限制大小（413）→ 校验 PNG 签名（415）→ 保存与矢量化。
 * 成功：200 { ok: true, job }；失败：{ ok: false, error }。
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {string} jobId
 * @param {object} [opts]
 * @param {string} [opts.root]
 * @param {Date} [opts.now]
 * @param {URLSearchParams} [opts.query]  查询参数 color / tolerance
 * @param {number} [opts.maxBytes]        大小上限，默认 MAX_MASK_BYTES
 */
export async function handleMaskUploadRequest(
  req,
  jobId,
  { root = DEFAULT_ASSETS_ROOT, now = new Date(), query, maxBytes = MAX_MASK_BYTES } = {},
) {
  try {
    validateJobId(jobId);
    assertMaskUploadable(readJob(jobId, root));

    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (type !== 'image/png') throw new JobError('Content-Type must be image/png', 415);

    const pick = (qName, hName) => {
      const q = query?.get(qName);
      if (q !== null && q !== undefined) return q;
      const h = req.headers[hName];
      return Array.isArray(h) ? h[0] : h;
    };
    const color = validateMaskColor(pick('color', 'x-mask-color'));
    const tolerance = validateMaskTolerance(pick('tolerance', 'x-mask-tolerance'));

    const buffer = await readBinaryBody(req, maxBytes);
    if (buffer.length === 0) throw new JobError('Request body is empty');
    if (!hasPngSignature(buffer)) throw new JobError('Request body is not a PNG image', 415);

    const job = saveMaskAndVectorize({ jobId, buffer, color, tolerance, root, now });
    return { status: 200, body: { ok: true, job } };
  } catch (err) {
    if (err instanceof JobError) return { status: err.status, body: { ok: false, error: err.message } };
    console.error('[jobs] unexpected error:', err);
    return { status: 500, body: { ok: false, error: 'Internal server error' } };
  }
}

// ---------------------------------------------------------------------------
// 查询：GET /api/jobs/:id、GET /api/jobs/:id/candidate.svg
//
// 只返回 job.json 中的公开字段（白名单），不回显服务器路径或内部错误细节。
// 候选 SVG 只读固定文件名 candidate.svg，不接受客户端指定的文件名。
// ---------------------------------------------------------------------------

/** 响应中公开的任务字段（白名单）。 */
export const PUBLIC_JOB_FIELDS = Object.freeze([
  'id', 'name', 'layer', 'style', 'gender', 'status', 'expectedParts', 'detectedParts',
  'maskColor', 'maskTolerance', 'maskSize', 'createdAt', 'maskedAt', 'vectorizedAt',
  'publishedAt', 'publishedVersion',
]);

/** 任务目录内保存对齐参数的固定文件名（见 align.mjs）。 */
export const ALIGN_FILE = 'align.json';
const ALIGN_GENDERS = ['male', 'female'];
const ALIGN_NUM_FIELDS = ['tx', 'ty', 'scale', 'rotate', 'cx', 'cy'];
const ALIGN_Z_MODES = ['top', 'bottom', 'before', 'after'];
const ALIGN_REF_RE = /^[a-z0-9_-]{1,64}$/;

/**
 * 把磁盘上的 align.json（或任意对象）整理成公开形态：{ male?: entry, female?: entry }。
 * entry = { tx, ty, scale, rotate, cx, cy, z: {mode, ref?}, savedAt? }。
 * 只保留白名单字段，类型不符的条目整体丢弃；没有任何有效条目时返回 null。
 */
export function toPublicAlign(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const gender of ALIGN_GENDERS) {
    const e = raw[gender];
    if (!e || typeof e !== 'object') continue;
    if (!ALIGN_NUM_FIELDS.every((k) => Number.isFinite(e[k]))) continue;
    const z = e.z && typeof e.z === 'object' && ALIGN_Z_MODES.includes(e.z.mode) ? e.z : { mode: 'top' };
    const entry = {};
    for (const k of ALIGN_NUM_FIELDS) entry[k] = e[k];
    entry.z = { mode: z.mode };
    if (typeof z.ref === 'string' && ALIGN_REF_RE.test(z.ref)) entry.z.ref = z.ref;
    if (typeof e.savedAt === 'string') entry.savedAt = e.savedAt.slice(0, 40);
    out[gender] = entry;
  }
  return Object.keys(out).length ? out : null;
}

/** 读取任务的对齐参数（公开形态）。文件不存在、损坏或无有效条目时返回 null。 */
export function readJobAlign(jobId, root = DEFAULT_ASSETS_ROOT) {
  try {
    const raw = fs.readFileSync(path.join(resolveJobDir(jobId, root), ALIGN_FILE), 'utf-8');
    return toPublicAlign(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * 按白名单提取任务的公开字段；review 只保留 reason / detected / expected。
 * @param {object} job
 * @param {{align?: object|null}} [extra]  align 为 align.json 内容，经 toPublicAlign 整理后放入 out.align
 */
export function toPublicJob(job, { align } = {}) {
  const out = {};
  for (const key of PUBLIC_JOB_FIELDS) {
    if (job[key] !== undefined) out[key] = job[key];
  }
  const publicAlign = toPublicAlign(align);
  if (publicAlign) out.align = publicAlign;
  if (job.review && typeof job.review === 'object') {
    const { reason, detected, expected } = job.review;
    out.review = { reason: String(reason ?? '').slice(0, 300), detected, expected };
  }
  if (typeof job.error === 'string') out.error = job.error.slice(0, 200);
  if (job.publishError && typeof job.publishError === 'object') {
    const { stage, message, at } = job.publishError;
    out.publishError = { stage: String(stage ?? '').slice(0, 20), message: String(message ?? '').slice(0, 2000), at };
  }
  return out;
}

/** 读取候选 SVG 文本；不存在时返回 null。 */
export function readCandidateSvg(jobId, root = DEFAULT_ASSETS_ROOT) {
  const file = path.join(resolveJobDir(jobId, root), CANDIDATE_FILE);
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR' || err.code === 'EISDIR')) return null;
    throw err;
  }
}

/**
 * 处理 GET /api/jobs/:id，返回 { status, body }。
 * 成功：200 { ok: true, job, candidateSvg }（candidateSvg 不存在时为 null）。
 * ID 非法 400；任务不存在 404。
 */
export function handleGetJobRequest(jobId, { root = DEFAULT_ASSETS_ROOT } = {}) {
  try {
    validateJobId(jobId);
    const job = readJob(jobId, root);
    return {
      status: 200,
      body: { ok: true, job: toPublicJob(job, { align: readJobAlign(jobId, root) }), candidateSvg: readCandidateSvg(jobId, root) },
    };
  } catch (err) {
    if (err instanceof JobError) return { status: err.status, body: { ok: false, error: err.message } };
    console.error('[jobs] unexpected error:', err);
    return { status: 500, body: { ok: false, error: 'Internal server error' } };
  }
}

/**
 * 处理 GET /api/jobs/:id/candidate.svg，供 <img> 直接预览。
 * 成功：{ status: 200, svg }；失败：{ status, body: { ok: false, error } }（调用方以 JSON 返回）。
 */
export function handleGetCandidateSvgRequest(jobId, { root = DEFAULT_ASSETS_ROOT } = {}) {
  try {
    validateJobId(jobId);
    readJob(jobId, root); // 任务不存在时 404
    const svg = readCandidateSvg(jobId, root);
    if (svg === null) throw new JobError('Candidate SVG not found', 404);
    return { status: 200, svg };
  } catch (err) {
    if (err instanceof JobError) return { status: err.status, body: { ok: false, error: err.message } };
    console.error('[jobs] unexpected error:', err);
    return { status: 500, body: { ok: false, error: 'Internal server error' } };
  }
}
