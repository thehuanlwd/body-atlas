// 任务 1.3 单元测试：node --test scripts/lib/
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VIEWBOX, simplifyPolyline, fitClosedBezier, computeViewBoxTransform, ringToPathData,
  maskToPaths, maskToPath, maskToSvg, comparePartCount, extractContours,
} from './vectorize.mjs';

function maskOf(rows) {
  const height = rows.length;
  const width = rows[0].length;
  const data = new Uint8Array(width * height);
  rows.forEach((r, y) => [...r].forEach((ch, x) => { if (ch === '#') data[y * width + x] = 1; }));
  return { width, height, data };
}
/** 绘制实心矩形掩膜。 */
function rectMask(w, h, x0, y0, x1, y1) {
  const data = new Uint8Array(w * h);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data[y * w + x] = 1;
  return { width: w, height: h, data };
}
const nums = (d) => (d.match(/-?\d+(?:\.\d+)?/g) || []).map(Number);

test('simplifyPolyline: 去掉共线点，保留拐角（闭合）', () => {
  const sq = [[0, 0], [5, 0], [10, 0], [10, 5], [10, 10], [5, 10], [0, 10], [0, 5]];
  const out = simplifyPolyline(sq, 0.1);
  assert.deepEqual(out.map((p) => p.join(',')).sort(), ['0,0', '0,10', '10,0', '10,10']);
});

test('simplifyPolyline: 结果与起点位置无关（旋转输入得到同一点集）', () => {
  const ring = [[0, 0], [4, 0.2], [8, 0], [8, 8], [4, 7.8], [0, 8]];
  const key = (pts) => pts.map((p) => p.join(',')).sort().join('|');
  const base = key(simplifyPolyline(ring, 0.5));
  for (let k = 1; k < ring.length; k++) {
    assert.equal(key(simplifyPolyline([...ring.slice(k), ...ring.slice(0, k)], 0.5)), base);
  }
});

test('simplifyPolyline: epsilon 为 0 时保留全部非重复点；开折线端点保留；非法 epsilon 抛错', () => {
  const ring = [[0, 0], [1, 0.1], [2, 0], [2, 2], [0, 2]];
  assert.equal(simplifyPolyline(ring, 0).length, 5);
  const open = simplifyPolyline([[0, 0], [1, 0.01], [2, 0], [3, 0]], 0.1, { closed: false });
  assert.deepEqual(open, [[0, 0], [3, 0]]);
  assert.throws(() => simplifyPolyline(ring, -1));
});

test('simplifyPolyline: 过度简化时仍返回至少 3 个点', () => {
  const tri = [[0, 0], [10, 0], [5, 0.2]];
  assert.ok(simplifyPolyline(tri, 100).length >= 3);
});

test('fitClosedBezier: 经过所有顶点、段数等于顶点数、末段回到起点', () => {
  const pts = [[100, 100], [200, 100], [200, 200], [100, 200]];
  const { start, segments } = fitClosedBezier(pts);
  assert.equal(segments.length, 4);
  assert.deepEqual(segments.map((s) => s.p), [pts[1], pts[2], pts[3], pts[0]]);
  assert.deepEqual(start, pts[0]);
});

test('fitClosedBezier: 控制点被夹取在 bounds 内（贴边顶点的切线手柄不越界）', () => {
  const pts = [[0, 0], [560, 0], [560, 920], [0, 920], [0, 460]];
  const { start, segments } = fitClosedBezier(pts);
  for (const p of [start, ...segments.flatMap((s) => [s.c1, s.c2, s.p])]) {
    assert.ok(p[0] >= 0 && p[0] <= VIEWBOX.width && p[1] >= 0 && p[1] <= VIEWBOX.height);
  }
});

test('fitClosedBezier: smoothness=0 退化为直线段；少于 3 点抛错', () => {
  const { segments } = fitClosedBezier([[10, 10], [50, 10], [50, 50]], { smoothness: 0 });
  assert.deepEqual(segments[0].c1, [10, 10]);
  assert.deepEqual(segments[0].c2, [50, 10]);
  assert.throws(() => fitClosedBezier([[0, 0], [1, 1]]));
  assert.throws(() => fitClosedBezier([[0, 0], [1, 1], [2, 0]], { smoothness: 2 }));
});

