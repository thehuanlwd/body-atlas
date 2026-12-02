#!/usr/bin/env node
/**
 * 2D 参数化体型调整（Blendshape Morph Targets）离线构建脚本
 *
 * 特性：
 * - 6 维体型参数：height / weight / shoulder / hip / legRatio / muscleTone
 * - muscleTone 支持外轮廓局部 Taubin 无缩水曲率平滑（柔化肌肉起伏）与反向锐化（突出肌腹棱角），严格避开头/手/脚/裆部
 * - 骨骼严禁跟随 weight 体脂与 muscleTone 肌量
 * - 脏腑在 weight 维度按解剖三档规则独立响应（支持 sx/sy）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEFAULT_SRC_DIR = path.join(ROOT, 'assets-src');
const DEFAULT_OUT_DIR = path.join(ROOT, 'packages/body-atlas-assets');

const NUM_RE = /-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi;
const QUANTIZE_SCALE = 0.1;

export function extractPathCoords(dStr) {
  if (!dStr) return [];
  const matches = dStr.match(NUM_RE);
  if (!matches) return [];
  return matches.map(Number);
}

// ── Pure JS Regularized Thin-Plate Spline (TPS) Solver ──
function tpsBasis(r2) {
  return r2 > 1e-12 ? r2 * Math.log(r2) * 0.5 : 0;
}

function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let maxRow = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[maxRow][col])) maxRow = r;
    }
    [M[col], M[maxRow]] = [M[maxRow], M[col]];
    const pivot = M[col][col];
    if (Math.abs(pivot) < 1e-12) continue;
    for (let j = col; j <= n; j++) M[col][j] /= pivot;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (f === 0) continue;
      for (let j = col; j <= n; j++) M[r][j] -= f * M[col][j];
    }
  }
  return M.map((row) => row[n]);
}

function buildDisplacementTPS(landmarks, cx, targetKey, lambda = 12.0, scaleMultiplier = 1.0) {
  const src = [];
  const disp = [];

  for (const lm of landmarks) {
    const [x, y] = lm.pt;
    const raw = lm.d?.[targetKey] || [0, 0];
    const dx = raw[0] * scaleMultiplier;
    const dy = raw[1] * scaleMultiplier;

    src.push([x, y]);
    disp.push([dx, dy]);

    if (!lm.center) {
      const mx = 2 * cx - x;
      src.push([mx, y]);
      disp.push([-dx, dy]);
    }
  }

  const n = src.length;
  const m = n + 3;
  const A = Array.from({ length: m }, () => new Array(m).fill(0));
  const bx = new Array(m).fill(0);
  const by = new Array(m).fill(0);

  for (let i = 0; i < n; i++) {
    A[i][i] = lambda;
    for (let j = i + 1; j < n; j++) {
      const dx = src[i][0] - src[j][0];
      const dy = src[i][1] - src[j][1];
      const v = tpsBasis(dx * dx + dy * dy);
      A[i][j] = v;
      A[j][i] = v;
    }
    A[i][n] = 1;
    A[n][i] = 1;
    A[i][n + 1] = src[i][0];
    A[n + 1][i] = src[i][0];
    A[i][n + 2] = src[i][1];
    A[n + 2][i] = src[i][1];
    bx[i] = disp[i][0];
    by[i] = disp[i][1];
  }

  const wx = solveLinearSystem(A, bx);
  const wy = solveLinearSystem(A, by);
  const srcX = Float64Array.from(src, (p) => p[0]);
  const srcY = Float64Array.from(src, (p) => p[1]);
  const wX = Float64Array.from(wx);
  const wY = Float64Array.from(wy);

  return (x, y) => {
    let dx = wX[n] + wX[n + 1] * x + wX[n + 2] * y;
    let dy = wY[n] + wY[n + 1] * x + wY[n + 2] * y;
    for (let i = 0; i < n; i++) {
      const rx = x - srcX[i];
      const ry = y - srcY[i];
      const r2 = rx * rx + ry * ry;
      if (r2 > 1e-12) {
        const k = r2 * Math.log(r2) * 0.5;
        dx += wX[i] * k;
        dy += wY[i] * k;
      }
    }
    return [dx, dy];
  };
}

function quantizeIntTenths(val) {
  if (!Number.isFinite(val) || Math.abs(val) < 0.1) return 0;
  return Math.round(val / QUANTIZE_SCALE);
}

function quantizeFloat1(val) {
  if (!Number.isFinite(val) || Math.abs(val) < 0.1) return 0;
  return Math.round(val * 10) / 10;
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * 计算 outerD 上每个点是否属于「可做肌肉边缘柔和/锐化」的区域权重 (0~1)
 * 严格避开头、手掌、脚掌、腋窝极点与裆部
 */
