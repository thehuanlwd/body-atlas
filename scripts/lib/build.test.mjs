// 任务 4.1 单元测试：发布入库 + 构建联动（使用临时目录与假 runner，不运行真实构建）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  publishJob, handlePublishJobRequest, runNodeScript, sanitizeOutput, isPublishBusy,
  MAX_REASON_CHARS, MAX_PUBLISH_BODY_BYTES,
} from './build.mjs';
import { createJob, readJob, writeJob, handleGetJobRequest, handleMaskUploadRequest, CANDIDATE_FILE } from './jobs.mjs';
import { listVersions, readVersion } from './versions.mjs';

const T = new Date(2026, 11, 3, 10, 15, 0);
const ID = 'j_20261203_001';
const REPO = path.join(os.tmpdir(), 'fake-body-atlas-repo');
const CANDIDATE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 920"><path d="M10 10L50 10L50 50Z"/></svg>';
const ORIGINAL = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 200"><path d="M1 1L9 1L9 9Z"/></svg>\n';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'build-test-'));
}
const jobDir = (root, id = ID) => path.join(root, 'jobs', id);
const partFile = (root, dir, name) => path.join(root, 'layers', dir, `${name}.svg`);

/** 创建任务并直接置为 ready（带候选 SVG）。 */
function readyJob(root, { name = 'gan', layer = 'organs', status = 'ready', candidate = CANDIDATE } = {}) {
  const { job } = createJob({ name, layer, style: 'minimal', root, now: T });
  if (candidate !== null) fs.writeFileSync(path.join(jobDir(root, job.id), CANDIDATE_FILE), candidate, 'utf-8');
  writeJob({ ...job, status }, root);
  return job;
}

const OK = { ok: true, stage: null, output: 'build ok\nvalidate ok', timedOut: false };
function fakeRunner(...results) {
  const calls = [];
  const fn = async (opts) => {
    calls.push(opts);
    const r = results[Math.min(calls.length - 1, results.length - 1)];
    return typeof r === 'function' ? r(opts) : r;
  };
  fn.calls = calls;
  return fn;
}
const publish = (root, runner, extra = {}) =>
  handlePublishJobRequest(null, ID, { root, repoRoot: REPO, runner, now: T, ...extra });

// ---------------------------------------------------------------------------

test('只有 ready 的任务可以发布，其他状态返回 409 且不写任何文件', async () => {
  for (const status of ['created', 'masked', 'vectorized', 'needs_review', 'published']) {
    const root = tmpRoot();
    readyJob(root, { status });
    const runner = fakeRunner(OK);
    const r = await publish(root, runner);
    assert.equal(r.status, 409, status);
    assert.match(r.body.error, /not ready/);
    assert.equal(runner.calls.length, 0);
    assert.equal(fs.existsSync(path.join(root, 'layers')), false);
    assert.equal(fs.existsSync(path.join(root, 'versions')), false);
    assert.equal(readJob(ID, root).status, status);
  }
});

test('成功路径：写版本快照与源文件，运行构建，任务置为 published', async () => {
  const root = tmpRoot();
  readyJob(root);
  const runner = fakeRunner(OK);
  const r = await publish(root, runner);

  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(fs.readFileSync(partFile(root, 'organs', 'gan'), 'utf-8'), CANDIDATE);
  assert.equal(runner.calls.length, 1);
  assert.equal(runner.calls[0].repoRoot, REPO);

  const versions = listVersions({ layer: 'organs', partId: 'gan', root });
  assert.equal(versions.length, 1);
  assert.equal(versions[0].source, `job:${ID}`);
  assert.equal(readVersion({ layer: 'organs', partId: 'gan', version: versions[0].version, root }).svg, CANDIDATE);

  const job = readJob(ID, root);
  assert.equal(job.status, 'published');
  assert.equal(job.publishedAt, T.toISOString());
  assert.equal(job.publishedVersion, versions[0].version);
  assert.equal(r.body.job.status, 'published');
  assert.equal(r.body.published.version, versions[0].version);
  assert.equal(r.body.published.path, 'assets-src/layers/organs/gan.svg');
  assert.equal(r.body.build.ok, true);
  assert.match(r.body.build.output, /validate ok/);
  // 未在 meta.json 登记的部件如实标明未被构建消费
  assert.equal(r.body.published.inBuild, false);
  assert.match(r.body.published.note, /not registered/);

  // GET 公开字段包含发布信息
  const g = handleGetJobRequest(ID, { root });
  assert.equal(g.body.job.status, 'published');
  assert.equal(g.body.job.publishedVersion, versions[0].version);
});

