// 任务 5.2 服务端测试：POST /api/jobs/:id/align 与 GET /api/jobs/:id 中的 align 字段
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJob, readJob, handleGetJobRequest, toPublicJob, toPublicAlign, ALIGN_FILE, CANDIDATE_FILE } from './jobs.mjs';
import {
  ALIGN_LIMITS,
  MAX_ALIGN_BODY_BYTES,
  validateAlignInput,
  validateZPlacement,
  saveJobAlign,
  handleSaveAlignRequest,
} from './align.mjs';

const T = new Date(2026, 11, 3, 10, 15, 0);
const ID = 'j_20261203_001';
const CANDIDATE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 920"><path d="M100 100L200 100L200 300Z"/></svg>';
const GOOD = { gender: 'male', tx: 10.5, ty: -20, scale: 1.25, rotate: 30, cx: 150, cy: 166.67 };

function tmpRoot({ withMeta = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'align-test-'));
  if (withMeta) {
    fs.mkdirSync(path.join(root, 'layers', 'organs'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'layers', 'organs', 'meta.json'),
      JSON.stringify({ zOrder: ['shen', 'gan', 'xin'], organs: { shen: {}, gan: {}, xin: {} } }),
    );
  }
  return root;
}
const jobDir = (root) => path.join(root, 'jobs', ID);
function newJob(root, extra = {}, { candidate = true } = {}) {
  const { job } = createJob({ name: 'newpart', layer: 'organs', style: 'minimal', root, now: T, ...extra });
  if (candidate) fs.writeFileSync(path.join(jobDir(root), CANDIDATE_FILE), CANDIDATE);
  return job;
}
const readAlignFile = (root) => JSON.parse(fs.readFileSync(path.join(jobDir(root), ALIGN_FILE), 'utf-8'));

const throwsJob = (fn, status, re) =>
  assert.throws(fn, (err) => err.name === 'JobError' && err.status === status && (!re || re.test(err.message)), `expected JobError ${status}`);

// ---- 校验 ----

test('validateAlignInput: accepts a valid body and rounds to the stored precision', () => {
  const root = tmpRoot();
  const { gender, entry } = validateAlignInput(
    { gender: 'female', tx: 1.23456, ty: -2.98765, scale: 1.23456789, rotate: 12.3456, cx: 100.126, cy: 200.004 },
    { layer: 'organs', gender: 'both' },
    { root },
  );
  assert.equal(gender, 'female');
  assert.deepEqual(entry, { tx: 1.23, ty: -2.99, scale: 1.2346, rotate: 12.35, cx: 100.13, cy: 200, z: { mode: 'top' } });
});

test('validateAlignInput: boundary values are accepted, just-outside values are rejected', () => {
  const root = tmpRoot();
  const job = { layer: 'organs', gender: 'both' };
  const lo = { gender: 'male', tx: -560, ty: -920, scale: 0.05, rotate: -360, cx: 0, cy: 0 };
  const hi = { gender: 'male', tx: 560, ty: 920, scale: 20, rotate: 360, cx: 560, cy: 920 };
  assert.doesNotThrow(() => validateAlignInput(lo, job, { root }));
  assert.doesNotThrow(() => validateAlignInput(hi, job, { root }));
  for (const [key, bad] of [
    ['tx', 560.01], ['tx', -560.01], ['ty', 920.01], ['ty', -920.01], ['scale', 0.049], ['scale', 20.01],
    ['rotate', 360.01], ['rotate', -360.01], ['cx', -0.01], ['cx', 560.01], ['cy', -0.01], ['cy', 920.01],
  ]) {
    throwsJob(() => validateAlignInput({ ...GOOD, [key]: bad }, job, { root }), 400, new RegExp(`Invalid ${key}`));
  }
  assert.deepEqual(Object.keys(ALIGN_LIMITS), ['tx', 'ty', 'scale', 'rotate', 'cx', 'cy']);
});

test('validateAlignInput: rejects non-numbers, non-finite values and missing fields', () => {
  const root = tmpRoot();
  const job = { layer: 'organs', gender: 'both' };
  for (const key of Object.keys(ALIGN_LIMITS)) {
    for (const bad of ['1', '', null, undefined, true, [], {}, NaN, Infinity, -Infinity]) {
      throwsJob(() => validateAlignInput({ ...GOOD, [key]: bad }, job, { root }), 400, new RegExp(`Invalid ${key}`));
    }
  }
});