function muscleContourMask(x, y, gCfg) {
  const cx = gCfg.cx;
  const ax = Math.abs(x - cx);
  // 头部与颈顶：0
  if (y < gCfg.headYMax) return 0;
  const headFade = smoothstep(gCfg.headYMax, gCfg.headYMax + 26, y);
  // 脚掌与脚踝下方：0
  if (y > gCfg.footMinY) return 0;
  const footFade = 1 - smoothstep(gCfg.footMinY - 30, gCfg.footMinY, y);
  // 手掌区域：0
  const handAbsX = gCfg.handMaskAbsX ?? 140;
  let handFade = 1;
  if (y > 375 && y < 515 && ax > handAbsX - 18) {
    handFade = 1 - smoothstep(handAbsX - 18, handAbsX + 12, ax);
  }
  // 裆部中线附近：0（防双腿内侧穿插）
  let crotchFade = 1;
  if (y > 395 && y < 465 && ax < 28) {
    crotchFade = smoothstep(14, 28, ax);
  }
  return headFade * footFade * handFade * crotchFade;
}

/**
 * 对闭合三次贝塞尔外轮廓 outerD 计算 Taubin 无缩水曲率平滑增量
 * 返回与 extractPathCoords(outerD) 等长的浮点 [dx0, dy0, ...] 增量数组
 */
function computeOuterCurvatureSmoothDeltas(outerD, gCfg, smoothCfg) {
  const coords = extractPathCoords(outerD);
  const nPairs = coords.length / 2;
  // outerD 为 M x0 y0 后接 k 个 C (cp1, cp2, anchor)
  // 锚点索引为 0, 3, 6, 9, ...（每 3 个点一个锚点）
  const anchorIndices = [];
  for (let p = 0; p < nPairs; p += 3) anchorIndices.push(p);
  const k = anchorIndices.length;
  if (k < 10) return new Float64Array(coords.length);

  const origX = new Float64Array(k);
  const origY = new Float64Array(k);
  const curX = new Float64Array(k);
  const curY = new Float64Array(k);
  const mask = new Float64Array(k);

  for (let i = 0; i < k; i++) {
    const idx = anchorIndices[i] * 2;
    origX[i] = curX[i] = coords[idx];
    origY[i] = curY[i] = coords[idx + 1];
    mask[i] = muscleContourMask(origX[i], origY[i], gCfg);
  }

  const iters = smoothCfg?.iterations ?? 12;
  const lam = smoothCfg?.lambda ?? 0.45;
  const mu = smoothCfg?.mu ?? -0.47;
  const tmpX = new Float64Array(k);
  const tmpY = new Float64Array(k);

  const step = (factor) => {
    for (let i = 0; i < k; i++) {
      const m = mask[i];
      if (m <= 1e-4) {
        tmpX[i] = curX[i];
        tmpY[i] = curY[i];
        continue;
      }
      const prev = (i - 1 + k) % k;
      const next = (i + 1) % k;
      const avgX = (curX[prev] + curX[next]) * 0.5;
      const avgY = (curY[prev] + curY[next]) * 0.5;
      tmpX[i] = curX[i] + factor * m * (avgX - curX[i]);
      tmpY[i] = curY[i] + factor * m * (avgY - curY[i]);
    }
    curX.set(tmpX);
    curY.set(tmpY);
  };

  for (let it = 0; it < iters; it++) {
    step(lam);
    step(mu);
  }

  // 将锚点位移平滑传播到相邻的两个贝塞尔控制柄（并限制最大单点偏移防折返）
  const out = new Float64Array(coords.length);
  const anchorDx = new Float64Array(k);
  const anchorDy = new Float64Array(k);
  for (let i = 0; i < k; i++) {
    const dx = Math.max(-7.5, Math.min(7.5, curX[i] - origX[i]));
    const dy = Math.max(-7.5, Math.min(7.5, curY[i] - origY[i]));
    anchorDx[i] = dx;
    anchorDy[i] = dy;
    const idx = anchorIndices[i] * 2;
    out[idx] = dx;
    out[idx + 1] = dy;
  }

  for (let i = 0; i < k; i++) {
    const next = (i + 1) % k;
    const pAnchor = anchorIndices[i];
    const cp1 = pAnchor + 1;
    const cp2 = pAnchor + 2;
    if (cp1 < nPairs) {
      out[cp1 * 2] = anchorDx[i] * 0.72 + anchorDx[next] * 0.28;
      out[cp1 * 2 + 1] = anchorDy[i] * 0.72 + anchorDy[next] * 0.28;
    }
    if (cp2 < nPairs) {
      out[cp2 * 2] = anchorDx[i] * 0.28 + anchorDx[next] * 0.72;
      out[cp2 * 2 + 1] = anchorDy[i] * 0.28 + anchorDy[next] * 0.72;
    }
  }
  return out;
}

