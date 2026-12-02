// 任务 1.4 属性测试：任意合法二值图的输出 path 闭合且坐标落在 viewBox 内。
// 零依赖：用带固定种子的 mulberry32 自行实现随机生成与迭代。
// 失败时会打印种子（可用 PROP_SEED=<种子> 复现）与反例掩膜。
// 运行：node --test scripts/lib/vectorize.property.test.mjs
// **Validates: Requirements 2.1, 2.2, 2.3**
import test from 'node:test';
import assert from 'node:assert/strict';
import { VIEWBOX, VIEWBOX_STRING, maskToPath, maskToPaths, maskToSvg } from './vectorize.mjs';

const ITERATIONS = 300;
const BASE_SEED = process.env.PROP_SEED ? Number(process.env.PROP_SEED) >>> 0 : 0x5eed1234;

// ---------------------------------------------------------------------------
// 伪随机数与生成器
// ---------------------------------------------------------------------------

/** mulberry32：32 位种子，返回 [0,1) 的生成函数。 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const randInt = (rnd, lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1)); // 闭区间
const pick = (rnd, arr) => arr[Math.floor(rnd() * arr.length)];

const newMask = (w, h) => ({ width: w, height: h, data: new Uint8Array(w * h) });
function fillRect(m, x0, y0, x1, y1, v = 1) {
  for (let y = Math.max(0, y0); y < Math.min(m.height, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(m.width, x1); x++) m.data[y * m.width + x] = v;
  }
}

/** 随机尺寸：小图为主，偶尔出现 1 行/1 列/细长/超出 560x920 比例的图。 */
function randomSize(rnd) {
  const r = rnd();
  if (r < 0.1) return [randInt(rnd, 1, 3), randInt(rnd, 1, 40)];
  if (r < 0.2) return [randInt(rnd, 1, 40), randInt(rnd, 1, 3)];
  if (r < 0.3) return [randInt(rnd, 30, 70), randInt(rnd, 1, 8)];
  return [randInt(rnd, 1, 40), randInt(rnd, 1, 40)];
}

const SHAPES = ['noise', 'blobs', 'rings', 'diagonal', 'empty', 'full', 'single', 'checker', 'border'];

function randomMask(rnd, shape = pick(rnd, SHAPES)) {
  const [w, h] = randomSize(rnd);
  const m = newMask(w, h);
  switch (shape) {
    case 'noise': {
      const density = rnd();
      for (let i = 0; i < m.data.length; i++) m.data[i] = rnd() < density ? 1 : 0;
      break;
    }
    case 'blobs': {
      const n = randInt(rnd, 1, 6);
      for (let k = 0; k < n; k++) {
        const x0 = randInt(rnd, 0, w - 1);
        const y0 = randInt(rnd, 0, h - 1);
        fillRect(m, x0, y0, x0 + randInt(rnd, 1, w), y0 + randInt(rnd, 1, h));
      }
      break;
    }
    case 'rings': {
      // 实心矩形里挖若干孔；孔可能贴边或嵌套
      fillRect(m, 0, 0, w, h);
      const n = randInt(rnd, 1, 4);
      for (let k = 0; k < n; k++) {
        const x0 = randInt(rnd, 0, w - 1);
        const y0 = randInt(rnd, 0, h - 1);
        fillRect(m, x0, y0, x0 + randInt(rnd, 1, Math.max(1, w >> 1)), y0 + randInt(rnd, 1, Math.max(1, h >> 1)), 0);
      }
      if (rnd() < 0.5) fillRect(m, randInt(rnd, 0, w - 1), randInt(rnd, 0, h - 1), w, h, rnd() < 0.5 ? 1 : 0);
      break;
    }
    case 'diagonal': {
      // 只靠对角相接的像素链与棋盘局部
      const x = randInt(rnd, 0, w - 1);
      const y = randInt(rnd, 0, h - 1);
      const dx = rnd() < 0.5 ? 1 : -1;
      const dy = rnd() < 0.5 ? 1 : -1;
      for (let i = 0; i < Math.max(w, h); i++) {
        const px = x + i * dx;
        const py = y + i * dy;
        if (px >= 0 && px < w && py >= 0 && py < h) m.data[py * w + px] = 1;
      }
      break;
    }
    case 'empty': break;
    case 'full': m.data.fill(1); break;
    case 'single': m.data[randInt(rnd, 0, w * h - 1)] = 1; break;
    case 'checker': {
      const phase = randInt(rnd, 0, 1);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) m.data[y * w + x] = (x + y + phase) & 1;
      break;
    }
    case 'border': {
      // 贴着图像边框的前景（轮廓顶点落在 viewBox 边缘附近）
      fillRect(m, 0, 0, w, 1);
      fillRect(m, 0, h - 1, w, h);
      if (rnd() < 0.5) { fillRect(m, 0, 0, 1, h); fillRect(m, w - 1, 0, w, h); }
      break;
    }
    default: throw new Error(`unknown shape ${shape}`);
  }
  return m;
}

