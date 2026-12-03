// parts.js 单元测试：用两性真实骨骼与脏腑图层构建部件表，检查数量、位姿、碰撞半径与 Shared_Part_Set。
// 资产路径以 packages/body-atlas-assets/manifest.json 为准，仓库根由 import.meta.url 推导，不硬编码盘符。
// 对应需求：13.6、14.7、22.4（design.md 测试表 parts.test.mjs 一行）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPartTable, sharedPartIds } from '../src/logic/parts.js';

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

/** Shared_Part_Set 中的 10 个脏腑 ID（需求 Glossary 定义）。骨骼 ID 从男性 skeleton 图层读取。 */
const SHARED_ORGAN_IDS = ['shen', 'pi', 'fei', 'gan', 'dan', 'wei', 'xin', 'xiaochang', 'dachang', 'pangguang'];
const SHADOW_REF = 'url(#organ-shadow)';
/**
 * 匹配以空白开头的 id 属性本身。
 * 脏腑片段里的 data-id="shen" 是 data-id 属性而非 DOM id，parts.js 有意保留它，
 * 因此不能用子串 `id="` 判断（它会误匹配 data-id="…"）。
 */
const ID_ATTR = /\sid\s*=/;

const maleSkeleton = readLayer('male', 'skeleton');
const maleOrgans = readLayer('male', 'organs');
const femaleSkeleton = readLayer('female', 'skeleton');
const femaleOrgans = readLayer('female', 'organs');
const maleTable = buildPartTable(maleSkeleton, maleOrgans);
const femaleTable = buildPartTable(femaleSkeleton, femaleOrgans);

/** 按 table.order 的规范顺序取出某种 kind 的部件 ID。 */
const idsOfKind = (table, kind) => table.order.filter((id) => table.defs[id].kind === kind);

const countOf = (text, needle) => text.split(needle).length - 1;

test('男性部件表：骨骼 defs 为 18 个，脏腑 defs（kind === organ）为 12 个', () => {
  const defs = Object.values(maleTable.defs);
  assert.equal(defs.filter((d) => d.kind === 'bone').length, 18);
  assert.equal(defs.filter((d) => d.kind === 'organ').length, 12);
});

test('男性脏腑 target 的 x、y、angle 与图层中的 cx、cy、align.r 一致', () => {
  for (const id of idsOfKind(maleTable, 'organ')) {
    const raw = maleOrgans.parts[id];
    const { target } = maleTable.defs[id];
    assert.equal(target.x, raw.cx, `${id}.x`);
    assert.equal(target.y, raw.cy, `${id}.y`);
    assert.equal(target.angle, raw.align.r, `${id}.angle`);
  }
});

test('男性骨骼 target 为图层中的 cx、cy，角度为 0', () => {
  for (const id of idsOfKind(maleTable, 'bone')) {
    const raw = maleSkeleton.parts[id];
    assert.deepEqual(maleTable.defs[id].target, { x: raw.cx, y: raw.cy, angle: 0 }, id);
  }
});

test('两性所有部件的 radiusBody 位于 [8, 85]', () => {
  for (const table of [maleTable, femaleTable]) {
    for (const id of table.order) {
      const r = table.defs[id].radiusBody;
      assert.ok(r >= 8 && r <= 85, `${id} 的 radiusBody 为 ${r}`);
    }
  }
});

test('Shared_Part_Set 恰为 28 个 ID：18 个骨骼与 10 个脏腑', () => {
  const shared = sharedPartIds(maleTable, femaleTable);
  const expected = [...idsOfKind(maleTable, 'bone'), ...SHARED_ORGAN_IDS];
  assert.equal(shared.length, 28);
  assert.deepEqual([...shared].sort(), [...expected].sort());
});

test('脏腑 render.svg 去 id 后不含 id 属性，且保留全部 url(#organ-shadow) 引用', () => {
  for (const [table, layer] of [
    [maleTable, maleOrgans],
    [femaleTable, femaleOrgans],
  ]) {
    for (const id of idsOfKind(table, 'organ')) {
      const raw = layer.parts[id].svg;
      const svg = table.defs[id].render.svg;
      assert.ok(ID_ATTR.test(raw), `${id} 的原始 svg 应含 id 属性，否则本断言无效`);
      assert.equal(ID_ATTR.test(svg), false, `${id} 去 id 后仍含 id 属性`);
      assert.equal(countOf(svg, SHADOW_REF), countOf(raw, SHADOW_REF), `${id} 的 ${SHADOW_REF} 引用数量发生变化`);
    }
  }
});
