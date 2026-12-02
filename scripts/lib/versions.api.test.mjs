// 任务 5.3 服务端测试：版本列表、版本 SVG 读取、回滚（进程内处理函数 + 临时目录，不启动服务器）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { saveVersion, listVersions } from './versions.mjs';
import {
  MAX_ROLLBACK_BODY_BYTES,
  SVG_RESPONSE_HEADERS,
  handleListVersionsRequest,
  handleGetVersionSvgRequest,
  handleRollbackRequest,
} from './versions.api.mjs';

const T = new Date(2026, 11, 3, 10, 15, 0);
const at = (sec) => new Date(T.getTime() + sec * 1000);
const SVG = (tag) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 920"><path d="M10 10L50 10L50 50Z"/><!--${tag}--></svg>`;

const roots = [];
function tmpRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'versions-api-test-'));
  roots.push(root);
  return root;
}
test.after(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

function save(root, tag, sec, source = 'manual', layer = 'organs', partId = 'gan') {
  return saveVersion({ layer, partId, svg: SVG(tag), source, root, now: at(sec) });
}

/** 构造最小可用的请求对象（可读流 + headers）。 */
function fakeReq(body, { type = 'application/json', length } = {}) {
  const buf = typeof body === 'string' ? Buffer.from(body, 'utf-8') : body;
  const req = Readable.from(buf.length ? [buf] : []);
  req.headers = {};
  if (type !== null) req.headers['content-type'] = type;
  if (length !== undefined) req.headers['content-length'] = String(length);
  return req;
}
const rollbackReq = (root, version, extra = {}, layer = 'organs', partId = 'gan', now = at(100)) =>
  handleRollbackRequest(fakeReq(JSON.stringify({ version, ...extra })), layer, partId, { root, now });

const TMP_NEEDLES = [os.tmpdir(), JSON.stringify(os.tmpdir()).slice(1, -1), os.tmpdir().replace(/\\/g, '/')];
const noAbsPath = (r) => {
  const text = JSON.stringify(r);
  for (const n of TMP_NEEDLES) assert.ok(!text.includes(n), 'response must not leak absolute paths');
};

// ---- 版本列表 ----

test('list: 没有任何版本时返回空数组（200）', () => {
  const root = tmpRoot();
  const r = handleListVersionsRequest('organs', 'gan', { root });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, layer: 'organs', partId: 'gan', versions: [] });
});

test('list: 按时间倒序返回，仅含 version 与 source', () => {
  const root = tmpRoot();
  const v1 = save(root, 'a', 0, 'baseline:j_20261203_001');
  const v2 = save(root, 'b', 5, 'job:j_20261203_001');
  const v3 = save(root, 'c', 5, 'manual'); // 同一秒：带 _001 后缀，仍排在 v2 之前
  const r = handleListVersionsRequest('organs', 'gan', { root });
  assert.equal(r.status, 200);
  assert.deepEqual(
    r.body.versions,
    [
      { version: v3.version, source: 'manual' },
      { version: v2.version, source: 'job:j_20261203_001' },
      { version: v1.version, source: 'baseline:j_20261203_001' },
    ],
  );
  assert.equal(v3.version, `${v2.version}_001`);
  noAbsPath(r);
});

test('list: 不同部件与图层互不串扰', () => {
  const root = tmpRoot();
  save(root, 'gan', 0, 'manual', 'organs', 'gan');
  save(root, 'pi', 1, 'manual', 'organs', 'pi');
  save(root, 'muscle', 2, 'manual', 'muscle', 'gan');
  assert.equal(handleListVersionsRequest('organs', 'gan', { root }).body.versions.length, 1);
  assert.equal(handleListVersionsRequest('muscle', 'gan', { root }).body.versions.length, 1);
});

