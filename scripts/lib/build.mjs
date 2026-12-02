/**
 * 构建联动：把 ready 任务的候选 SVG 发布入库，并运行构建与校验；失败则回滚并阻止发布。
 *
 * 入库方案（与现有约定一致、最小改动）：
 *   候选 SVG 统一写到 assets-src/layers/<LAYER_DIRS[layer]>/<partId>.svg
 *   （skeleton→skeleton，organs→organs，circulation→circulation，muscle→flesh；与 jobs.partExists 一致）。
 *   现有构建只有 organs 图层会读取单文件 SVG（且要求 meta.json 的 zOrder 与对齐参数里已登记该部件）；
 *   其余图层的构建输入是 JSON，不读取单文件 SVG。因此发布结果里的 inBuild 如实标明该部件是否已被
 *   当前构建消费；未登记的部件文件只是入库保存，登记（meta.json / 对齐参数）属于后续的校准步骤。
 *
 * 发布流程（publishJob）：
 *   1. 校验任务 ID，抢全局互斥锁（同一时间只允许一个发布/构建，并发返回 409）。
 *   2. 仅 status === 'ready' 才允许（否则 409）。
 *   3. 若目标文件已存在且内容不同于最新版本，先把旧内容存为基线版本（source: baseline:<jobId>）；
 *      再通过 saveVersion 写入候选快照（source: job:<jobId>）。版本快照只增不删，失败也保留。
 *   4. 原子写入目标 SVG，记住旧内容。
 *   5. 运行 build-assets.mjs 与 validate-assets.mjs（等价于 `npm run build`，见 defaultRunner）。
 *   6. 成功：任务置为 published，记录 publishedAt / publishedVersion。
 *      失败：恢复旧文件（或删除新文件），重跑一次构建让产物与源数据一致，任务保持 ready 并记录
 *      publishError（可重试），返回失败原因。
 *
 * 面向用户的文案为英文；输出中的绝对路径会被替换，长度被截断。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_ASSETS_ROOT,
  LAYER_DIRS,
  JobError,
  validateJobId,
  validateJobLayer,
  validateJobName,
  readJob,
  writeJob,
  toPublicJob,
  readJobAlign,
  readCandidateSvg,
} from './jobs.mjs';
import { saveVersion, listVersions, readVersion, MAX_SVG_BYTES, VersionError } from './versions.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 默认仓库根目录（构建脚本的 cwd）。 */
export const DEFAULT_REPO_ROOT = path.resolve(__dirname, '../..');
/** 构建 + 校验的总超时（毫秒）。 */
export const BUILD_TIMEOUT_MS = 120_000;
/** 每个构建步骤捕获的输出字节上限。 */
export const MAX_OUTPUT_BYTES = 64 * 1024;
/** 返回给客户端的输出字符上限。 */
export const MAX_REASON_CHARS = 2000;
/** POST /api/jobs/:id/publish 允许的请求体大小（不读取内容，仅限制声明长度）。 */
export const MAX_PUBLISH_BODY_BYTES = 1024;

/** 与 `npm run build`（= build:assets && validate:assets）等价的两个步骤。 */
export const BUILD_STEPS = Object.freeze([
  Object.freeze({ stage: 'build', script: 'pipeline/build-assets.mjs' }),
  Object.freeze({ stage: 'validate', script: 'pipeline/validate-assets.mjs' }),
]);

/** 发布失败。status 为 HTTP 状态码；details 并入响应体（stage、output、rolledBack 等）。 */
export class PublishError extends JobError {
  constructor(message, status = 500, details = {}) {
    super(message, status);
    this.name = 'PublishError';
    this.details = details;
  }
}

