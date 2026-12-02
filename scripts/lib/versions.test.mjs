// 任务 2.1 单元测试：保存时写入时间戳快照
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  LAYERS, VersionError, saveVersion, makeTimestamp, resolvePartDir,
  validateLayer, validatePartId, validateVersion, DEFAULT_ASSETS_ROOT,
  listVersions, readVersion, rollbackVersion,
} from './versions.mjs';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'versions-test-'));
}
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 920"><path d="M0 0Z"/></svg>';
const T = new Date(2026, 11, 3, 10, 15, 0); // 2026-12-03 10:15:00 本地时间

test('makeTimestamp: 格式为 YYYYMMDD_HHMMSS', () => {
  assert.equal(makeTimestamp(T), '20261203_101500');
  assert.equal(makeTimestamp(new Date(2026, 0, 2, 3, 4, 5)), '20260102_030405');
});

test('saveVersion: 写入快照与元数据', () => {
  const root = tmpRoot();
  const r = saveVersion({ layer: 'organs', partId: 'gan', svg: SVG, source: 'job:j_20261203_001', root, now: T });
  assert.equal(r.version, '20261203_101500');
  assert.equal(r.svgPath, path.join(root, 'versions', 'organs', 'gan', '20261203_101500.svg'));
  assert.equal(fs.readFileSync(r.svgPath, 'utf-8'), SVG);
  assert.deepEqual(JSON.parse(fs.readFileSync(r.metaPath, 'utf-8')), {
    partId: 'gan', layer: 'organs', version: '20261203_101500', source: 'job:j_20261203_001',
  });
});

test('saveVersion: source 缺省为 manual', () => {
  const root = tmpRoot();
  const r = saveVersion({ layer: 'skeleton', partId: 'femur_l', svg: SVG, root, now: T });
  assert.equal(r.source, 'manual');
});

test('saveVersion: 同一秒内多次保存版本号唯一且不覆盖', () => {
  const root = tmpRoot();
  const versions = [];
  for (let i = 0; i < 12; i++) {
    versions.push(saveVersion({ layer: 'muscle', partId: 'bicep', svg: `${SVG}<!--${i}-->`, root, now: T }).version);
  }
  assert.equal(new Set(versions).size, 12);
  assert.deepEqual(versions.slice(0, 3), ['20261203_101500', '20261203_101500_001', '20261203_101500_002']);
  // 字典序等于保存顺序
  assert.deepEqual([...versions].sort(), versions);
  // 每个版本内容都保留
  versions.forEach((v, i) => {
    const f = path.join(root, 'versions', 'muscle', 'bicep', `${v}.svg`);
    assert.equal(fs.readFileSync(f, 'utf-8'), `${SVG}<!--${i}-->`);
  });
});

test('saveVersion: 不覆盖磁盘上已存在的同名快照', () => {
  const root = tmpRoot();
  const dir = resolvePartDir('organs', 'xin', root);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '20261203_101500.svg'), 'OLD');
  const r = saveVersion({ layer: 'organs', partId: 'xin', svg: SVG, root, now: T });
  assert.equal(r.version, '20261203_101500_001');
  assert.equal(fs.readFileSync(path.join(dir, '20261203_101500.svg'), 'utf-8'), 'OLD');
});

test('saveVersion: 不同秒的版本按字典序递增', () => {
  const root = tmpRoot();
  const a = saveVersion({ layer: 'organs', partId: 'pi', svg: SVG, root, now: T });
  const b = saveVersion({ layer: 'organs', partId: 'pi', svg: SVG, root, now: new Date(T.getTime() + 1000) });
  assert.ok(a.version < b.version);
});

test('layer 白名单', () => {
  for (const l of LAYERS) assert.equal(validateLayer(l), l);
  for (const bad of ['', 'skin', '../organs', 'organs/', 'ORGANS', null, undefined, 1]) {
    assert.throws(() => validateLayer(bad), VersionError, String(bad));
  }
});

test('partId 校验：拒绝路径穿越与非法字符', () => {
  for (const ok of ['gan', 'xiao_chang', 'femur-l', 'a1']) assert.equal(validatePartId(ok), ok);
  const bad = ['', '..', '.', '../etc', 'a/b', 'a\\b', '..\\x', 'Gan', 'gan.svg', 'a b', '肝', 'x'.repeat(65), null, undefined, 5, '/abs'];
  for (const b of bad) assert.throws(() => validatePartId(b), VersionError, String(b));
});

