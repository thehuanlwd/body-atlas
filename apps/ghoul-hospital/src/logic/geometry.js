// 几何工具：路径拍平、点在多边形内、线段与矩形相交、包围盒与折线长度。
// 纯 ES Module：不访问 DOM，不使用随机数，不依赖外部包，可在 Node 中直接 import。
// 坐标约定见 .kiro/specs/clocktower-lab-game/design.md 的 logic/geometry.js 章节。

/** flattenPath 接受的唯一命令字母（绝对形式）。资产 d 字符串只使用这四种。 */
const SUPPORTED_COMMANDS = 'MLCZ';

/**
 * 把 SVG path 的 d 字符串切成命令字母与数字的记号列表。
 * 遇到 SUPPORTED_COMMANDS 之外的命令字母时抛错，并写明命令与位置。
 * @param {string} d
 * @returns {Array<{cmd: string, pos: number} | {num: number, pos: number}>}
 */
function tokenize(d) {
  const tokens = [];
  const numberRe = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
  let i = 0;
  while (i < d.length) {
    const ch = d[i];
    if (ch === ',' || /\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/[A-Za-z]/.test(ch)) {
      if (!SUPPORTED_COMMANDS.includes(ch)) {
        throw new Error(
          `flattenPath: 不支持的路径命令 "${ch}"（位置 ${i}）。只支持绝对命令 M、L、C、Z；` +
            '相对命令（m、l、c、z）以及 H、V、Q、A 等需要在构建阶段先转换为绝对 M/L/C/Z。',
        );
      }
      tokens.push({ cmd: ch, pos: i });
      i += 1;
      continue;
    }
    numberRe.lastIndex = i;
    const m = numberRe.exec(d);
    if (m === null) {
      throw new Error(`flattenPath: 路径中出现非法字符 "${ch}"（位置 ${i}）`);
    }
    const value = Number(m[0]);
    if (!Number.isFinite(value)) {
      throw new Error(`flattenPath: 数字 "${m[0]}"（位置 ${i}）超出有限范围`);
    }
    tokens.push({ num: value, pos: i });
    i += m[0].length;
  }
  return tokens;
}

/**
 * 三次贝塞尔曲线等分采样，把 n 个采样点（不含起点，含终点）追加到 out。
 * t = 1 时 Bernstein 系数精确为 (0, 0, 0, 1)，因此终点与 p3 逐位相等。
 */
function sampleCubic(p0, c1, c2, p3, n, out) {
  for (let k = 1; k <= n; k += 1) {
    const t = k / n;
    const mt = 1 - t;
    const a = mt * mt * mt;
    const b = 3 * mt * mt * t;
    const c = 3 * mt * t * t;
    const e = t * t * t;
    out.push({
      x: a * p0.x + b * c1.x + c * c2.x + e * p3.x,
      y: a * p0.y + b * c1.y + c * c2.y + e * p3.y,
    });
  }
}

/**
 * 把只含绝对 M / L / C / Z 的 SVG path 数据拍平成顶点列表。
 *
 * - M 之后紧跟的额外坐标对按 SVG 规范视为 L；L、C 允许重复参数组。
 * - C 曲线按 segmentsPerCurve 等分采样，只输出 n 个点（终点一侧，不重复起点）。
 * - Z 时若当前点与子路径起点不同，补一个起点，使输出的首尾闭合；相同则不重复。
 * - 多个子路径（多次 M）的顶点按顺序串接到同一列表中。调用方若需要分别判断子路径，应自行切分。
 *
 * 遇到 M、L、C、Z 之外的命令（小写相对命令、H、V、Q、A 等）抛出 Error，错误信息写明命令与位置。
 *
 * @param {string} d SVG path 的 d 属性值
 * @param {number} [segmentsPerCurve=8] 每条 C 曲线的采样段数，正整数
 * @returns {Array<{x: number, y: number}>} 顶点列表，Body_Space 坐标
 */