function randomOpts(rnd) {
  const opts = {};
  // 小图必须允许保留小连通域，否则大多数样例都会被去噪成空图
  opts.minArea = rnd() < 0.8 ? 0 : pick(rnd, [1, 2, 4, 16]);
  if (rnd() < 0.7) opts.maxHoleArea = 0; // 保留孔
  else if (rnd() < 0.5) opts.maxHoleArea = pick(rnd, [1, 3, 10, Infinity]);
  if (rnd() < 0.3) opts.connectivity = pick(rnd, [4, 8]);
  if (rnd() < 0.3) { opts.fit = 'content'; if (rnd() < 0.5) opts.padding = pick(rnd, [0, 5, 20, 100]); }
  if (rnd() < 0.5) opts.epsilon = pick(rnd, [0, 0.1, 0.5, 2, 10, 100]);
  if (rnd() < 0.5) opts.smoothness = pick(rnd, [0, 0.1, 1 / 3, 0.5, 1]);
  if (rnd() < 0.3) opts.precision = pick(rnd, [0, 1, 2, 3, 6]);
  if (rnd() < 0.2) opts.curve = false;
  return opts;
}

// ---------------------------------------------------------------------------
// 属性检查
// ---------------------------------------------------------------------------

const NUM = '(?:0|[1-9]\\d*)(?:\\.\\d+)?';
const SUBPATH_CURVE = new RegExp(`^M(${NUM}) (${NUM})(?:C${NUM} ${NUM} ${NUM} ${NUM} ${NUM} ${NUM})+Z`);
const SUBPATH_LINE = new RegExp(`^M(${NUM}) (${NUM})(?:L${NUM} ${NUM})+Z`);

/**
 * 校验 d：由若干 `M … (C…|L…)+ Z` 子路径首尾相接组成；所有数值落在 viewBox 内且有限；
 * C 曲线路径的最后一段终点与 M 起点相同。
 * 返回子路径个数。违反时抛出带说明的错误。
 */
function checkPathData(d) {
  assert.equal(typeof d, 'string');
  let rest = d;
  let count = 0;
  while (rest.length) {
    const m = SUBPATH_CURVE.exec(rest) || SUBPATH_LINE.exec(rest);
    assert.ok(m, `子路径语法不合法（须以 M 开头、以 Z 结尾）: ${rest.slice(0, 80)}`);
    const sub = m[0];
    assert.ok(sub.startsWith('M') && sub.endsWith('Z'), '子路径须以 M 开头并以 Z 结尾');
    // 一个子路径内只能有一个 M、一个 Z
    assert.equal(sub.split('M').length - 1, 1, '子路径含多个 M');
    assert.equal(sub.split('Z').length - 1, 1, '子路径含多个 Z');
    const values = sub.match(/[-+]?[0-9.eE+-]+/g).map(Number);
    for (const v of values) {
      assert.ok(Number.isFinite(v), `非有限数值: ${v}`);
    }
    assert.equal(values.length % 2, 0, '坐标个数应为偶数');
    for (let i = 0; i < values.length; i += 2) {
      assert.ok(values[i] >= 0 && values[i] <= VIEWBOX.width, `x 越界: ${values[i]}`);
      assert.ok(values[i + 1] >= 0 && values[i + 1] <= VIEWBOX.height, `y 越界: ${values[i + 1]}`);
    }
    if (sub.includes('C')) {
      // 闭合：最后一段终点 == 起点
      const n = values.length;
      assert.deepEqual([values[n - 2], values[n - 1]], [values[0], values[1]], '曲线路径末点必须回到起点');
    }
    count++;
    rest = rest.slice(sub.length);
  }
  assert.ok(!/NaN|Infinity/.test(d), 'path 含 NaN/Infinity');
  return count;
}