test('saveVersion: 非法参数不写入任何文件', () => {
  const root = tmpRoot();
  const cases = [
    { layer: 'bogus', partId: 'gan', svg: SVG },
    { layer: 'organs', partId: '../../evil', svg: SVG },
    { layer: 'organs', partId: 'gan', svg: '' },
    { layer: 'organs', partId: 'gan', svg: 123 },
    { layer: 'organs', partId: 'gan', svg: SVG, source: '../x' },
  ];
  for (const c of cases) assert.throws(() => saveVersion({ ...c, root, now: T }), VersionError);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('validateVersion: 接受时间戳与带后缀形式，拒绝其他', () => {
  assert.equal(validateVersion('20261203_101500'), '20261203_101500');
  assert.equal(validateVersion('20261203_101500_002'), '20261203_101500_002');
  for (const bad of ['', '../x', '20261203', '20261203_101500_2', '20261203_101500.svg', null]) {
    assert.throws(() => validateVersion(bad), VersionError, String(bad));
  }
});

test('默认根目录指向仓库 assets-src', () => {
  assert.equal(path.basename(DEFAULT_ASSETS_ROOT), 'assets-src');
});

// ---- 任务 2.2：列表与回滚 ----

function saveAt(root, svg, offsetSec, partId = 'gan', layer = 'organs', source) {
  return saveVersion({ layer, partId, svg, source, root, now: new Date(T.getTime() + offsetSec * 1000) });
}

test('listVersions: 无版本时返回空数组', () => {
  const root = tmpRoot();
  assert.deepEqual(listVersions({ layer: 'organs', partId: 'gan', root }), []);
  assert.equal(fs.existsSync(path.join(root, 'versions')), false); // 只读，不创建目录
});

test('listVersions: 按时间倒序返回全部版本元数据', () => {
  const root = tmpRoot();
  const a = saveAt(root, `${SVG}a`, 0);
  const b = saveAt(root, `${SVG}b`, 0, 'gan', 'organs', 'job:j1'); // 同一秒，_001
  const c = saveAt(root, `${SVG}c`, 5);
  const list = listVersions({ layer: 'organs', partId: 'gan', root });
  assert.deepEqual(list.map((v) => v.version), [c.version, b.version, a.version]);
  assert.deepEqual(list[1], { partId: 'gan', layer: 'organs', version: b.version, source: 'job:j1' });
  assert.equal(list[2].source, 'manual');
});

test('listVersions: 仅包含该部件，忽略无关文件与元数据缺失的快照', () => {
  const root = tmpRoot();
  saveAt(root, SVG, 0, 'gan');
  saveAt(root, SVG, 1, 'pi');
  const dir = resolvePartDir('organs', 'gan', root);
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  fs.writeFileSync(path.join(dir, '20261203_999999.svg.bak'), 'x');
  fs.writeFileSync(path.join(dir, '20261203_101501.svg'), SVG); // 无 .json
  fs.writeFileSync(path.join(dir, '20261203_101502.svg'), SVG);
  fs.writeFileSync(path.join(dir, '20261203_101502.json'), '{坏掉');
  const list = listVersions({ layer: 'organs', partId: 'gan', root });
  assert.deepEqual(list.map((v) => v.version), ['20261203_101502', '20261203_101501', '20261203_101500']);
  assert.equal(list[0].source, 'unknown');
  assert.equal(list[1].source, 'unknown');
  assert.ok(list.every((v) => v.partId === 'gan' && v.layer === 'organs'));
});

test('listVersions: 非法 layer / partId 抛 VersionError', () => {
  const root = tmpRoot();
  assert.throws(() => listVersions({ layer: 'bogus', partId: 'gan', root }), VersionError);
  assert.throws(() => listVersions({ layer: 'organs', partId: '../x', root }), VersionError);
});

test('readVersion: 返回元数据与 SVG 内容', () => {
  const root = tmpRoot();
  const a = saveAt(root, `${SVG}a`, 0, 'gan', 'organs', 'job:j1');
  const r = readVersion({ layer: 'organs', partId: 'gan', version: a.version, root });
  assert.deepEqual(r, { partId: 'gan', layer: 'organs', version: a.version, source: 'job:j1', svg: `${SVG}a` });
});

test('readVersion: 版本不存在返回 404；格式非法返回 400', () => {
  const root = tmpRoot();
  saveAt(root, SVG, 0);
  assert.throws(
    () => readVersion({ layer: 'organs', partId: 'gan', version: '20200101_000000', root }),
    (e) => e instanceof VersionError && e.status === 404,
  );
  for (const bad of ['../20261203_101500', '..\\x', '20261203_101500.svg', '', undefined]) {
    assert.throws(
      () => readVersion({ layer: 'organs', partId: 'gan', version: bad, root }),
      (e) => e instanceof VersionError && e.status === 400,
      String(bad),
    );
  }
});

test('rollbackVersion: 以所选版本内容创建新版本，source 为 rollback:<version>', () => {
  const root = tmpRoot();
  const v1 = saveAt(root, `${SVG}v1`, 0);
  saveAt(root, `${SVG}v2`, 10);
  const r = rollbackVersion({ layer: 'organs', partId: 'gan', version: v1.version, root, now: new Date(T.getTime() + 20000) });
  assert.equal(r.source, `rollback:${v1.version}`);
  assert.equal(r.version, '20261203_101520');
  assert.equal(fs.readFileSync(r.svgPath, 'utf-8'), `${SVG}v1`);
  assert.equal(JSON.parse(fs.readFileSync(r.metaPath, 'utf-8')).source, `rollback:${v1.version}`);
  const list = listVersions({ layer: 'organs', partId: 'gan', root });
  assert.equal(list[0].version, r.version); // 新版本排在最前
});

test('rollbackVersion: 历史版本数量增加且原有版本内容不变', () => {
  const root = tmpRoot();
  const v1 = saveAt(root, `${SVG}v1`, 0);
  const v2 = saveAt(root, `${SVG}v2`, 1);
  const before = listVersions({ layer: 'organs', partId: 'gan', root });
  rollbackVersion({ layer: 'organs', partId: 'gan', version: v1.version, root, now: new Date(T.getTime() + 2000) });
  const after = listVersions({ layer: 'organs', partId: 'gan', root });
  assert.equal(after.length, before.length + 1);
  assert.deepEqual(after.slice(1), before); // 原版本及其元数据未变
  assert.equal(fs.readFileSync(v1.svgPath, 'utf-8'), `${SVG}v1`);
  assert.equal(fs.readFileSync(v2.svgPath, 'utf-8'), `${SVG}v2`);
});

test('rollbackVersion: 同一秒内回滚不覆盖目标版本；对回滚版本再回滚亦可', () => {
  const root = tmpRoot();
  const v1 = saveAt(root, `${SVG}v1`, 0);
  const r1 = rollbackVersion({ layer: 'organs', partId: 'gan', version: v1.version, root, now: T });
  assert.equal(r1.version, '20261203_101500_001');
  const r2 = rollbackVersion({ layer: 'organs', partId: 'gan', version: r1.version, root, now: T });
  assert.equal(r2.version, '20261203_101500_002');
  assert.equal(r2.source, 'rollback:20261203_101500_001');
  assert.equal(fs.readFileSync(r2.svgPath, 'utf-8'), `${SVG}v1`);
  assert.equal(listVersions({ layer: 'organs', partId: 'gan', root }).length, 3);
});

test('rollbackVersion: 版本不存在返回 404 且不写入任何文件', () => {
  const root = tmpRoot();
  saveAt(root, SVG, 0);
  const dir = resolvePartDir('organs', 'gan', root);
  const filesBefore = fs.readdirSync(dir).sort();
  assert.throws(
    () => rollbackVersion({ layer: 'organs', partId: 'gan', version: '20200101_000000', root, now: T }),
    (e) => e instanceof VersionError && e.status === 404,
  );
  assert.deepEqual(fs.readdirSync(dir).sort(), filesBefore);
});

test('rollbackVersion: 拒绝路径穿越的 version', () => {
  const root = tmpRoot();
  saveAt(root, SVG, 0, 'gan');
  // 在 versions 目录之外放一个诱饵文件
  fs.writeFileSync(path.join(root, 'secret.svg'), '<svg>secret</svg>');
  for (const bad of ['../../../secret', '..\\..\\..\\secret', '../pi/20261203_101500', '/etc/passwd']) {
    assert.throws(
      () => rollbackVersion({ layer: 'organs', partId: 'gan', version: bad, root, now: T }),
      (e) => e instanceof VersionError && e.status === 400,
      bad,
    );
  }
  assert.equal(listVersions({ layer: 'organs', partId: 'gan', root }).length, 1);
});