function computePathDeltas(dStr, evalDisp, options = {}) {
  const coords = extractPathCoords(dStr);
  const deltas = new Array(coords.length).fill(0);
  const { pinCanvasBorder = false, extraFloatDeltas = null, extraScale = 1.0 } = options;
  let hasNonZero = false;

  for (let i = 0; i + 1 < coords.length; i += 2) {
    const x = coords[i];
    const y = coords[i + 1];
    let [dx, dy] = evalDisp(x, y);

    if (extraFloatDeltas && i + 1 < extraFloatDeltas.length) {
      dx += extraFloatDeltas[i] * extraScale;
      dy += extraFloatDeltas[i + 1] * extraScale;
    }

    if (pinCanvasBorder) {
      if (x <= 1 || x >= 559) dx = 0;
      if (y <= 1 || y >= 919) dy = 0;
    }

    const qx = quantizeIntTenths(dx);
    const qy = quantizeIntTenths(dy);
    if (qx !== 0 || qy !== 0) hasNonZero = true;
    deltas[i] = qx;
    deltas[i + 1] = qy;
  }
  return hasNonZero ? deltas : null;
}

function computeRigidPathDeltas(dStr, dx, dy, cx, cy, scale = 1.0) {
  const coords = extractPathCoords(dStr);
  const deltas = new Array(coords.length).fill(0);
  let hasNonZero = false;
  for (let i = 0; i + 1 < coords.length; i += 2) {
    const x = coords[i];
    const y = coords[i + 1];
    const qx = quantizeIntTenths(dx + (x - cx) * (scale - 1));
    const qy = quantizeIntTenths(dy + (y - cy) * (scale - 1));
    if (qx !== 0 || qy !== 0) hasNonZero = true;
    deltas[i] = qx;
    deltas[i + 1] = qy;
  }
  return hasNonZero ? deltas : null;
}

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