test('organs 在 meta.json 已登记时 inBuild 为 true；muscle 写入 flesh 目录', async () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, 'layers', 'organs'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'layers', 'organs', 'meta.json'),
    JSON.stringify({ zOrder: ['gan'], organs: { gan: { vbW: 280, vbH: 200, gender: 'both' } } }),
  );
  readyJob(root);
  const r = await publish(root, fakeRunner(OK));
  assert.equal(r.body.published.inBuild, true);
  assert.equal(r.body.published.note, undefined);

  const root2 = tmpRoot();
  readyJob(root2, { name: 'biceps', layer: 'muscle' });
  const r2 = await publish(root2, fakeRunner(OK));
  assert.equal(r2.status, 200);
  assert.equal(fs.readFileSync(partFile(root2, 'flesh', 'biceps'), 'utf-8'), CANDIDATE);
});

test('覆盖已有文件：旧内容先存为基线版本，历史不丢', async () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, 'layers', 'organs'), { recursive: true });
  fs.writeFileSync(partFile(root, 'organs', 'gan'), ORIGINAL);
  readyJob(root);
  const r = await publish(root, fakeRunner(OK));
  assert.equal(r.status, 200);

  const versions = listVersions({ layer: 'organs', partId: 'gan', root });
  assert.equal(versions.length, 2);
  assert.deepEqual(versions.map((v) => v.source), [`job:${ID}`, `baseline:${ID}`]);
  assert.equal(readVersion({ layer: 'organs', partId: 'gan', version: versions[1].version, root }).svg, ORIGINAL);
  assert.equal(fs.readFileSync(partFile(root, 'organs', 'gan'), 'utf-8'), CANDIDATE);
});

test('构建失败：回滚新文件、任务保持 ready、返回原因（不含绝对路径），并重跑构建恢复产物', async () => {
  const root = tmpRoot();
  readyJob(root, { name: 'newpart', layer: 'circulation' });
  const runner = fakeRunner(
    { ok: false, stage: 'build', output: `Error: boom at ${REPO}${path.sep}pipeline${path.sep}build-assets.mjs:1`, timedOut: false },
    OK,
  );
  const r = await publish(root, runner);

  assert.equal(r.status, 422);
  assert.equal(r.body.ok, false);
  assert.match(r.body.error, /build failed; publish was blocked/);
  assert.equal(r.body.stage, 'build');
  assert.equal(r.body.rolledBack, true);
  assert.equal(r.body.artifactsRestored, true);
  assert.match(r.body.output, /boom/);
  assert.ok(!r.body.output.includes(REPO), 'no absolute repo path');
  assert.match(r.body.output, /<repo>/);
  assert.equal(runner.calls.length, 2, 'rebuild after rollback');

  // 新建的源文件与新建的图层目录都被清理
  assert.equal(fs.existsSync(partFile(root, 'circulation', 'newpart')), false);
  assert.equal(fs.existsSync(path.join(root, 'layers', 'circulation')), false);
  // 版本快照保留（只增不删）
  assert.equal(listVersions({ layer: 'circulation', partId: 'newpart', root }).length, 1);

  const job = readJob(ID, root);
  assert.equal(job.status, 'ready');
  assert.equal(job.publishError.stage, 'build');
  assert.ok(!('publishedAt' in job));
  const g = handleGetJobRequest(ID, { root });
  assert.equal(g.body.job.status, 'ready');
  assert.equal(g.body.job.publishError.stage, 'build');
});

