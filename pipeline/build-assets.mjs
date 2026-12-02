#!/usr/bin/env node
/**
 * 自动化 SVG 资产构建流水线
 *
 * 输入：assets-src/（原始手绘 SVG、双性别基础几何、对齐参数 JSON、体型地标 anchors.json）
 * 输出：packages/body-atlas-assets/（按性别、按图层拆分的纯净 Web 运行时数据包 + morph.json + manifest.json）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMorphTargets } from './build-morph-targets.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'assets-src');
const OUT_DIR = path.join(ROOT, 'packages/body-atlas-assets');

const GENDERS = ['male', 'female'];

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function readJson(relPath) {
  const full = path.join(SRC_DIR, relPath);
  return JSON.parse(fs.readFileSync(full, 'utf-8'));
}

function readOptionalJson(relPath) {
  const full = path.join(SRC_DIR, relPath);
  if (!fs.existsSync(full)) return null;
  return JSON.parse(fs.readFileSync(full, 'utf-8'));
}

function writeJson(outRelPath, data) {
  const full = path.join(OUT_DIR, outRelPath);
  ensureDir(path.dirname(full));
  const payload = JSON.stringify(data);
  fs.writeFileSync(full, payload, 'utf-8');
  return Buffer.byteLength(payload, 'utf-8');
}

function compactSvg(svgText) {
  return svgText
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/>\s+</g, '><')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// ── Pure JS Thin-Plate Spline (TPS) Solver ──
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

function buildTPS(pairs, srcCx, dstCx) {
  const src = [];
  const dst = [];
  pairs.forEach((p) => {
    src.push(p.src);
    dst.push(p.dst);
    if (!p.center) {
      src.push([2 * srcCx - p.src[0], p.src[1]]);
      dst.push([2 * dstCx - p.dst[0], p.dst[1]]);
    }
  });
  const n = src.length;
  const m = n + 3;
  const A = Array.from({ length: m }, () => new Array(m).fill(0));
  const bx = new Array(m).fill(0);
  const by = new Array(m).fill(0);
  for (let i = 0; i < n; i++) {
    A[i][i] = 0.1;
    for (let j = i + 1; j < n; j++) {
      const dx = src[i][0] - src[j][0];
      const dy = src[i][1] - src[j][1];
      const v = tpsBasis(dx * dx + dy * dy);
      A[i][j] = v;
      A[j][i] = v;
    }
    A[i][n] = 1; A[n][i] = 1;
    A[i][n + 1] = src[i][0]; A[n + 1][i] = src[i][0];
    A[i][n + 2] = src[i][1]; A[n + 2][i] = src[i][1];
    bx[i] = dst[i][0];
    by[i] = dst[i][1];
  }
  const wx = solveLinearSystem(A, bx);
  const wy = solveLinearSystem(A, by);
  return (x, y) => {
    let ox = wx[n] + wx[n + 1] * x + wx[n + 2] * y;
    let oy = wy[n] + wy[n + 1] * x + wy[n + 2] * y;
    for (let i = 0; i < n; i++) {
      const dx = x - src[i][0];
      const dy = y - src[i][1];
      const k = tpsBasis(dx * dx + dy * dy);
      ox += wx[i] * k;
      oy += wy[i] * k;
    }
    return [ox, oy];
  };
}

function estimatePathCentroid(dStr) {
  const nums = dStr.match(/-?\d+(?:\.\d+)?/g);
  if (!nums || nums.length < 2) return [280, 460];
  let sx = 0;
  let sy = 0;
  let cnt = 0;
  for (let i = 0; i + 1 < nums.length; i += 2) {
    sx += Number(nums[i]);
    sy += Number(nums[i + 1]);
    cnt++;
  }
  return [Number((sx / cnt).toFixed(1)), Number((sy / cnt).toFixed(1))];
}

function buildBoneTransform(cx, cy, align) {
  if (!align) return '';
  const dx = Number(align.dx || 0);
  const dy = Number(align.dy || 0);
  const sx = Number(align.sx ?? 1);
  const sy = Number(align.sy ?? 1);
  const r = Number(align.r || 0);
  const isIdentity =
    Math.abs(dx) < 1e-4 &&
    Math.abs(dy) < 1e-4 &&
    Math.abs(sx - 1) < 1e-4 &&
    Math.abs(sy - 1) < 1e-4 &&
    Math.abs(r) < 1e-4;
  if (isIdentity) return '';
  return `translate(${dx.toFixed(2)}, ${dy.toFixed(2)}) translate(${cx.toFixed(2)}, ${cy.toFixed(2)}) rotate(${r.toFixed(2)}) scale(${sx.toFixed(4)}, ${sy.toFixed(4)}) translate(${(-cx).toFixed(2)}, ${(-cy).toFixed(2)})`;
}

function bakeFleshLayer(gender, muscleMetaFile, sourcePolysFile, alignParams, warpedRef) {
  const srcCx = muscleMetaFile.srcCx;
  const metaMap = muscleMetaFile.muscles;
  const initLm = sourcePolysFile.initLandmarks[gender];
  const rawLm = alignParams.landmarks?.[gender];
  const regions = rawLm?.regions || rawLm || initLm.regions;
  const gTweaks = alignParams.tweaks?.[gender] || {};
  const dstCx = rawLm?.dst_cx ?? initLm.dst_cx;

  const tpsMap = {
    torso: buildTPS(regions.torso, srcCx, dstCx),
    arms: buildTPS(regions.arms, srcCx, dstCx),
    legs: buildTPS(regions.legs, srcCx, dstCx),
  };

  const parts = {};
  const polysByMid = sourcePolysFile.sourcePolys[gender];

  for (const [mid, polys] of Object.entries(polysByMid)) {
    const meta = metaMap[mid];
    const fn = tpsMap[meta[2]];
    const tw = gTweaks[mid] || { dy: 0, sx: 1, sy: 1 };
    const warpedPolys = polys.map((poly) => poly.map(([x, y]) => fn(x, y)));

    let sxSum = 0;
    let sySum = 0;
    let cnt = 0;
    warpedPolys.forEach((p) =>
      p.forEach(([x, y]) => {
        sxSum += x;
        sySum += y;
        cnt++;
      })
    );
    const baseCy = cnt ? sySum / cnt : 460;
    const baseCx = dstCx;

    let finalSx = 0;
    let finalSy = 0;
    const dParts = warpedPolys.map((poly) => {
      const pts = poly.map(([x, y]) => {
        const nx = baseCx + (x - baseCx) * tw.sx;
        const ny = baseCy + (y - baseCy) * tw.sy + tw.dy;
        finalSx += nx;
        finalSy += ny;
        return `${nx.toFixed(1)} ${ny.toFixed(1)}`;
      });
      return 'M' + pts[0] + 'L' + pts.slice(1).join('L') + 'Z';
    });

    parts[mid] = {
      id: mid,
      region: meta[2],
      defaultFill: meta[1],
      d: dParts.join(''),
      cx: Number((cnt ? finalSx / cnt : baseCx).toFixed(1)),
      cy: Number((cnt ? finalSy / cnt : baseCy).toFixed(1)),
    };
  }

  for (const [nativeId, field] of [
    ['hands', 'nativeHandsD'],
    ['feet', 'nativeFeetD'],
  ]) {
    const d = rawLm?.[field] || initLm?.[field] || warpedRef?.[gender]?.[nativeId]?.d || '';
    const refPart = warpedRef?.[gender]?.[nativeId];
    const [cx, cy] = refPart ? [refPart.cx, refPart.cy] : estimatePathCentroid(d);
    const meta = metaMap[nativeId] || [nativeId, '#E6D6C1', 'arms'];
    parts[nativeId] = {
      id: nativeId,
      region: meta[2],
      defaultFill: meta[1],
      d,
      cx,
      cy,
    };
  }

  return {
    layer: 'flesh',
    gender,
    partOrder: Object.keys(parts),
    parts,
  };
}

function buildOrgansLayer(gender, organMetaFile, organAlignParams) {
  const genderParams = organAlignParams[gender] || organAlignParams.male;
  const zOrder = organMetaFile.zOrder;
  const parts = {};
  const activeOrder = [];

  for (const organId of zOrder) {
    const meta = organMetaFile.organs[organId];
    if (!meta) continue;
    if (meta.gender !== 'both' && meta.gender !== gender) continue;

    const svgFilePath = path.join(SRC_DIR, `layers/organs/${organId}.svg`);
    if (!fs.existsSync(svgFilePath)) {
      throw new Error(`缺少脏腑源 SVG 文件: ${svgFilePath}`);
    }
    const rawSvg = fs.readFileSync(svgFilePath, 'utf-8');
    const innerMatch = rawSvg.match(/<svg\b[^>]*>([\s\S]*?)<\/svg>/i);
    if (!innerMatch) {
      throw new Error(`脏腑 SVG 格式无效: ${svgFilePath}`);
    }
    const svgFragment = compactSvg(innerMatch[1]);
    const t = genderParams[organId];
    if (!t) {
      throw new Error(`缺少 ${gender}.${organId} 的对齐参数`);
    }

    const halfW = meta.vbW / 2;
    const halfH = meta.vbH / 2;
    const transform = `translate(${t.x.toFixed(2)}, ${t.y.toFixed(2)}) translate(${(halfW * t.sx).toFixed(2)}, ${(halfH * t.sy).toFixed(2)}) rotate(${t.r}) translate(${(-halfW * t.sx).toFixed(2)}, ${(-halfH * t.sy).toFixed(2)}) scale(${t.sx.toFixed(4)}, ${t.sy.toFixed(4)})`;

    activeOrder.push(organId);
    parts[organId] = {
      id: organId,
      genderScope: meta.gender,
      vbW: meta.vbW,
      vbH: meta.vbH,
      align: t,
      transform,
      cx: Number((t.x + (meta.vbW * t.sx) / 2).toFixed(1)),
      cy: Number((t.y + (meta.vbH * t.sy) / 2).toFixed(1)),
      svg: svgFragment,
    };
  }

  return {
    layer: 'organs',
    gender,
    zOrder: activeOrder,
    parts,
  };
}

function main() {
  const t0 = Date.now();
  ensureDir(OUT_DIR);

  const rawDefs = fs.readFileSync(path.join(SRC_DIR, 'shared/defs.svg'), 'utf-8');
  const compactDefs = compactSvg(rawDefs);
  const defsOutPath = path.join(OUT_DIR, 'shared/defs.svg');
  ensureDir(path.dirname(defsOutPath));
  fs.writeFileSync(defsOutPath, compactDefs, 'utf-8');
  const defsBytes = Buffer.byteLength(compactDefs, 'utf-8');

  const muscleMetaFile = readJson('layers/flesh/muscle-meta.json');
  const sourcePolysFile = readJson('layers/flesh/source-polys.json');
  const muscleAlignParams = readJson('align/muscle_align_params_final.json');
  const warpedRef = readOptionalJson('layers/flesh/warped-reference.json');
  const organMetaFile = readJson('layers/organs/meta.json');
  const organAlignParams = readJson('align/organ_align_params.json');
  const skeletonAlignParams = readOptionalJson('align/skeleton_align_params.json');

  let viewBox = '0 0 560 920';
  const manifest = {
    schemaVersion: '1.0.0',
    viewBox,
    genders: GENDERS,
    shared: {
      defs: {
        path: 'shared/defs.svg',
        bytes: defsBytes,
      },
    },
    assets: {},
  };

  let totalBytes = defsBytes;

  for (const gender of GENDERS) {
    manifest.assets[gender] = {};

    const bodySrc = readJson(`body/${gender}.json`);
    viewBox = bodySrc.viewBox || viewBox;
    manifest.viewBox = viewBox;
    const baseOut = {
      layer: 'base',
      gender,
      viewBox,
      outerD: bodySrc.outerD,
      limbD: bodySrc.limbD,
      torsoD: bodySrc.torsoD,
      sanjiao: bodySrc.sanjiao,
    };
    const baseBytes = writeJson(`${gender}/base.json`, baseOut);
    manifest.assets[gender].base = { path: `${gender}/base.json`, bytes: baseBytes };
    totalBytes += baseBytes;

    const skinSrc = readJson(`layers/skin/${gender}.json`);
    const skinParts = {};
    for (const [zid, d] of Object.entries(skinSrc.zones)) {
      const c = skinSrc.centers?.[zid] || [280, 460];
      skinParts[zid] = { id: zid, d, cx: c[0], cy: c[1] };
    }
    const skinOut = {
      layer: 'skin',
      gender,
      partOrder: Object.keys(skinParts),
      seams: skinSrc.seams || [],
      parts: skinParts,
    };
    const skinBytes = writeJson(`${gender}/skin.json`, skinOut);
    manifest.assets[gender].skin = {
      path: `${gender}/skin.json`,
      partCount: skinOut.partOrder.length,
      partIds: skinOut.partOrder,
      bytes: skinBytes,
    };
    totalBytes += skinBytes;

    const fleshOut = bakeFleshLayer(gender, muscleMetaFile, sourcePolysFile, muscleAlignParams, warpedRef);
    const fleshBytes = writeJson(`${gender}/flesh.json`, fleshOut);
    manifest.assets[gender].flesh = {
      path: `${gender}/flesh.json`,
      partCount: fleshOut.partOrder.length,
      partIds: fleshOut.partOrder,
      bytes: fleshBytes,
    };
    totalBytes += fleshBytes;

    const skelSrc = readJson(`layers/skeleton/${gender}.json`);
    const gSkelAlign = skeletonAlignParams?.[gender] || {};
    const skelParts = {};
    for (const [bid, b] of Object.entries(skelSrc.bones)) {
      const align = gSkelAlign[bid] || null;
      const transform = buildBoneTransform(b.cx, b.cy, align);
      const dx = Number(align?.dx || 0);
      const dy = Number(align?.dy || 0);
      skelParts[bid] = {
        id: bid,
        fillD: b.fillD,
        inkD: b.inkD,
        cx: Number((b.cx + dx).toFixed(1)),
        cy: Number((b.cy + dy).toFixed(1)),
        ...(transform ? { transform } : {}),
      };
    }
    const skelOut = {
      layer: 'skeleton',
      gender,
      partOrder: Object.keys(skelParts),
      parts: skelParts,
    };
    const skelBytes = writeJson(`${gender}/skeleton.json`, skelOut);
    manifest.assets[gender].skeleton = {
      path: `${gender}/skeleton.json`,
      partCount: skelOut.partOrder.length,
      partIds: skelOut.partOrder,
      bytes: skelBytes,
    };
    totalBytes += skelBytes;

    const organsOut = buildOrgansLayer(gender, organMetaFile, organAlignParams);
    const organsBytes = writeJson(`${gender}/organs.json`, organsOut);
    manifest.assets[gender].organs = {
      path: `${gender}/organs.json`,
      partCount: organsOut.zOrder.length,
      partIds: organsOut.zOrder,
      bytes: organsBytes,
    };
    totalBytes += organsBytes;

    const orifSrc = readJson(`layers/orifices/${gender}.json`);
    const orifParts = {};
    for (const [oid, o] of Object.entries(orifSrc.orifices)) {
      orifParts[oid] = { id: oid, hitD: o.hitD, inkD: o.inkD, cx: o.cx, cy: o.cy };
    }
    const orifOut = {
      layer: 'orifices',
      gender,
      partOrder: Object.keys(orifParts),
      parts: orifParts,
    };
    const orifBytes = writeJson(`${gender}/orifices.json`, orifOut);
    manifest.assets[gender].orifices = {
      path: `${gender}/orifices.json`,
      partCount: orifOut.partOrder.length,
      partIds: orifOut.partOrder,
      bytes: orifBytes,
    };
    totalBytes += orifBytes;
  }

  // 构建 2D 参数化体型 Blendshape 增量包（若存在 anchors.json）
  if (fs.existsSync(path.join(SRC_DIR, 'morph/anchors.json'))) {
    const morphInfo = buildMorphTargets({ srcDir: SRC_DIR, outDir: OUT_DIR, genders: GENDERS });
    for (const gender of GENDERS) {
      manifest.assets[gender].morph = morphInfo[gender];
      totalBytes += morphInfo[gender].bytes;
    }
  }

  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf-8');

  const elapsed = Date.now() - t0;
  console.log(`[build:assets] 构建完成（${elapsed} ms），总产出 ${(totalBytes / 1024).toFixed(1)} KB：`);
  for (const gender of GENDERS) {
    const summary = Object.entries(manifest.assets[gender])
      .map(([k, v]) => `${k}:${(v.bytes / 1024).toFixed(1)}KB${v.partCount ? `(${v.partCount})` : v.targets ? `(${v.targets.length}t)` : ''}`)
      .join(' | ');
    console.log(`  [${gender}] ${summary}`);
  }
}

main();
