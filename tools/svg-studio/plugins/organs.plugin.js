/**
 * SVG Studio Plugin — 脏腑插件（organs）
 * 提供统一的几何快照、世界坐标变形应用与烘焙写回独立 .svg 接口
 */

import { makeOrganAffine, warpSvgFragment } from './warp.plugin.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const ORGAN_LABELS = {
  shen: '双肾', pi: '脾', fei: '肺与气管', gan: '肝', dan: '胆', wei: '胃',
  xin: '心', xiaochang: '小肠', dachang: '大肠', yindao: '阴道', zigong: '子宫',
  yinnang: '阴囊', pangguang: '膀胱', yinjing: '阴茎',
};

const DEFAULT_FOLDERS = [
  { id: 'org_upper', label: '上焦脏腑', parentId: null, expanded: true },
  { id: 'org_mid', label: '中焦脏腑', parentId: null, expanded: true },
  { id: 'org_lower', label: '下焦与生殖', parentId: null, expanded: true },
];

function inferOrganParent(oid) {
  if (oid === 'fei' || oid === 'xin') return 'org_upper';
  if (oid === 'gan' || oid === 'dan' || oid === 'wei' || oid === 'pi') return 'org_mid';
  return 'org_lower';
}

export const organsPlugin = {
  id: 'organs',
  name: '脏腑对齐',
  badge: '脏',
  saveTarget: 'organs',
  exportFilename: 'organ_align_params.json',
  supportsWarp: true,

  async load(store) {
    const [meta, alignParams] = await Promise.all([
      fetch('../../assets-src/layers/organs/meta.json').then((r) => r.json()),
      fetch('../../assets-src/align/organ_align_params.json').then((r) => r.json()),
    ]);
    this._meta = meta;
    this._svgs = {};
    this._lastRawParams = alignParams;
    await Promise.all(
      Object.keys(meta.organs).map(async (oid) => {
        const txt = await fetch(`../../assets-src/layers/organs/${oid}.svg`).then((r) => r.text());
        const m = txt.match(/<svg\b[^>]*>([\s\S]*?)<\/svg>/i);
        this._svgs[oid] = m ? m[1].trim() : '';
      })
    );
    this.applyExternalParams(store, alignParams);
  },

  applyExternalParams(store, params) {
    this._lastRawParams = JSON.parse(JSON.stringify(params));
    const zOrder = this._meta.zOrder;
    for (const gender of ['male', 'female']) {
      store.setFolders(DEFAULT_FOLDERS, gender);
      store.deformersByGender[gender].clear();
      const map = new Map();
      const order = [];
      const gParams = params?.[gender] || {};
      for (const oid of zOrder) {
        const m = this._meta.organs[oid];
        if (!m || (m.gender !== 'both' && m.gender !== gender)) continue;
        const p = gParams[oid] || { x: 240, y: 240, sx: 0.35, sy: 0.35, r: 0 };
        const tx = Number((p.x + (m.vbW * p.sx) / 2).toFixed(2));
        const ty = Number((p.y + (m.vbH * p.sy) / 2).toFixed(2));
        const tf = { tx, ty, sx: Number(p.sx), sy: Number(p.sy), r: Number(p.r || 0) };
        order.push(oid);
        map.set(oid, {
          id: oid, label: ORGAN_LABELS[oid] || oid, parentId: inferOrganParent(oid), visible: true, locked: false,
          transform: { ...tf }, initialTransform: { ...tf },
          meta: { vbW: m.vbW, vbH: m.vbH, genderScope: m.gender, origSvg: this._svgs[oid], svg: this._svgs[oid], customSvg: null, geometryModified: false },
        });
      }
      store.nodesByGender[gender] = map;
      store.orderByGender[gender] = order;
    }
  },

  snapshotPartGeom(node) {
    return { svg: node.meta.customSvg || node.meta.svg, geometryModified: node.meta.geometryModified };
  },

  restorePartGeom(node, snap) {
    if (!snap) return;
    node.meta.svg = snap.svg;
    node.meta.customSvg = null;
    node.meta.geometryModified = Boolean(snap.geometryModified);
  },

  applyWorldWarp(node, baseSnap, worldFn) {
    const aff = makeOrganAffine(
      node.transform.tx, node.transform.ty, node.meta.vbW, node.meta.vbH,
      node.transform.sx, node.transform.sy, node.transform.r
    );
    const mapPt = (x, y) => {
      const [wx, wy] = aff.toWorld(x, y);
      const [nx, ny] = worldFn(wx, wy);
      return aff.toLocal(nx, ny);
    };
    node.meta.svg = warpSvgFragment(baseSnap.svg, mapPt);
    node.meta.customSvg = null;
    node.meta.geometryModified = true;
  },

  exportBakedGeometry(store) {
    const organs = {};
    let count = 0;
    for (const gender of ['male', 'female']) {
      for (const n of store.getAllNodes(gender)) {
        const cur = n.meta.customSvg || n.meta.svg;
        if (cur !== n.meta.origSvg) {
          organs[n.id] = cur;
          count++;
        }
      }
    }
    return count > 0 ? { organs } : null;
  },

  computeSvgTransform(node) {
    const { vbW, vbH } = node.meta;
    const { tx, ty, sx, sy, r } = node.transform;
    const x = tx - (vbW * sx) / 2, y = ty - (vbH * sy) / 2;
    const halfW = vbW / 2, halfH = vbH / 2;
    return `translate(${x.toFixed(2)}, ${y.toFixed(2)}) translate(${(halfW * sx).toFixed(2)}, ${(halfH * sy).toFixed(2)}) rotate(${r.toFixed(2)}) translate(${(-halfW * sx).toFixed(2)}, ${(-halfH * sy).toFixed(2)}) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
  },

  getPartSvgMarkup(node) { return node.meta.customSvg || node.meta.svg; },

  createNodeElement(node) {
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', 'studio-node studio-organ');
    g.dataset.id = node.id;
    g.setAttribute('transform', this.computeSvgTransform(node));
    g.innerHTML = this.getPartSvgMarkup(node);
    return g;
  },

  serializeParams(store) {
    const out = JSON.parse(JSON.stringify(this._lastRawParams || { male: {}, female: {} }));
    for (const gender of ['male', 'female']) {
      if (!out[gender]) out[gender] = {};
      for (const n of store.getAllNodes(gender)) {
        const { vbW, vbH } = n.meta;
        const { tx, ty, sx, sy, r } = n.transform;
        out[gender][n.id] = {
          x: Number((tx - (vbW * sx) / 2).toFixed(2)),
          y: Number((ty - (vbH * sy) / 2).toFixed(2)),
          sx: Number(sx.toFixed(4)), sy: Number(sy.toFixed(4)), r: Number(r.toFixed(2)),
        };
      }
    }
    return out;
  },

  renderPluginPanel(container) {
    container.innerHTML = `<div style="font-size:11px;color:#686056;line-height:1.45;">支持按三焦文件夹或单脏腑挂载 TPS 锚点 / M×N 晶格网，保存时自动备份并写回独立 .svg。</div>`;
  },
};
