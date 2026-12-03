/**
 * SVG Studio Plugin — 骨骼插件（skeleton）
 * 提供统一的几何快照、世界坐标变形应用与烘焙几何导出接口
 */

import { makeCenteredAffine, warpSvgPathD } from './warp.plugin.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const BONE_LABELS = {
  skull: '颅骨', cervical: '颈椎', scapula: '肩胛骨', sternum_ribs: '胸骨与肋骨', lumbar: '腰椎', pelvis: '骨盆',
  right_upper_arm_bone: '右上臂骨', left_upper_arm_bone: '左上臂骨',
  right_forearm_bone: '右前臂骨', left_forearm_bone: '左前臂骨',
  right_hand_bone: '右手骨', left_hand_bone: '左手骨',
  right_thigh_bone: '右大腿骨', left_thigh_bone: '左大腿骨',
  right_lower_leg_bone: '右小腿骨', left_lower_leg_bone: '左小腿骨',
  right_foot_bone: '右足骨', left_foot_bone: '左足骨',
};

const DEFAULT_FOLDERS = [
  { id: 'skel_axial', label: '中轴骨骼', parentId: null, expanded: true },
  { id: 'skel_arms', label: '上肢骨骼', parentId: null, expanded: true },
  { id: 'skel_left_arm', label: '左臂', parentId: 'skel_arms', expanded: true },
  { id: 'skel_right_arm', label: '右臂', parentId: 'skel_arms', expanded: true },
  { id: 'skel_legs', label: '下肢骨骼', parentId: null, expanded: true },
  { id: 'skel_left_leg', label: '左腿', parentId: 'skel_legs', expanded: true },
  { id: 'skel_right_leg', label: '右腿', parentId: 'skel_legs', expanded: true },
];

function inferBoneParent(id) {
  if (id.startsWith('left_') && (id.includes('arm') || id.includes('hand'))) return 'skel_left_arm';
  if (id.startsWith('right_') && (id.includes('arm') || id.includes('hand'))) return 'skel_right_arm';
  if (id.startsWith('left_')) return 'skel_left_leg';
  if (id.startsWith('right_')) return 'skel_right_leg';
  return 'skel_axial';
}

const MIRROR_MAP = {
  left_upper_arm_bone: 'right_upper_arm_bone', right_upper_arm_bone: 'left_upper_arm_bone',
  left_forearm_bone: 'right_forearm_bone', right_forearm_bone: 'left_forearm_bone',
  left_hand_bone: 'right_hand_bone', right_hand_bone: 'left_hand_bone',
  left_thigh_bone: 'right_thigh_bone', right_thigh_bone: 'left_thigh_bone',
  left_lower_leg_bone: 'right_lower_leg_bone', right_lower_leg_bone: 'left_lower_leg_bone',
  left_foot_bone: 'right_foot_bone', right_foot_bone: 'left_foot_bone',
};

