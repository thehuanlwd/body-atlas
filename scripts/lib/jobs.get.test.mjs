// 任务 3.3 单元测试：GET /api/jobs/:id 与 GET /api/jobs/:id/candidate.svg
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  createJob, readJob, writeJob, saveMaskAndVectorize, handleGetJobRequest, handleGetCandidateSvgRequest,
  toPublicJob, PUBLIC_JOB_FIELDS, MASK_FILE, CANDIDATE_FILE,
} from './jobs.mjs';

const T = new Date(2026, 11, 3, 10, 15, 0);
const ID = 'j_20261203_001';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-get-test-'));
}
const jobDir = (root, id = ID) => path.join(root, 'jobs', id);
function newJob(root, extra = {}) {
  return createJob({ name: 'gan', layer: 'organs', style: 'minimal', root, now: T, ...extra }).job;
}

// ---- 测试用 PNG 编码（仅为生成输入）----

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function makeMaskPng(width, height, rects) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * stride + 1 + x * 4;
      const inside = rects.some(([rx, ry, rw, rh]) => x >= rx && x < rx + rw && y >= ry && y < ry + rh);
      const v = inside ? 255 : 0;
      raw[p] = v; raw[p + 1] = v; raw[p + 2] = v; raw[p + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const ONE_BLOCK = () => makeMaskPng(60, 90, [[10, 10, 30, 40]]);
const TWO_BLOCKS = () => makeMaskPng(60, 90, [[5, 5, 20, 20], [35, 50, 20, 25]]);

// ---- 各状态下的返回 ----

test('GET job: created 状态没有候选 SVG，candidateSvg 为 null', () => {
  const root = tmpRoot();
  newJob(root);
  const { status, body } = handleGetJobRequest(ID, { root });
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.candidateSvg, null);
  assert.deepEqual(
    { id: body.job.id, name: body.job.name, layer: body.job.layer, style: body.job.style, gender: body.job.gender },
    { id: ID, name: 'gan', layer: 'organs', style: 'minimal', gender: 'both' },
  );
  assert.equal(body.job.status, 'created');
  assert.equal(body.job.expectedParts, 1);
  assert.equal(body.job.createdAt, T.toISOString());
  assert.equal(body.job.review, undefined);
});

test('GET job: ready 状态返回候选 SVG 文本与检测数量', () => {
  const root = tmpRoot();
  newJob(root);
  saveMaskAndVectorize({ jobId: ID, buffer: ONE_BLOCK(), root, now: T });
  const { status, body } = handleGetJobRequest(ID, { root });
  assert.equal(status, 200);
  assert.equal(body.job.status, 'ready');
  assert.equal(body.job.detectedParts, 1);
  assert.equal(body.job.review, undefined);
  assert.equal(body.candidateSvg, fs.readFileSync(path.join(jobDir(root), CANDIDATE_FILE), 'utf-8'));
  assert.match(body.candidateSvg, /<svg[^>]*viewBox="0 0 560 920"/);
});

test('GET job: needs_review 返回 review 原因并保留中间结果', () => {
  const root = tmpRoot();
  newJob(root, { expectedParts: 1 });
  saveMaskAndVectorize({ jobId: ID, buffer: TWO_BLOCKS(), root, now: T });
  const { status, body } = handleGetJobRequest(ID, { root });
  assert.equal(status, 200);
  assert.equal(body.job.status, 'needs_review');
  assert.equal(body.job.detectedParts, 2);
  assert.equal(body.job.review.detected, 2);
  assert.equal(body.job.review.expected, 1);
  assert.equal(typeof body.job.review.reason, 'string');
  assert.ok(body.job.review.reason.length > 0);
  assert.ok(body.candidateSvg && body.candidateSvg.includes('<svg'));
  assert.ok(fs.existsSync(path.join(jobDir(root), MASK_FILE)));
});

test('GET job: masked / vectorized 等中间状态原样返回状态', () => {
  const root = tmpRoot();
  newJob(root);
  for (const st of ['masked', 'vectorized']) {
    writeJob({ ...readJob(ID, root), status: st }, root);
    const { status, body } = handleGetJobRequest(ID, { root });
    assert.equal(status, 200);
    assert.equal(body.job.status, st);
    assert.equal(body.candidateSvg, null);
  }
});

test('GET job: 候选 SVG 路径是目录等异常时也按不存在处理', () => {
  const root = tmpRoot();
  newJob(root);
  fs.mkdirSync(path.join(jobDir(root), CANDIDATE_FILE));
  const { status, body } = handleGetJobRequest(ID, { root });
  assert.equal(status, 200);
  assert.equal(body.candidateSvg, null);
});

// ---- 错误路径 ----

test('GET job: 任务不存在返回 404', () => {
  const root = tmpRoot();
  const { status, body } = handleGetJobRequest('j_20261203_999', { root });
  assert.equal(status, 404);
  assert.deepEqual(body, { ok: false, error: 'Job not found' });
});

test('GET job: 非法 ID 与路径穿越返回 400，且不读取目录外文件', () => {
  const root = tmpRoot();
  newJob(root);
  // 在 jobs 目录之外放一个同名结构，穿越成功就会读到它
  fs.writeFileSync(path.join(root, 'job.json'), JSON.stringify({ id: 'x', status: 'ready' }));
  const bad = [
    '', '..', '.', '../', '../job.json', '..\\..', '../../etc/passwd', 'j_20261203_001/..', 'j_20261203_001/x',
    '%2e%2e', 'j_2026_1', 'J_20261203_001', 'j_20261203_001 ', 'j_20261203_001\0', null, undefined, 42, {},
  ];
  for (const id of bad) {
    const r = handleGetJobRequest(id, { root });
    assert.equal(r.status, 400, `id=${JSON.stringify(id)}`);
    assert.deepEqual(r.body, { ok: false, error: 'Invalid job ID' });
    const c = handleGetCandidateSvgRequest(id, { root });
    assert.equal(c.status, 400, `candidate id=${JSON.stringify(id)}`);
  }
});

