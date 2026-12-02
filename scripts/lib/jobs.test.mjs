// 任务 3.1 单元测试：POST /api/jobs 的创建与校验
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  JobError, createJob, readJob, validateJobId, resolveJobDir, allocateJobId, partExists,
  handleCreateJobRequest, MAX_JOB_BODY_BYTES, MAX_EXPECTED_PARTS, EXISTING_NOTICE,
} from './jobs.mjs';
import { saveVersion } from './versions.mjs';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-test-'));
}
const T = new Date(2026, 11, 3, 10, 15, 0);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 920"><path d="M0 0Z"/></svg>';
const base = { name: 'gan', layer: 'organs', style: 'minimal' };

function assertJobError(fn, status, pattern) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof JobError, `expected JobError, got ${err}`);
    assert.equal(err.status, status);
    if (pattern) assert.match(err.message, pattern);
    return true;
  });
}

test('createJob: 创建任务并持久化，使用默认 gender 与 expectedParts', () => {
  const root = tmpRoot();
  const { job, existing, message } = createJob({ ...base, root, now: T });
  assert.equal(job.id, 'j_20261203_001');
  assert.deepEqual(job, {
    id: 'j_20261203_001', name: 'gan', layer: 'organs', style: 'minimal', gender: 'both',
    status: 'created', expectedParts: 1, createdAt: T.toISOString(),
  });
  assert.equal(existing, false);
  assert.equal(message, undefined);
  assert.deepEqual(readJob(job.id, root), job);
  assert.ok(fs.existsSync(path.join(root, 'jobs', job.id, 'job.json')));
});

test('createJob: 同一天序号递增，跨天重新从 001 开始', () => {
  const root = tmpRoot();
  assert.equal(createJob({ ...base, root, now: T }).job.id, 'j_20261203_001');
  assert.equal(createJob({ ...base, root, now: T }).job.id, 'j_20261203_002');
  assert.equal(createJob({ ...base, root, now: new Date(2026, 11, 4, 1, 0, 0) }).job.id, 'j_20261204_001');
});

test('createJob: 接受 gender 与 expectedParts，名称首尾空白被去掉', () => {
  const root = tmpRoot();
  const { job } = createJob({ name: ' xiaochang ', layer: 'circulation', style: 'realistic', gender: 'female', expectedParts: 3, root, now: T });
  assert.equal(job.name, 'xiaochang');
  assert.equal(job.gender, 'female');
  assert.equal(job.expectedParts, 3);
});

test('createJob: 空名称与非法名称返回 400，且不创建任何任务', () => {
  const root = tmpRoot();
  for (const name of [undefined, null, 42, '', '   ', 'Gan', 'gan liver', '肝', 'a'.repeat(65), '../gan', 'a/b', 'a\\b', '..', '.', 'gan.svg', 'gan\0']) {
    assertJobError(() => createJob({ ...base, name, root, now: T }), 400, /name/i);
  }
  assert.equal(fs.existsSync(path.join(root, 'jobs')), false);
});

test('createJob: 路径穿越的名称被拒绝', () => {
  const root = tmpRoot();
  for (const name of ['../../etc/passwd', '..\\..\\x', '/abs', 'C:\\x', 'a/../b', '%2e%2e%2f']) {
    assertJobError(() => createJob({ ...base, name, root, now: T }), 400, /Invalid part name/);
  }
});

test('createJob: 图层必须在白名单', () => {
  const root = tmpRoot();
  for (const layer of [undefined, '', 'flesh', 'skin', 'ORGANS', '../organs', 'organs/', 7, {}]) {
    assertJobError(() => createJob({ ...base, layer, root, now: T }), 400, /layer/i);
  }
  for (const layer of ['skeleton', 'organs', 'circulation', 'muscle']) {
    assert.equal(createJob({ ...base, layer, root, now: T }).job.layer, layer);
  }
});

