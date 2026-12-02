/**
 * @body-atlas/core — 60fps 线性 Blendshape 体型形变引擎
 * 支持 6 维体型参数 + 内部肌肉线稿 4 级解剖密度分层渲染
 */

const NUM_RE = /-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi;

export const DEFAULT_MORPH_AXES = ['height', 'weight', 'shoulder', 'hip', 'legRatio', 'muscleTone'];

export function createZeroMorphParams() {
  return {
    height: 0,
    weight: 0,
    shoulder: 0,
    hip: 0,
    legRatio: 0,
    muscleTone: 0,
  };
}

export function parsePathTemplate(dStr) {
  if (!dStr) return null;
  const tokens = [];
  const nums = [];
  let lastIdx = 0;
  NUM_RE.lastIndex = 0;
  let m;
  while ((m = NUM_RE.exec(dStr)) !== null) {
    tokens.push(dStr.slice(lastIdx, m.index));
    nums.push(Number(m[0]));
    lastIdx = NUM_RE.lastIndex;
  }
  tokens.push(dStr.slice(lastIdx));
  const base = Float32Array.from(nums);
  const work = new Float32Array(base.length);
  return { tokens, base, work, raw: dStr };
}

/**
 * 将内部线稿（limbD / torsoD）按解剖层级拆分为 4 档（tier 0~3），同时共享同一套 flat Float32Array 坐标缓冲
 * - tier 0: 面部五官、手足、躯干主轮廓线（始终清晰显示）
 * - tier 1: 锁骨、主胸廓/大关节基础线（柔弱时淡化但仍可辨）
 * - tier 2: 明显肌群分界线（腹肌块、三角肌、股四头肌、腓肠肌，muscleTone 降低时平滑渐隐）
 * - tier 3: 精细短刻痕与筋腱细节线（仅在标准偏强壮时显现）
 */
