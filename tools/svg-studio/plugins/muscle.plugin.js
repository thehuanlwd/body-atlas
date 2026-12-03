/**
 * SVG Studio Plugin — 肌肉插件（muscle）
 * 统一接入组级 TPS / 晶格网，并保留全身肌肉对称 TPS 预设
 */

import { buildTPS, makeCenteredAffine, warpSvgPathD } from './warp.plugin.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const MUSCLE_DEFAULT_FOLDERS = [
  { id: 'mus_torso', label: '躯干肌群', parentId: null, expanded: true },
  { id: 'mus_arms', label: '上肢肌群', parentId: null, expanded: true },
  { id: 'mus_legs', label: '下肢肌群', parentId: null, expanded: true },
];

function regionToFolder(region) {
  if (region === 'arms') return 'mus_arms';
  if (region === 'legs') return 'mus_legs';
  return 'mus_torso';
}

function polysToPathD(polys) {
  return polys.map((poly) => 'M' + poly.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L') + 'Z').join('');
}

function estimateCentroid(polys) {
  let sx = 0, sy = 0, cnt = 0;
  polys.forEach((p) => p.forEach(([x, y]) => { sx += x; sy += y; cnt++; }));
  return cnt ? [Number((sx / cnt).toFixed(1)), Number((sy / cnt).toFixed(1))] : [280, 460];
}

export const musclePlugin = {
  id: 'muscle',
  name: '肌肉对齐与变形',
  badge: '肉',
  saveTarget: 'muscle',
  exportFilename: 'muscle_align_params_final.json',
  supportsWarp: true,
  hasGlobalTpsPreset: true,

  async load(store) {
    const [metaFile, polysFile, alignParams] = await Promise.all([
      fetch('../../assets-src/layers/flesh/muscle-meta.json').then((r) => r.json()),
      fetch('../../assets-src/layers/flesh/source-polys.json').then((r) => r.json()),
      fetch('../../assets-src/align/muscle_align_params_final.json').then((r) => r.json()),
    ]);
    this._metaFile = metaFile;
    this._polysFile = polysFile;
    this.applyExternalParams(store, alignParams);
  },

  applyExternalParams(store, params) {
    this.alignState = JSON.parse(JSON.stringify(params));
    for (const gender of ['male', 'female']) {
      store.setFolders(MUSCLE_DEFAULT_FOLDERS, gender);
      store.deformersByGender[gender].clear();
      const initLm = this._polysFile.initLandmarks[gender];
      if (!this.alignState.landmarks[gender]) this.alignState.landmarks[gender] = JSON.parse(JSON.stringify(initLm.regions));
      if (!this.alignState.tweaks) this.alignState.tweaks = { male: {}, female: {} };
      if (!this.alignState.tweaks[gender]) this.alignState.tweaks[gender] = {};

      const map = new Map();
      const order = [];
      const warpedMap = this._computeAllWarped(gender);

      for (const [mid, info] of Object.entries(warpedMap)) {
        const meta = this._metaFile.muscles[mid] || [mid, '#E8DAC4', 'torso'];
        const tw = this.alignState.tweaks[gender][mid] || { dy: 0, sx: 1, sy: 1 };
        const baseCx = info.cx, baseCy = info.cy;
        const tf = { tx: baseCx, ty: Number((baseCy + Number(tw.dy || 0)).toFixed(2)), sx: Number(tw.sx ?? 1), sy: Number(tw.sy ?? 1), r: 0 };
        order.push(mid);
        map.set(mid, {
          id: mid, label: meta[0] || mid, parentId: regionToFolder(meta[2]), visible: true, locked: false,
          transform: { ...tf }, initialTransform: { tx: baseCx, ty: baseCy, sx: 1, sy: 1, r: 0 },
          meta: { region: meta[2], fill: meta[1], baseCx, baseCy, d: info.d, customSvg: null, geometryModified: false },
        });
      }
      store.nodesByGender[gender] = map;
      store.orderByGender[gender] = order;
    }
  },

  getTpsRegions(gender) { const raw = this.alignState.landmarks[gender]; return raw?.regions || raw; },
  getDstCx(gender) { return this._polysFile.initLandmarks[gender].dst_cx; },

  _computeAllWarped(gender) {
    const srcCx = this._metaFile.srcCx, dstCx = this.getDstCx(gender), regions = this.getTpsRegions(gender);
    const tpsMap = {
      torso: buildTPS(regions.torso, srcCx, dstCx),
      arms: buildTPS(regions.arms, srcCx, dstCx),
      legs: buildTPS(regions.legs, srcCx, dstCx),
    };
    const out = {};
    for (const [mid, polys] of Object.entries(this._polysFile.sourcePolys[gender])) {
      const meta = this._metaFile.muscles[mid];
      const fn = tpsMap[meta[2]];
      const warpedPolys = polys.map((poly) => poly.map(([x, y]) => fn(x, y)));
      const [, cy] = estimateCentroid(warpedPolys);
      out[mid] = { d: polysToPathD(warpedPolys), cx: dstCx, cy };
    }
    const initLm = this._polysFile.initLandmarks[gender];
    const handPolys = initLm.nativeHandsPolys || null, footPolys = initLm.nativeFeetPolys || null;
    out.hands = { d: initLm.nativeHandsD, cx: dstCx, cy: handPolys ? estimateCentroid(handPolys)[1] : 455 };
    out.feet = { d: initLm.nativeFeetD, cx: dstCx, cy: footPolys ? estimateCentroid(footPolys)[1] : 848 };
    return out;
  },

  recomputeFromTps(store, gender = store.gender) {
    const warpedMap = this._computeAllWarped(gender);
    for (const n of store.getAllNodes(gender)) {
      const info = warpedMap[n.id];
      if (!info) continue;
      n.meta.d = info.d;
      const prevDy = n.transform.ty - n.meta.baseCy;
      n.meta.baseCx = info.cx; n.meta.baseCy = info.cy;
      n.transform.ty = Number((info.cy + prevDy).toFixed(2));
    }
  },

  snapshotPartGeom(node) { return { d: node.meta.d, geometryModified: node.meta.geometryModified }; },
  restorePartGeom(node, snap) {
    if (!snap) return;
    node.meta.d = snap.d;
    node.meta.geometryModified = Boolean(snap.geometryModified);
  },

  applyWorldWarp(node, baseSnap, worldFn) {
    const aff = makeCenteredAffine(
      node.meta.baseCx, node.meta.baseCy,
      node.transform.tx - node.meta.baseCx, node.transform.ty - node.meta.baseCy,
      node.transform.sx, node.transform.sy, node.transform.r
    );
    const mapPt = (x, y) => {
      const [wx, wy] = aff.toWorld(x, y);
      const [nx, ny] = worldFn(wx, wy);
      return aff.toLocal(nx, ny);
    };
    node.meta.d = warpSvgPathD(baseSnap.d, mapPt);
    node.meta.geometryModified = true;
  },

  exportBakedGeometry() { return null; },

  computeSvgTransform(node) {
    const { baseCx, baseCy } = node.meta;
    const { tx, ty, sx, sy, r } = node.transform;
    const dx = tx - baseCx, dy = ty - baseCy;
    return `translate(${dx.toFixed(2)}, ${dy.toFixed(2)}) translate(${baseCx.toFixed(2)}, ${baseCy.toFixed(2)}) rotate(${r.toFixed(2)}) scale(${sx.toFixed(4)}, ${sy.toFixed(4)}) translate(${(-baseCx).toFixed(2)}, ${(-baseCy).toFixed(2)})`;
  },

  getPartSvgMarkup(node) {
    if (node.meta.customSvg) return node.meta.customSvg;
    return `<path class="muscle-shape" d="${node.meta.d}" fill="${node.meta.fill}" stroke="#2C2825" stroke-width="0.9" stroke-opacity="0.65" />`;
  },

  createNodeElement(node) {
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', 'studio-node studio-muscle');
    g.dataset.id = node.id;
    g.setAttribute('transform', this.computeSvgTransform(node));
    g.innerHTML = this.getPartSvgMarkup(node);
    return g;
  },

  serializeParams(store) {
    const out = { version: 'muscle_align_v1', landmarks: JSON.parse(JSON.stringify(this.alignState.landmarks)), tweaks: { male: {}, female: {} } };
    for (const gender of ['male', 'female']) {
      for (const n of store.getAllNodes(gender)) {
        const dy = Number((n.transform.ty - n.meta.baseCy).toFixed(2));
        const sx = Number(n.transform.sx.toFixed(4)), sy = Number(n.transform.sy.toFixed(4));
        if (Math.abs(dy) > 0.05 || Math.abs(sx - 1) > 0.0005 || Math.abs(sy - 1) > 0.0005) {
          out.tweaks[gender][n.id] = { dy, sx, sy };
        }
      }
    }
    return out;
  },

  renderPluginPanel(container) {
    container.innerHTML = `<div style="font-size:11px;color:#686056;line-height:1.45;">支持按肌群文件夹或单块肌肉挂载 TPS/晶格网，同时保留原有全身肌肉对称 TPS 预设。</div>`;
  },
};
