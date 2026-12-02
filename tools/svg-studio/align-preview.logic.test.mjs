import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALIGN_LIMITS,
  ALIGN_KEYS,
  DEFAULT_ALIGN,
  clampField,
  clampAlign,
  validateAlign,
  buildMatrix,
  applyMatrix,
  alignToTransform,
  dragTranslate,
  computeInsertion,
  defaultPlacement,
  normalizePlacement,
  placementRefs,
  resolveDomPlacement,
  alignUrl,
  buildSavePayload,
  fromSavedEntry,
  sameAlign,
  pathsSignature,
  roundTo,
} from './align-preview.logic.mjs';
import { ALIGN_LIMITS as SERVER_LIMITS } from '../../scripts/lib/align.mjs';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} !== ${b}`);

// ---- 数值裁剪与校验 ----

test('limits match the server-side limits', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(ALIGN_LIMITS)), JSON.parse(JSON.stringify(SERVER_LIMITS)));
});

test('clampField: clamps into range, rounds, and falls back on non-finite input', () => {
  assert.equal(clampField('tx', 9999), 560);
  assert.equal(clampField('tx', -9999), -560);
  assert.equal(clampField('ty', 1000), 920);
  assert.equal(clampField('scale', 0), 0.05);
  assert.equal(clampField('scale', 100), 20);
  assert.equal(clampField('rotate', 720), 360);
  assert.equal(clampField('rotate', -720), -360);
  assert.equal(clampField('tx', '12.3456'), 12.35);
  assert.equal(clampField('scale', 1.234567), 1.2346);
  assert.equal(clampField('tx', NaN), 0);
  assert.equal(clampField('scale', Infinity), 1);
  assert.equal(clampField('tx', ''), 0);
  assert.equal(clampField('tx', 'abc', 7), 7);
  assert.equal(clampField('tx', null), 0);
  assert.ok(Object.is(clampField('tx', -0.0001), 0), 'no negative zero');
  assert.throws(() => clampField('nope', 1), /Unknown align field/);
});

test('clampAlign: fills missing fields from base and clamps every field', () => {
  assert.deepEqual(clampAlign({}), { ...DEFAULT_ALIGN });
  const a = clampAlign({ tx: 1e9, scale: -3, rotate: 'x' }, { ...DEFAULT_ALIGN, rotate: 15 });
  assert.equal(a.tx, 560);
  assert.equal(a.scale, 0.05);
  assert.equal(a.rotate, 15);
  for (const k of ALIGN_KEYS) assert.ok(Number.isFinite(a[k]));
});

test('validateAlign: accepts in-range values and reports each bad field', () => {
  assert.equal(validateAlign({ ...DEFAULT_ALIGN }).ok, true);
  const bad = validateAlign({ tx: 561, ty: NaN, scale: 0.01, rotate: 361, cx: -1, cy: '5' });
  assert.equal(bad.ok, false);
  assert.deepEqual(Object.keys(bad.errors).sort(), ['cx', 'cy', 'rotate', 'scale', 'tx', 'ty']);
  assert.equal(validateAlign(null).ok, false);
  // 边界值合法
  assert.equal(validateAlign({ tx: 560, ty: -920, scale: 20, rotate: -360, cx: 0, cy: 920 }).ok, true);
});

// ---- 变换矩阵 ----

test('buildMatrix: identity when nothing is adjusted', () => {
  const m = buildMatrix({ cx: 100, cy: 200 });
  const p = applyMatrix(m, 37, 91);
  close(p.x, 37);
  close(p.y, 91);
});

test('buildMatrix: translation, scaling and rotation about the pivot', () => {
  const pivot = { cx: 200, cy: 300 };
  // 平移
  let p = applyMatrix(buildMatrix({ ...pivot, tx: 10, ty: -20 }), 200, 300);
  close(p.x, 210); close(p.y, 280);
  // 缩放：枢轴不动，其他点按比例远离
  p = applyMatrix(buildMatrix({ ...pivot, scale: 2 }), 210, 300);
  close(p.x, 220); close(p.y, 300);
  // 旋转 90°（SVG 坐标系 y 向下，顺时针）
  p = applyMatrix(buildMatrix({ ...pivot, rotate: 90 }), 210, 300);
  close(p.x, 200); close(p.y, 310);
  // 枢轴本身不受缩放和旋转影响
  p = applyMatrix(buildMatrix({ ...pivot, scale: 3.3, rotate: 47 }), 200, 300);
  close(p.x, 200); close(p.y, 300);
});

test('buildMatrix: pivot always lands at (cx + tx, cy + ty) for any adjustment', () => {
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < 200; i++) {
    const a = {
      tx: (rnd() * 2 - 1) * 560, ty: (rnd() * 2 - 1) * 920,
      scale: 0.05 + rnd() * 19.95, rotate: (rnd() * 2 - 1) * 360,
      cx: rnd() * 560, cy: rnd() * 920,
    };
    const p = applyMatrix(buildMatrix(a), a.cx, a.cy);
    close(p.x, a.cx + a.tx, 1e-6);
    close(p.y, a.cy + a.ty, 1e-6);
  }
});

test('alignToTransform: string form matches the matrix form', () => {
  const a = { tx: 12.5, ty: -8, scale: 1.5, rotate: 30, cx: 280, cy: 460 };
  const s = alignToTransform(a);
  assert.match(s, /^translate\(12\.5 -8\) translate\(280 460\) rotate\(30\) scale\(1\.5\) translate\(-280 -460\)$/);
  // 按字符串里的顺序手工组合，结果应与 buildMatrix 一致
  const m = buildMatrix(a);
  const p = applyMatrix(m, 300, 500);
  const r = (30 * Math.PI) / 180;
  const dx = (300 - 280) * 1.5, dy = (500 - 460) * 1.5;
  close(p.x, 12.5 + 280 + dx * Math.cos(r) - dy * Math.sin(r));
  close(p.y, -8 + 460 + dx * Math.sin(r) + dy * Math.cos(r));
});

test('alignToTransform: never emits NaN or out-of-range values', () => {
  const s = alignToTransform({ tx: NaN, ty: Infinity, scale: 0, rotate: 9999, cx: 'x', cy: null });
  assert.ok(!/NaN|Infinity|null/.test(s), s);
  assert.match(s, /scale\(0\.05\)/);
  assert.match(s, /rotate\(360\)/);
});

test('dragTranslate: adds the delta and clamps', () => {
  assert.deepEqual(dragTranslate({ tx: 10, ty: 20 }, 5, -5), { tx: 15, ty: 15 });
  assert.deepEqual(dragTranslate({ tx: 555, ty: -915 }, 100, -100), { tx: 560, ty: -920 });
  assert.deepEqual(dragTranslate({}, 0.004, 0.006), { tx: 0, ty: 0.01 });
});

// ---- z-order ----

const ORDER = ['shen', 'pi', 'fei', 'gan', 'xin'];

test('computeInsertion: top, bottom, before and after', () => {
  assert.deepEqual(computeInsertion(ORDER, { mode: 'top' }), { where: 'end', anchorId: null });
  assert.deepEqual(computeInsertion(ORDER, { mode: 'bottom' }), { where: 'start', anchorId: null });
  assert.deepEqual(computeInsertion(ORDER, { mode: 'before', ref: 'fei' }), { where: 'before', anchorId: 'fei' });
  assert.deepEqual(computeInsertion(ORDER, { mode: 'after', ref: 'gan' }), { where: 'after', anchorId: 'gan' });
});

test('computeInsertion: unknown mode, missing ref or bad input falls back to the top', () => {
  const top = { where: 'end', anchorId: null };
  assert.deepEqual(computeInsertion(ORDER, { mode: 'after', ref: 'yinjing' }), top);
  assert.deepEqual(computeInsertion(ORDER, { mode: 'before' }), top);
  assert.deepEqual(computeInsertion(ORDER, { mode: 'sideways' }), top);
  assert.deepEqual(computeInsertion(ORDER, null), top);
  assert.deepEqual(computeInsertion(undefined, { mode: 'before', ref: 'gan' }), top);
});

test('defaultPlacement: registered organ goes right above itself, new parts go on top', () => {
  assert.deepEqual(defaultPlacement({ layer: 'organs', partId: 'gan', zOrder: ORDER }), { mode: 'after', ref: 'gan' });
  assert.deepEqual(defaultPlacement({ layer: 'organs', partId: 'newpart', zOrder: ORDER }), { mode: 'top' });
  assert.deepEqual(defaultPlacement({ layer: 'skeleton', partId: 'gan', zOrder: ORDER }), { mode: 'top' });
  assert.deepEqual(defaultPlacement(), { mode: 'top' });
});

test('normalizePlacement: before/after need the organs layer and a registered reference', () => {
  assert.deepEqual(normalizePlacement({ mode: 'bottom' }, { layer: 'skeleton' }), { mode: 'bottom' });
  assert.deepEqual(normalizePlacement({ mode: 'before', ref: 'gan' }, { layer: 'skeleton', zOrder: ORDER }), { mode: 'top' });
  assert.deepEqual(normalizePlacement({ mode: 'before', ref: 'gan' }, { layer: 'organs', zOrder: ORDER }), { mode: 'before', ref: 'gan' });
  assert.deepEqual(normalizePlacement({ mode: 'after', ref: 'nope' }, { layer: 'organs', zOrder: ORDER }), { mode: 'top' });
  assert.deepEqual(normalizePlacement(null, { layer: 'organs', zOrder: ORDER }), { mode: 'top' });
});

test('placementRefs: keeps z-order and filters by gender', () => {
  const meta = {
    zOrder: ['shen', 'zigong', 'yinjing', 'gan'],
    organs: {
      shen: { gender: 'both' }, zigong: { gender: 'female' }, yinjing: { gender: 'male' }, gan: { gender: 'both' },
    },
  };
  assert.deepEqual(placementRefs(meta, 'male'), ['shen', 'yinjing', 'gan']);
  assert.deepEqual(placementRefs(meta, 'female'), ['shen', 'zigong', 'gan']);
  assert.deepEqual(placementRefs(null, 'male'), []);
});

test('resolveDomPlacement: same layer uses the z-order, other layers go below or above', () => {
  const o = { activeLayer: 'organs', order: ORDER };
  assert.deepEqual(resolveDomPlacement({ ...o, layer: 'organs', z: { mode: 'before', ref: 'pi' } }), { where: 'before', anchorId: 'pi' });
  // 骨骼候选放在器官预设下面，循环系统放在上面
  assert.deepEqual(resolveDomPlacement({ ...o, layer: 'skeleton', z: { mode: 'top' } }), { where: 'start', anchorId: null });
  assert.deepEqual(resolveDomPlacement({ ...o, layer: 'circulation', z: { mode: 'top' } }), { where: 'end', anchorId: null });
  // 同图层但不是 organs：只看 top / bottom，忽略 before / after
  const s = { activeLayer: 'skeleton', order: ['a', 'b'] };
  assert.deepEqual(resolveDomPlacement({ ...s, layer: 'skeleton', z: { mode: 'bottom' } }), { where: 'start', anchorId: null });
  assert.deepEqual(resolveDomPlacement({ ...s, layer: 'skeleton', z: { mode: 'after', ref: 'a' } }), { where: 'end', anchorId: null });
});

// ---- 请求 / 响应 ----

test('alignUrl: validates the job ID before building the URL', () => {
  assert.equal(alignUrl('j_20261203_001'), '/api/jobs/j_20261203_001/align');
  assert.throws(() => alignUrl('../x'), /Invalid job ID/);
});

test('buildSavePayload: shapes the request body and rejects a missing gender', () => {
  const p = buildSavePayload({
    gender: 'female',
    align: { tx: 1, ty: 2, scale: 1.5, rotate: 10, cx: 280, cy: 460 },
    z: { mode: 'after', ref: 'gan' },
  });
  assert.deepEqual(p, { gender: 'female', tx: 1, ty: 2, scale: 1.5, rotate: 10, cx: 280, cy: 460, z: { mode: 'after', ref: 'gan' } });
  assert.deepEqual(buildSavePayload({ gender: 'male', align: {}, z: { mode: 'top', ref: 'gan' } }).z, { mode: 'top' });
  assert.deepEqual(buildSavePayload({ gender: 'male', align: {} }).z, { mode: 'top' });
  assert.throws(() => buildSavePayload({ gender: 'both', align: {} }), /male or female/);
  assert.throws(() => buildSavePayload({ align: {} }), /male or female/);
});

test('fromSavedEntry / sameAlign: round-trip a saved entry', () => {
  const entry = { tx: 5, ty: 6, scale: 2, rotate: -15, cx: 100, cy: 200, z: { mode: 'before', ref: 'gan' }, savedAt: 'x' };
  const st = fromSavedEntry(entry);
  assert.deepEqual(st.align, { tx: 5, ty: 6, scale: 2, rotate: -15, cx: 100, cy: 200 });
  assert.deepEqual(st.z, { mode: 'before', ref: 'gan' });
  assert.equal(sameAlign(st, fromSavedEntry(entry)), true);
  assert.equal(sameAlign(st, { ...st, align: { ...st.align, tx: 6 } }), false);
  assert.equal(sameAlign(st, { ...st, z: { mode: 'top' } }), false);
  assert.equal(fromSavedEntry(null), null);
  assert.equal(fromSavedEntry({ tx: 1 }), null);
  assert.equal(fromSavedEntry({ ...entry, tx: 'a' }), null);
});

test('pathsSignature: changes when the geometry changes', () => {
  const a = [{ d: 'M0 0L10 10Z', fillRule: 'nonzero' }];
  assert.equal(pathsSignature(a), pathsSignature([{ ...a[0] }]));
  assert.notEqual(pathsSignature(a), pathsSignature([{ d: 'M0 0L10 11Z', fillRule: 'nonzero' }]));
  assert.notEqual(pathsSignature(a), pathsSignature([{ ...a[0], fillRule: 'evenodd' }]));
  assert.equal(pathsSignature(null), '');
});

test('roundTo: no negative zero', () => {
  assert.ok(Object.is(roundTo(-0.0001, 2), 0));
  assert.equal(roundTo(1.005, 1), 1);
});