export function buildMorphTargets({
  srcDir = DEFAULT_SRC_DIR,
  outDir = DEFAULT_OUT_DIR,
  genders = ['male', 'female'],
} = {}) {
  const anchorsPath = path.join(srcDir, 'morph/anchors.json');
  if (!fs.existsSync(anchorsPath)) {
    throw new Error(`找不到体型地标配置: ${anchorsPath}`);
  }
  const anchorsCfg = JSON.parse(fs.readFileSync(anchorsPath, 'utf-8'));
  const axes = anchorsCfg.axes || ['height', 'weight', 'shoulder', 'hip', 'legRatio', 'muscleTone'];
  const fleshWeightPosFactor = anchorsCfg.fleshWeightPosFactor ?? 0.80;
  const lambda = anchorsCfg.tpsLambda ?? 12.0;
  const organWeightRules = anchorsCfg.organWeightRules || {};
  const smoothCfg = anchorsCfg.muscleToneSmoothing || {};

  const targetKeys = [];
  for (const ax of axes) {
    targetKeys.push(`${ax}_pos`, `${ax}_neg`);
  }

  const results = {};

  for (const gender of genders) {
    const gCfg = anchorsCfg.genders[gender];
    if (!gCfg) throw new Error(`anchors.json 缺少性别配置: ${gender}`);

    const baseData = readJsonSafe(path.join(outDir, `${gender}/base.json`));
    const skinData = readJsonSafe(path.join(outDir, `${gender}/skin.json`));
    const fleshData = readJsonSafe(path.join(outDir, `${gender}/flesh.json`));
    const skelData = readJsonSafe(path.join(outDir, `${gender}/skeleton.json`));
    const organsData = readJsonSafe(path.join(outDir, `${gender}/organs.json`));

    if (!baseData || !skinData || !fleshData || !skelData || !organsData) {
      throw new Error(`请先构建 ${gender} 基础图层，再构建 morph.json`);
    }

    // 预计算外轮廓局部曲率平滑向量（用于 muscleTone_neg 柔化与 muscleTone_pos 锐化）
    const outerSmoothVec = computeOuterCurvatureSmoothDeltas(baseData.outerD, gCfg, smoothCfg);

    const targets = {};

    for (const targetKey of targetKeys) {
      const isWeight = targetKey.startsWith('weight_');
      const isWeightPos = targetKey === 'weight_pos';
      const isMuscleTone = targetKey.startsWith('muscleTone_');
      const isSkeletonFrozen = isWeight || isMuscleTone;

      const surfaceField = buildDisplacementTPS(gCfg.landmarks, gCfg.cx, targetKey, lambda, 1.0);
      const fleshField = isWeightPos
        ? buildDisplacementTPS(gCfg.landmarks, gCfg.cx, targetKey, lambda, fleshWeightPosFactor)
        : surfaceField;
      const skeletonField = isSkeletonFrozen ? null : surfaceField;

      const [hx, hy] = gCfg.headCenter;
      const [hDx, hDy] = surfaceField(hx, hy);
      const headScale =
        targetKey === 'height_pos' ? 0.94 : targetKey === 'height_neg' ? 1.02 : 1.0;

      // outerD：muscleTone 叠加局部曲率平滑/锐化
      let outerExtra = null;
      let outerExtraScale = 0;
      if (targetKey === 'muscleTone_neg') {
        outerExtra = outerSmoothVec;
        outerExtraScale = smoothCfg.negBlend ?? 0.92;
      } else if (targetKey === 'muscleTone_pos') {
        outerExtra = outerSmoothVec;
        outerExtraScale = -(smoothCfg.posSharpen ?? 0.42);
      }

      const baseDeltas = {
        outerD: computePathDeltas(baseData.outerD, surfaceField, {
          extraFloatDeltas: outerExtra,
          extraScale: outerExtraScale,
        }),
        limbD: computePathDeltas(baseData.limbD, surfaceField),
        torsoD: computePathDeltas(baseData.torsoD, surfaceField),
      };

      const skinDeltas = {};
      for (const id of skinData.partOrder) {
        skinDeltas[id] = computePathDeltas(skinData.parts[id].d, surfaceField, { pinCanvasBorder: true });
      }
      const skinSeamDeltas = (skinData.seams || []).map((s) => computePathDeltas(s, surfaceField));

      const fleshDeltas = {};
      for (const id of fleshData.partOrder) {
        fleshDeltas[id] = computePathDeltas(fleshData.parts[id].d, fleshField);
      }

      // 骨骼严禁跟随 weight 体脂与 muscleTone 肌量
      let skeletonDeltas = null;
      if (!isSkeletonFrozen) {
        skeletonDeltas = {};
        for (const id of skelData.partOrder) {
          const bone = skelData.parts[id];
          if (id === 'skull') {
            skeletonDeltas[id] = {
              fillD: computeRigidPathDeltas(bone.fillD, hDx, hDy, hx, hy, headScale),
              inkD: computeRigidPathDeltas(bone.inkD, hDx, hDy, hx, hy, headScale),
            };
          } else if (id === 'right_hand_bone' || id === 'left_hand_bone' || id === 'right_foot_bone' || id === 'left_foot_bone') {
            const [bdx, bdy] = skeletonField(bone.cx, bone.cy);
            skeletonDeltas[id] = {
              fillD: computeRigidPathDeltas(bone.fillD, bdx, bdy, bone.cx, bone.cy, 1.0),
              inkD: computeRigidPathDeltas(bone.inkD, bdx, bdy, bone.cx, bone.cy, 1.0),
            };
          } else {
            skeletonDeltas[id] = {
              fillD: computePathDeltas(bone.fillD, skeletonField),
              inkD: computePathDeltas(bone.inkD, skeletonField),
            };
          }
        }
      }

      const organAnchors = {};
      const orgScale = gCfg.organScaleRules?.[targetKey] ?? 1.0;
      for (const id of organsData.zOrder) {
        const o = organsData.parts[id];
        if (isWeight) {
          const wRule = organWeightRules[id]?.[targetKey];
          organAnchors[id] = {
            dx: quantizeFloat1(wRule?.dx ?? 0),
            dy: quantizeFloat1(wRule?.dy ?? 0),
            sx: Number((wRule?.sx ?? 1.0).toFixed(3)),
            sy: Number((wRule?.sy ?? 1.0).toFixed(3)),
          };
        } else if (isMuscleTone) {
          organAnchors[id] = { dx: 0, dy: 0, sx: 1, sy: 1 };
        } else {
          const [odx, ody] = skeletonField(o.cx, o.cy);
          organAnchors[id] = {
            dx: quantizeFloat1(odx),
            dy: quantizeFloat1(ody),
            sx: Number(orgScale.toFixed(3)),
            sy: Number(orgScale.toFixed(3)),
          };
        }
      }

      const orificeOffset = {
        dx: isSkeletonFrozen ? 0 : quantizeFloat1(hDx),
        dy: isSkeletonFrozen ? 0 : quantizeFloat1(hDy),
        sx: Number(headScale.toFixed(3)),
        sy: Number(headScale.toFixed(3)),
      };

      const overridePath = path.join(srcDir, `morph/overrides/${gender}/${targetKey}.json`);
      const override = readJsonSafe(overridePath);

      targets[targetKey] = {
        base: override?.base ?? baseDeltas,
        skin: override?.skin ?? skinDeltas,
        skinSeams: override?.skinSeams ?? skinSeamDeltas,
        flesh: override?.flesh ?? fleshDeltas,
        skeleton: override?.skeleton !== undefined ? override.skeleton : skeletonDeltas,
        organAnchors: override?.organAnchors ?? organAnchors,
        orificeOffset: override?.orificeOffset ?? orificeOffset,
      };
    }

    const morphOut = {
      version: 'morph_v2',
      gender,
      quantizeScale: QUANTIZE_SCALE,
      axes,
      headCenter: gCfg.headCenter,
      floorY: gCfg.floorY,
      targets,
    };

    const outRelPath = `${gender}/morph.json`;
    const outFull = path.join(outDir, outRelPath);
    fs.mkdirSync(path.dirname(outFull), { recursive: true });
    const payload = JSON.stringify(morphOut);
    fs.writeFileSync(outFull, payload, 'utf-8');
    const bytes = Buffer.byteLength(payload, 'utf-8');

    results[gender] = {
      path: outRelPath,
      axes,
      targets: targetKeys,
      bytes,
    };
  }

  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const t0 = Date.now();
  const res = buildMorphTargets();
  const elapsed = Date.now() - t0;
  console.log(`[build:morph] 构建完成（${elapsed} ms）：`);
  for (const [g, info] of Object.entries(res)) {
    console.log(`  [${g}] ${info.path}: ${(info.bytes / 1024).toFixed(1)} KB (${info.targets.length} targets)`);
  }
}
