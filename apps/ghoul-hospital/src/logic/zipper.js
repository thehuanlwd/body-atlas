// 拉链几何：Zipper_Progress 的投影、拉头位置、皮肤开口路径与皮肤裁剪路径（需求 17）。
// 纯 ES Module：不访问 DOM，不使用 Math.random。
// 所有输入坐标均为 Body_Space（viewBox 0 0 560 920）。指针坐标需先由 sceneToBody 转到 Body_Space，
// 本模块不处理病人朝向。

/** 拉链起点 A：颈根（Body_Space）。config.js 中没有同名常量，因此在本模块导出。 */
export const ZIPPER_A = Object.freeze({ x: 280, y: 166 });

/** 拉链终点 B：耻骨上缘（Body_Space）。 */
export const ZIPPER_B = Object.freeze({ x: 280, y: 404 });

/** 开口每侧的内部采样点数（不含两端尖点 A 与拉头 H）。 */
const SIDE_SAMPLES = 12;

/** 皮肤裁剪的外框矩形，覆盖整个 Body_Space。配合 clip-rule="evenodd" 使用时，开口区域被镂空。 */
const OUTER_RECT = 'M-2000 -2000 H2600 V2600 H-2000 Z';

// 拉链向量 B − A、其平方长度与长度，模块加载时计算一次。
const AB_X = ZIPPER_B.x - ZIPPER_A.x;
const AB_Y = ZIPPER_B.y - ZIPPER_A.y;
const AB_LEN2 = AB_X * AB_X + AB_Y * AB_Y;
const AB_LEN = Math.sqrt(AB_LEN2);

// 拉链方向的单位法向量，用于计算开口两侧的偏移。
// 使用固定的 B − A 方向而非 H − A，避免 progress 极小时 H 与 A 数值相等导致法向量为 0/0。
const NORMAL_X = -AB_Y / AB_LEN;
const NORMAL_Y = AB_X / AB_LEN;

/**
 * 不超过该值的正数按 0 处理。指针恰好落在颈根时，屏幕坐标与 Body_Space 之间的往返换算会留下约 1e-16 的浮点残差。
 * 残差为正且不取 0 时，Zipper_Progress 无法归零，也就不会进入 sewn（需求 3.4）。
 */
const ZERO_SNAP = 1e-9;

/**
 * 把数值钳制到 [0, 1]。NaN、负数和不超过 ZERO_SNAP 的值都返回 0，避免路径字符串含 NaN，并让颈根的浮点残差归零。
 */
function clamp01(v) {
  if (!(v > ZERO_SNAP)) return 0;
  if (v >= 1) return 1;
  return v;
}

/** 格式化单个坐标，保留两位小数以缩短每次更新的路径字符串。 */
function fmt(v) {
  return String(Math.round(v * 100) / 100);
}

/** 生成 "x y" 形式的坐标对。 */
function pt(x, y) {
  return `${fmt(x)} ${fmt(y)}`;
}

/**
 * 把 Body_Space 指针点投影到拉链 A→B 上，返回钳制到 [0, 1] 的进度。
 * 公式：clamp(dot(p − A, B − A) / |B − A|², 0, 1)。
 * @param {{x: number, y: number}} bodyPt Body_Space 坐标
 * @returns {number} 拉链进度
 */
export function progressFromPoint(bodyPt) {
  const t = ((bodyPt.x - ZIPPER_A.x) * AB_X + (bodyPt.y - ZIPPER_A.y) * AB_Y) / AB_LEN2;
  return clamp01(t);
}

/**
 * 进度对应的拉头位置 A + progress·(B − A)。不做钳制，调用方应传入 [0, 1] 内的进度。
 * @param {number} progress 拉链进度
 * @returns {{x: number, y: number}} Body_Space 坐标
 */
export function handlePoint(progress) {
  return { x: ZIPPER_A.x + progress * AB_X, y: ZIPPER_A.y + progress * AB_Y };
}

/**
 * 拉链开口：由 A 到拉头 H 的透镜形多边形，返回 SVG path 的 d 字符串（绝对坐标 M / L / Z）。
 * 开口两侧各取 12 个内部采样点，半宽为 maxHalfWidth·sin(π·u)，u 为沿开口的比例，因此两端为尖点。
 * 进度先钳制到 [0, 1]；进度为 0 时没有开口，返回空串。
 * @param {number} progress 拉链进度
 * @param {number} [maxHalfWidth=78] 开口中部的最大半宽，Body_Space 单位
 * @returns {string} SVG path 的 d 字符串；进度为 0 时为 ''
 */
export function slitPath(progress, maxHalfWidth = 78) {
  const t = clamp01(progress);
  if (t === 0) return '';

  const left = [];
  const right = [];
  for (let i = 1; i <= SIDE_SAMPLES; i++) {
    const u = i / (SIDE_SAMPLES + 1);
    const hw = maxHalfWidth * Math.sin(Math.PI * u);
    // 开口中心线上的点：A + u·(H − A)，其中 H − A = t·(B − A)
    const cx = ZIPPER_A.x + u * t * AB_X;
    const cy = ZIPPER_A.y + u * t * AB_Y;
    left.push(pt(cx + NORMAL_X * hw, cy + NORMAL_Y * hw));
    right.push(pt(cx - NORMAL_X * hw, cy - NORMAL_Y * hw));
  }

  const h = handlePoint(t);
  const segments = [
    `M${pt(ZIPPER_A.x, ZIPPER_A.y)}`,
    ...left.map((p) => `L${p}`),
    `L${pt(h.x, h.y)}`,
    ...right.reverse().map((p) => `L${p}`),
  ];
  return `${segments.join(' ')} Z`;
}

/**
 * 皮肤裁剪路径：外框矩形减去拉链开口，配合 clip-rule="evenodd" 使用。
 * 进度为 0 时开口为空串，此时直接返回外框矩形。evenodd 规则下整块矩形都在裁剪区域内，
 * 皮肤完整显示，语义与"外框加空开口"一致。这里不保留多余的尾随空格。
 * @param {number} progress 拉链进度
 * @returns {string} 皮肤裁剪的 d 字符串
 */
export function skinClipD(progress) {
  const slit = slitPath(progress);
  return slit === '' ? OUTER_RECT : `${OUTER_RECT} ${slit}`;
}