test('createJob: style 仅允许 realistic / minimal', () => {
  const root = tmpRoot();
  for (const style of [undefined, '', 'cartoon', 'Minimal', 1]) {
    assertJobError(() => createJob({ ...base, style, root, now: T }), 400, /style/i);
  }
  assert.equal(createJob({ ...base, style: 'realistic', root, now: T }).job.style, 'realistic');
});

test('createJob: gender 仅允许 male / female / both', () => {
  const root = tmpRoot();
  for (const gender of ['', 'other', 'MALE', 1, {}]) {
    assertJobError(() => createJob({ ...base, gender, root, now: T }), 400, /gender/i);
  }
  for (const gender of ['male', 'female', 'both']) {
    assert.equal(createJob({ ...base, gender, root, now: T }).job.gender, gender);
  }
});

test('createJob: expectedParts 必须是 1..上限 的整数', () => {
  const root = tmpRoot();
  for (const expectedParts of [0, -1, 1.5, NaN, Infinity, '2', MAX_EXPECTED_PARTS + 1, {}, []]) {
    assertJobError(() => createJob({ ...base, expectedParts, root, now: T }), 400, /expectedParts/);
  }
  assert.equal(createJob({ ...base, expectedParts: MAX_EXPECTED_PARTS, root, now: T }).job.expectedParts, MAX_EXPECTED_PARTS);
});

test('createJob: 部件已存在于 layers 源目录时带 existing 与提示，仍创建任务', () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, 'layers', 'organs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'layers', 'organs', 'gan.svg'), SVG);
  const r = createJob({ ...base, root, now: T });
  assert.equal(r.existing, true);
  assert.equal(r.message, EXISTING_NOTICE);
  assert.match(r.message, /new version instead of overwriting/);
  assert.equal(r.job.status, 'created');
  // 源文件未被改动
  assert.equal(fs.readFileSync(path.join(root, 'layers', 'organs', 'gan.svg'), 'utf-8'), SVG);
});

test('createJob: muscle 图层的源目录是 flesh；其他图层同名文件不会误判', () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, 'layers', 'flesh'), { recursive: true });
  fs.writeFileSync(path.join(root, 'layers', 'flesh', 'biceps.svg'), SVG);
  assert.equal(createJob({ name: 'biceps', layer: 'muscle', style: 'minimal', root, now: T }).existing, true);
  assert.equal(createJob({ name: 'biceps', layer: 'organs', style: 'minimal', root, now: T }).existing, false);
  assert.equal(createJob({ name: 'biceps', layer: 'circulation', style: 'minimal', root, now: T }).existing, false);
});

test('createJob: 仅在 versions 下已有版本时也视为已存在（circulation 无源目录）', () => {
  const root = tmpRoot();
  assert.equal(partExists({ layer: 'circulation', name: 'aorta', root }), false);
  saveVersion({ layer: 'circulation', partId: 'aorta', svg: SVG, root, now: T });
  const r = createJob({ name: 'aorta', layer: 'circulation', style: 'realistic', root, now: T });
  assert.equal(r.existing, true);
  assert.equal(r.message, EXISTING_NOTICE);
});

test('validateJobId / resolveJobDir: 拒绝路径穿越', () => {
  const root = tmpRoot();
  assert.equal(validateJobId('j_20261203_001'), 'j_20261203_001');
  for (const id of ['', '..', '../j_20261203_001', 'j_20261203_001/..', 'j_20261203_1', 'x_20261203_001', 'j_20261203_001\\x', null, 1]) {
    assertJobError(() => validateJobId(id), 400, /Invalid job ID/);
    assertJobError(() => resolveJobDir(id, root), 400);
  }
  assert.equal(resolveJobDir('j_20261203_001', root), path.join(root, 'jobs', 'j_20261203_001'));
});

test('readJob: 不存在返回 404', () => {
  const root = tmpRoot();
  assertJobError(() => readJob('j_20261203_999', root), 404, /not found/i);
});