test('validateAlignInput: gender must be male or female and compatible with the job', () => {
  const root = tmpRoot();
  for (const bad of [undefined, null, 'both', 'Male', 'other', 1, ['male']]) {
    throwsJob(() => validateAlignInput({ ...GOOD, gender: bad }, { layer: 'organs', gender: 'both' }, { root }), 400, /Invalid gender/);
  }
  throwsJob(() => validateAlignInput({ ...GOOD, gender: 'female' }, { layer: 'organs', gender: 'male' }, { root }), 400, /male body only/);
  assert.doesNotThrow(() => validateAlignInput({ ...GOOD, gender: 'male' }, { layer: 'organs', gender: 'male' }, { root }));
});

test('validateAlignInput: body must be a JSON object', () => {
  const root = tmpRoot();
  for (const bad of [null, undefined, 5, 'x', []]) {
    throwsJob(() => validateAlignInput(bad, { layer: 'organs' }, { root }), 400, /JSON object/);
  }
});

test('validateZPlacement: organs support before/after with a registered reference', () => {
  const root = tmpRoot();
  assert.deepEqual(validateZPlacement(undefined, { layer: 'organs', root }), { mode: 'top' });
  assert.deepEqual(validateZPlacement({ mode: 'bottom' }, { layer: 'skeleton', root }), { mode: 'bottom' });
  assert.deepEqual(validateZPlacement({ mode: 'before', ref: 'gan' }, { layer: 'organs', root }), { mode: 'before', ref: 'gan' });
  assert.deepEqual(validateZPlacement({ mode: 'after', ref: 'shen' }, { layer: 'organs', root }), { mode: 'after', ref: 'shen' });
});

test('validateZPlacement: rejects bad modes, unknown or unsafe references and unsupported layers', () => {
  const root = tmpRoot();
  const organs = { layer: 'organs', root };
  for (const bad of ['top', 5, [], { mode: 'sideways' }, { mode: 5 }, {}]) {
    throwsJob(() => validateZPlacement(bad, organs), 400, /Invalid z/);
  }
  for (const ref of [undefined, null, '', 'nope', 'GAN', '../gan', 'gan/..', 'a b', 5, 'x'.repeat(65)]) {
    throwsJob(() => validateZPlacement({ mode: 'before', ref }, organs), 400, /z\.ref/);
  }
  throwsJob(() => validateZPlacement({ mode: 'top', ref: 'gan' }, organs), 400, /z\.ref is not allowed/);
  throwsJob(() => validateZPlacement({ mode: 'after', ref: 'gan' }, { layer: 'skeleton', root }), 400, /only supported for the organs layer/);
  // meta.json 不存在：任何参照都视为未登记
  throwsJob(() => validateZPlacement({ mode: 'after', ref: 'gan' }, { layer: 'organs', root: tmpRoot({ withMeta: false }) }), 400, /not registered/);
});

// ---- 保存 ----

test('saveJobAlign: writes align.json with a savedAt timestamp and returns the public form', () => {
  const root = tmpRoot();
  newJob(root);
  const align = saveJobAlign({ jobId: ID, input: { ...GOOD, z: { mode: 'after', ref: 'gan' } }, root, now: T });
  assert.deepEqual(align, {
    male: { tx: 10.5, ty: -20, scale: 1.25, rotate: 30, cx: 150, cy: 166.67, z: { mode: 'after', ref: 'gan' }, savedAt: T.toISOString() },
  });
  const onDisk = readAlignFile(root);
  assert.equal(onDisk.version, 1);
  assert.deepEqual(Object.keys(onDisk).sort(), ['male', 'version']);
  assert.deepEqual(fs.readdirSync(jobDir(root)).filter((f) => f.endsWith('.tmp')), [], 'no leftover temp files');
});

test('saveJobAlign: each gender is stored separately; saving one keeps the other', () => {
  const root = tmpRoot();
  newJob(root);
  saveJobAlign({ jobId: ID, input: GOOD, root, now: T });
  saveJobAlign({ jobId: ID, input: { ...GOOD, gender: 'female', tx: -3 }, root, now: T });
  let a = readAlignFile(root);
  assert.equal(a.male.tx, 10.5);
  assert.equal(a.female.tx, -3);
  saveJobAlign({ jobId: ID, input: { ...GOOD, tx: 99 }, root, now: T });
  a = readAlignFile(root);
  assert.equal(a.male.tx, 99);
  assert.equal(a.female.tx, -3);
});

test('saveJobAlign: does not modify job.json or touch anything outside the job directory', () => {
  const root = tmpRoot();
  newJob(root);
  const before = fs.readFileSync(path.join(jobDir(root), 'job.json'), 'utf-8');
  saveJobAlign({ jobId: ID, input: GOOD, root, now: T });
  assert.equal(fs.readFileSync(path.join(jobDir(root), 'job.json'), 'utf-8'), before);
  assert.deepEqual(fs.readdirSync(root).sort(), ['jobs', 'layers']);
  assert.deepEqual(fs.readdirSync(jobDir(root)).sort(), [ALIGN_FILE, CANDIDATE_FILE, 'job.json']);
});

