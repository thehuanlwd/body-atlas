/**
 * 版本管理：部件保存时写入带时间戳的版本快照。
 *
 * 存储布局（相对 assets-src/）：
 *   versions/<layer>/<partId>/<version>.svg   快照内容
 *   versions/<layer>/<partId>/<version>.json  版本元数据 { partId, layer, version, source }
 *
 * version 为本地时间戳 YYYYMMDD_HHMMSS（与 dev-server 的 makeTimestamp 一致）。
 * 同一秒内重复保存时追加 _001、_002 … 后缀，字典序仍等于时间顺序。
 * 快照只增不删，写入使用独占创建（flag: 'wx'），不会覆盖已有版本。
 *
 * 另提供 listVersions（时间倒序列表）、readVersion（读取单个版本）与
 * rollbackVersion（以旧版本内容保存为新版本，历史版本保持不变）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 默认根目录：仓库的 assets-src/。 */
export const DEFAULT_ASSETS_ROOT = path.resolve(__dirname, '../../assets-src');

/** 图层白名单（与 requirements 1.1 一致）。 */
export const LAYERS = Object.freeze(['skeleton', 'organs', 'circulation', 'muscle']);

/** 部件 ID 与 source 的字符白名单。 */
const PART_ID_RE = /^[a-z0-9_-]{1,64}$/;
const SOURCE_RE = /^[A-Za-z0-9_:.\-]{1,64}$/;
const VERSION_RE = /^\d{8}_\d{6}(?:_\d{3})?$/;

/** 单个快照最大字节数。 */
export const MAX_SVG_BYTES = 5 * 1024 * 1024;
/** 同一秒内最多允许的快照序号（含无后缀的第一个）。 */
const MAX_SAME_SECOND = 1000;

export class VersionError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'VersionError';
    this.status = status;
  }
}

/** 校验图层名，返回合法值。 */
export function validateLayer(layer) {
  if (typeof layer !== 'string' || !LAYERS.includes(layer)) {
    throw new VersionError(`未知图层: ${String(layer).slice(0, 40)}`);
  }
  return layer;
}

/** 校验部件 ID：必须是纯文件名（path.basename 不改变）且仅含小写字母、数字、下划线、连字符。 */
export function validatePartId(partId) {
  if (typeof partId !== 'string' || partId === '' || partId !== path.basename(partId) || !PART_ID_RE.test(partId)) {
    throw new VersionError('部件 ID 非法：仅允许小写字母、数字、下划线、连字符（最长 64 位）');
  }
  return partId;
}

/** 校验版本号格式（时间戳，可带 _NNN 后缀）。 */
export function validateVersion(version) {
  if (typeof version !== 'string' || !VERSION_RE.test(version)) {
    throw new VersionError('版本号格式非法');
  }
  return version;
}

function validateSource(source) {
  if (typeof source !== 'string' || !SOURCE_RE.test(source)) {
    throw new VersionError('source 非法：仅允许字母、数字、下划线、冒号、点、连字符（最长 64 位）');
  }
  return source;
}

/** 生成本地时间戳 YYYYMMDD_HHMMSS。 */
export function makeTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/** 解析部件版本目录 <root>/versions/<layer>/<partId>，并确认其位于 root/versions 之内。 */
export function resolvePartDir(layer, partId, root = DEFAULT_ASSETS_ROOT) {
  validateLayer(layer);
  validatePartId(partId);
  const base = path.resolve(root, 'versions');
  const dir = path.resolve(base, layer, partId);
  if (!dir.startsWith(base + path.sep)) throw new VersionError('路径越界');
  return dir;
}

/**
 * 保存时写入时间戳快照。
 * @param {object} opts
 * @param {string} opts.layer       图层（白名单）
 * @param {string} opts.partId      部件 ID
 * @param {string} opts.svg         SVG 文本
 * @param {string} [opts.source]    来源，默认 'manual'，例如 'job:j_20261203_001'、'rollback:<version>'
 * @param {string} [opts.root]      assets-src 根目录，默认仓库 assets-src
 * @param {Date}   [opts.now]       当前时间，便于测试
 * @returns {{partId, layer, version, source, svgPath, metaPath}}
 */