export const skeletonPlugin = {
  id: 'skeleton',
  name: '骨骼对齐',
  badge: '骨',
  saveTarget: 'skeleton',
  exportFilename: 'skeleton_align_params.json',
  mirrorEnabled: true,
  supportsWarp: true,

  async load(store) {
    const [mSkel, fSkel, alignParams] = await Promise.all([
      fetch('../../assets-src/layers/skeleton/male.json').then((r) => r.json()),
      fetch('../../assets-src/layers/skeleton/female.json').then((r) => r.json()),
      fetch('../../assets-src/align/skeleton_align_params.json').then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    this._raw = { male: mSkel.bones, female: fSkel.bones };
    this.applyExternalParams(store, alignParams || { version: 'skeleton_align_v1', male: {}, female: {} });
  },

  applyExternalParams(store, params) {
    for (const gender of ['male', 'female']) {
      store.setFolders(DEFAULT_FOLDERS, gender);
      store.deformersByGender[gender].clear();
      const map = new Map();
      const order = [];
      const bones = this._raw[gender];
      const gParams = params?.[gender] || {};
      for (const [id, b] of Object.entries(bones)) {
        const p = gParams[id] || { dx: 0, dy: 0, sx: 1, sy: 1, r: 0 };
        const tf = {
          tx: Number((b.cx + Number(p.dx || 0)).toFixed(2)),
          ty: Number((b.cy + Number(p.dy || 0)).toFixed(2)),
          sx: Number(p.sx ?? 1), sy: Number(p.sy ?? 1), r: Number(p.r || 0),
        };
        order.push(id);
        map.set(id, {
          id, label: BONE_LABELS[id] || id, parentId: inferBoneParent(id), visible: true, locked: false,
          transform: { ...tf }, initialTransform: { tx: b.cx, ty: b.cy, sx: 1, sy: 1, r: 0 },
          meta: { baseCx: b.cx, baseCy: b.cy, origFillD: b.fillD, origInkD: b.inkD, fillD: b.fillD, inkD: b.inkD, customSvg: null, geometryModified: false },
        });
      }
      store.nodesByGender[gender] = map;
      store.orderByGender[gender] = order;
    }
  },

  snapshotPartGeom(node) {
    return { fillD: node.meta.fillD, inkD: node.meta.inkD, geometryModified: node.meta.geometryModified };
  },

  restorePartGeom(node, snap) {
    if (!snap) return;
    node.meta.fillD = snap.fillD;
    node.meta.inkD = snap.inkD;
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
    node.meta.fillD = warpSvgPathD(baseSnap.fillD, mapPt);
    node.meta.inkD = warpSvgPathD(baseSnap.inkD, mapPt);
    node.meta.geometryModified = true;
  },

  exportBakedGeometry(store) {
    const out = { male: {}, female: {} };
    let count = 0;
    for (const gender of ['male', 'female']) {
      for (const n of store.getAllNodes(gender)) {
        if (n.meta.fillD !== n.meta.origFillD || n.meta.inkD !== n.meta.origInkD) {
          out[gender][n.id] = { fillD: n.meta.fillD, inkD: n.meta.inkD };
          count++;
        }
      }
    }
    return count > 0 ? out : null;
  },

  computeSvgTransform(node) {
    const { baseCx, baseCy } = node.meta;
    const { tx, ty, sx, sy, r } = node.transform;
    const dx = tx - baseCx, dy = ty - baseCy;
    return `translate(${dx.toFixed(2)}, ${dy.toFixed(2)}) translate(${baseCx.toFixed(2)}, ${baseCy.toFixed(2)}) rotate(${r.toFixed(2)}) scale(${sx.toFixed(4)}, ${sy.toFixed(4)}) translate(${(-baseCx).toFixed(2)}, ${(-baseCy).toFixed(2)})`;
  },

  getPartSvgMarkup(node) {
    if (node.meta.customSvg) return node.meta.customSvg;
    return `<path class="bone-fill" d="${node.meta.fillD}" />\n<path class="bone-ink" d="${node.meta.inkD}" />`;
  },

  createNodeElement(node) {
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', 'studio-node studio-bone');
    g.dataset.id = node.id;
    g.setAttribute('transform', this.computeSvgTransform(node));
    g.innerHTML = this.getPartSvgMarkup(node);
    return g;
  },

  applyMirror(store, changedIds, beforeMap) {
    if (!this.mirrorEnabled) return;
    const gender = store.gender;
    const changedSet = new Set(changedIds);
    for (const id of changedIds) {
      const mirrorId = MIRROR_MAP[id];
      if (!mirrorId || changedSet.has(mirrorId)) continue;
      const src = store.getNode(id, gender), dst = store.getNode(mirrorId, gender);
      if (!src || !dst) continue;
      if (beforeMap && !beforeMap[mirrorId]) beforeMap[mirrorId] = { ...dst.transform };
      const dx = src.transform.tx - src.meta.baseCx, dy = src.transform.ty - src.meta.baseCy;
      store.applyTransformPatch(mirrorId, { tx: dst.meta.baseCx - dx, ty: dst.meta.baseCy + dy, sx: src.transform.sx, sy: src.transform.sy, r: -src.transform.r }, gender, true);
    }
  },

  serializeParams(store) {
    const out = { version: 'skeleton_align_v1', male: {}, female: {} };
    for (const gender of ['male', 'female']) {
      for (const n of store.getAllNodes(gender)) {
        out[gender][n.id] = {
          dx: Number((n.transform.tx - n.meta.baseCx).toFixed(2)),
          dy: Number((n.transform.ty - n.meta.baseCy).toFixed(2)),
          sx: Number(n.transform.sx.toFixed(4)),
          sy: Number(n.transform.sy.toFixed(4)),
          r: Number(n.transform.r.toFixed(2)),
        };
      }
    }
    return out;
  },

  renderPluginPanel(container, { onToggleMirror }) {
    container.innerHTML = `
      <label class="toggle-row">
        <span>左右四肢骨骼对称联动</span>
        <input id="plg-skel-mirror" type="checkbox" ${this.mirrorEnabled ? 'checked' : ''} />
      </label>
    `;
    container.querySelector('#plg-skel-mirror').addEventListener('change', (e) => {
      this.mirrorEnabled = e.target.checked;
      if (onToggleMirror) onToggleMirror(this.mirrorEnabled);
    });
  },
};
