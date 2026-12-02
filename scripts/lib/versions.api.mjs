/**
 * 部件版本 HTTP 接口（任务 5.3）：
 *   GET  /api/parts/:layer/:partId/versions                 版本列表（最新在前）
 *   GET  /api/parts/:layer/:partId/versions/:version.svg    单个版本的 SVG（供 <img> 预览）
 *   POST /api/parts/:layer/:partId/rollback                 JSON { version }，以所选版本内容创建新版本
 *
 * 与旧的 /api/versions（assets-src/align/versions 的对齐参数备份）无关，路径互不冲突。
 *
 * 回滚遵循 requirements 3.3：只通过 rollbackVersion 创建一个新版本（source 为 rollback:<version>），
 * 不删除、不修改任何历史版本，也不写入 assets-src/layers、不触发构建。
 * 把某个版本发布为当前部件属于发布流程（build.mjs 的 publishJob），不在这里做。
 *
 * layer / partId / version 全部经 versions.mjs 的校验函数；路径段不解码后再校验，'%'、'.'、'/' 都会被拒绝。
 * 面向用户的错误文案为英文，不包含绝对路径。处理函数返回 { status, body } 或 { status, svg }，由 dev-server 写响应。
 */
import {
  DEFAULT_ASSETS_ROOT,
  LAYERS,
  VersionError,
  validateLayer,
  validatePartId,
  validateVersion,
  listVersions,
  readVersion,
  rollbackVersion,
} from './versions.mjs';
import { JobError, readJsonBody } from './jobs.mjs';

/** POST /api/parts/:layer/:partId/rollback 请求体大小上限（字节）。 */
export const MAX_ROLLBACK_BODY_BYTES = 1024;

/** 版本 SVG 响应头：禁止嗅探，CSP 沙箱，不缓存。 */
export const SVG_RESPONSE_HEADERS = Object.freeze({
  'Content-Type': 'image/svg+xml; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
});

function show(value) {
  return String(value).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 40);
}

/** 校验路径参数并返回英文错误（400）。versionRequired 为 true 时同时校验 version。 */
function checkParams({ layer, partId, version }, { versionRequired = false } = {}) {
  try {
    validateLayer(layer);
  } catch {
    throw new VersionError(`Unknown layer "${show(layer)}": expected one of ${LAYERS.join(', ')}`, 400);
  }
  try {
    validatePartId(partId);
  } catch {
    throw new VersionError('Invalid part ID: use lowercase letters, digits, underscores and hyphens (up to 64 characters)', 400);
  }
  if (versionRequired) {
    try {
      validateVersion(version);
    } catch {
      throw new VersionError('Invalid version (expected YYYYMMDD_HHMMSS)', 400);
    }
  }
}

/** 把任何异常转为 { status, body }；不泄露内部细节与路径。 */
function toErrorResponse(err) {
  if (err instanceof JobError) return { status: err.status, body: { ok: false, error: err.message } };
  if (err instanceof VersionError) {
    const message =
      err.status === 404 ? 'Version not found'
        : err.status === 413 ? 'Version content is too large'
          : err.status === 429 ? 'Too many versions saved in the same second; retry shortly'
            : err.message; // 400 类消息已由 checkParams 改写为英文
    return { status: err.status, body: { ok: false, error: message } };
  }
  console.error('[versions] unexpected error:', err);
  return { status: 500, body: { ok: false, error: 'Internal server error' } };
}

/** 对外公开的版本信息：只含 version 与 source。 */
function toPublicVersion(v) {
  return { version: v.version, source: typeof v.source === 'string' ? v.source : 'unknown' };
}

/**
 * GET /api/parts/:layer/:partId/versions
 * 成功：200 { ok: true, layer, partId, versions: [{ version, source }] }，最新在前；没有版本时为空数组。
 */
export function handleListVersionsRequest(layer, partId, { root = DEFAULT_ASSETS_ROOT } = {}) {
  try {
    checkParams({ layer, partId });
    const versions = listVersions({ layer, partId, root }).map(toPublicVersion);
    return { status: 200, body: { ok: true, layer, partId, versions } };
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * GET /api/parts/:layer/:partId/versions/:version.svg
 * 成功：{ status: 200, svg }；失败：{ status, body: { ok: false, error } }（调用方以 JSON 返回）。
 */
export function handleGetVersionSvgRequest(layer, partId, version, { root = DEFAULT_ASSETS_ROOT } = {}) {
  try {
    checkParams({ layer, partId, version }, { versionRequired: true });
    const { svg } = readVersion({ layer, partId, version, root });
    return { status: 200, svg };
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * POST /api/parts/:layer/:partId/rollback，请求体 JSON { version }（Content-Type: application/json，小于 1KB）。
 * 成功：201 { ok: true, layer, partId, version, source, rolledBackFrom }，version 为新创建的版本号。
 * 失败：415（类型）/ 413（过大）/ 400（JSON 或参数）/ 404（版本不存在）。
 */
export async function handleRollbackRequest(req, layer, partId, { root = DEFAULT_ASSETS_ROOT, now = new Date() } = {}) {
  try {
    checkParams({ layer, partId });
    const body = await readJsonBody(req, MAX_ROLLBACK_BODY_BYTES);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new JobError('Request body must be a JSON object');
    }
    const target = body.version;
    if (typeof target !== 'string') throw new JobError('Field "version" is required and must be a string');
    checkParams({ layer, partId, version: target }, { versionRequired: true });
    const created = rollbackVersion({ layer, partId, version: target, root, now });
    return {
      status: 201,
      body: { ok: true, layer, partId, version: created.version, source: created.source, rolledBackFrom: target },
    };
  } catch (err) {
    return toErrorResponse(err);
  }
}