test('list: 非法 layer / partId（含路径穿越）返回 400 英文错误', () => {
  const root = tmpRoot();
  for (const [layer, partId] of [
    ['nope', 'gan'], ['', 'gan'], ['..', 'gan'], ['organs/..', 'gan'],
    ['organs', '..'], ['organs', '../gan'], ['organs', '..%2f..%2fetc'], ['organs', 'Gan'], ['organs', 'a b'], ['organs', ''], ['organs', 'x'.repeat(65)],
  ]) {
    const r = handleListVersionsRequest(layer, partId, { root });
    assert.equal(r.status, 400, `${layer} | ${partId}`);
    assert.equal(r.body.ok, false);
    assert.match(r.body.error, /^[\x20-\x7e]+$/, 'English ASCII message');
    noAbsPath(r);
  }
});

// ---- 版本 SVG ----

test('svg: 返回版本内容；响应头常量满足安全要求', () => {
  const root = tmpRoot();
  const v = save(root, 'hello', 0);
  const r = handleGetVersionSvgRequest('organs', 'gan', v.version, { root });
  assert.equal(r.status, 200);
  assert.equal(r.svg, SVG('hello'));
  assert.equal(SVG_RESPONSE_HEADERS['Content-Type'], 'image/svg+xml; charset=utf-8');
  assert.equal(SVG_RESPONSE_HEADERS['X-Content-Type-Options'], 'nosniff');
  assert.equal(SVG_RESPONSE_HEADERS['Cache-Control'], 'no-store');
  assert.match(SVG_RESPONSE_HEADERS['Content-Security-Policy'], /default-src 'none'; .*sandbox/);
});

test('svg: 版本不存在返回 404；格式非法或路径穿越返回 400', () => {
  const root = tmpRoot();
  save(root, 'x', 0);
  const missing = handleGetVersionSvgRequest('organs', 'gan', '20200101_000000', { root });
  assert.equal(missing.status, 404);
  assert.deepEqual(missing.body, { ok: false, error: 'Version not found' });
  for (const bad of ['../../../etc/passwd', '..\\..\\x', '20261203_101500.svg', '2026', '', '20261203_101500_1', '%2e%2e', '20261203_101500/../x']) {
    const r = handleGetVersionSvgRequest('organs', 'gan', bad, { root });
    assert.equal(r.status, 400, bad);
    assert.equal(r.svg, undefined);
    noAbsPath(r);
  }
  assert.equal(handleGetVersionSvgRequest('bad', 'gan', '20261203_101500', { root }).status, 400);
  assert.equal(handleGetVersionSvgRequest('organs', '../gan', '20261203_101500', { root }).status, 400);
});

// ---- 回滚 ----

test('rollback: 成功创建新版本，历史版本内容与数量保持不变（只增不减）', async () => {
  const root = tmpRoot();
  const v1 = save(root, 'one', 0, 'job:j_20261203_001');
  const v2 = save(root, 'two', 10, 'job:j_20261203_002');
  const before = listVersions({ layer: 'organs', partId: 'gan', root });
  const filesBefore = new Map(before.map((m) => [m.version, fs.readFileSync(path.join(root, 'versions', 'organs', 'gan', `${m.version}.svg`), 'utf-8')]));

  const r = await rollbackReq(root, v1.version);
  assert.equal(r.status, 201);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.rolledBackFrom, v1.version);
  assert.equal(r.body.source, `rollback:${v1.version}`);
  assert.notEqual(r.body.version, v1.version);
  assert.notEqual(r.body.version, v2.version);
  noAbsPath(r);

  const after = listVersions({ layer: 'organs', partId: 'gan', root });
  assert.equal(after.length, before.length + 1);
  assert.equal(after[0].version, r.body.version, '新版本排在最前');
  for (const [version, svg] of filesBefore) {
    assert.equal(fs.readFileSync(path.join(root, 'versions', 'organs', 'gan', `${version}.svg`), 'utf-8'), svg, `历史版本 ${version} 未被改动`);
  }
  assert.equal(handleGetVersionSvgRequest('organs', 'gan', r.body.version, { root }).svg, SVG('one'), '新版本内容等于所选版本');
});

test('rollback: 不写入 layers 目录', async () => {
  const root = tmpRoot();
  const v1 = save(root, 'one', 0);
  await rollbackReq(root, v1.version);
  assert.equal(fs.existsSync(path.join(root, 'layers')), false);
});