function checkSvg(svg) {
  assert.ok(!/NaN|Infinity|undefined|null/.test(svg), 'SVG 含非法字面量');
  assert.ok(svg.includes(`viewBox="${VIEWBOX_STRING}"`) && VIEWBOX_STRING === '0 0 560 920', `viewBox 应为 0 0 560 920: ${svg.slice(0, 120)}`);
  assert.equal((svg.match(/viewBox="/g) || []).length, 1);
  const ds = [...svg.matchAll(/ d="([^"]*)"/g)].map((m) => m[1]);
  for (const d of ds) checkPathData(d);
  return ds;
}

function describeMask(m) {
  const rows = [];
  for (let y = 0; y < m.height; y++) {
    let r = '';
    for (let x = 0; x < m.width; x++) r += m.data[y * m.width + x] ? '#' : '.';
    rows.push(r);
  }
  return `${m.width}x${m.height}\n${rows.join('\n')}`;
}

/** 对一个 (mask, opts) 检查全部属性。 */
function checkAll(mask, opts) {
  const single = maskToPath(mask, opts);
  const subCount = checkPathData(single.d);
  assert.equal(single.componentCount, single.components.length);
  // 孔的子路径数 = 外轮廓数 + 孔数
  const expectedSubs = single.components.reduce((s, c) => s + 1 + c.holeCount, 0);
  assert.equal(subCount, expectedSubs, '子路径数应等于外轮廓数 + 孔数');
  for (const c of maskToPaths(mask, opts)) checkPathData(c.d);
  const svg = maskToSvg(mask, opts);
  const ds = checkSvg(svg);
  assert.equal(ds.length, single.d ? 1 : 0, '非空时恰有一个 path，空图时没有 path');
  if (ds.length) assert.equal(ds[0], single.d);
  if (!single.d) assert.equal(single.componentCount, 0);
}

/** 带种子与反例信息的属性运行器。 */
function runProperty(name, iterations, gen) {
  for (let i = 0; i < iterations; i++) {
    const seed = (BASE_SEED + i) >>> 0;
    const rnd = mulberry32(seed);
    const { mask, opts } = gen(rnd);
    try {
      checkAll(mask, opts);
    } catch (err) {
      const info = `属性「${name}」在第 ${i} 次迭代失败\n种子: ${seed}（PROP_SEED=${BASE_SEED}）\n`
        + `opts: ${JSON.stringify(opts, (_, v) => (v === Infinity ? 'Infinity' : v))}\n反例掩膜:\n${describeMask(mask)}\n原因: ${err.message}`;
      console.error(info);
      err.message = `${info}`;
      throw err;
    }
  }
}

// ---------------------------------------------------------------------------
// 测试
// ---------------------------------------------------------------------------

test('属性：随机二值图 + 随机参数，输出 path 闭合、有限、坐标在 viewBox 内', () => {
  runProperty('random', ITERATIONS, (rnd) => ({ mask: randomMask(rnd), opts: randomOpts(rnd) }));
});

for (const shape of SHAPES) {
  test(`属性：形状「${shape}」× 100 次随机尺寸与参数`, () => {
    runProperty(shape, 100, (rnd) => ({ mask: randomMask(rnd, shape), opts: randomOpts(rnd) }));
  });
}

test('属性：默认参数（默认 minArea=16，填孔）下同样成立', () => {
  runProperty('defaults', 200, (rnd) => {
    const [w, h] = [randInt(rnd, 8, 60), randInt(rnd, 8, 60)];
    const m = newMask(w, h);
    const n = randInt(rnd, 1, 5);
    for (let k = 0; k < n; k++) {
      const x0 = randInt(rnd, 0, w - 1);
      const y0 = randInt(rnd, 0, h - 1);
      fillRect(m, x0, y0, x0 + randInt(rnd, 1, w), y0 + randInt(rnd, 1, h));
    }
    return { mask: m, opts: {} };
  });
});

test('边界：空图、全前景、单像素、1x1、带孔、对角相接', () => {
  const full = (w, h) => { const m = newMask(w, h); m.data.fill(1); return m; };
  const single = newMask(5, 5); single.data[12] = 1;
  const ring = newMask(7, 7); fillRect(ring, 0, 0, 7, 7); fillRect(ring, 2, 2, 5, 5, 0);
  const diag = newMask(4, 4); [0, 5, 10, 15].forEach((i) => { diag.data[i] = 1; });
  const cases = [newMask(1, 1), newMask(10, 10), full(1, 1), full(1, 20), full(20, 1), full(37, 11), single, ring, diag];
  for (const m of cases) {
    for (const opts of [{ minArea: 0, maxHoleArea: 0 }, { minArea: 0 }, {}, { minArea: 0, maxHoleArea: 0, fit: 'content' }, { minArea: 0, curve: false }]) {
      checkAll(m, opts);
    }
  }
  // 具体结果断言：空图无 path；带孔图含 2 个子路径；对角相接为 1 个连通域
  assert.equal(maskToPath(newMask(6, 6), { minArea: 0 }).d, '');
  assert.equal(checkPathData(maskToPath(ring, { minArea: 0, maxHoleArea: 0 }).d), 2);
  assert.equal(maskToPath(diag, { minArea: 0 }).componentCount, 1);
  assert.equal(maskToPath(single, { minArea: 0 }).componentCount, 1);
});

test('反测：checkPathData 能识别越界、未闭合与 NaN（保证属性检查本身有效）', () => {
  assert.throws(() => checkPathData('M0 0C1 1 2 2 3 3C1 1 2 2 0 0'), /子路径语法/); // 缺 Z
  assert.throws(() => checkPathData('M0 0C1 1 2 2 561 3C1 1 2 2 0 0Z'), /越界/);
  assert.throws(() => checkPathData('M0 0C1 1 2 2 3 921C1 1 2 2 0 0Z'), /越界/);
  assert.throws(() => checkPathData('M0 0C1 1 2 2 3 3C1 1 2 2 4 4Z'), /回到起点/);
  assert.throws(() => checkPathData('M0 0C1 1 2 2 NaN 3C1 1 2 2 0 0Z'), /子路径语法/);
  assert.equal(checkPathData('M0 0C1 1 2 2 3 3C1 1 2 2 0 0Z'), 1);
});