test('saveJobAlign: a failed validation leaves the existing align.json untouched', () => {
  const root = tmpRoot();
  newJob(root);
  saveJobAlign({ jobId: ID, input: GOOD, root, now: T });
  const before = fs.readFileSync(path.join(jobDir(root), ALIGN_FILE), 'utf-8');
  throwsJob(() => saveJobAlign({ jobId: ID, input: { ...GOOD, scale: 0 }, root, now: T }), 400);
  assert.equal(fs.readFileSync(path.join(jobDir(root), ALIGN_FILE), 'utf-8'), before);
});

test('saveJobAlign: recovers from a corrupted align.json by starting fresh', () => {
  const root = tmpRoot();
  newJob(root);
  fs.writeFileSync(path.join(jobDir(root), ALIGN_FILE), '{not json');
  assert.doesNotThrow(() => saveJobAlign({ jobId: ID, input: GOOD, root, now: T }));
  assert.equal(readAlignFile(root).male.tx, 10.5);
});

test('saveJobAlign: 404 for a missing job, 409 without a candidate, 400 for bad IDs', () => {
  const root = tmpRoot();
  throwsJob(() => saveJobAlign({ jobId: 'j_20261203_999', input: GOOD, root }), 404, /Job not found/);
  newJob(root, {}, { candidate: false });
  throwsJob(() => saveJobAlign({ jobId: ID, input: GOOD, root }), 409, /no candidate/);
  assert.equal(fs.existsSync(path.join(jobDir(root), ALIGN_FILE)), false);
  for (const bad of ['', '..', '../x', 'j_1', 'j_20261203_001/..', null, undefined]) {
    throwsJob(() => saveJobAlign({ jobId: bad, input: GOOD, root }), 400, /Invalid job ID/);
  }
});

// ---- 公开字段 ----

test('toPublicAlign: keeps whitelisted numeric fields and drops everything else', () => {
  const out = toPublicAlign({
    version: 1,
    male: { tx: 1, ty: 2, scale: 1, rotate: 0, cx: 3, cy: 4, z: { mode: 'before', ref: 'gan', extra: 'x' }, savedAt: 'now', secret: '/abs/path' },
    female: { tx: '1', ty: 2, scale: 1, rotate: 0, cx: 3, cy: 4 }, // 类型错误，整条丢弃
    other: { tx: 1 },
  });
  assert.deepEqual(out, { male: { tx: 1, ty: 2, scale: 1, rotate: 0, cx: 3, cy: 4, z: { mode: 'before', ref: 'gan' }, savedAt: 'now' } });
  assert.equal(toPublicAlign(null), null);
  assert.equal(toPublicAlign([]), null);
  assert.equal(toPublicAlign({ version: 1 }), null);
  assert.deepEqual(
    toPublicAlign({ male: { tx: 1, ty: 2, scale: 1, rotate: 0, cx: 3, cy: 4, z: { mode: 'zzz', ref: '../x' } } }).male.z,
    { mode: 'top' },
  );
});

test('toPublicJob: includes align only when provided and valid', () => {
  assert.deepEqual(toPublicJob({ id: ID, status: 'ready' }), { id: ID, status: 'ready' });
  assert.deepEqual(toPublicJob({ id: ID, status: 'ready' }, { align: {} }), { id: ID, status: 'ready' });
  const align = { male: { tx: 1, ty: 2, scale: 1, rotate: 0, cx: 3, cy: 4, z: { mode: 'top' } } };
  assert.deepEqual(toPublicJob({ id: ID }, { align }).align, align);
});

test('GET job: returns the saved align and does not leak paths', () => {
  const root = tmpRoot();
  newJob(root);
  assert.equal(handleGetJobRequest(ID, { root }).body.job.align, undefined);
  saveJobAlign({ jobId: ID, input: GOOD, root, now: T });
  const { status, body } = handleGetJobRequest(ID, { root });
  assert.equal(status, 200);
  assert.equal(body.job.align.male.tx, 10.5);
  assert.equal(body.job.align.male.z.mode, 'top');
  assert.equal(body.job.align.female, undefined);
  const text = JSON.stringify(body);
  assert.ok(!text.includes(root) && !text.includes(os.tmpdir()), 'no absolute paths');
  assert.ok(!text.includes(ALIGN_FILE), 'no file names');
});