// ---------------------------------------------------------------------------
// 输出清理
// ---------------------------------------------------------------------------

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 去掉 ANSI 转义、把仓库绝对路径换成 <repo>、其余绝对路径换成 <path>，并截断长度。 */
export function sanitizeOutput(text, { repoRoot = DEFAULT_REPO_ROOT, limit = MAX_REASON_CHARS } = {}) {
  let out = String(text ?? '').replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
  const variants = new Set([repoRoot, repoRoot.replace(/\\/g, '/'), repoRoot.replace(/\//g, '\\')]);
  for (const v of variants) {
    if (v) out = out.replace(new RegExp(escapeRegExp(v), 'gi'), '<repo>');
  }
  out = out
    .replace(/\b[A-Za-z]:[\\/][^\s'"`<>|]*/g, '<path>')
    .replace(/(?<![\w.<])\/(?:home|Users|root|tmp|var|private|opt|mnt|srv|etc)\/[^\s'"`<>|]*/g, '<path>')
    .trim();
  if (out.length > limit) out = `${out.slice(0, limit)}\n... (truncated)`;
  return out;
}

// ---------------------------------------------------------------------------
// 子进程
// ---------------------------------------------------------------------------

const ENV_ALLOWLIST = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LANG'];

function childEnv() {
  const env = {};
  for (const k of ENV_ALLOWLIST) if (process.env[k] !== undefined) env[k] = process.env[k];
  return env;
}

/**
 * 用当前 Node 可执行文件运行一个脚本（不经过 shell，参数不含任何用户输入）。
 * 超时后强杀；输出累计超过 maxOutputBytes 后继续排空但不再保存。
 * @returns {Promise<{exitCode: number|null, timedOut: boolean, output: string, truncated: boolean}>}
 */
export function runNodeScript({ scriptPath, cwd, timeoutMs = BUILD_TIMEOUT_MS, maxOutputBytes = MAX_OUTPUT_BYTES }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(process.execPath, [scriptPath], {
        cwd,
        env: childEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      resolve({ exitCode: null, timedOut: false, output: `Could not start the build process (${err?.code || 'error'})`, truncated: false });
      return;
    }

    const chunks = [];
    let size = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;

    const collect = (c) => {
      const room = maxOutputBytes - size;
      if (room <= 0) {
        truncated = true;
        return;
      }
      if (c.length > room) {
        truncated = true;
        chunks.push(c.subarray(0, room));
        size += room;
      } else {
        chunks.push(c);
        size += c.length;
      }
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, Math.max(1, timeoutMs));

    const finish = (exitCode, extra = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode, timedOut, output: Buffer.concat(chunks).toString('utf-8') + extra, truncated });
    };
    child.on('error', (err) => finish(null, `\nCould not run the build process (${err?.code || 'error'})`));
    child.on('close', (code) => finish(code));
  });
}

/**
 * 默认构建运行器：依次运行 build-assets 与 validate-assets（任一步失败即停止）。
 * 总超时由 timeoutMs 控制，每一步使用剩余时间。
 * @returns {Promise<{ok: boolean, stage: string|null, output: string, timedOut: boolean, exitCode: number|null}>}
 *   stage 为失败的步骤（'build' | 'validate'），成功时为 null。
 */
export async function defaultRunner({ repoRoot = DEFAULT_REPO_ROOT, timeoutMs = BUILD_TIMEOUT_MS, maxOutputBytes = MAX_OUTPUT_BYTES } = {}) {
  const deadline = Date.now() + timeoutMs;
  let output = '';
  for (const step of BUILD_STEPS) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { ok: false, stage: step.stage, output: '', timedOut: true, exitCode: null };
    const r = await runNodeScript({
      scriptPath: path.join(repoRoot, step.script),
      cwd: repoRoot,
      timeoutMs: remaining,
      maxOutputBytes,
    });
    // 失败时只返回出错步骤的输出，避免前一步的成功日志挤掉真正的失败原因
    if (r.timedOut) return { ok: false, stage: step.stage, output: r.output, timedOut: true, exitCode: r.exitCode };
    if (r.exitCode !== 0) return { ok: false, stage: step.stage, output: r.output, timedOut: false, exitCode: r.exitCode };
    output += (output ? '\n' : '') + r.output;
  }
  return { ok: true, stage: null, output, timedOut: false, exitCode: 0 };
}

/** 调用运行器；抛错或返回值不合规都按失败处理。 */
async function runBuild(runner, opts) {
  try {
    const r = await runner(opts);
    if (!r || typeof r !== 'object' || typeof r.ok !== 'boolean') {
      return { ok: false, stage: 'build', output: 'The build runner returned an invalid result', timedOut: false };
    }
    return r;
  } catch (err) {
    console.error('[build] runner crashed:', err);
    return { ok: false, stage: 'build', output: 'The build runner crashed', timedOut: false };
  }
}

// ---------------------------------------------------------------------------
// 文件操作
// ---------------------------------------------------------------------------

function writeFileAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** 解析目标文件 <root>/layers/<dir>/<name>.svg，并确认位于 layers 目录内。 */
export function resolvePartTarget({ layer, name, root = DEFAULT_ASSETS_ROOT }) {
  const layersDir = path.resolve(root, 'layers');
  const dir = path.resolve(layersDir, LAYER_DIRS[layer]);
  const target = path.join(dir, `${name}.svg`);
  if (!dir.startsWith(layersDir + path.sep) || path.dirname(target) !== dir) throw new JobError('Invalid part path', 400);
  return { dir, target };
}

/** 该部件是否已被当前构建消费（目前只有 organs：meta.json 的 zOrder 与 organs 中都已登记）。 */
export function isRegisteredInBuild({ layer, name, root = DEFAULT_ASSETS_ROOT }) {
  if (layer !== 'organs') return false;
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(root, 'layers', 'organs', 'meta.json'), 'utf-8'));
    return Array.isArray(meta.zOrder) && meta.zOrder.includes(name) && !!meta.organs?.[name];
  } catch {
    return false;
  }
}

