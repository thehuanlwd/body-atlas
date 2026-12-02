// AI 部件任务面板的纯函数逻辑（无 DOM 依赖，可在 Node 下用 node:test 测试）。
// 面向用户的文案为英文。浏览器端的 DOM 部分见 job-panel.js。

export const LAYERS = Object.freeze(['skeleton', 'organs', 'circulation', 'muscle']);
export const STYLES = Object.freeze(['realistic', 'minimal']);
export const GENDERS = Object.freeze(['male', 'female', 'both']);

export const DEFAULT_GENDER = 'both';
export const DEFAULT_EXPECTED_PARTS = 1;
export const MAX_EXPECTED_PARTS = 64;
export const MAX_MASK_BYTES = 5 * 1024 * 1024;
export const DEFAULT_MASK_COLOR = '#ffffff';
export const DEFAULT_MASK_TOLERANCE = 30;
export const MAX_MASK_TOLERANCE = 255;
export const VIEWBOX = '0 0 560 920';
export const MAX_OUTPUT_CHARS = 1500;

/** 与后端 validatePartId 保持一致。 */
export const NAME_PATTERN = /^[a-z0-9_-]{1,64}$/;
const JOB_ID_RE = /^j_\d{8}_\d{3,}$/;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

// ---------------------------------------------------------------------------
// 表单校验
// ---------------------------------------------------------------------------

/** @returns {{ok: boolean, value?: string, error?: string}} */
export function validatePartName(name) {
  if (typeof name !== 'string' || name.trim() === '') return { ok: false, error: 'Part name is required' };
  const value = name.trim();
  if (!NAME_PATTERN.test(value)) {
    return { ok: false, error: 'Use only lowercase letters, digits, "_" and "-" (max 64 characters)' };
  }
  return { ok: true, value };
}

export function validateJobId(id) {
  const value = typeof id === 'string' ? id.trim() : '';
  if (!JOB_ID_RE.test(value)) return { ok: false, error: 'Invalid job ID (expected j_YYYYMMDD_NNN)' };
  return { ok: true, value };
}

function parseIntStrict(raw) {
  if (typeof raw === 'number') return Number.isInteger(raw) ? raw : NaN;
  if (typeof raw === 'string' && /^\d{1,4}$/.test(raw.trim())) return Number(raw.trim());
  return NaN;
}

/**
 * 校验创建任务表单。成功时 payload 可直接作为 POST /api/jobs 的 JSON 请求体。
 * @returns {{ok: boolean, errors: Record<string,string>, payload?: object}}
 */
export function validateCreateForm(values = {}) {
  const errors = {};
  const name = validatePartName(values.name);
  if (!name.ok) errors.name = name.error;
  if (!LAYERS.includes(values.layer)) errors.layer = 'Choose a layer';
  if (!STYLES.includes(values.style)) errors.style = 'Choose a style';
  const gender = values.gender === undefined || values.gender === '' ? DEFAULT_GENDER : values.gender;
  if (!GENDERS.includes(gender)) errors.gender = 'Choose a gender';
  const expectedRaw = values.expectedParts === undefined || values.expectedParts === '' ? DEFAULT_EXPECTED_PARTS : values.expectedParts;
  const expectedParts = parseIntStrict(expectedRaw);
  if (!Number.isInteger(expectedParts) || expectedParts < 1 || expectedParts > MAX_EXPECTED_PARTS) {
    errors.expectedParts = `Expected parts must be an integer between 1 and ${MAX_EXPECTED_PARTS}`;
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    errors,
    payload: { name: name.value, layer: values.layer, style: values.style, gender, expectedParts },
  };
}

/**
 * 校验所选掩膜文件的元信息（类型与大小）。
 * @param {{name?: string, type?: string, size?: number}|null|undefined} file
 */
export function validateMaskFile(file) {
  if (!file) return { ok: false, error: 'Choose a PNG mask file first' };
  const typeOk = file.type === 'image/png' || (!file.type && /\.png$/i.test(String(file.name || '')));
  if (!typeOk) return { ok: false, error: 'Only PNG files are supported' };
  if (!Number.isFinite(file.size) || file.size <= 0) return { ok: false, error: 'The selected file is empty' };
  if (file.size > MAX_MASK_BYTES) {
    return { ok: false, error: `The file is too large (${formatBytes(file.size)}); the limit is ${formatBytes(MAX_MASK_BYTES)}` };
  }
  return { ok: true };
}

/** 是否以 PNG 魔数开头。 */
export function hasPngSignature(bytes) {
  return !!bytes && bytes.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((b, i) => bytes[i] === b);
}

