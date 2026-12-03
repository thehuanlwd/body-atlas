// geometry.js 单元测试：真实资产的路径拍平与 Body_Space 轮廓判断，以及基础几何函数的示例。
// 资产路径以 packages/body-atlas-assets/manifest.json 为准，仓库根由 import.meta.url 推导，不硬编码盘符。
// 对应需求：13.6、14.7、22.4（design.md 测试表 geometry.test.mjs 一行）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  flattenPath,
  pointInPolygon,
  polylineBBox,
  polylineLength,
  segmentIntersectsRect,
} from '../src/logic/geometry.js';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TEST_DIR, '..', '..', '..');
const ASSET_ROOT = join(REPO_ROOT, 'packages', 'body-atlas-assets');
const manifest = JSON.parse(readFileSync(join(ASSET_ROOT, 'manifest.json'), 'utf8'));

/** 按 manifest.assets[gender][layer].path 读取图层 JSON；manifest 缺少对应条目时直接失败。 */
function readLayer(gender, layer) {
  const entry = manifest.assets?.[gender]?.[layer];
  assert.ok(entry && typeof entry.path === 'string', `manifest 中缺少 ${gender}.${layer}`);
  return JSON.parse(readFileSync(join(ASSET_ROOT, entry.path), 'utf8'));
}

test('男性与女性 base.outerD 可被 flattenPath 拍平，且结果非空', () => {
  for (const gender of ['male', 'female']) {
    const { outerD } = readLayer(gender, 'base');
    assert.ok(flattenPath(outerD).length > 0, `${gender} outerD 拍平结果为空`);
  }
});

test('男性每个骨骼部件的 fillD 可被 flattenPath 拍平，且结果非空', () => {
  const { parts } = readLayer('male', 'skeleton');
  for (const id of Object.keys(parts)) {
    assert.ok(flattenPath(parts[id].fillD).length > 0, `${id} fillD 拍平结果为空`);
  }
});

test('男性 outerD 只含一个 M 子路径，因此拍平结果可直接用于轮廓判断', () => {
  // 若数据将来含多个子路径，flattenPath 会把它们串成同一列表。届时应先按 M 切分，再逐段判断。
  const { outerD } = readLayer('male', 'base');
  assert.equal((outerD.match(/M/g) ?? []).length, 1);
});

test('Body_Space (280, 300) 在男性轮廓内，(10, 10) 在轮廓外', () => {
  const { outerD } = readLayer('male', 'base');
  const outline = flattenPath(outerD);
  assert.equal(pointInPolygon({ x: 280, y: 300 }, outline), true);
  assert.equal(pointInPolygon({ x: 10, y: 10 }, outline), false);
});

test('flattenPath 对 M、L、Z 构成的闭合折线返回首尾相接的顶点', () => {
  assert.deepEqual(flattenPath('M0 0 L10 0 L10 10 Z'), [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 0 },
  ]);
});

test('flattenPath 遇到小写相对命令或 H 等非绝对命令时抛出带命令字母的错误', () => {
  assert.throws(() => flattenPath('M0 0 l10 0 Z'), /不支持的路径命令 "l"/);
  assert.throws(() => flattenPath('M0 0 H10 Z'), /不支持的路径命令 "H"/);
});

test('polylineLength：3-4-5 线段长度为 5，多段折线求和，少于两点时为 0', () => {
  assert.equal(polylineLength([{ x: 0, y: 0 }, { x: 3, y: 4 }]), 5);
  assert.equal(polylineLength([{ x: 0, y: 0 }, { x: 3, y: 4 }, { x: 3, y: 6 }]), 7);
  assert.equal(polylineLength([{ x: 1, y: 1 }]), 0);
});

test('polylineBBox 返回轴对齐包围盒，空点列抛出 RangeError', () => {
  assert.deepEqual(polylineBBox([{ x: 2, y: -1 }, { x: -3, y: 5 }, { x: 0, y: 0 }]), {
    minX: -3,
    minY: -1,
    maxX: 2,
    maxY: 5,
  });
  assert.throws(() => polylineBBox([]), RangeError);
});

test('segmentIntersectsRect：内部、穿越、端点恰在边界上为相交；矩形外侧为不相交', () => {
  const rect = { left: 0, right: 10, top: 0, bottom: 10 };
  assert.equal(segmentIntersectsRect({ x: 2, y: 2 }, { x: 8, y: 8 }, rect), true);
  assert.equal(segmentIntersectsRect({ x: -5, y: 5 }, { x: 15, y: 5 }, rect), true);
  assert.equal(segmentIntersectsRect({ x: 10, y: 5 }, { x: 20, y: 5 }, rect), true);
  assert.equal(segmentIntersectsRect({ x: 11, y: 0 }, { x: 20, y: 0 }, rect), false);
  assert.equal(segmentIntersectsRect({ x: -1, y: 20 }, { x: 11, y: 20 }, rect), false);
  // 线段的包围盒与矩形重叠，但线段 x + y = -1 不经过矩形，需要真正的线段裁剪才能判对。
  assert.equal(segmentIntersectsRect({ x: -6, y: 5 }, { x: 5, y: -6 }, rect), false);
});