test('GET job: job.json 损坏返回 500 且不泄露路径', () => {
  const root = tmpRoot();
  newJob(root);
  fs.writeFileSync(path.join(jobDir(root), 'job.json'), '{not json');
  const { status, body } = handleGetJobRequest(ID, { root });
  assert.equal(status, 500);
  assert.equal(body.error, 'Job record is corrupted');
  assert.ok(!JSON.stringify(body).includes(root));
});

// ---- 不泄露内部信息 ----

test('GET job: 响应不包含绝对路径、未知字段或错误堆栈', () => {
  const root = tmpRoot();
  newJob(root);
  saveMaskAndVectorize({ jobId: ID, buffer: TWO_BLOCKS(), root, now: T });
  // 模拟 job.json 里混入内部字段
  writeJob(
    {
      ...readJob(ID, root),
      dir: jobDir(root),
      stack: `Error: boom\n    at ${root}`,
      internalPath: root,
      review: { reason: 'Detected 2 parts but expected 1', detected: 2, expected: 1, debugPath: root },
      error: 'Vectorization failed',
    },
    root,
  );
  const { body } = handleGetJobRequest(ID, { root });
  const text = JSON.stringify(body);
  assert.ok(!text.includes(root), 'must not contain the absolute root');
  assert.ok(!text.includes(os.tmpdir()), 'must not contain the tmp dir');
  assert.ok(!/\bat\s/.test(body.job.error || ''), 'no stack frames');
  for (const key of Object.keys(body.job)) {
    assert.ok([...PUBLIC_JOB_FIELDS, 'review', 'error', 'align'].includes(key), `unexpected field ${key}`);
  }
  assert.deepEqual(Object.keys(body.job.review).sort(), ['detected', 'expected', 'reason']);
  assert.equal(body.job.error, 'Vectorization failed');
});

test('toPublicJob: 只保留白名单字段', () => {
  const out = toPublicJob({ id: ID, status: 'created', secret: 'x', dir: '/abs/path', error: 42 });
  assert.deepEqual(out, { id: ID, status: 'created' });
});

// ---- candidate.svg ----

test('GET candidate.svg: 返回 SVG 文本；任务无候选时 404；任务不存在时 404', () => {
  const root = tmpRoot();
  newJob(root);
  const none = handleGetCandidateSvgRequest(ID, { root });
  assert.equal(none.status, 404);
  assert.deepEqual(none.body, { ok: false, error: 'Candidate SVG not found' });

  saveMaskAndVectorize({ jobId: ID, buffer: ONE_BLOCK(), root, now: T });
  const ok = handleGetCandidateSvgRequest(ID, { root });
  assert.equal(ok.status, 200);
  assert.equal(ok.svg, fs.readFileSync(path.join(jobDir(root), CANDIDATE_FILE), 'utf-8'));

  const missing = handleGetCandidateSvgRequest('j_20261203_777', { root });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'Job not found');
});

// ---- dev-server 路由（只读请求，使用不存在的任务 ID，不写入仓库）----

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dev-server.mjs');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

test('dev-server 路由：GET 任务 404 / 非法 ID 400 / 方法 405 与 Allow 头', async () => {
  const port = await freePort();
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('dev-server did not start')), 10000);
      child.stdout.on('data', () => { clearTimeout(timer); resolve(); });
      child.on('error', reject);
      child.on('exit', (code) => reject(new Error(`dev-server exited early: ${code}`)));
    });
    const base = `http://127.0.0.1:${port}`;
    const missing = 'j_19990101_999';

    let r = await fetch(`${base}/api/jobs/${missing}`);
    assert.equal(r.status, 404);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await r.json(), { ok: false, error: 'Job not found' });

    r = await fetch(`${base}/api/jobs/not-an-id`);
    assert.equal(r.status, 400);
    r = await fetch(`${base}/api/jobs/..%2F..%2Fpackage.json`);
    assert.equal(r.status, 400);
    r = await fetch(`${base}/api/jobs/..%2F..%2Fpackage.json/candidate.svg`);
    assert.equal(r.status, 400);

    r = await fetch(`${base}/api/jobs/${missing}/candidate.svg`);
    assert.equal(r.status, 404);

    // 方法约定：:id 仅 GET；:id/mask 仅 POST；candidate.svg 仅 GET；/api/jobs 仅 POST
    r = await fetch(`${base}/api/jobs/${missing}`, { method: 'POST' });
    assert.equal(r.status, 405);
    assert.equal(r.headers.get('allow'), 'GET');
    r = await fetch(`${base}/api/jobs/${missing}`, { method: 'DELETE' });
    assert.equal(r.status, 405);
    r = await fetch(`${base}/api/jobs/${missing}/candidate.svg`, { method: 'POST' });
    assert.equal(r.status, 405);
    assert.equal(r.headers.get('allow'), 'GET');
    r = await fetch(`${base}/api/jobs/${missing}/mask`);
    assert.equal(r.status, 405);
    assert.equal(r.headers.get('allow'), 'POST');
    r = await fetch(`${base}/api/jobs`);
    assert.equal(r.status, 405);
    assert.equal(r.headers.get('allow'), 'POST');
  } finally {
    child.kill();
  }
});