/** 目标文件已存在且内容不同于最新版本时，先把旧内容存为基线版本，保证历史不丢。 */
function snapshotBaseline({ layer, name, previous, jobId, root, now }) {
  const text = previous.toString('utf-8');
  if (text.trim() === '') return;
  const versions = listVersions({ layer, partId: name, root });
  if (versions.length > 0) {
    try {
      if (readVersion({ layer, partId: name, version: versions[0].version, root }).svg === text) return;
    } catch {
      // 读不到最新版本时按需要基线处理
    }
  }
  saveVersion({ layer, partId: name, svg: text, source: `baseline:${jobId}`, root, now });
}

function restoreTarget({ target, dir, previous, dirExisted }) {
  if (previous !== null) {
    writeFileAtomic(target, previous);
    return;
  }
  fs.rmSync(target, { force: true });
  if (!dirExisted) {
    try {
      fs.rmdirSync(dir); // 仅当本次创建且为空时删除
    } catch {
      // 非空或已不存在，忽略
    }
  }
}

// ---------------------------------------------------------------------------
// 发布
// ---------------------------------------------------------------------------

let publishBusy = false;

/** 当前是否有发布/构建在进行（全局互斥）。 */
export function isPublishBusy() {
  return publishBusy;
}

function failureMessage(result) {
  if (result.timedOut) return 'Build timed out; publish was blocked';
  return result.stage === 'validate'
    ? 'Asset validation failed; publish was blocked'
    : 'Asset build failed; publish was blocked';
}

/**
 * 发布一个 ready 任务。成功返回 { job, published, build }；失败抛 JobError / PublishError。
 *
 * @param {object} opts
 * @param {string} opts.jobId
 * @param {string} [opts.root]       assets-src 根目录
 * @param {string} [opts.repoRoot]   仓库根目录（构建的 cwd）
 * @param {Function} [opts.runner]   async ({repoRoot, timeoutMs, maxOutputBytes}) => {ok, stage, output, timedOut}
 * @param {Date} [opts.now]
 * @param {number} [opts.timeoutMs]
 * @param {number} [opts.maxOutputBytes]
 */
export async function publishJob({
  jobId,
  root = DEFAULT_ASSETS_ROOT,
  repoRoot = DEFAULT_REPO_ROOT,
  runner = defaultRunner,
  now = new Date(),
  timeoutMs = BUILD_TIMEOUT_MS,
  maxOutputBytes = MAX_OUTPUT_BYTES,
} = {}) {
  validateJobId(jobId);
  if (publishBusy) throw new JobError('Another publish is already in progress; try again shortly', 409);
  publishBusy = true;
  try {
    return await doPublish({ jobId, root, repoRoot, runner, now, timeoutMs, maxOutputBytes });
  } finally {
    publishBusy = false;
  }
}