export function saveVersion({ layer, partId, svg, source = 'manual', root = DEFAULT_ASSETS_ROOT, now = new Date() } = {}) {
  const dir = resolvePartDir(layer, partId, root);
  validateSource(source);
  if (typeof svg !== 'string' || svg.trim() === '') throw new VersionError('svg 内容不能为空');
  if (Buffer.byteLength(svg, 'utf-8') > MAX_SVG_BYTES) throw new VersionError('svg 内容过大', 413);

  fs.mkdirSync(dir, { recursive: true });

  const ts = makeTimestamp(now);
  for (let n = 0; n < MAX_SAME_SECOND; n++) {
    const version = n === 0 ? ts : `${ts}_${String(n).padStart(3, '0')}`;
    const svgPath = path.join(dir, `${version}.svg`);
    try {
      // 独占创建：已存在则抛 EEXIST，换下一个后缀，绝不覆盖已有版本
      fs.writeFileSync(svgPath, svg, { encoding: 'utf-8', flag: 'wx' });
    } catch (err) {
      if (err && err.code === 'EEXIST') continue;
      throw err;
    }
    const meta = { partId, layer, version, source };
    const metaPath = path.join(dir, `${version}.json`);
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf-8');
    return { ...meta, svgPath, metaPath };
  }
  throw new VersionError('同一秒内保存次数过多', 429);
}

/** 读取版本元数据；元数据缺失或损坏时回退为由路径推导的最小信息。 */
function readMeta(dir, layer, partId, version) {
  const fallback = { partId, layer, version, source: 'unknown' };
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, `${version}.json`), 'utf-8'));
    if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
      // partId / layer / version 以路径为准，避免元数据被手改后与实际位置不一致
      return { ...meta, partId, layer, version, source: typeof meta.source === 'string' ? meta.source : 'unknown' };
    }
  } catch {
    // 忽略：使用 fallback
  }
  return fallback;
}

/**
 * 列出部件的全部版本，按时间倒序（最新在前）。部件没有版本时返回空数组。
 * @returns {Array<{partId, layer, version, source}>}
 */
export function listVersions({ layer, partId, root = DEFAULT_ASSETS_ROOT } = {}) {
  const dir = resolvePartDir(layer, partId, root);
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return [];
    throw err;
  }
  const versions = [];
  for (const name of names) {
    if (!name.endsWith('.svg')) continue;
    const version = name.slice(0, -4);
    if (!VERSION_RE.test(version)) continue;
    versions.push(version);
  }
  // 版本号字典序等于保存顺序，倒序即最新在前
  versions.sort().reverse();
  return versions.map((version) => readMeta(dir, layer, partId, version));
}

/**
 * 读取单个版本的元数据与 SVG 内容。版本不存在时抛出 404 的 VersionError。
 * @returns {{partId, layer, version, source, svg}}
 */
export function readVersion({ layer, partId, version, root = DEFAULT_ASSETS_ROOT } = {}) {
  const dir = resolvePartDir(layer, partId, root);
  validateVersion(version);
  const svgPath = path.join(dir, `${version}.svg`);
  let svg;
  try {
    svg = fs.readFileSync(svgPath, 'utf-8');
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR' || err.code === 'EISDIR')) {
      throw new VersionError('版本不存在', 404);
    }
    throw err;
  }
  return { ...readMeta(dir, layer, partId, version), svg };
}

/**
 * 回滚：以所选版本的内容通过 saveVersion 创建一个新版本，source 为 `rollback:<version>`。
 * 不删除、不修改任何已有版本。
 * @returns {{partId, layer, version, source, svgPath, metaPath}} 新版本信息
 */
export function rollbackVersion({ layer, partId, version, root = DEFAULT_ASSETS_ROOT, now = new Date() } = {}) {
  const target = readVersion({ layer, partId, version, root });
  return saveVersion({ layer, partId, svg: target.svg, source: `rollback:${version}`, root, now });
}