test('computeViewBoxTransform: image 模式等比缩放并居中，宽高比不变', () => {
  const t = computeViewBoxTransform({ width: 100, height: 100 });
  assert.equal(t.scale, 5.6);
  assert.ok(Math.abs(t.tx) < 1e-9);
  assert.ok(Math.abs(t.ty - 180) < 1e-9);
  const tall = computeViewBoxTransform({ width: 280, height: 920 });
  assert.equal(tall.scale, 1);
  assert.equal(tall.tx, 140);
});

test('computeViewBoxTransform: content 模式按轮廓包围盒适配并留边', () => {
  const contours = [{ outer: [[10, 20], [60, 20], [60, 220], [10, 220]] }];
  const t = computeViewBoxTransform({ width: 500, height: 500 }, { fit: 'content', contours, padding: 10 });
  assert.equal(t.scale, 4.5); // min((560-20)/50, (920-20)/200)
  assert.ok(Math.abs(10 * t.scale + t.tx - 167.5) < 1e-9); // 水平居中
  assert.ok(Math.abs(20 * t.scale + t.ty - 10) < 1e-9);
  assert.throws(() => computeViewBoxTransform({ width: 1, height: 1 }, { fit: 'bad' }));
  assert.throws(() => computeViewBoxTransform({ width: 0, height: 5 }));
});

test('ringToPathData: 以 M 开头、Z 结尾、末段回到起点；curve=false 输出直线', () => {
  const ring = [[10, 10], [110, 10], [110, 110], [10, 110]];
  const d = ringToPathData(ring);
  assert.match(d, /^M10 10C/);
  assert.ok(d.endsWith('Z'));
  assert.match(d, /10 10Z$/);
  assert.equal((d.match(/C/g) || []).length, 4);
  assert.equal(ringToPathData(ring, { curve: false }), 'M10 10L110 10L110 110L10 110Z');
  assert.equal(ringToPathData([[1, 1], [2, 2]]), '');
});

test('ringToPathData: 越界输入被夹取，数值按 precision 取整，无 -0', () => {
  const d = ringToPathData([[-5, -5], [600.123456, 0], [300, 1000]], { curve: false, precision: 1 });
  assert.equal(d, 'M0 0L560 0L300 920Z');
  const d2 = ringToPathData([[0.123456, 0], [100.987654, 0], [50, 50]], { curve: false, precision: 3 });
  assert.equal(d2, 'M0.123 0L100.988 0L50 50Z');
  assert.ok(!ringToPathData([[0, 0], [10, 0], [5, 5]], { curve: false }).includes('-'));
  assert.throws(() => ringToPathData([[0, 0], [1, 0], [0, 1]], { precision: 9 }));
});

test('maskToPath: 单个矩形 → 一个闭合子路径，坐标（含控制点）都在 viewBox 内', () => {
  const m = rectMask(56, 92, 0, 0, 56, 92); // 铺满整张图，最易越界
  const r = maskToPath(m);
  assert.equal(r.componentCount, 1);
  assert.equal(r.fillRule, 'nonzero');
  assert.ok(r.d.startsWith('M') && r.d.endsWith('Z'));
  assert.equal((r.d.match(/M/g) || []).length, 1);
  const v = nums(r.d);
  assert.equal(v.length % 2, 0);
  for (let i = 0; i < v.length; i += 2) {
    assert.ok(v[i] >= 0 && v[i] <= 560, `x=${v[i]}`);
    assert.ok(v[i + 1] >= 0 && v[i + 1] <= 920, `y=${v[i + 1]}`);
  }
});

test('maskToPath: 保留孔时输出两个子路径并使用 evenodd', () => {
  const m = maskOf(['#####', '#...#', '#...#', '#####']);
  const r = maskToPath(m, { maxHoleArea: 0, minArea: 0 });
  assert.equal(r.hasHoles, true);
  assert.equal(r.fillRule, 'evenodd');
  assert.equal((r.d.match(/M/g) || []).length, 2);
  assert.equal((r.d.match(/Z/g) || []).length, 2);
  // 默认填孔：无孔、nonzero
  const filled = maskToPath(m, { minArea: 0 });
  assert.equal(filled.hasHoles, false);
  assert.equal((filled.d.match(/M/g) || []).length, 1);
});