async function doPublish({ jobId, root, repoRoot, runner, now, timeoutMs, maxOutputBytes }) {
  const t0 = Date.now();
  const job = readJob(jobId, root);
  if (job.status !== 'ready') {
    throw new JobError(`Job is not ready to publish (status: ${String(job.status).slice(0, 30)})`, 409);
  }
  // job.json 可能被手改，写盘前重新校验
  const layer = validateJobLayer(job.layer);
  const name = validateJobName(job.name);

  const svg = readCandidateSvg(jobId, root);
  if (svg === null) throw new JobError('Candidate SVG is missing for this job', 409);
  if (!/<svg\b/i.test(svg)) throw new JobError('Candidate SVG is not a valid SVG document', 409);
  if (Buffer.byteLength(svg, 'utf-8') > MAX_SVG_BYTES) throw new JobError('Candidate SVG is too large', 413);

  const { dir, target } = resolvePartTarget({ layer, name, root });
  let previous = null;
  try {
    previous = fs.readFileSync(target);
  } catch (err) {
    if (!(err && err.code === 'ENOENT')) throw err;
  }
  const dirExisted = fs.existsSync(dir);

  // 版本快照先于写入；快照只增不删，构建失败时也保留
  if (previous !== null) snapshotBaseline({ layer, name, previous, jobId, root, now });
  const snapshot = saveVersion({ layer, partId: name, svg, source: `job:${jobId}`, root, now });

  const buildOpts = { repoRoot, timeoutMs, maxOutputBytes };
  let failure = null; // 构建/校验失败的运行结果；为 null 且走到回滚说明是其他异常
  try {
    fs.mkdirSync(dir, { recursive: true });
    writeFileAtomic(target, svg);

    const result = await runBuild(runner, buildOpts);
    if (!result.ok) {
      failure = result;
    } else {
      const { publishError, ...rest } = job;
      const updated = writeJob(
        { ...rest, status: 'published', publishedAt: now.toISOString(), publishedVersion: snapshot.version },
        root,
      );
      const inBuild = isRegisteredInBuild({ layer, name, root });
      return {
        job: toPublicJob(updated, { align: readJobAlign(jobId, root) }),
        published: {
          layer,
          id: name,
          version: snapshot.version,
          path: `assets-src/layers/${LAYER_DIRS[layer]}/${name}.svg`,
          inBuild,
          ...(inBuild
            ? {}
            : { note: 'The part file is saved, but it is not registered in the build for this layer yet, so the generated packages do not include it' }),
        },
        build: { ok: true, elapsedMs: Date.now() - t0, output: sanitizeOutput(result.output, { repoRoot }) },
      };
    }
  } catch (err) {
    console.error('[build] publish failed:', err);
  }

  // ---- 回滚：恢复源文件，重跑构建让产物与源数据一致 ----
  let rolledBack = true;
  try {
    restoreTarget({ target, dir, previous, dirExisted });
  } catch (err) {
    console.error('[build] rollback failed:', err);
    rolledBack = false;
  }
  const rebuilt = rolledBack ? await runBuild(runner, buildOpts) : { ok: false };
  const artifactsRestored = rebuilt.ok === true;

  const stage = failure ? (failure.stage === 'validate' ? 'validate' : 'build') : 'internal';
  const output = failure ? sanitizeOutput(failure.output, { repoRoot }) : 'Unexpected error while publishing';
  const message = failure ? failureMessage(failure) : 'Publish failed due to an internal error; changes were rolled back';

  // 任务保持 ready，记录原因以便重试
  try {
    writeJob({ ...job, publishError: { stage, message: output, at: now.toISOString() } }, root);
  } catch (err) {
    console.error('[build] could not record publishError:', err);
  }

  throw new PublishError(message, failure ? (failure.timedOut ? 504 : 422) : 500, {
    stage,
    output,
    timedOut: !!failure?.timedOut,
    rolledBack,
    artifactsRestored,
  });
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

/**
 * 处理 POST /api/jobs/:id/publish，返回 { status, body }。
 * 不需要请求体：声明长度超过 MAX_PUBLISH_BODY_BYTES 返回 413，其余内容直接丢弃不缓冲。
 * 成功：200 { ok: true, job, published, build }；
 * 失败：{ ok: false, error, ... }，构建/校验失败为 422（超时 504），并带 stage、output、rolledBack、artifactsRestored。
 */
export async function handlePublishJobRequest(req, jobId, opts = {}) {
  try {
    validateJobId(jobId);
    if (req) {
      if (typeof req.resume === 'function') req.resume(); // 丢弃任何请求体，不缓冲
      const declared = Number(req.headers?.['content-length']);
      if (Number.isFinite(declared) && declared > MAX_PUBLISH_BODY_BYTES) throw new JobError('Request body too large', 413);
    }
    const result = await publishJob({ ...opts, jobId });
    return { status: 200, body: { ok: true, ...result } };
  } catch (err) {
    if (err instanceof PublishError) {
      return { status: err.status, body: { ok: false, error: err.message, ...err.details } };
    }
    if (err instanceof JobError) return { status: err.status, body: { ok: false, error: err.message } };
    if (err instanceof VersionError) {
      return { status: err.status, body: { ok: false, error: 'Could not save the version snapshot' } };
    }
    console.error('[build] unexpected error:', err);
    return { status: 500, body: { ok: false, error: 'Internal server error' } };
  }
}