test('GET job: a corrupted align.json is ignored instead of failing the request', () => {
  const root = tmpRoot();
  newJob(root);
  fs.writeFileSync(path.join(jobDir(root), ALIGN_FILE), '{not json');
  const { status, body } = handleGetJobRequest(ID, { root });
  assert.equal(status, 200);
  assert.equal(body.job.align, undefined);
  assert.equal(readJob(ID, root).id, ID);
});

// ---- HTTP 处理 ----

async function withServer(root, fn) {
  const server = http.createServer(async (req, res) => {
    const m = /^\/api\/jobs\/([^/]+)\/align$/.exec(new URL(req.url, 'http://127.0.0.1').pathname);
    const { status, body } = await handleSaveAlignRequest(req, m ? m[1] : 'bad', { root, now: T });
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    return await fn(async (id, body, { type = 'application/json', raw } = {}) => {
      const r = await fetch(`http://127.0.0.1:${port}/api/jobs/${id}/align`, {
        method: 'POST',
        headers: type ? { 'Content-Type': type } : {},
        body: raw !== undefined ? raw : JSON.stringify(body),
      });
      return { status: r.status, body: await r.json() };
    });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

test('POST align (HTTP): success returns the public align', async () => {
  const root = tmpRoot();
  newJob(root);
  await withServer(root, async (post) => {
    const r = await post(ID, { ...GOOD, z: { mode: 'before', ref: 'xin' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.align.male.z.ref, 'xin');
    assert.ok(!JSON.stringify(r.body).includes(root));
  });
  assert.equal(readAlignFile(root).male.ty, -20);
});

test('POST align (HTTP): error statuses and no write on failure', async () => {
  const root = tmpRoot();
  newJob(root);
  await withServer(root, async (post) => {
    assert.equal((await post(ID, GOOD, { type: 'text/plain' })).status, 415);
    assert.equal((await post(ID, null, { raw: '{oops' })).status, 400);
    assert.equal((await post(ID, null, { raw: '[]' })).status, 400);
    assert.equal((await post(ID, { ...GOOD, tx: 1e9 })).status, 400);
    assert.equal((await post(ID, { ...GOOD, gender: 'both' })).status, 400);
    assert.equal((await post(ID, { ...GOOD, z: { mode: 'after', ref: '../x' } })).status, 400);
    assert.equal((await post('j_20261203_404', GOOD)).status, 404);
    const bad = await post('..%2F..%2Fpackage.json', GOOD);
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'Invalid job ID');
  });
  assert.equal(fs.existsSync(path.join(jobDir(root), ALIGN_FILE)), false);
});

test('POST align (HTTP): bodies over 4 KB are rejected with 413', async () => {
  const root = tmpRoot();
  newJob(root);
  await withServer(root, async (post) => {
    const big = JSON.stringify({ ...GOOD, pad: 'x'.repeat(MAX_ALIGN_BODY_BYTES) });
    assert.ok(big.length > MAX_ALIGN_BODY_BYTES);
    const r = await post(ID, null, { raw: big });
    assert.equal(r.status, 413);
    assert.equal(r.body.error, 'Request body too large');
    // 刚好在上限内的请求体仍可通过（额外字段被忽略）
    const ok = JSON.stringify({ ...GOOD, pad: 'x'.repeat(MAX_ALIGN_BODY_BYTES - JSON.stringify(GOOD).length - 20) });
    assert.ok(ok.length <= MAX_ALIGN_BODY_BYTES);
    assert.equal((await post(ID, null, { raw: ok })).status, 200);
  });
});

// ---- dev-server 路由接线（只读源码，不启动服务）----

test('dev-server wiring: the align route is POST-only, uses the shared handler and stays out of build sources', () => {
  const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dev-server.mjs'), 'utf-8');
  assert.match(src, /import \{ handleSaveAlignRequest \} from '\.\/lib\/align\.mjs'/);
  const block = /const alignMatch = [^\n]*\n([\s\S]*?)\n  \}\n/.exec(src);
  assert.ok(block, 'align route block exists');
  assert.match(block[0], /\^\\\/api\\\/jobs\\\/\(\[\^\/\]\+\)\\\/align\$/, 'route takes the raw path segment');
  assert.match(block[0], /req\.method !== 'POST'[\s\S]*Allow', 'POST'[\s\S]*405/);
  assert.match(block[0], /handleSaveAlignRequest\(req, alignMatch\[1\]/);
  // 同一个路由里不得触碰 TARGET_FILES / 构建
  assert.ok(!/TARGET_FILES|runAssetBuild|writeBakedGeometry/.test(block[0]));
});