export function flattenPath(d, segmentsPerCurve = 8) {
  if (typeof d !== 'string') {
    throw new TypeError('flattenPath: d 必须是字符串');
  }
  if (!Number.isInteger(segmentsPerCurve) || segmentsPerCurve < 1) {
    throw new RangeError('flattenPath: segmentsPerCurve 必须是正整数');
  }
  const tokens = tokenize(d);
  const out = [];
  let cur = null;
  let start = null;
  let i = 0;
  while (i < tokens.length) {
    const head = tokens[i];
    if (head.cmd === undefined) {
      throw new Error(`flattenPath: 位置 ${head.pos} 处的数字前缺少命令字母`);
    }
    const cmd = head.cmd;
    if (cur === null && cmd !== 'M') {
      throw new Error(`flattenPath: 路径必须以 M 开头，当前为 "${cmd}"（位置 ${head.pos}）`);
    }
    i += 1;
    if (cmd === 'Z') {
      const last = out[out.length - 1];
      if (last.x !== start.x || last.y !== start.y) {
        out.push({ x: start.x, y: start.y });
      }
      cur = start;
      continue;
    }

    const arity = cmd === 'C' ? 6 : 2;
    if (i >= tokens.length || tokens[i].cmd !== undefined) {
      throw new Error(`flattenPath: 命令 ${cmd}（位置 ${head.pos}）缺少参数`);
    }
    let group = 0;
    while (i < tokens.length && tokens[i].cmd === undefined) {
      const nums = [];
      for (let j = 0; j < arity; j += 1) {
        const t = tokens[i + j];
        if (t === undefined || t.cmd !== undefined) {
          throw new Error(`flattenPath: 命令 ${cmd}（位置 ${head.pos}）的参数不足 ${arity} 个`);
        }
        nums.push(t.num);
      }
      i += arity;

      const effective = cmd === 'M' && group > 0 ? 'L' : cmd;
      if (effective === 'M') {
        const p = { x: nums[0], y: nums[1] };
        if (group === 0) start = p;
        out.push(p);
        cur = p;
      } else if (effective === 'L') {
        const p = { x: nums[0], y: nums[1] };
        out.push(p);
        cur = p;
      } else {
        const end = { x: nums[4], y: nums[5] };
        sampleCubic(cur, { x: nums[0], y: nums[1] }, { x: nums[2], y: nums[3] }, end, segmentsPerCurve, out);
        cur = end;
      }
      group += 1;
    }
  }
  return out;
}

/**
 * 射线法判断点是否在多边形内部（奇偶规则）。
 * poly 为顶点列表，首尾视为相连，无需重复首点。顶点少于 3 个时返回 false。
 * 点恰好落在边界上时结果不保证。
 * @param {{x: number, y: number}} pt
 * @param {Array<{x: number, y: number}>} poly
 * @returns {boolean}
 */
export function pointInPolygon(pt, poly) {
  const n = poly.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const a = poly[i];
    const b = poly[j];
    if ((a.y > pt.y) !== (b.y > pt.y)) {
      const xCross = ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x;
      if (pt.x < xCross) inside = !inside;
    }
  }
  return inside;
}

/**
 * 计算点列的轴对齐包围盒。
 * @param {Array<{x: number, y: number}>} points 至少一个点
 * @returns {{minX: number, minY: number, maxX: number, maxY: number}}
 * @throws {RangeError} 点列为空时抛出
 */
export function polylineBBox(points) {
  if (points.length === 0) {
    throw new RangeError('polylineBBox: 点列为空，无法计算包围盒');
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * 判断线段 a–b 是否与轴对齐矩形相交。端点落在矩形内部或恰在边界上都算相交。
 *
 * rect 的字段约定与 config.js 的 BOUNDS 相同，为 `{ left, right, top, bottom }`，要求 left ≤ right、top ≤ bottom。
 * 注意：config.js 的 HANG_TORSO_HIT 以中心和宽高（w、h、cy）表示躯干命中区，
 * 调用方需先换算为 `{ left: x - w/2, right: x + w/2, top: cy - h/2, bottom: cy + h/2 }`（x 为挂点横坐标）。
 * design.md 没有给出本函数的 rect 字段格式，因此以 BOUNDS 的边界式为准。
 *
 * 算法为 Liang–Barsky 参数裁剪，不需要单独处理端点在内部的情形。
 *
 * @param {{x: number, y: number}} a 线段起点
 * @param {{x: number, y: number}} b 线段终点
 * @param {{left: number, right: number, top: number, bottom: number}} rect
 * @returns {boolean}
 */
export function segmentIntersectsRect(a, b, rect) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  // 依次对应左、右、上、下四条边界：p 为方向分量，q 为起点到边界的有符号余量。
  const p = [-dx, dx, -dy, dy];
  const q = [a.x - rect.left, rect.right - a.x, a.y - rect.top, rect.bottom - a.y];
  let t0 = 0;
  let t1 = 1;
  for (let k = 0; k < 4; k += 1) {
    if (p[k] === 0) {
      // 与该边界平行：起点在边界外侧则整段在外。
      if (q[k] < 0) return false;
    } else {
      const r = q[k] / p[k];
      if (p[k] < 0) {
        // 线段从外侧进入该边界。
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        // 线段从内侧离开该边界。
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return true;
}

/**
 * 计算折线的总长度（不闭合）。点数少于 2 时返回 0。
 * @param {Array<{x: number, y: number}>} points
 * @returns {number}
 */
export function polylineLength(points) {
  let len = 0;
  for (let i = 1; i < points.length; i += 1) {
    const dx = points[i].x - points[i - 1].x;
    const dy = points[i].y - points[i - 1].y;
    len += Math.sqrt(dx * dx + dy * dy);
  }
  return len;
}