export function parseTieredLineart(dStr, kind) {
  if (!dStr) return null;
  const subs = dStr.split(/(?=M)/).filter(Boolean);
  const allNums = [];
  const tiers = [[], [], [], []];

  let coordOffset = 0;
  for (const sub of subs) {
    const tokens = [];
    const nums = [];
    let lastIdx = 0;
    NUM_RE.lastIndex = 0;
    let m;
    while ((m = NUM_RE.exec(sub)) !== null) {
      tokens.push(sub.slice(lastIdx, m.index));
      nums.push(Number(m[0]));
      lastIdx = NUM_RE.lastIndex;
    }
    tokens.push(sub.slice(lastIdx));

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i + 1 < nums.length; i += 2) {
      const x = nums[i], y = nums[i + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const span = Math.hypot(maxX - minX, maxY - minY);

    let tier = 2;
    if (kind === 'limb') {
      if (
        cy < 122 ||
        cy > 815 ||
        span >= 280 ||
        (cy < 165 && span >= 90) ||
        (cy > 388 && cy < 505 && Math.abs(cx - 280) > 155)
      ) {
        tier = 0; // 五官、手足、四肢主结构线（始终清晰可见）
      } else if (span >= 50 || (cy > 590 && cy < 632 && span >= 28)) {
        tier = 1; // 膝关节与主要肢体结构线（保持清晰，仅微调粗细）
      } else if (span >= 24) {
        tier = 2; // 四肢肌肉隆起线（低肌量时减少数量）
      } else {
        tier = 3; // 精细筋腱短刻线（高肌量时增加密度）
      }
    } else {
      // torsoD：保留锁骨/胸线与主躯干轮廓清晰可见，低肌量时主要减少腹部与肋骨处的肌肉线条数量
      if ((cy < 188 && span >= 34) || (cy >= 224 && cy <= 258 && span >= 36)) {
        tier = 0; // 锁骨与基础胸廓线（始终清晰）
      } else if (span >= 180) {
        tier = 1; // 躯干主结构轮廓（保持清晰可读，不至于空洞）
      } else if (cy <= 265 && span >= 18) {
        tier = 2; // 上胸/肩前中度肌理线（低肌量时隐藏）
      } else {
        tier = 3; // 腹部、肋骨与侧腹肌块线条（低肌量时优先移除，高肌量时密集显现）
      }
    }

    tiers[tier].push({ tokens, offset: coordOffset, count: nums.length, raw: sub });
    for (let i = 0; i < nums.length; i++) allNums.push(nums[i]);
    coordOffset += nums.length;
  }

  const base = Float32Array.from(allNums);
  const work = new Float32Array(base.length);
  const rawByTier = tiers.map((list) => list.map((s) => s.raw).join(''));
  return { base, work, tiers, rawByTier };
}

function serializePathTemplate(tpl, coords) {
  const { tokens } = tpl;
  const n = coords.length;
  let out = tokens[0];
  for (let i = 0; i < n; i++) {
    out += (Math.round(coords[i] * 10) * 0.1).toFixed(1) + tokens[i + 1];
  }
  return out;
}

export function blendTieredLineart(tiered, activeWeights, getDeltaFn) {
  if (!tiered) return ['', '', '', ''];
  if (activeWeights.length === 0) return tiered.rawByTier;

  const { base, work, tiers } = tiered;
  const n = base.length;
  work.set(base);

  let touched = false;
  for (let wIdx = 0; wIdx < activeWeights.length; wIdx++) {
    const [tKey, w] = activeWeights[wIdx];
    const delta = getDeltaFn(tKey);
    if (!delta || delta.length !== n) continue;
    touched = true;
    for (let i = 0; i < n; i++) {
      work[i] += w * delta[i];
    }
  }
  if (!touched) return tiered.rawByTier;

  return tiers.map((list) => {
    let out = '';
    for (let s = 0; s < list.length; s++) {
      const seg = list[s];
      const { tokens, offset, count } = seg;
      out += tokens[0];
      for (let i = 0; i < count; i++) {
        out += (Math.round(work[offset + i] * 10) * 0.1).toFixed(1) + tokens[i + 1];
      }
    }
    return out;
  });
}

function decodeDeltaArray(rawArr, scale) {
  if (!rawArr || !Array.isArray(rawArr)) return null;
  const out = new Float32Array(rawArr.length);
  for (let i = 0; i < rawArr.length; i++) {
    out[i] = rawArr[i] * scale;
  }
  return out;
}

export function prepareMorphPack(rawMorph) {
  if (!rawMorph || !rawMorph.targets) return null;
  const scale = rawMorph.quantizeScale ?? 1.0;
  const targets = {};

  for (const [tKey, tData] of Object.entries(rawMorph.targets)) {
    const base = {
      outerD: decodeDeltaArray(tData.base?.outerD, scale),
      limbD: decodeDeltaArray(tData.base?.limbD, scale),
      torsoD: decodeDeltaArray(tData.base?.torsoD, scale),
    };

    const skin = {};
    for (const [pid, arr] of Object.entries(tData.skin || {})) {
      skin[pid] = decodeDeltaArray(arr, scale);
    }
    const skinSeams = (tData.skinSeams || []).map((arr) => decodeDeltaArray(arr, scale));

    const flesh = {};
    for (const [pid, arr] of Object.entries(tData.flesh || {})) {
      flesh[pid] = decodeDeltaArray(arr, scale);
    }

    let skeleton = null;
    if (tData.skeleton) {
      skeleton = {};
      for (const [pid, bObj] of Object.entries(tData.skeleton)) {
        skeleton[pid] = {
          fillD: decodeDeltaArray(bObj?.fillD, scale),
          inkD: decodeDeltaArray(bObj?.inkD, scale),
        };
      }
    }

    targets[tKey] = {
      base,
      skin,
      skinSeams,
      flesh,
      skeleton,
      organAnchors: tData.organAnchors || {},
      orificeOffset: tData.orificeOffset || { dx: 0, dy: 0, sx: 1, sy: 1 },
    };
  }

  return {
    version: rawMorph.version || 'morph_v2',
    gender: rawMorph.gender,
    axes: rawMorph.axes || DEFAULT_MORPH_AXES,
    headCenter: rawMorph.headCenter || [280, 70],
    floorY: rawMorph.floorY || 898,
    targets,
  };
}

export function getActiveWeights(params, axes = DEFAULT_MORPH_AXES) {
  const active = [];
  for (const ax of axes) {
    const v = Number(params[ax] || 0);
    if (v > 1e-4) active.push([`${ax}_pos`, Math.min(1, v)]);
    else if (v < -1e-4) active.push([`${ax}_neg`, Math.min(1, -v)]);
  }
  return active;
}

export function blendPath(tpl, activeWeights, getDeltaFn) {
  if (!tpl) return '';
  if (activeWeights.length === 0) return tpl.raw;

  const { base, work } = tpl;
  const n = base.length;
  work.set(base);

  let touched = false;
  for (let wIdx = 0; wIdx < activeWeights.length; wIdx++) {
    const [tKey, w] = activeWeights[wIdx];
    const delta = getDeltaFn(tKey);
    if (!delta || delta.length !== n) continue;
    touched = true;
    for (let i = 0; i < n; i++) {
      work[i] += w * delta[i];
    }
  }

  return touched ? serializePathTemplate(tpl, work) : tpl.raw;
}

export function blendAnchorTransform(activeWeights, getAnchorFn) {
  let dx = 0;
  let dy = 0;
  let dSx = 0;
  let dSy = 0;
  for (let i = 0; i < activeWeights.length; i++) {
    const [tKey, w] = activeWeights[i];
    const a = getAnchorFn(tKey);
    if (!a) continue;
    dx += w * (a.dx || 0);
    dy += w * (a.dy || 0);
    const sx = a.sx ?? a.scale ?? 1;
    const sy = a.sy ?? a.scale ?? 1;
    dSx += w * (sx - 1);
    dSy += w * (sy - 1);
  }
  return {
    dx,
    dy,
    sx: Math.max(0.5, Math.min(1.6, 1 + dSx)),
    sy: Math.max(0.5, Math.min(1.6, 1 + dSy)),
  };
}

/**
 * 根据 muscleTone (-1~+1) 与 weight (-1~+1) 计算外轮廓与 4 档内部肌理线的粗细和透明度
 */
export function computeLineartStyle(muscleTone = 0, weight = 0) {
  const m = Math.max(-1, Math.min(1, Number(muscleTone) || 0));
  const w = Math.max(-1, Math.min(1, Number(weight) || 0));
  // 高体脂会自然柔化皮下肌理刻线；低体脂则略微提升线条清晰度
  const fatDamp = w > 0 ? w * 0.48 : w * 0.14;
  const def = Math.max(-1, Math.min(1, m - fatDamp));

  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const normM = (m + 1) * 0.5;   // 0..1
  const normDef = (def + 1) * 0.5; // 0..1

  return {
    // 外轮廓：柔弱时略细柔，强壮时略厚重有力
    outerStrokeWidth: Number(lerp(1.70, 2.25, normM).toFixed(2)),
    // 4 档内部线稿：基础结构线始终保持清晰墨色，通过减少肌理线条数量+调节粗细体现强弱
    tiers: [
      // Tier 0: 五官、手足、锁骨、主胸线、四肢主结构（始终清晰，不发虚）
      { opacity: Number(lerp(0.38, 0.52, normM).toFixed(3)), width: Number(lerp(0.95, 1.25, normM).toFixed(2)) },
      // Tier 1: 躯干主轮廓与膝/大关节结构（保持清晰可读 0.28~0.54，仅随强壮度增粗）
      { opacity: Number(lerp(0.28, 0.54, normDef).toFixed(3)), width: Number(lerp(0.82, 1.32, normDef).toFixed(2)) },
      // Tier 2: 四肢与上胸肌群线条（def < -0.35 时平滑隐去以减少线条数量）
      { opacity: Number((clamp01((def + 0.35) / 0.90) * 0.54).toFixed(3)), width: Number(lerp(0.75, 1.45, normDef).toFixed(2)) },
      // Tier 3: 腹部、肋骨与精细肌块刻痕（def < -0.05 时隐去，强壮时清晰显现）
      { opacity: Number((clamp01((def + 0.05) / 0.85) * 0.52).toFixed(3)), width: Number(lerp(0.72, 1.35, normDef).toFixed(2)) },
    ],
    // 肉层（23 肌群）描边联动
    fleshStrokeWidth: Number(lerp(0.65, 1.32, normDef).toFixed(2)),
    fleshStrokeOpacity: Number(lerp(0.35, 0.78, normDef).toFixed(2)),
  };
}

/**
 * 23 组肌群的解剖肌纤维走向分桶（viewer-left 角度 θ，viewer-right 严格镜像 -θ，中轴 90°）
 */
/**
 * PCA 主轴交叉角分桶（每组纹理均与肌群自身长轴呈 36°~52° 雕塑斜交，杜绝平行条码感；
 * 左侧为 θ，右侧严格按中轴镜像为 -θ，横跨中线的腹肌/颈/腹股沟采用中轴半平面镜像翻转）
 */
export const MUSCLE_FIBER_BUCKETS = {
  pectoral: 18,   // 胸肌(主轴-39°) → 交叉角 57°
  trap: 24,       // 斜方肌(主轴-28°) → 交叉角 52°
  deltoid: -32,   // 三角肌(主轴-74°) → 交叉角 42°
  arm: -26,       // 双臂肌群(主轴-69°) → 交叉角 43°
  oblique: 46,    // 腹斜肌/大腿内侧(主轴82°) → 交叉角 36°
  abs: 38,        // 腹直肌/颈/腹股沟(横跨中线，左右半平面 ±38° 镜像人字纹)
  quadOut: 44,    // 股外/股内侧肌(主轴88°) → 交叉角 44°
  quadMid: -42,   // 股直肌(主轴87°) → 与邻肌形成轻微交叉对比
  calf: 38,       // 小腿三肌与足部(主轴82°) → 交叉角 44°
};

export const MUSCLE_PART_BUCKET = {
  upperPectoralis: 'pectoral',
  midLowerPectoralis: 'pectoral',
  upperTrapezius: 'trap',
  anteriorDeltoid: 'deltoid',
  lateralDeltoid: 'deltoid',
  longHeadBicep: 'arm',
  shortHeadBicep: 'arm',
  wristFlexors: 'arm',
  wristExtensors: 'arm',
  hands: 'arm',
  obliques: 'oblique',
  innerThigh: 'oblique',
  upperAbdominals: 'abs',
  lowerAbdominals: 'abs',
  neck: 'abs',
  groin: 'abs',
  outerQuadricep: 'quadOut',
  innerQuadricep: 'quadOut',
  rectusFemoris: 'quadMid',
  tibialis: 'calf',
  gastrocnemius: 'calf',
  soleus: 'calf',
  feet: 'calf',
};

/**
 * 按身体中轴线 cx 将肌群路径拆分为左(L)/右(R)/中(C)三组子路径，共享同一套 flat Float32Array 坐标缓冲
 */
export function parseBilateralMuscle(dStr, cx = 280) {
  if (!dStr) return null;
  const subs = dStr.split(/(?=M)/).filter(Boolean);
  const allNums = [];
  const sides = { L: [], R: [], C: [] };

  let coordOffset = 0;
  for (const sub of subs) {
    const tokens = [];
    const nums = [];
    let lastIdx = 0;
    NUM_RE.lastIndex = 0;
    let m;
    while ((m = NUM_RE.exec(sub)) !== null) {
      tokens.push(sub.slice(lastIdx, m.index));
      nums.push(Number(m[0]));
      lastIdx = NUM_RE.lastIndex;
    }
    tokens.push(sub.slice(lastIdx));

    let sx = 0, cnt = 0;
    for (let i = 0; i + 1 < nums.length; i += 2) {
      sx += nums[i];
      cnt++;
    }
    const meanX = cnt ? sx / cnt : cx;
    const side = meanX < cx - 6 ? 'L' : meanX > cx + 6 ? 'R' : 'C';

    sides[side].push({ tokens, offset: coordOffset, count: nums.length, raw: sub });
    for (let i = 0; i < nums.length; i++) allNums.push(nums[i]);
    coordOffset += nums.length;
  }

  const base = Float32Array.from(allNums);
  const work = new Float32Array(base.length);
  const rawBySide = {};
  for (const s of ['L', 'R', 'C']) {
    if (sides[s].length) rawBySide[s] = sides[s].map((seg) => seg.raw).join('');
  }
  return { base, work, sides, rawBySide };
}

export function blendBilateralMuscle(bilateral, activeWeights, getDeltaFn) {
  if (!bilateral) return {};
  if (activeWeights.length === 0) return bilateral.rawBySide;

  const { base, work, sides } = bilateral;
  const n = base.length;
  work.set(base);

  let touched = false;
  for (let wIdx = 0; wIdx < activeWeights.length; wIdx++) {
    const [tKey, w] = activeWeights[wIdx];
    const delta = getDeltaFn(tKey);
    if (!delta || delta.length !== n) continue;
    touched = true;
    for (let i = 0; i < n; i++) {
      work[i] += w * delta[i];
    }
  }
  if (!touched) return bilateral.rawBySide;

  const out = {};
  for (const s of ['L', 'R', 'C']) {
    const list = sides[s];
    if (!list.length) continue;
    let str = '';
    for (let k = 0; k < list.length; k++) {
      const seg = list[k];
      const { tokens, offset, count } = seg;
      str += tokens[0];
      for (let i = 0; i < count; i++) {
        str += (Math.round(work[offset + i] * 10) * 0.1).toFixed(1) + tokens[i + 1];
      }
    }
    out[s] = str;
  }
  return out;
}
