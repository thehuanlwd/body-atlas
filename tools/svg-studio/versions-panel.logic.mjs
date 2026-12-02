// 版本列表与回滚面板的纯逻辑（无 DOM，可在 Node 下测试）：URL 构造与校验、响应到视图模型转换、文案格式化。
// 面向用户的文案为英文。浏览器端的 DOM 部分见 versions-panel.js。
import { LAYERS, validatePartName } from './job-panel.logic.mjs';

export { LAYERS };

/** 与后端 validateVersion 保持一致：YYYYMMDD_HHMMSS，同一秒内可带 _NNN 后缀。 */
export const VERSION_RE = /^\d{8}_\d{6}(?:_\d{3})?$/;

function clean(text, max = 300) {
  // 去掉控制字符；展示时一律使用 textContent
  return String(text ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
}

// ---------------------------------------------------------------------------
// 校验
// ---------------------------------------------------------------------------

/** @returns {{ok: boolean, value?: string, error?: string}} */
export function validateLayerName(layer) {
  if (typeof layer !== 'string' || !LAYERS.includes(layer)) {
    return { ok: false, error: `Unknown layer: expected one of ${LAYERS.join(', ')}` };
  }
  return { ok: true, value: layer };
}

/** @returns {{ok: boolean, value?: string, error?: string}} */
export function validateVersionId(version) {
  if (typeof version !== 'string' || !VERSION_RE.test(version)) {
    return { ok: false, error: 'Invalid version (expected YYYYMMDD_HHMMSS)' };
  }
  return { ok: true, value: version };
}

// ---------------------------------------------------------------------------
// URL 构造（参数先校验再拼接，并做 encodeURIComponent；非法参数抛 Error）
// ---------------------------------------------------------------------------

function partBase(layer, partId) {
  const l = validateLayerName(layer);
  if (!l.ok) throw new Error(l.error);
  const p = validatePartName(partId);
  if (!p.ok) throw new Error(p.error);
  return `/api/parts/${encodeURIComponent(l.value)}/${encodeURIComponent(p.value)}`;
}

export const versionsUrl = (layer, partId) => `${partBase(layer, partId)}/versions`;
export const rollbackUrl = (layer, partId) => `${partBase(layer, partId)}/rollback`;

export function versionSvgUrl(layer, partId, version) {
  const v = validateVersionId(version);
  if (!v.ok) throw new Error(v.error);
  return `${partBase(layer, partId)}/versions/${encodeURIComponent(v.value)}.svg`;
}

/** 回滚请求体：只含 version。 */
export function rollbackPayload(version) {
  const v = validateVersionId(version);
  if (!v.ok) throw new Error(v.error);
  return { version: v.value };
}

// ---------------------------------------------------------------------------
// 文案格式化
// ---------------------------------------------------------------------------

/** 20261203_101500 → "2026-12-03 10:15:00"；带 _NNN 后缀时追加 " (#NNN)"。无法解析时原样返回（已清理）。 */
export function formatVersionTime(version) {
  const m = /^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})(?:_(\d{3}))?$/.exec(String(version ?? ''));
  if (!m) return clean(version, 40);
  const text = `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`;
  return m[7] ? `${text} (#${m[7]})` : text;
}

/**
 * 把 source 转为可读文案与类别。
 *   job:<id>        → "AI job <id>"
 *   rollback:<ver>  → "Rollback to <ver>"
 *   baseline:<id>   → "Baseline before job <id>"
 *   manual          → "Manual save"
 */
export function formatSource(source) {
  const s = clean(source, 64);
  if (s === '' || s === 'unknown') return { kind: 'unknown', text: 'Unknown source' };
  if (s === 'manual') return { kind: 'manual', text: 'Manual save' };
  const i = s.indexOf(':');
  if (i > 0) {
    const kind = s.slice(0, i);
    const rest = s.slice(i + 1);
    if (rest) {
      if (kind === 'job') return { kind, text: `AI job ${rest}` };
      if (kind === 'rollback') return { kind, text: `Rollback to ${rest}` };
      if (kind === 'baseline') return { kind, text: `Baseline before job ${rest}` };
    }
  }
  return { kind: 'other', text: s };
}

// ---------------------------------------------------------------------------
// 响应 → 视图模型
// ---------------------------------------------------------------------------

function errorText(httpStatus, body, fallback) {
  const msg = body && typeof body.error === 'string' && body.error ? clean(body.error, 300) : '';
  if (msg) return msg;
  return `${fallback} (HTTP ${Number.isFinite(httpStatus) ? httpStatus : '?'})`;
}

/**
 * GET .../versions 的响应 → 列表视图模型。服务端已按最新在前返回；这里再按版本号倒序兜底，并丢弃格式非法的条目。
 * @returns {{ok: true, items: Array<{version, label, sourceKind, sourceText, isLatest}>}|{ok: false, error: string}}
 */
export function toVersionsViewModel(httpStatus, body) {
  if (!(body && body.ok && Array.isArray(body.versions))) {
    return { ok: false, error: errorText(httpStatus, body, 'Could not load versions') };
  }
  const seen = new Set();
  const rows = [];
  for (const v of body.versions) {
    if (!v || typeof v !== 'object' || !validateVersionId(v.version).ok || seen.has(v.version)) continue;
    seen.add(v.version);
    rows.push(v);
  }
  // 版本号字典序等于保存顺序
  rows.sort((a, b) => (a.version < b.version ? 1 : a.version > b.version ? -1 : 0));
  const items = rows.map((v, i) => {
    const src = formatSource(v.source);
    return {
      version: v.version,
      label: formatVersionTime(v.version),
      sourceKind: src.kind,
      sourceText: src.text,
      isLatest: i === 0,
    };
  });
  return { ok: true, items };
}

/** POST .../rollback 的响应 → 提示信息。 */
export function toRollbackResult(httpStatus, body, fromVersion) {
  if (body && body.ok && validateVersionId(body.version).ok) {
    return {
      ok: true,
      version: body.version,
      message: `Rolled back to ${clean(fromVersion, 40)}. Created new version ${body.version}.`,
    };
  }
  return { ok: false, message: errorText(httpStatus, body, 'Rollback failed') };
}

/** 回滚前的确认文案。 */
export function rollbackConfirmText(partId, version) {
  return `Create a new version of "${clean(partId, 64)}" from version ${clean(version, 40)}? Existing versions are kept.`;
}

/** 任务是否有可展示版本的部件（layer 与 name 都合法）。 */
export function partFromJob(job) {
  if (!job || typeof job !== 'object') return null;
  const l = validateLayerName(job.layer);
  const p = validatePartName(job.name);
  if (!l.ok || !p.ok) return null;
  return { layer: l.value, partId: p.value };
}