test('rollback: 版本不存在返回 404 且不新增文件', async () => {
  const root = tmpRoot();
  save(root, 'one', 0);
  const dir = path.join(root, 'versions', 'organs', 'gan');
  const filesBefore = fs.readdirSync(dir).sort();
  const r = await rollbackReq(root, '20200101_000000');
  assert.equal(r.status, 404);
  assert.deepEqual(r.body, { ok: false, error: 'Version not found' });
  assert.deepEqual(fs.readdirSync(dir).sort(), filesBefore);
});

test('rollback: 非法 layer / partId / version（含路径穿越）返回 400', async () => {
  const root = tmpRoot();
  const v1 = save(root, 'one', 0);
  for (const [layer, partId] of [['nope', 'gan'], ['organs', '../gan'], ['organs', 'GAN'], ['..', 'gan']]) {
    const r = await rollbackReq(root, v1.version, {}, layer, partId);
    assert.equal(r.status, 400, `${layer} | ${partId}`);
    noAbsPath(r);
  }
  for (const bad of ['../../../secret', '..\\..\\secret', '/etc/passwd', '20261203_101500.svg', '']) {
    const r = await rollbackReq(root, bad);
    assert.equal(r.status, 400, bad);
    assert.match(r.body.error, /^[\x20-\x7e]+$/);
    noAbsPath(r);
  }
  assert.equal(listVersions({ layer: 'organs', partId: 'gan', root }).length, 1, '没有产生新版本');
});

test('rollback: version 缺失或类型错误、请求体不是对象 → 400', async () => {
  const root = tmpRoot();
  save(root, 'one', 0);
  const bodies = ['{}', '{"version":123}', '{"version":null}', '{"version":["20261203_101500"]}', '[]', 'null', '"x"', '{not json'];
  for (const raw of bodies) {
    const r = await handleRollbackRequest(fakeReq(raw), 'organs', 'gan', { root, now: at(50) });
    assert.equal(r.status, 400, raw);
    assert.equal(r.body.ok, false);
  }
  assert.equal(listVersions({ layer: 'organs', partId: 'gan', root }).length, 1);
});

test('rollback: Content-Type 不是 application/json → 415', async () => {
  const root = tmpRoot();
  const v1 = save(root, 'one', 0);
  const payload = JSON.stringify({ version: v1.version });
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', null]) {
    const r = await handleRollbackRequest(fakeReq(payload, { type }), 'organs', 'gan', { root, now: at(50) });
    assert.equal(r.status, 415, String(type));
  }
  const ok = await handleRollbackRequest(fakeReq(payload, { type: 'application/json; charset=utf-8' }), 'organs', 'gan', { root, now: at(50) });
  assert.equal(ok.status, 201);
});

test('rollback: 请求体过大 → 413（声明长度或实际流式长度都会被拦截），且不新增版本', async () => {
  const root = tmpRoot();
  const v1 = save(root, 'one', 0);
  const big = JSON.stringify({ version: v1.version, pad: 'x'.repeat(MAX_ROLLBACK_BODY_BYTES) });
  assert.ok(Buffer.byteLength(big) > MAX_ROLLBACK_BODY_BYTES);

  const declared = await handleRollbackRequest(fakeReq(big, { length: Buffer.byteLength(big) }), 'organs', 'gan', { root, now: at(50) });
  assert.equal(declared.status, 413);
  const streamed = await handleRollbackRequest(fakeReq(big), 'organs', 'gan', { root, now: at(50) });
  assert.equal(streamed.status, 413);
  assert.equal(MAX_ROLLBACK_BODY_BYTES, 1024);
  assert.equal(listVersions({ layer: 'organs', partId: 'gan', root }).length, 1);
});

test('rollback: 对回滚产生的版本再次回滚，source 指向被回滚的版本', async () => {
  const root = tmpRoot();
  const v1 = save(root, 'one', 0);
  const r1 = await rollbackReq(root, v1.version, {}, 'organs', 'gan', at(20));
  const r2 = await rollbackReq(root, r1.body.version, {}, 'organs', 'gan', at(30));
  assert.equal(r2.status, 201);
  assert.equal(r2.body.source, `rollback:${r1.body.version}`);
  assert.equal(listVersions({ layer: 'organs', partId: 'gan', root }).length, 3);
});