/** 校验颜色与容差，返回规范化值。 */
export function validateMaskParams({ color, tolerance } = {}) {
  const errors = {};
  const c = color === undefined || color === '' ? DEFAULT_MASK_COLOR : color;
  if (typeof c !== 'string' || !/^#[0-9a-f]{6}$/i.test(c)) errors.color = 'Color must be in #rrggbb format';
  const t = tolerance === undefined || tolerance === '' ? DEFAULT_MASK_TOLERANCE : parseIntStrict(tolerance);
  if (!Number.isInteger(t) || t < 0 || t > MAX_MASK_TOLERANCE) {
    errors.tolerance = `Tolerance must be an integer between 0 and ${MAX_MASK_TOLERANCE}`;
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, errors, color: c.toLowerCase(), tolerance: t };
}

export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// ---------------------------------------------------------------------------
// URL 构造（ID 先校验再拼接，并做 encodeURIComponent）
// ---------------------------------------------------------------------------

function jobBase(jobId) {
  const v = validateJobId(jobId);
  if (!v.ok) throw new Error(v.error);
  return `/api/jobs/${encodeURIComponent(v.value)}`;
}

export const jobUrl = (jobId) => jobBase(jobId);
export const candidateUrl = (jobId) => `${jobBase(jobId)}/candidate.svg`;
export const publishUrl = (jobId) => `${jobBase(jobId)}/publish`;

export function maskUrl(jobId, { color, tolerance } = {}) {
  const p = validateMaskParams({ color, tolerance });
  if (!p.ok) throw new Error(Object.values(p.errors)[0]);
  const qs = `color=${encodeURIComponent(p.color)}&tolerance=${p.tolerance}`;
  return `${jobBase(jobId)}/mask?${qs}`;
}

// ---------------------------------------------------------------------------
// 响应 → 视图模型
// ---------------------------------------------------------------------------

const STATUS_INFO = Object.freeze({
  created: { label: 'Created: waiting for a mask', tone: 'info' },
  masked: { label: 'Mask uploaded, processing', tone: 'busy' },
  vectorized: { label: 'Vectorized, checking result', tone: 'busy' },
  needs_review: { label: 'Needs review', tone: 'warn' },
  ready: { label: 'Ready to publish', tone: 'ok' },
  published: { label: 'Published', tone: 'ok' },
});

/** 状态仍在流转中，值得继续轮询。 */
export function isTransientStatus(status) {
  return status === 'masked' || status === 'vectorized';
}

function clean(text, max = 300) {
  // 去掉控制字符，避免异常内容破坏布局；展示时仍使用 textContent
  return String(text ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
}

/** needs_review 的展示文案：检出数与预期数，外加后端给出的原因。 */
export function reviewText(review) {
  if (!review || typeof review !== 'object') return null;
  const parts = [];
  const hasCounts = Number.isFinite(review.detected) && Number.isFinite(review.expected);
  if (hasCounts) parts.push(`Detected ${review.detected} part${review.detected === 1 ? '' : 's'}, expected ${review.expected}.`);
  const reason = clean(review.reason);
  if (reason) parts.push(reason);
  return parts.length ? parts.join(' ') : 'The result needs manual review.';
}

/**
 * 任务 → 视图模型。DOM 层只消费该对象，不再解读后端字段。
 * @param {object|null} job  GET /api/jobs/:id 返回的 job
 * @param {{hasCandidate?: boolean, busy?: boolean}} [ctx]
 */
export function toJobViewModel(job, { hasCandidate = false, busy = false } = {}) {
  if (!job || typeof job !== 'object') return null;
  const info = STATUS_INFO[job.status] || { label: `Unknown status (${clean(job.status, 30)})`, tone: 'warn' };
  const details = [
    ['Job ID', clean(job.id, 40)],
    ['Part', `${clean(job.name, 64)} / ${clean(job.layer, 20)}`],
    ['Style', clean(job.style, 20)],
    ['Gender', clean(job.gender, 20)],
    ['Expected parts', String(job.expectedParts ?? '')],
  ];
  if (job.detectedParts !== undefined) details.push(['Detected parts', String(job.detectedParts)]);
  if (job.maskColor) details.push(['Mask color', clean(job.maskColor, 20)]);
  if (job.maskTolerance !== undefined) details.push(['Tolerance', String(job.maskTolerance)]);
  if (job.publishedVersion) details.push(['Published version', clean(job.publishedVersion, 40)]);

  return {
    id: job.id,
    status: job.status,
    statusLabel: info.label,
    tone: info.tone,
    details,
    review: job.status === 'needs_review' ? reviewText(job.review) : null,
    error: typeof job.error === 'string' && job.error ? clean(job.error, 200) : null,
    publishError: job.publishError
      ? { stage: clean(job.publishError.stage, 20), message: truncateOutput(job.publishError.message) }
      : null,
    hasCandidate: !!hasCandidate,
    transient: isTransientStatus(job.status),
    canUpload: !busy && job.status !== 'ready' && job.status !== 'published',
    canPublish: !busy && job.status === 'ready' && !!hasCandidate,
  };
}

/** POST /api/jobs 的响应 → 提示信息。 */
export function toCreateResult(httpStatus, body) {
  if (body && body.ok && body.job && typeof body.job === 'object') {
    const notice = body.existing
      ? `A part named "${clean(body.job.name, 64)}" already exists in this layer; this ${clean(body.message, 120) || 'will create a new version instead of overwriting'}.`
      : null;
    return { ok: true, jobId: body.job.id, existing: !!body.existing, notice, job: body.job };
  }
  return { ok: false, error: errorMessage(httpStatus, body, 'Could not create the job') };
}

export function errorMessage(httpStatus, body, fallback) {
  const msg = body && typeof body.error === 'string' && body.error ? clean(body.error, 300) : '';
  if (msg) return msg;
  return `${fallback} (HTTP ${Number.isFinite(httpStatus) ? httpStatus : '?'})`;
}

/** 截断构建输出，保留末尾（失败原因通常在最后）。 */
export function truncateOutput(text, max = MAX_OUTPUT_CHARS) {
  const s = clean(text, 100000).replace(/[\r]/g, '');
  if (s.length <= max) return s;
  return `...(truncated)\n${s.slice(s.length - max)}`;
}

/** POST /api/jobs/:id/publish 的响应 → 展示模型。 */
export function toPublishResult(httpStatus, body) {
  if (body && body.ok) {
    const p = body.published || {};
    const lines = [`Published ${clean(p.id, 64)} (${clean(p.layer, 20)}), version ${clean(p.version, 40)}.`];
    if (p.note) lines.push(clean(p.note, 300));
    return { ok: true, message: lines.join(' '), stage: null, output: '' };
  }
  return {
    ok: false,
    message: errorMessage(httpStatus, body, 'Publish failed'),
    stage: body && typeof body.stage === 'string' ? clean(body.stage, 20) : null,
    output: body && typeof body.output === 'string' ? truncateOutput(body.output) : '',
  };
}

// ---------------------------------------------------------------------------
// 候选 SVG：只提取白名单属性（d、fill-rule），丢弃其余一切
// ---------------------------------------------------------------------------

export const MAX_PATHS = 256;
export const MAX_PATH_D_LENGTH = 400000;
const PATH_D_RE = /^[MmLlHhVvCcSsQqTtAaZz0-9eE+\-.,\s]+$/;
const FILL_RULES = new Set(['nonzero', 'evenodd']);

/**
 * 校验单个 path 的原始属性，返回 { d, fillRule } 或 null（不安全或为空时丢弃）。
 * @param {{d?: string|null, 'fill-rule'?: string|null}} attrs
 */
export function sanitizePathAttrs(attrs) {
  const d = attrs && typeof attrs.d === 'string' ? attrs.d.trim() : '';
  if (!d || d.length > MAX_PATH_D_LENGTH || !PATH_D_RE.test(d)) return null;
  const rule = attrs['fill-rule'] ? String(attrs['fill-rule']).trim().toLowerCase() : 'nonzero';
  return { d, fillRule: FILL_RULES.has(rule) ? rule : 'nonzero' };
}

/** 无 DOMParser 环境（Node 测试）使用的最小标签扫描，只关心 <path ...> 的属性。 */
function scanPathTags(svgText) {
  const out = [];
  const tagRe = /<path\b([^>]*)>/gi;
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = tagRe.exec(svgText))) {
    const attrs = {};
    let a;
    attrRe.lastIndex = 0;
    while ((a = attrRe.exec(m[1]))) attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? '';
    out.push(attrs);
  }
  return out;
}

