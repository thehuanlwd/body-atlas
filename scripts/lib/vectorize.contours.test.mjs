// 任务 1.2 单元测试：node --test scripts/lib/
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  labelComponents, removeSmallComponents, fillHoles, denoiseMask, traceContours, extractContours,
} from './vectorize.mjs';

/** 从字符串画图构造二值图（'#' 为前景）。 */
function maskOf(rows) {
  const height = rows.length;
  const width = rows[0].length;
  const data = new Uint8Array(width * height);
  rows.forEach((r, y) => [...r].forEach((ch, x) => { if (ch === '#') data[y * width + x] = 1; }));
  return { width, height, data };
}
const count = (m) => m.data.reduce((s, v) => s + v, 0);
const area = (pts) => {
  let s = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) s += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  return s / 2;
};

test('labelComponents: 8 连通把对角像素算作同一域，4 连通不算', () => {
  const m = maskOf(['#.', '.#']);
  assert.equal(labelComponents(m, { connectivity: 8 }).count, 1);
  assert.equal(labelComponents(m, { connectivity: 4 }).count, 2);
});

test('removeSmallComponents: 去除孤立噪点并保留大块，不修改入参', () => {
  const m = maskOf(['#....', '.....', '..###', '..###', '..###']);
  const before = Uint8Array.from(m.data);
  const out = removeSmallComponents(m, { minArea: 4 });
  assert.equal(count(out), 9);
  assert.equal(out.data[0], 0);
  assert.deepEqual(m.data, before);
});

test('fillHoles: 填内部孔，不填与边界相连的凹口，maxHoleArea 限制生效', () => {
  const ring = maskOf(['#####', '#...#', '#...#', '#####']);
  assert.equal(count(fillHoles(ring)), 20);
  assert.equal(count(fillHoles(ring, { maxHoleArea: 5 })), 14);
  const cup = maskOf(['#...#', '#...#', '#####']);
  assert.equal(count(fillHoles(cup)), count(cup));
});

test('fillHoles: 对角封闭的背景（前景 8 连通）视为孔', () => {
  const m = maskOf(['.#.', '#.#', '.#.']);
  assert.equal(fillHoles(m).data[4], 1);
});

test('traceContours: 单像素为菱形，顶点在像素边中点，外轮廓面积为正', () => {
  const [c] = traceContours(maskOf(['.....', '..#..', '.....']));
  assert.equal(c.outer.length, 4);
  assert.deepEqual(c.outer.map((p) => p.join(',')).sort(), ['2,1.5', '2.5,1', '2.5,2', '3,1.5'].sort());
  assert.ok(area(c.outer) > 0);
  assert.equal(c.holes.length, 0);
});

test('traceContours: 实心矩形外轮廓为 8 个顶点内的闭合多边形且落在图像范围内', () => {
  const m = maskOf(['......', '.####.', '.####.', '......']);
  const [c] = traceContours(m);
  assert.ok(c.outer.length >= 4 && c.outer.length <= 8);
  for (const [x, y] of c.outer) assert.ok(x >= 0 && x <= m.width && y >= 0 && y <= m.height);
  assert.ok(area(c.outer) > 0);
});

test('traceContours: 触及图像边界的前景轮廓仍在 [0,w]x[0,h] 内', () => {
  const m = maskOf(['##', '##']);
  const [c] = traceContours(m);
  for (const [x, y] of c.outer) assert.ok(x >= 0 && x <= 2 && y >= 0 && y <= 2);
});

test('traceContours: 带孔连通域输出外轮廓 + 面积为负的孔轮廓', () => {
  const [c] = traceContours(maskOf(['#####', '#...#', '#...#', '#####']));
  assert.equal(c.holes.length, 1);
  assert.ok(area(c.outer) > 0);
  assert.ok(area(c.holes[0]) < 0);
});

test('traceContours: 多个色块各得一条轮廓，鞍点按 8 连通合并为一个域', () => {
  const two = traceContours(maskOf(['##...##', '##...##']));
  assert.equal(two.length, 2);
  const diag = traceContours(maskOf(['#.', '.#']));
  assert.equal(diag.length, 1);
  // 8 个顶点中四个共线，去共线后为一个细平行四边形
  assert.equal(diag[0].outer.length, 4);
  assert.ok(area(diag[0].outer) > 0);
  assert.equal(diag[0].holes.length, 0);
});

test('traceContours: 被孔洞包围的小块是独立连通域，轮廓不混入外层', () => {
  const m = maskOf(['#######', '#.....#', '#..#..#', '#.....#', '#######']);
  const cs = traceContours(m);
  assert.equal(cs.length, 2);
  assert.equal(cs[0].holes.length, 1);
  assert.equal(cs[1].holes.length, 0);
});

test('traceContours: 空图返回空数组', () => {
  assert.deepEqual(traceContours(maskOf(['...', '...'])), []);
});

test('extractContours: 去噪填孔后只剩一条无孔轮廓', () => {
  const m = maskOf([
    '#.........',
    '..######..',
    '..#....#..',
    '..#....#..',
    '..######..',
    '..........',
  ]);
  const cs = extractContours(m, { minArea: 3 });
  assert.equal(cs.length, 1);
  assert.equal(cs[0].holes.length, 0);
  assert.equal(count(denoiseMask(m, { minArea: 3 })), 6 * 4);
});

test('非法输入抛错', () => {
  assert.throws(() => traceContours({ width: 2, height: 2, data: new Uint8Array(3) }));
  assert.throws(() => labelComponents(maskOf(['#']), { connectivity: 6 }));
});