test('allocateJobId: 已存在的目录不会被复用', () => {
  const root = tmpRoot();
  const a = allocateJobId({ root, now: T });
  const b = allocateJobId({ root, now: T });
  assert.notEqual(a.id, b.id);
  assert.ok(fs.statSync(a.dir).isDirectory() && fs.statSync(b.dir).isDirectory());
});

// ---- HTTP 路由处理（与 dev-server 使用同一个 handleCreateJobRequest）----

async function withServer(root, fn) {
  const server = http.createServer(async (req, res) => {
    const { status, body } = await handleCreateJobRequest(req, { root, now: T });
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    await fn(async (body, headers = { 'Content-Type': 'application/json' }) => {
      const res = await fetch(`http://127.0.0.1:${port}/api/jobs`, { method: 'POST', headers, body });
      return { status: res.status, json: await res.json() };
    });
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
}

test('HTTP: 合法请求返回 201 与任务；已存在部件带 existing 与提示', async () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, 'layers', 'organs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'layers', 'organs', 'gan.svg'), SVG);
  await withServer(root, async (post) => {
    const r1 = await post(JSON.stringify({ name: 'fei', layer: 'organs', style: 'realistic' }));
    assert.equal(r1.status, 201);
    assert.equal(r1.json.ok, true);
    assert.equal(r1.json.job.id, 'j_20261203_001');
    assert.equal(r1.json.existing, false);

    const r2 = await post(JSON.stringify(base), { 'Content-Type': 'application/json; charset=utf-8' });
    assert.equal(r2.status, 201);
    assert.equal(r2.json.existing, true);
    assert.equal(r2.json.message, EXISTING_NOTICE);
  });
});

test('HTTP: 非法输入返回 400 与英文错误信息', async () => {
  const root = tmpRoot();
  await withServer(root, async (post) => {
    for (const payload of [
      { name: '', layer: 'organs', style: 'minimal' },
      { name: '../../x', layer: 'organs', style: 'minimal' },
      { name: 'gan', layer: 'skin', style: 'minimal' },
      { name: 'gan', layer: 'organs', style: 'cartoon' },
    ]) {
      const r = await post(JSON.stringify(payload));
      assert.equal(r.status, 400);
      assert.equal(r.json.ok, false);
      assert.equal(typeof r.json.error, 'string');
    }
    for (const raw of ['not json', '[]', 'null', '"str"', '']) {
      const r = await post(raw);
      assert.equal(r.status, 400, `body ${raw}`);
      assert.equal(r.json.ok, false);
    }
  });
  assert.equal(fs.existsSync(path.join(root, 'jobs')), false);
});

test('HTTP: 请求体里的 root / now 字段不能覆盖服务端设置', async () => {
  const root = tmpRoot();
  const evil = tmpRoot();
  await withServer(root, async (post) => {
    const r = await post(JSON.stringify({ ...base, root: evil, now: '2000-01-01' }));
    assert.equal(r.status, 201);
    assert.equal(r.json.job.createdAt, T.toISOString());
  });
  assert.equal(fs.existsSync(path.join(evil, 'jobs')), false);
  assert.ok(fs.existsSync(path.join(root, 'jobs', 'j_20261203_001', 'job.json')));
});

test('HTTP: 非 JSON Content-Type 返回 415；超大请求体返回 413', async () => {
  const root = tmpRoot();
  await withServer(root, async (post) => {
    const r1 = await post(JSON.stringify(base), { 'Content-Type': 'text/plain' });
    assert.equal(r1.status, 415);
    const r2 = await post(JSON.stringify(base), {});
    assert.equal(r2.status, 415);

    const big = JSON.stringify({ ...base, pad: 'x'.repeat(MAX_JOB_BODY_BYTES) });
    const r3 = await post(big);
    assert.equal(r3.status, 413);
    assert.equal(r3.json.ok, false);
  });
  assert.equal(fs.existsSync(path.join(root, 'jobs')), false);
});