/**
 * 从候选 SVG 文本中安全提取 path 列表。
 * 浏览器中使用 DOMParser（不会执行脚本），Node 中回退到文本扫描；两条路径共用 sanitizePathAttrs。
 * @param {string} svgText
 * @param {{DOMParserImpl?: typeof DOMParser}} [opts]
 * @returns {{ok: boolean, paths: {d: string, fillRule: string}[], error?: string}}
 */
export function extractSafePaths(svgText, { DOMParserImpl } = {}) {
  if (typeof svgText !== 'string' || !/<svg\b/i.test(svgText)) {
    return { ok: false, paths: [], error: 'The candidate is not a valid SVG document' };
  }
  const Parser = DOMParserImpl || (typeof DOMParser !== 'undefined' ? DOMParser : null);
  let rawList;
  if (Parser) {
    const doc = new Parser().parseFromString(svgText, 'image/svg+xml');
    if (doc.querySelector('parsererror')) return { ok: false, paths: [], error: 'The candidate SVG could not be parsed' };
    rawList = Array.from(doc.querySelectorAll('path')).map((el) => ({
      d: el.getAttribute('d'),
      'fill-rule': el.getAttribute('fill-rule'),
    }));
  } else {
    rawList = scanPathTags(svgText);
  }
  const paths = [];
  for (const raw of rawList) {
    const safe = sanitizePathAttrs(raw);
    if (safe) paths.push(safe);
    if (paths.length >= MAX_PATHS) break;
  }
  return { ok: true, paths };
}