test('maskToPath: 同一张掩膜中的多个色块共用一个变换，相对位置保持', () => {
  const m = maskOf(['##....##', '##....##']);
  const r = maskToPath(m, { minArea: 0 });
  assert.equal(r.componentCount, 2);
  const [a, b] = r.components.map((c) => nums(c.d).filter((_, i) => i % 2 === 0));
  assert.ok(Math.max(...a) < Math.min(...b));
});

test('maskToPath: fit=content 把单个部件放大到占满 viewBox（保持宽高比）', () => {
  const m = rectMask(200, 200, 50, 50, 100, 150); // 50x100
  const { d } = maskToPath(m, { fit: 'content', curve: false, epsilon: 0 });
  const v = nums(d);
  const xs = v.filter((_, i) => i % 2 === 0);
  const ys = v.filter((_, i) => i % 2 === 1);
  const w = Math.max(...xs) - Math.min(...xs);
  const h = Math.max(...ys) - Math.min(...ys);
  assert.ok(Math.abs(h / w - 100 / 50) < 0.05);
  assert.ok(Math.abs(h - 920) < 1 || Math.abs(w - 560) < 1);
});

test('maskToPath: 可复用外部 contours；空掩膜返回空 d；非法选项抛错', () => {
  const m = maskOf(['..##..', '..##..']);
  const contours = extractContours(m);
  assert.equal(maskToPath(m, { contours }).d, maskToPath(m).d);
  const empty = maskToPath(maskOf(['...', '...']));
  assert.deepEqual([empty.d, empty.componentCount], ['', 0]);
  assert.throws(() => maskToPath(m, { epsilon: -1 }));
  assert.throws(() => maskToPath(m, { precision: 1.5 }));
  assert.throws(() => maskToPath({ width: 2, height: 2, data: new Uint8Array(3) }));
});

test('maskToPaths: 返回每个连通域的面积、包围盒与孔数', () => {
  const m = maskOf(['#####..##', '#...#..##', '#####..##']);
  const ps = maskToPaths(m, { maxHoleArea: 0, minArea: 0 });
  assert.equal(ps.length, 2);
  assert.equal(ps[0].holeCount, 1);
  assert.equal(ps[1].holeCount, 0);
  assert.equal(ps[0].area, 12);
});

test('maskToSvg: 输出 viewBox 为 0 0 560 920 的 SVG，含孔时带 fill-rule', () => {
  const m = maskOf(['#####', '#...#', '#...#', '#####']);
  const svg = maskToSvg(m, { maxHoleArea: 0, minArea: 0, id: 'gan', fill: '#a3553b' });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 560 920">/);
  assert.match(svg, /<path id="gan" d="M[^"]+Z" fill="#a3553b" fill-rule="evenodd"\/>/);
  assert.ok(!maskToSvg(maskOf(['##', '##']), { minArea: 0 }).includes('fill-rule'));
  assert.ok(!maskToSvg(maskOf(['..', '..'])).includes('<path'));
});

test('maskToSvg: 拒绝可能注入属性的 id / fill', () => {
  const m = maskOf(['##', '##']);
  assert.throws(() => maskToSvg(m, { id: 'a"onload="x' }));
  assert.throws(() => maskToSvg(m, { fill: 'red" onclick="x' }));
  assert.throws(() => maskToSvg(m, { id: 'Gan' }));
});

test('comparePartCount: 一致不需确认，过少/过多需要确认；支持传数组', () => {
  assert.deepEqual(comparePartCount(3, 3), { detected: 3, expected: 3, matches: true, needsReview: false, reason: null });
  assert.equal(comparePartCount(2, 3).reason, 'too_few');
  assert.equal(comparePartCount([1, 2, 3, 4], 3).reason, 'too_many');
  assert.equal(comparePartCount([], 1).needsReview, true);
  assert.throws(() => comparePartCount(-1, 1));
  assert.throws(() => comparePartCount(1, 1.5));
  assert.throws(() => comparePartCount('2', 2));
});

test('maskToPath: 传入 expectedParts 时附带 review', () => {
  const m = maskOf(['##..##', '##..##']);
  assert.equal(maskToPath(m, { expectedParts: 2, minArea: 0 }).review.needsReview, false);
  assert.equal(maskToPath(m, { expectedParts: 1, minArea: 0 }).review.reason, 'too_many');
  assert.equal(maskToPath(m).review, undefined);
});