test('校验失败：恢复原文件内容，返回截断后的 validate 输出，随后可重试成功', async () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, 'layers', 'organs'), { recursive: true });
  fs.writeFileSync(partFile(root, 'organs', 'gan'), ORIGINAL);
  readyJob(root);

  const longOutput = '[FAIL] organs.gan SVG 片段异常\n' + 'x'.repeat(MAX_REASON_CHARS * 3);
  const runner = fakeRunner({ ok: false, stage: 'validate', output: longOutput, timedOut: false }, OK, OK, OK);
  const r = await publish(root, runner);

  assert.equal(r.status, 422);
  assert.match(r.body.error, /validation failed; publish was blocked/);
  assert.equal(r.body.stage, 'validate');
  assert.match(r.body.output, /\[FAIL\] organs\.gan/);
  assert.ok(r.body.output.length <= MAX_REASON_CHARS + 40);
  assert.match(r.body.output, /truncated/);
  assert.equal(fs.readFileSync(partFile(root, 'organs', 'gan'), 'utf-8'), ORIGINAL);
  assert.equal(readJob(ID, root).status, 'ready');
  const versionsAfterFail = listVersions({ layer: 'organs', partId: 'gan', root }).length;
  assert.equal(versionsAfterFail, 2); // 基线 + 候选

  // 重试：同一任务再次发布成功，并清除 publishError
  const r2 = await publish(root, runner);
  assert.equal(r2.status, 200);
  const job = readJob(ID, root);
  assert.equal(job.status, 'published');
  assert.ok(!('publishError' in job));
  assert.equal(fs.readFileSync(partFile(root, 'organs', 'gan'), 'utf-8'), CANDIDATE);
  assert.ok(listVersions({ layer: 'organs', partId: 'gan', root }).length > versionsAfterFail, 'history only grows');
});

test('构建超时返回 504 并回滚；runner 抛错按失败处理', async () => {
  const root = tmpRoot();
  readyJob(root);
  const r = await publish(root, fakeRunner({ ok: false, stage: 'build', output: 'partial', timedOut: true }, { ok: false, stage: 'build', output: '', timedOut: true }));
  assert.equal(r.status, 504);
  assert.match(r.body.error, /timed out/);
  assert.equal(r.body.timedOut, true);
  assert.equal(r.body.artifactsRestored, false);
  assert.equal(fs.existsSync(partFile(root, 'organs', 'gan')), false);
  assert.equal(readJob(ID, root).status, 'ready');

  const crash = async () => {
    throw new Error(`secret failure in ${REPO}`);
  };
  const origError = console.error;
  console.error = () => {};
  try {
    const r2 = await publish(root, crash);
    assert.equal(r2.status, 422);
    assert.equal(r2.body.stage, 'build');
    assert.ok(!JSON.stringify(r2.body).includes('secret failure'));
    assert.equal(fs.existsSync(partFile(root, 'organs', 'gan')), false);
    assert.equal(readJob(ID, root).status, 'ready');
  } finally {
    console.error = origError;
  }
});

test('并发互斥：发布进行中再次发布返回 409，结束后锁释放', async () => {
  const root = tmpRoot();
  readyJob(root);
  const { job: second } = createJob({ name: 'pi', layer: 'organs', style: 'minimal', root, now: T });
  fs.writeFileSync(path.join(jobDir(root, second.id), CANDIDATE_FILE), CANDIDATE);
  writeJob({ ...second, status: 'ready' }, root);

  let release;
  const gate = new Promise((res) => (release = res));
  const slow = fakeRunner(async () => {
    await gate;
    return OK;
  });
  const first = publish(root, slow);
  await new Promise((r) => setImmediate(r));
  assert.equal(isPublishBusy(), true);

  const blocked = await handlePublishJobRequest(null, second.id, { root, repoRoot: REPO, runner: fakeRunner(OK), now: T });
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /already in progress/);
  assert.equal(readJob(second.id, root).status, 'ready');
  assert.equal(fs.existsSync(partFile(root, 'organs', 'pi')), false);

  release();
  assert.equal((await first).status, 200);
  assert.equal(isPublishBusy(), false);

  const after = await handlePublishJobRequest(null, second.id, { root, repoRoot: REPO, runner: fakeRunner(OK), now: T });
  assert.equal(after.status, 200);
});

test('非法 ID、不存在的任务、过大请求体、被篡改的 job.json', async () => {
  const root = tmpRoot();
  const runner = fakeRunner(OK);
  for (const bad of ['../x', 'abc', 'j_2026_1', 'j_20261203_001/../..', '..%2f', '', 'J_20261203_001']) {
    const r = await handlePublishJobRequest(null, bad, { root, repoRoot: REPO, runner });
    assert.equal(r.status, 400, bad);
    assert.equal(r.body.error, 'Invalid job ID');
  }
  const none = await publish(root, runner);
  assert.equal(none.status, 404);

  readyJob(root);
  let resumed = false;
  const big = { headers: { 'content-length': String(MAX_PUBLISH_BODY_BYTES + 1) }, resume() { resumed = true; } };
  const r = await handlePublishJobRequest(big, ID, { root, repoRoot: REPO, runner });
  assert.equal(r.status, 413);
  assert.equal(resumed, true);
  assert.equal(readJob(ID, root).status, 'ready');

  const small = { headers: { 'content-length': '2' }, resume() {} };
  const ok = await handlePublishJobRequest(small, ID, { root, repoRoot: REPO, runner, now: T });
  assert.equal(ok.status, 200);

  // job.json 被改成路径穿越的图层 / 名称：拒绝且不写文件
  const root2 = tmpRoot();
  const job = readyJob(root2);
  writeJob({ ...job, status: 'ready', layer: '../../etc' }, root2);
  assert.equal((await publish(root2, runner)).status, 400);
  writeJob({ ...job, status: 'ready', name: '../evil' }, root2);
  assert.equal((await publish(root2, runner)).status, 400);
  assert.equal(fs.existsSync(path.join(root2, 'layers')), false);
});

test('候选 SVG 缺失或不是 SVG 时返回 409', async () => {
  const root = tmpRoot();
  readyJob(root, { candidate: null });
  const r = await publish(root, fakeRunner(OK));
  assert.equal(r.status, 409);
  assert.match(r.body.error, /missing/);

  const root2 = tmpRoot();
  readyJob(root2, { candidate: '<html></html>' });
  const r2 = await publish(root2, fakeRunner(OK));
  assert.equal(r2.status, 409);
  assert.equal(fs.existsSync(path.join(root2, 'layers')), false);
});

test('已发布的任务不再接受掩膜上传', async () => {
  const root = tmpRoot();
  readyJob(root);
  await publish(root, fakeRunner(OK));
  const req = { headers: { 'content-type': 'image/png' } };
  const r = await handleMaskUploadRequest(req, ID, { root });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /already published/);
});

test('sanitizeOutput：去掉 ANSI、仓库路径与其他绝对路径，并截断', () => {
  const winRepo = 'C:\\Users\\someone\\body-atlas';
  const out = sanitizeOutput(
    `\u001b[31m[FAIL]\u001b[0m missing C:\\Users\\someone\\body-atlas\\pipeline\\x.mjs and D:\\other\\y.json /home/bob/z.txt`,
    { repoRoot: winRepo },
  );
  assert.ok(!/someone|other|bob|\u001b/.test(out), out);
  assert.match(out, /<repo>/);
  assert.match(out, /<path>/);
  assert.ok(sanitizeOutput('a'.repeat(5000), { repoRoot: winRepo }).length < 2100);
});

// ---- 真实子进程（只运行临时目录里的小脚本，不运行项目构建）----

function tmpScript(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-script-'));
  const file = path.join(dir, 'script.mjs');
  fs.writeFileSync(file, body);
  return { dir, file };
}

test('runNodeScript：正常退出、非零退出、超时强杀、输出上限', async () => {
  const ok = tmpScript('console.log("hello"); console.error("warn");');
  const r1 = await runNodeScript({ scriptPath: ok.file, cwd: ok.dir, timeoutMs: 20000 });
  assert.equal(r1.exitCode, 0);
  assert.match(r1.output, /hello/);
  assert.match(r1.output, /warn/);

  const bad = tmpScript('console.error("[FAIL] nope"); process.exit(1);');
  const r2 = await runNodeScript({ scriptPath: bad.file, cwd: bad.dir, timeoutMs: 20000 });
  assert.equal(r2.exitCode, 1);
  assert.match(r2.output, /\[FAIL\] nope/);

  const hang = tmpScript('setInterval(() => {}, 1000);');
  const t0 = Date.now();
  const r3 = await runNodeScript({ scriptPath: hang.file, cwd: hang.dir, timeoutMs: 400 });
  assert.equal(r3.timedOut, true);
  assert.ok(Date.now() - t0 < 10000);

  const loud = tmpScript('process.stdout.write("y".repeat(200000));');
  const r4 = await runNodeScript({ scriptPath: loud.file, cwd: loud.dir, timeoutMs: 20000, maxOutputBytes: 1000 });
  assert.equal(r4.exitCode, 0);
  assert.equal(r4.truncated, true);
  assert.equal(r4.output.length, 1000);
});
