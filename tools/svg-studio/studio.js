import { SceneStore } from './core/store.js';
import { CommandHistory, createTransformCommand } from './core/history.js';
import { computeAlignPatches } from './core/align.js';
import { TransformGizmo } from './core/gizmo.js';
import { ViewportController } from './core/viewport.js';
import { listVersions, loadVersionFile, saveAlignParams, downloadJson } from './core/io-bridge.js';
import { skeletonPlugin } from './plugins/skeleton.plugin.js';
import { organsPlugin } from './plugins/organs.plugin.js';
import { musclePlugin } from './plugins/muscle.plugin.js';
import {
  TpsOverlay,
  PuppetPinOverlay,
  LatticeOverlay,
  buildFreeTPS,
  createLatticeGrid,
  evalLatticePoint,
  sampleContourPinsFromElements,
} from './plugins/warp.plugin.js';
import { mountAiBridge } from './plugins/ai-bridge.plugin.js';

const PLUGINS = { skeleton: skeletonPlugin, organs: organsPlugin, muscle: musclePlugin };

const store = new SceneStore();
const history = new CommandHistory(120);
let activePlugin = null;
let editMode = 'transform'; // 'transform' | 'tps' | 'lattice'
let tpsSubTool = 'move'; // 'move' | 'add' | 'delete'
let useGlobalMuscleTps = false;
let selectedPinIdx = -1;
let selectedLatCell = null; // { r, c }
let dragPartId = null;
let aiModalPartId = null;

const els = {
  svg: document.getElementById('studio-svg'),
  viewport: document.getElementById('viewport'),
  stage: document.getElementById('stage'),
  nodesLayer: document.getElementById('nodes-layer'),
  overlayLayer: document.getElementById('overlay-layer'),
  studioClipPath: document.getElementById('studio-clip-path'),
  refOuterFill: document.getElementById('ref-outer-fill'),
  refOuterStroke: document.getElementById('ref-outer-stroke'),
  refLimbStroke: document.getElementById('ref-limb-stroke'),
  refTorsoStroke: document.getElementById('ref-torso-stroke'),
  refTopOutline: document.getElementById('ref-top-outline'),
  refTopOuterStroke: document.getElementById('ref-top-outer-stroke'),
  refTopLimbStroke: document.getElementById('ref-top-limb-stroke'),
  refTopTorsoStroke: document.getElementById('ref-top-torso-stroke'),
  chkSilhouetteClip: document.getElementById('chk-silhouette-clip'),
  chkMirrorOp: document.getElementById('chk-mirror-op'),
  layerList: document.getElementById('layer-list'),
  layerSearch: document.getElementById('layer-search'),
  soloBanner: document.getElementById('solo-banner'),
  soloBannerText: document.getElementById('solo-banner-text'),
  btnExitSolo: document.getElementById('btn-exit-solo'),
  btnNewFolder: document.getElementById('btn-new-folder'),
  btnGroupSel: document.getElementById('btn-group-sel'),
  presetSelect: document.getElementById('preset-select'),
  warpModeBar: document.getElementById('warp-mode-bar'),
  transformSubbar: document.getElementById('transform-subbar'),
  tpsSubbar: document.getElementById('tps-subbar'),
  tpsSubtoolSeg: document.getElementById('tps-subtool-seg'),
  tpsPinCount: document.getElementById('tps-pin-count'),
  btnGenTps: document.getElementById('btn-gen-tps'),
  btnBakeTps: document.getElementById('btn-bake-tps'),
  btnResetTps: document.getElementById('btn-reset-tps'),
  btnClearTps: document.getElementById('btn-clear-tps'),
  btnGlobalTps: document.getElementById('btn-global-tps'),
  latticeSubbar: document.getElementById('lattice-subbar'),
  latCols: document.getElementById('lat-cols'),
  latRows: document.getElementById('lat-rows'),
  btnGenLattice: document.getElementById('btn-gen-lattice'),
  btnBakeLattice: document.getElementById('btn-bake-lattice'),
  btnResetLattice: document.getElementById('btn-reset-lattice'),
  btnClearLattice: document.getElementById('btn-clear-lattice'),
  badgeEl: document.getElementById('studio-badge'),
  selSummary: document.getElementById('sel-summary'),
  numCard: document.getElementById('num-card'),
  deformerCard: document.getElementById('deformer-card'),
  deformerCardTitle: document.getElementById('deformer-card-title'),
  deformerStats: document.getElementById('deformer-stats'),
  deformerTargetInfo: document.getElementById('deformer-target-info'),
  pinEditRow: document.getElementById('pin-edit-row'),
  pinEditLbl: document.getElementById('pin-edit-lbl'),
  pinEditX: document.getElementById('pin-edit-x'),
  pinEditY: document.getElementById('pin-edit-y'),
  btnPinReset: document.getElementById('btn-pin-reset'),
  btnPinDel: document.getElementById('btn-pin-del'),
  pinDataList: document.getElementById('pin-data-list'),
  pluginPanel: document.getElementById('plugin-panel'),
  btnUndo: document.getElementById('btn-undo'),
  btnRedo: document.getElementById('btn-redo'),
  chkSnap: document.getElementById('chk-snap'),
  refOpacity: document.getElementById('ref-opacity'),
  statusPill: document.getElementById('status-pill'),
  verNameInput: document.getElementById('ver-name-input'),
  chkApplyVer: document.getElementById('chk-apply-ver'),
  verSelect: document.getElementById('ver-select'),
  toast: document.getElementById('toast'),
  aiModal: document.getElementById('ai-modal'),
  aiModalTitle: document.getElementById('ai-modal-title'),
  aiModalPath: document.getElementById('ai-modal-path'),
  aiPromptInput: document.getElementById('ai-prompt-input'),
  aiSvgInput: document.getElementById('ai-svg-input'),
  aiStatus: document.getElementById('ai-status'),
};

const NUM_FIELDS = ['tx', 'ty', 'sx', 'sy', 'r'];
const numInputs = Object.fromEntries(NUM_FIELDS.map((f) => [f, document.getElementById('num-' + f)]));

function showToast(msg, isErr = false) {
  els.toast.textContent = msg;
  els.toast.classList.toggle('is-err', isErr);
  els.toast.classList.add('is-show');
}

function clientToSvg(clientX, clientY) {
  const pt = els.svg.createSVGPoint();
  pt.x = clientX; pt.y = clientY;
  const ctm = els.svg.getScreenCTM();
  return ctm ? pt.matrixTransform(ctm.inverse()) : { x: 0, y: 0 };
}

function getNodeBBox(id) {
  const nodeEl = els.nodesLayer.querySelector(`[data-id="${id}"]`);
  if (!nodeEl) return null;
  try {
    const local = nodeEl.getBBox();
    const rootCtm = els.svg.getScreenCTM();
    const nodeCtm = nodeEl.getScreenCTM();
    if (!rootCtm || !nodeCtm) return local;
    const mat = rootCtm.inverse().multiply(nodeCtm);
    const corners = [
      [local.x, local.y],
      [local.x + local.width, local.y],
      [local.x, local.y + local.height],
      [local.x + local.width, local.y + local.height],
    ].map(([x, y]) => {
      const pt = els.svg.createSVGPoint();
      pt.x = x; pt.y = y;
      return pt.matrixTransform(mat);
    });
    const xs = corners.map((p) => p.x), ys = corners.map((p) => p.y);
    const minX = Math.min(...xs), minY = Math.min(...ys);
    return { x: minX, y: minY, width: Math.max(4, Math.max(...xs) - minX), height: Math.max(4, Math.max(...ys) - minY) };
  } catch {
    return null;
  }
}

function getGroupBBox(partIds) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const id of partIds) {
    const b = getNodeBBox(id);
    if (!b) continue;
    minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width); maxY = Math.max(maxY, b.y + b.height);
  }
  return Number.isFinite(minX) ? { x: minX, y: minY, width: Math.max(8, maxX - minX), height: Math.max(8, maxY - minY) } : null;
}

function computeAxisMeta(partIds) {
  const bbox = getGroupBBox(partIds);
  if (!bbox) return { axisX: 280, axisSpanX: 120, axisY0: 40, axisY1: 880 };
  return {
    axisX: Number((bbox.x + bbox.width / 2).toFixed(1)),
    axisSpanX: Math.max(20, Number(bbox.width.toFixed(1))),
    axisY0: Number(bbox.y.toFixed(1)),
    axisY1: Number((bbox.y + bbox.height).toFixed(1)),
  };
}

function rectsIntersect(a, b) {
  return !(a.x + a.width < b.x || b.x + b.width < a.x || a.y + a.height < b.y || b.y + b.height < a.y);
}

// ── 通用组/单部件变形器执行引擎 ──
function snapshotGroupBase(partIds, gender = store.gender) {
  const snaps = {};
  for (const pid of partIds) {
    const n = store.getNode(pid, gender);
    if (n && activePlugin?.snapshotPartGeom) snaps[pid] = activePlugin.snapshotPartGeom(n);
  }
  return snaps;
}

function restoreGroupBase(snaps, gender = store.gender) {
  for (const [pid, s] of Object.entries(snaps || {})) {
    const n = store.getNode(pid, gender);
    if (n && activePlugin?.restorePartGeom) {
      activePlugin.restorePartGeom(n, s);
      refreshSingleNodeGeometry(pid);
    }
  }
}

function applyDeformer(def, gender = store.gender) {
  if (!def || !activePlugin?.applyWorldWarp) return;
  let worldFn = null;
  if (def.kind === 'tps') {
    worldFn = buildFreeTPS(def.pins || []);
  } else if (def.kind === 'lattice' && def.grid) {
    worldFn = (wx, wy) => evalLatticePoint(def.grid, wx, wy);
  }
  if (!worldFn) return;
  for (const pid of def.partIds) {
    const n = store.getNode(pid, gender);
    const baseSnap = def.baseSnapshots[pid];
    if (!n || !baseSnap) continue;
    activePlugin.applyWorldWarp(n, baseSnap, worldFn);
    refreshSingleNodeGeometry(pid);
  }
}

function getOrResolveActiveDeformer(expectedKind = null) {
  let def = store.getActiveDeformer();
  if (!def) {
    const target = store.resolveCurrentTarget();
    if (target) def = store.getDeformer(target.ownerKey);
  }
  if (def && expectedKind && def.kind !== expectedKind) return null;
  return def;
}

// ── 叠层控制器 ──
const gizmo = new TransformGizmo({
  svgEl: els.svg,
  overlayEl: els.overlayLayer,
  store,
  history,
  getNodeBBox,
  applyMirrorHook: (changedIds, beforeMap) => {
    if (activePlugin?.applyMirror) activePlugin.applyMirror(store, changedIds, beforeMap);
  },
  onLiveUpdate: () => {
    syncSvgTransforms();
    syncActiveOverlay();
    syncNumericInspector();
  },
});

const puppetOverlay = new PuppetPinOverlay({
  svgEl: els.svg,
  containerEl: els.overlayLayer,
  onSelectPin: (idx) => {
    selectedPinIdx = idx;
    renderDeformerInspector();
  },
  onDrag: (ownerKey) => {
    const def = store.getDeformer(ownerKey);
    if (!def) return;
    applyDeformer(def);
    renderDeformerInspector();
  },
  onCommit: (ownerKey, beforePins, afterPins) => {
    const g = store.gender;
    history.pushExecuted({
      label: '拖动TPS锚点',
      do: () => {
        const d = store.getDeformer(ownerKey, g);
        if (!d) return;
        d.pins = JSON.parse(JSON.stringify(afterPins));
        applyDeformer(d, g);
        syncActiveOverlay();
        renderDeformerInspector();
      },
      undo: () => {
        const d = store.getDeformer(ownerKey, g);
        if (!d) return;
        d.pins = JSON.parse(JSON.stringify(beforePins));
        applyDeformer(d, g);
        syncActiveOverlay();
        renderDeformerInspector();
      },
    });
    renderLayerList();
  },
  onDeletePin: (ownerKey, idx) => deletePinAt(ownerKey, idx),
});

const globalTpsOverlay = new TpsOverlay({
  svgEl: els.svg,
  containerEl: els.overlayLayer,
  onDrag: () => {
    if (!activePlugin?.recomputeFromTps) return;
    activePlugin.recomputeFromTps(store, store.gender);
    refreshAllNodeGeometry();
    globalTpsOverlay.render(activePlugin.getTpsRegions(store.gender), activePlugin.getDstCx(store.gender));
  },
  onCommit: (regKey, idx, beforeDst, afterDst) => {
    const g = store.gender;
    const plugin = activePlugin;
    history.pushExecuted({
      label: `全身肌肉TPS:${regKey}#${idx}`,
      do: () => {
        plugin.getTpsRegions(g)[regKey][idx].dst = [...afterDst];
        plugin.recomputeFromTps(store, g);
        refreshAllNodeGeometry();
        syncActiveOverlay();
      },
      undo: () => {
        plugin.getTpsRegions(g)[regKey][idx].dst = [...beforeDst];
        plugin.recomputeFromTps(store, g);
        refreshAllNodeGeometry();
        syncActiveOverlay();
      },
    });
  },
});

const latticeOverlay = new LatticeOverlay({
  svgEl: els.svg,
  containerEl: els.overlayLayer,
  onSelectCell: (cell) => {
    selectedLatCell = cell;
    renderDeformerInspector();
  },
  onGridChange: (ownerKey) => {
    const def = store.getDeformer(ownerKey);
    if (!def) return;
    applyDeformer(def);
    renderDeformerInspector();
  },
  onCommit: (ownerKey, beforePts, afterPts) => {
    const g = store.gender;
    history.pushExecuted({
      label: '晶格网捏塑',
      do: () => {
        const d = store.getDeformer(ownerKey, g);
        if (!d?.grid) return;
        d.grid.pts = JSON.parse(JSON.stringify(afterPts));
        applyDeformer(d, g);
        syncActiveOverlay();
        renderDeformerInspector();
      },
      undo: () => {
        const d = store.getDeformer(ownerKey, g);
        if (!d?.grid) return;
        d.grid.pts = JSON.parse(JSON.stringify(beforePts));
        applyDeformer(d, g);
        syncActiveOverlay();
        renderDeformerInspector();
      },
    });
    renderLayerList();
  },
});

const viewport = new ViewportController({
  viewportEl: els.viewport,
  stageEl: els.stage,
  svgEl: els.svg,
  overlayEl: els.overlayLayer,
  onBlankClick: (ev) => {
    if (editMode === 'tps' && !useGlobalMuscleTps && (tpsSubTool === 'add' || ev.shiftKey)) {
      addManualPinAtEvent(ev);
      return;
    }
    if (editMode === 'transform') store.clearSelection();
  },
  onMarqueeEnd: (rect, additive) => {
    if (editMode !== 'transform') return;
    const hitIds = [];
    for (const n of store.getAllNodes()) {
      if (!store.isEffectivelyVisible(n.id) || store.isEffectivelyLocked(n.id)) continue;
      const b = getNodeBBox(n.id);
      if (b && rectsIntersect(rect, b)) hitIds.push(n.id);
    }
    if (additive) store.setSelection([...store.selectedIds, ...hitIds]);
    else store.setSelection(hitIds);
  },
});

const aiApi = mountAiBridge({
  store,
  history,
  getNodeBBox,
  getPlugin: () => activePlugin,
  onGeometryReplaced: (partId) => refreshSingleNodeGeometry(partId),
});

// ── 锚点增 / 删 / 归位 / 定型（100% 进 Undo/Redo 栈） ──
function addManualPinAtEvent(ev) {
  const g = store.gender;
  let def = getOrResolveActiveDeformer('tps');
  const pt = clientToSvg(ev.clientX, ev.clientY);
  const x = Number(pt.x.toFixed(1)), y = Number(pt.y.toFixed(1));

  if (!def) {
    const target = store.resolveCurrentTarget();
    if (!target || !target.partIds.length) {
      showToast('请先选中 1 个部件或文件夹组，再添加锚点。', true);
      return;
    }
    const axisMeta = computeAxisMeta(target.partIds);
    const initPins = [{ src: [x, y], dst: [x, y] }];
    if (els.chkMirrorOp.checked && Math.abs(x - axisMeta.axisX) > 3) {
      const mx = Number((2 * axisMeta.axisX - x).toFixed(1));
      initPins.push({ src: [mx, y], dst: [mx, y] });
    }
    const created = {
      ownerKey: target.ownerKey,
      ownerType: target.ownerType,
      ownerId: target.ownerId,
      label: target.label,
      partIds: [...target.partIds],
      kind: 'tps',
      visible: true,
      axisMeta,
      pins: initPins,
      baseSnapshots: snapshotGroupBase(target.partIds, g),
    };
    const prevDef = store.getDeformer(target.ownerKey, g);
    history.execute({
      label: '创建并添加TPS锚点',
      do: () => {
        store.setDeformer(target.ownerKey, created, g, true);
        selectedPinIdx = 0;
      },
      undo: () => {
        restoreGroupBase(created.baseSnapshots, g);
        store.setDeformer(target.ownerKey, prevDef || null, g, Boolean(prevDef));
        selectedPinIdx = -1;
      },
    });
    return;
  }

  const ownerKey = def.ownerKey;
  if (!def.axisMeta) def.axisMeta = computeAxisMeta(def.partIds);
  const beforePins = JSON.parse(JSON.stringify(def.pins));
  const added = [{ src: [x, y], dst: [x, y] }];
  if (els.chkMirrorOp.checked && Math.abs(x - def.axisMeta.axisX) > 3) {
    const mx = Number((2 * def.axisMeta.axisX - x).toFixed(1));
    added.push({ src: [mx, y], dst: [mx, y] });
  }
  const afterPins = [...beforePins, ...added];
  history.execute({
    label: `添加TPS锚点 #${afterPins.length}`,
    do: () => {
      const d = store.getDeformer(ownerKey, g);
      if (!d) return;
      d.pins = JSON.parse(JSON.stringify(afterPins));
      selectedPinIdx = d.pins.length - 1;
      applyDeformer(d, g);
      syncActiveOverlay();
      renderDeformerInspector();
      renderLayerList();
    },
    undo: () => {
      const d = store.getDeformer(ownerKey, g);
      if (!d) return;
      d.pins = JSON.parse(JSON.stringify(beforePins));
      selectedPinIdx = Math.min(selectedPinIdx, d.pins.length - 1);
      applyDeformer(d, g);
      syncActiveOverlay();
      renderDeformerInspector();
      renderLayerList();
    },
  });
}

function deletePinAt(ownerKey, idx) {
  const g = store.gender;
  const def = store.getDeformer(ownerKey, g);
  if (!def || def.kind !== 'tps' || idx < 0 || idx >= def.pins.length) return;
  const beforePins = JSON.parse(JSON.stringify(def.pins));
  const afterPins = beforePins.filter((_, i) => i !== idx);
  history.execute({
    label: `删除TPS锚点 #${idx + 1}`,
    do: () => {
      const d = store.getDeformer(ownerKey, g);
      if (!d) return;
      d.pins = JSON.parse(JSON.stringify(afterPins));
      selectedPinIdx = d.pins.length ? Math.min(idx, d.pins.length - 1) : -1;
      applyDeformer(d, g);
      syncActiveOverlay();
      renderDeformerInspector();
      renderLayerList();
    },
    undo: () => {
      const d = store.getDeformer(ownerKey, g);
      if (!d) return;
      d.pins = JSON.parse(JSON.stringify(beforePins));
      selectedPinIdx = idx;
      applyDeformer(d, g);
      syncActiveOverlay();
      renderDeformerInspector();
      renderLayerList();
    },
  });
}

function generateTpsForSelection() {
  useGlobalMuscleTps = false;
  const g = store.gender;
  const target = store.resolveCurrentTarget();
  if (!target || !target.partIds.length) {
    showToast('请先选中 1 个部件或点击左侧文件夹组，再生成轮廓 TPS 锚点。', true);
    return;
  }
  const nodeEls = target.partIds.map((id) => els.nodesLayer.querySelector(`[data-id="${id}"]`)).filter(Boolean);
  const count = Number(els.tpsPinCount.value) || 8;
  const axisMeta = computeAxisMeta(target.partIds);
  const pins = sampleContourPinsFromElements(els.svg, nodeEls, count, {
    symmetric: els.chkMirrorOp.checked,
    axisX: axisMeta.axisX,
  });
  if (!pins.length) {
    showToast('未能从当前选中目标提取有效轮廓路径。', true);
    return;
  }

  const prevDef = store.getDeformer(target.ownerKey, g);
  const prevGeom = snapshotGroupBase(target.partIds, g);
  const nextDef = {
    ownerKey: target.ownerKey,
    ownerType: target.ownerType,
    ownerId: target.ownerId,
    label: target.label,
    partIds: [...target.partIds],
    kind: 'tps',
    visible: true,
    axisMeta,
    pins,
    baseSnapshots: prevGeom,
  };

  history.execute({
    label: `生成TPS锚点(${pins.length})`,
    do: () => {
      store.setDeformer(target.ownerKey, nextDef, g, true);
      selectedPinIdx = -1;
    },
    undo: () => {
      restoreGroupBase(prevGeom, g);
      store.setDeformer(target.ownerKey, prevDef || null, g, Boolean(prevDef));
      selectedPinIdx = -1;
    },
  });
}

function generateLatticeForSelection() {
  const g = store.gender;
  const target = store.resolveCurrentTarget();
  if (!target || !target.partIds.length) {
    showToast('请先选中 1 个部件或点击左侧文件夹组，再生成晶格网。', true);
    return;
  }
  const bbox = getGroupBBox(target.partIds);
  if (!bbox) return;
  const cols = Number(els.latCols.value) || 3;
  const rows = Number(els.latRows.value) || 3;
  const grid = createLatticeGrid(bbox, cols, rows);

  const prevDef = store.getDeformer(target.ownerKey, g);
  const prevGeom = snapshotGroupBase(target.partIds, g);
  const nextDef = {
    ownerKey: target.ownerKey,
    ownerType: target.ownerType,
    ownerId: target.ownerId,
    label: target.label,
    partIds: [...target.partIds],
    kind: 'lattice',
    visible: true,
    grid,
    baseSnapshots: prevGeom,
  };

  history.execute({
    label: `生成${cols}×${rows}晶格网`,
    do: () => {
      store.setDeformer(target.ownerKey, nextDef, g, true);
      selectedLatCell = null;
    },
    undo: () => {
      restoreGroupBase(prevGeom, g);
      store.setDeformer(target.ownerKey, prevDef || null, g, Boolean(prevDef));
      selectedLatCell = null;
    },
  });
}

function bakeActiveDeformer(kind) {
  const g = store.gender;
  if (kind === 'tps' && useGlobalMuscleTps && activePlugin?.hasGlobalTpsPreset) {
    const regions = activePlugin.getTpsRegions(g);
    for (const pairs of Object.values(regions)) for (const p of pairs) p.src = [p.dst[0], p.dst[1]];
    showToast('已将全身肌肉预设锚点定型归位。');
    syncActiveOverlay();
    return;
  }
  const def = getOrResolveActiveDeformer(kind);
  if (!def) {
    showToast('当前没有可定型的变形器。', true);
    return;
  }
  const ownerKey = def.ownerKey;
  const prevDef = JSON.parse(JSON.stringify(def));
  const bakedGeom = snapshotGroupBase(def.partIds, g);

  let nextDef;
  if (kind === 'tps') {
    const nodeEls = def.partIds.map((id) => els.nodesLayer.querySelector(`[data-id="${id}"]`)).filter(Boolean);
    const count = Number(els.tpsPinCount.value) || def.pins.length || 8;
    const axisMeta = computeAxisMeta(def.partIds);
    const freshPins = sampleContourPinsFromElements(els.svg, nodeEls, count, {
      symmetric: els.chkMirrorOp.checked,
      axisX: axisMeta.axisX,
    });
    nextDef = { ...JSON.parse(JSON.stringify(def)), axisMeta, pins: freshPins, baseSnapshots: bakedGeom };
  } else {
    const bbox = getGroupBBox(def.partIds);
    const cols = Number(els.latCols.value) || def.grid.cols || 3;
    const rows = Number(els.latRows.value) || def.grid.rows || 3;
    nextDef = { ...JSON.parse(JSON.stringify(def)), grid: createLatticeGrid(bbox, cols, rows), baseSnapshots: bakedGeom };
  }

  history.execute({
    label: kind === 'tps' ? 'TPS应用定型并重采样' : '晶格网应用定型并重建',
    do: () => {
      restoreGroupBase(bakedGeom, g);
      store.setDeformer(ownerKey, JSON.parse(JSON.stringify(nextDef)), g, true);
      selectedPinIdx = -1;
      selectedLatCell = null;
    },
    undo: () => {
      const restored = JSON.parse(JSON.stringify(prevDef));
      store.setDeformer(ownerKey, restored, g, true);
      applyDeformer(restored, g);
      selectedPinIdx = -1;
      selectedLatCell = null;
    },
  });
  showToast(`已将「${def.label}」定型并沿最新轮廓重新生成控制点。`);
}

function resetAllDeformerPoints(kind) {
  const g = store.gender;
  const def = getOrResolveActiveDeformer(kind);
  if (!def) return;
  const ownerKey = def.ownerKey;
  if (kind === 'tps') {
    const beforePins = JSON.parse(JSON.stringify(def.pins));
    const resetPins = beforePins.map((p) => ({ src: [...p.src], dst: [...p.src] }));
    history.execute({
      label: '全部TPS锚点归位',
      do: () => {
        const d = store.getDeformer(ownerKey, g);
        if (!d) return;
        d.pins = JSON.parse(JSON.stringify(resetPins));
        applyDeformer(d, g);
        syncActiveOverlay();
        renderDeformerInspector();
      },
      undo: () => {
        const d = store.getDeformer(ownerKey, g);
        if (!d) return;
        d.pins = JSON.parse(JSON.stringify(beforePins));
        applyDeformer(d, g);
        syncActiveOverlay();
        renderDeformerInspector();
      },
    });
  } else {
    const beforePts = JSON.parse(JSON.stringify(def.grid.pts));
    const resetPts = JSON.parse(JSON.stringify(def.grid.initPts));
    history.execute({
      label: '全部晶格点归位',
      do: () => {
        const d = store.getDeformer(ownerKey, g);
        if (!d?.grid) return;
        d.grid.pts = JSON.parse(JSON.stringify(resetPts));
        applyDeformer(d, g);
        syncActiveOverlay();
        renderDeformerInspector();
      },
      undo: () => {
        const d = store.getDeformer(ownerKey, g);
        if (!d?.grid) return;
        d.grid.pts = JSON.parse(JSON.stringify(beforePts));
        applyDeformer(d, g);
        syncActiveOverlay();
        renderDeformerInspector();
      },
    });
  }
}

function clearActiveDeformer(kind) {
  const g = store.gender;
  const def = getOrResolveActiveDeformer(kind);
  if (!def) return;
  const ownerKey = def.ownerKey;
  const prevDef = JSON.parse(JSON.stringify(def));
  history.execute({
    label: kind === 'tps' ? '清空TPS锚点' : '清除晶格网',
    do: () => {
      store.setDeformer(ownerKey, null, g, false);
      selectedPinIdx = -1;
      selectedLatCell = null;
    },
    undo: () => {
      const restored = JSON.parse(JSON.stringify(prevDef));
      store.setDeformer(ownerKey, restored, g, true);
      applyDeformer(restored, g);
    },
  });
}

// ── 右侧「变形器数据检视面板」渲染 ──
function renderDeformerInspector() {
  const inWarp = editMode === 'tps' || editMode === 'lattice';
  els.numCard.style.display = inWarp ? 'none' : 'flex';
  els.deformerCard.style.display = inWarp ? 'flex' : 'none';
  if (!inWarp) return;

  if (editMode === 'tps' && useGlobalMuscleTps) {
    els.deformerCardTitle.textContent = '全身肌肉预设锚点';
    els.deformerStats.textContent = '镜像模式';
    els.deformerTargetInfo.textContent = '拖动画布上的红(躯干)/青(上肢)/紫(下肢)锚点，自动左右镜像拉伸整片肌群。';
    els.pinEditRow.style.display = 'none';
    els.pinDataList.innerHTML = '';
    return;
  }

  const def = getOrResolveActiveDeformer(editMode);
  const target = store.resolveCurrentTarget();
  els.deformerCardTitle.textContent = editMode === 'tps' ? 'TPS 锚点数据列表' : 'M×N 晶格网检视';

  if (!def) {
    els.deformerStats.textContent = '未生成';
    els.deformerTargetInfo.textContent = target
      ? `当前目标：${target.label}（${target.partIds.length} 部件），点击上方「生成」即可创建控制点。`
      : '请先在画布或左侧图层树中选中 1 个部件或文件夹组。';
    els.pinEditRow.style.display = 'none';
    els.pinDataList.innerHTML = '';
    return;
  }

  if (def.kind === 'tps') {
    const movedCnt = def.pins.filter((p) => Math.hypot(p.dst[0] - p.src[0], p.dst[1] - p.src[1]) > 0.1).length;
    els.deformerStats.textContent = `${def.pins.length} 点（已移 ${movedCnt}）`;
    els.deformerTargetInfo.textContent = `作用对象：${def.label}（${def.partIds.length} 部件）`;

    if (selectedPinIdx >= 0 && selectedPinIdx < def.pins.length) {
      const p = def.pins[selectedPinIdx];
      els.pinEditRow.style.display = 'flex';
      els.pinEditLbl.textContent = `#${selectedPinIdx + 1}`;
      els.pinEditX.value = p.dst[0];
      els.pinEditY.value = p.dst[1];
      els.btnPinDel.style.display = 'inline-block';
    } else {
      els.pinEditRow.style.display = 'none';
    }

    els.pinDataList.innerHTML = '';
    def.pins.forEach((p, idx) => {
      const dx = (p.dst[0] - p.src[0]).toFixed(1);
      const dy = (p.dst[1] - p.src[1]).toFixed(1);
      const row = document.createElement('div');
      row.className = 'pin-row' + (idx === selectedPinIdx ? ' is-selected' : '');
      row.innerHTML = `
        <span><b>#${idx + 1}</b> (${p.dst[0]}, ${p.dst[1]})</span>
        <span class="pin-delta">Δ(${dx},${dy})</span>
        <span style="display:inline-flex;gap:2px;">
          <button class="icon-btn p-rst" title="归位到原位">↺</button>
          <button class="icon-btn p-del" title="删除此锚点">✕</button>
        </span>
      `;
      row.addEventListener('click', (ev) => {
        if (ev.target.closest('.icon-btn')) return;
        selectedPinIdx = idx;
        syncActiveOverlay();
        renderDeformerInspector();
      });
      row.querySelector('.p-rst').addEventListener('click', (ev) => {
        ev.stopPropagation();
        resetSinglePin(def.ownerKey, idx);
      });
      row.querySelector('.p-del').addEventListener('click', (ev) => {
        ev.stopPropagation();
        deletePinAt(def.ownerKey, idx);
      });
      els.pinDataList.appendChild(row);
    });
  } else {
    const g = def.grid;
    const total = (g.cols + 1) * (g.rows + 1);
    let movedCnt = 0;
    for (let r = 0; r <= g.rows; r++) {
      for (let c = 0; c <= g.cols; c++) {
        if (Math.hypot(g.pts[r][c][0] - g.initPts[r][c][0], g.pts[r][c][1] - g.initPts[r][c][1]) > 0.1) movedCnt++;
      }
    }
    els.deformerStats.textContent = `${g.cols}×${g.rows}（${total} 点 / 已移 ${movedCnt}）`;
    els.deformerTargetInfo.textContent = `作用对象：${def.label}（${def.partIds.length} 部件），点击画布任意交点可精确编辑。`;
    els.pinDataList.innerHTML = '';

    if (selectedLatCell) {
      const { r, c } = selectedLatCell;
      const pt = g.pts[r]?.[c];
      if (pt) {
        els.pinEditRow.style.display = 'flex';
        els.pinEditLbl.textContent = `R${r + 1}C${c + 1}`;
        els.pinEditX.value = pt[0];
        els.pinEditY.value = pt[1];
        els.btnPinDel.style.display = 'none';
      }
    } else {
      els.pinEditRow.style.display = 'none';
    }
  }
}

function resetSinglePin(ownerKey, idx) {
  const g = store.gender;
  const def = store.getDeformer(ownerKey, g);
  if (!def || def.kind !== 'tps' || !def.pins[idx]) return;
  const beforePins = JSON.parse(JSON.stringify(def.pins));
  const afterPins = JSON.parse(JSON.stringify(def.pins));
  afterPins[idx].dst = [...afterPins[idx].src];
  history.execute({
    label: `锚点归位 #${idx + 1}`,
    do: () => {
      const d = store.getDeformer(ownerKey, g);
      if (!d) return;
      d.pins = JSON.parse(JSON.stringify(afterPins));
      applyDeformer(d, g);
      syncActiveOverlay();
      renderDeformerInspector();
    },
    undo: () => {
      const d = store.getDeformer(ownerKey, g);
      if (!d) return;
      d.pins = JSON.parse(JSON.stringify(beforePins));
      applyDeformer(d, g);
      syncActiveOverlay();
      renderDeformerInspector();
    },
  });
}

// 右侧单点数字编辑与归位/删除按钮
function applySinglePointNumericEdit() {
  const g = store.gender;
  const def = getOrResolveActiveDeformer(editMode);
  if (!def) return;
  const nx = Number(els.pinEditX.value), ny = Number(els.pinEditY.value);
  if (Number.isNaN(nx) || Number.isNaN(ny)) return;
  const ownerKey = def.ownerKey;

  if (def.kind === 'tps' && selectedPinIdx >= 0 && def.pins[selectedPinIdx]) {
    const beforePins = JSON.parse(JSON.stringify(def.pins));
    const afterPins = JSON.parse(JSON.stringify(def.pins));
    const dx = nx - beforePins[selectedPinIdx].dst[0];
    const dy = ny - beforePins[selectedPinIdx].dst[1];
    afterPins[selectedPinIdx].dst = [nx, ny];
    if (els.chkMirrorOp.checked) {
      const mIdx = puppetOverlay.findMirrorPinIdx(selectedPinIdx);
      if (mIdx >= 0 && afterPins[mIdx]) {
        afterPins[mIdx].dst = [
          Number((beforePins[mIdx].dst[0] - dx).toFixed(1)),
          Number((beforePins[mIdx].dst[1] + dy).toFixed(1)),
        ];
      }
    }
    history.execute({
      label: `微调锚点 #${selectedPinIdx + 1}`,
      do: () => {
        const d = store.getDeformer(ownerKey, g);
        if (!d) return;
        d.pins = JSON.parse(JSON.stringify(afterPins));
        applyDeformer(d, g);
        syncActiveOverlay();
        renderDeformerInspector();
      },
      undo: () => {
        const d = store.getDeformer(ownerKey, g);
        if (!d) return;
        d.pins = JSON.parse(JSON.stringify(beforePins));
        applyDeformer(d, g);
        syncActiveOverlay();
        renderDeformerInspector();
      },
    });
  } else if (def.kind === 'lattice' && selectedLatCell) {
    const { r, c } = selectedLatCell;
    const beforePts = JSON.parse(JSON.stringify(def.grid.pts));
    const afterPts = JSON.parse(JSON.stringify(def.grid.pts));
    afterPts[r][c] = [nx, ny];
    if (els.chkMirrorOp.checked) {
      const gridCx = def.grid.x0 + def.grid.w / 2;
      const mc = def.grid.cols - c;
      if (mc !== c) afterPts[r][mc] = [Number((2 * gridCx - nx).toFixed(1)), ny];
    }
    history.execute({
      label: `微调晶格点 R${r + 1}C${c + 1}`,
      do: () => {
        const d = store.getDeformer(ownerKey, g);
        if (!d?.grid) return;
        d.grid.pts = JSON.parse(JSON.stringify(afterPts));
        applyDeformer(d, g);
        syncActiveOverlay();
        renderDeformerInspector();
      },
      undo: () => {
        const d = store.getDeformer(ownerKey, g);
        if (!d?.grid) return;
        d.grid.pts = JSON.parse(JSON.stringify(beforePts));
        applyDeformer(d, g);
        syncActiveOverlay();
        renderDeformerInspector();
      },
    });
  }
}

els.pinEditX.addEventListener('change', applySinglePointNumericEdit);
els.pinEditY.addEventListener('change', applySinglePointNumericEdit);
els.btnPinReset.addEventListener('click', () => {
  const def = getOrResolveActiveDeformer(editMode);
  if (!def) return;
  if (def.kind === 'tps' && selectedPinIdx >= 0) resetSinglePin(def.ownerKey, selectedPinIdx);
  else if (def.kind === 'lattice' && selectedLatCell) {
    const { r, c } = selectedLatCell;
    els.pinEditX.value = def.grid.initPts[r][c][0];
    els.pinEditY.value = def.grid.initPts[r][c][1];
    applySinglePointNumericEdit();
  }
});
els.btnPinDel.addEventListener('click', () => {
  const def = getOrResolveActiveDeformer('tps');
  if (def && selectedPinIdx >= 0) deletePinAt(def.ownerKey, selectedPinIdx);
});

// ── 叠层与模式同步 ──
function refreshSingleNodeGeometry(partId) {
  const n = store.getNode(partId);
  const elNode = els.nodesLayer.querySelector(`[data-id="${partId}"]`);
  if (n && elNode && activePlugin?.getPartSvgMarkup) elNode.innerHTML = activePlugin.getPartSvgMarkup(n);
}

function refreshAllNodeGeometry() {
  for (const n of store.getAllNodes()) refreshSingleNodeGeometry(n.id);
  syncSvgTransforms();
}

function syncActiveOverlay() {
  gizmo.gizmoGroup.innerHTML = '';
  puppetOverlay.clear();
  globalTpsOverlay.clear();
  latticeOverlay.clear();

  els.transformSubbar.style.display = editMode === 'transform' ? 'inline-flex' : 'none';
  els.tpsSubbar.style.display = editMode === 'tps' ? 'inline-flex' : 'none';
  els.latticeSubbar.style.display = editMode === 'lattice' ? 'inline-flex' : 'none';
  els.btnGlobalTps.style.display = editMode === 'tps' && activePlugin?.hasGlobalTpsPreset ? 'inline-block' : 'none';
  els.btnGlobalTps.textContent = useGlobalMuscleTps ? '返回组/单部件锚点' : '全身肌肉预设';
  els.viewport.classList.toggle('is-add-pin-mode', editMode === 'tps' && !useGlobalMuscleTps && tpsSubTool === 'add');

  puppetOverlay.subTool = tpsSubTool;
  puppetOverlay.mirrorEnabled = els.chkMirrorOp.checked;
  latticeOverlay.mirrorEnabled = els.chkMirrorOp.checked;

  if (editMode === 'tps') {
    if (useGlobalMuscleTps && activePlugin?.hasGlobalTpsPreset) {
      globalTpsOverlay.render(activePlugin.getTpsRegions(store.gender), activePlugin.getDstCx(store.gender));
      els.statusPill.textContent = '全身肌肉预设：拖动红(躯干)/青(上肢)/紫(下肢)锚点镜像拉伸整片肌群';
    } else {
      const def = getOrResolveActiveDeformer('tps');
      if (def && def.visible) {
        if (!def.axisMeta) def.axisMeta = computeAxisMeta(def.partIds);
        puppetOverlay.attach(def.ownerKey, def.pins, selectedPinIdx, def.axisMeta);
        els.statusPill.textContent = `${def.label} · ${def.pins.length} 个 TPS 锚点 | 当前子工具：${tpsSubTool === 'add' ? '✚ 加钉（点画布插入）' : tpsSubTool === 'delete' ? '✕ 删钉（点锚点删除）' : '移动（拖动变形）'}`;
      } else {
        const t = store.resolveCurrentTarget();
        els.statusPill.textContent = t
          ? `已选「${t.label}」(${t.partIds.length}项)：设定点数点击「沿轮廓生成」，或切「✚ 加钉」手动点击插钉`
          : 'TPS 锚点模式：先单击部件或左侧文件夹组，再点「沿轮廓生成」';
      }
    }
  } else if (editMode === 'lattice') {
    const def = getOrResolveActiveDeformer('lattice');
    if (def && def.visible && def.grid) {
      latticeOverlay.attach(def.ownerKey, def.grid, selectedLatCell);
      els.statusPill.textContent = `${def.label} · ${def.grid.cols}×${def.grid.rows} 晶格网已激活（点击交点可在右侧改坐标或单点归位）`;
    } else {
      const t = store.resolveCurrentTarget();
      els.statusPill.textContent = t
        ? `已选「${t.label}」(${t.partIds.length}项)：设定列×行密度后点击「生成晶格网」`
        : '晶格网模式：先单击部件或左侧文件夹组，再点「生成晶格网」';
    }
  } else {
    gizmo.render();
  }
  renderDeformerInspector();
}

function setEditMode(mode) {
  editMode = mode;
  if (mode !== 'tps') useGlobalMuscleTps = false;
  els.warpModeBar.querySelectorAll('button').forEach((b) => b.classList.toggle('is-active', b.dataset.mode === mode));
  syncActiveOverlay();
}

function setTpsSubTool(tool) {
  tpsSubTool = tool;
  els.tpsSubtoolSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('is-active', b.dataset.subtool === tool));
  syncActiveOverlay();
}

els.warpModeBar.querySelectorAll('button').forEach((btn) => btn.addEventListener('click', () => setEditMode(btn.dataset.mode)));
els.tpsSubtoolSeg.querySelectorAll('button').forEach((btn) => btn.addEventListener('click', () => setTpsSubTool(btn.dataset.subtool)));

els.btnGenTps.addEventListener('click', generateTpsForSelection);
els.btnBakeTps.addEventListener('click', () => bakeActiveDeformer('tps'));
els.btnResetTps.addEventListener('click', () => resetAllDeformerPoints('tps'));
els.btnClearTps.addEventListener('click', () => clearActiveDeformer('tps'));
els.btnGlobalTps.addEventListener('click', () => { useGlobalMuscleTps = !useGlobalMuscleTps; syncActiveOverlay(); });

els.btnGenLattice.addEventListener('click', generateLatticeForSelection);
els.btnBakeLattice.addEventListener('click', () => bakeActiveDeformer('lattice'));
els.btnResetLattice.addEventListener('click', () => resetAllDeformerPoints('lattice'));
els.btnClearLattice.addEventListener('click', () => clearActiveDeformer('lattice'));

// ── 渲染画布与图层树（含显式变形器子节点） ──
function syncSilhouetteClip() {
  const on = els.chkSilhouetteClip.checked;
  if (on) {
    els.nodesLayer.setAttribute('clip-path', 'url(#studio-body-clip)');
    els.refTopOutline.style.display = '';
  } else {
    els.nodesLayer.removeAttribute('clip-path');
    els.refTopOutline.style.display = 'none';
  }
}

els.chkSilhouetteClip.addEventListener('change', syncSilhouetteClip);
els.chkMirrorOp.addEventListener('change', syncActiveOverlay);

function renderRefBody() {
  const b = store.bodyProfiles[store.gender];
  if (!b) return;
  els.studioClipPath.setAttribute('d', b.outerD);
  els.refOuterFill.setAttribute('d', b.outerD);
  els.refOuterStroke.setAttribute('d', b.outerD);
  els.refLimbStroke.setAttribute('d', b.limbD || '');
  els.refTorsoStroke.setAttribute('d', b.torsoD || '');
  els.refTopOuterStroke.setAttribute('d', b.outerD);
  els.refTopLimbStroke.setAttribute('d', b.limbD || '');
  els.refTopTorsoStroke.setAttribute('d', b.torsoD || '');
}

function renderSvgNodes() {
  els.nodesLayer.innerHTML = '';
  if (!activePlugin) return;
  for (const n of store.getAllNodes()) {
    const elNode = activePlugin.createNodeElement(n);
    elNode.style.display = store.isEffectivelyVisible(n.id) ? '' : 'none';
    elNode.classList.toggle('is-selected', store.selectedIds.has(n.id));
    elNode.classList.toggle('is-locked', store.isEffectivelyLocked(n.id));

    elNode.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || viewport.spacePressed) return;
      ev.stopPropagation();
      if (store.isEffectivelyLocked(n.id)) return;
      if (editMode === 'tps' && !useGlobalMuscleTps && (tpsSubTool === 'add' || ev.shiftKey)) {
        if (!store.selectedIds.size) store.setSelection([n.id]);
        addManualPinAtEvent(ev);
        return;
      }
      if (editMode === 'tps' || editMode === 'lattice') {
        if (ev.shiftKey) store.toggleSelection(n.id);
        else store.setSelection([n.id]);
        return;
      }
      if (ev.shiftKey) store.toggleSelection(n.id);
      else if (!store.selectedIds.has(n.id)) store.setSelection([n.id]);
      gizmo.startMoveGesture(ev);
    });

    els.nodesLayer.appendChild(elNode);
  }
  syncActiveOverlay();
}

function syncSvgOrderAndTransforms() {
  if (!activePlugin) return;
  for (const n of store.getAllNodes()) {
    const elNode = els.nodesLayer.querySelector(`[data-id="${n.id}"]`);
    if (!elNode) continue;
    elNode.setAttribute('transform', activePlugin.computeSvgTransform(n));
    elNode.style.display = store.isEffectivelyVisible(n.id) ? '' : 'none';
    elNode.classList.toggle('is-selected', store.selectedIds.has(n.id));
    elNode.classList.toggle('is-locked', store.isEffectivelyLocked(n.id));
    els.nodesLayer.appendChild(elNode);
  }
}

function syncSvgTransforms() {
  if (!activePlugin) return;
  for (const n of store.getAllNodes()) {
    const elNode = els.nodesLayer.querySelector(`[data-id="${n.id}"]`);
    if (!elNode) continue;
    elNode.setAttribute('transform', activePlugin.computeSvgTransform(n));
    elNode.style.display = store.isEffectivelyVisible(n.id) ? '' : 'none';
    elNode.classList.toggle('is-selected', store.selectedIds.has(n.id));
    elNode.classList.toggle('is-locked', store.isEffectivelyLocked(n.id));
  }
}

function commitReorder(nextOrder, label = '调整层级') {
  const g = store.gender;
  const prevOrder = [...store.getOrder(g)];
  if (prevOrder.join(',') === nextOrder.join(',')) return;
  history.execute({ label, do: () => store.setOrder(nextOrder, g), undo: () => store.setOrder(prevOrder, g) });
}

function moveLayerStep(id, deltaZ) {
  const order = [...store.getOrder()];
  const idx = order.indexOf(id), nextIdx = idx + deltaZ;
  if (idx < 0 || nextIdx < 0 || nextIdx >= order.length) return;
  [order[idx], order[nextIdx]] = [order[nextIdx], order[idx]];
  commitReorder(order, deltaZ > 0 ? `上移一层:${id}` : `下移一层:${id}`);
}

function syncSoloBanner() {
  if (!store.soloTarget) { els.soloBanner.classList.remove('is-show'); return; }
  const label = store.soloTarget.type === 'folder'
    ? `文件夹「${store.getFolder(store.soloTarget.id)?.label || ''}」`
    : `部件「${store.getNode(store.soloTarget.id)?.label || ''}」`;
  els.soloBannerText.textContent = `独显模式：仅展示 ${label}`;
  els.soloBanner.classList.add('is-show');
}

function openAiRedrawModal(partId) {
  const ctx = aiApi.getPartRedrawContext(partId);
  if (!ctx) return;
  aiModalPartId = partId;
  els.aiModalTitle.textContent = `AI 部件重绘入口 · ${ctx.label} (${ctx.partId})`;
  els.aiModalPath.textContent = `层级路径：${ctx.hierarchyPath}  |  当前中心：(${ctx.transform.tx}, ${ctx.transform.ty})`;
  els.aiPromptInput.value = '';
  els.aiSvgInput.value = ctx.currentSvg;
  els.aiStatus.textContent = '已就绪：可复制上下文发给大模型，或粘贴大模型返回的新 SVG 直接实时替换（支持 Ctrl+Z 撤销）。';
  els.aiModal.classList.add('is-show');
}

function buildDeformerTreeRow(def, depth) {
  const isActive = store.activeDeformerKey === def.ownerKey;
  const row = document.createElement('div');
  row.className = 'deformer-tree-item' + (isActive ? ' is-active' : '');
  row.style.paddingLeft = `${10 + depth * 14}px`;
  const text = def.kind === 'tps' ? `↳ 📌 TPS 锚点 (${def.pins.length})` : `↳ ▦ ${def.grid.cols}×${def.grid.rows} 晶格网`;
  row.innerHTML = `
    <span>${text}</span>
    <span class="layer-ops">
      <button class="icon-btn d-eye" title="显示/隐藏变形器控制点">${def.visible ? '👁' : '🚫'}</button>
      <button class="icon-btn d-del" title="移除此变形器">✕</button>
    </span>
  `;
  row.addEventListener('click', (ev) => {
    if (ev.target.closest('.icon-btn')) return;
    if (def.ownerType === 'folder') {
      store.setSelection(store.getDescendantPartIds(def.ownerId), def.ownerId);
    } else if (def.ownerType === 'part') {
      store.setSelection([def.ownerId]);
    }
    store.setActiveDeformerKey(def.ownerKey);
    setEditMode(def.kind);
  });
  row.querySelector('.d-eye').addEventListener('click', (ev) => {
    ev.stopPropagation();
    def.visible = !def.visible;
    syncActiveOverlay();
    renderLayerList();
  });
  row.querySelector('.d-del').addEventListener('click', (ev) => {
    ev.stopPropagation();
    store.setActiveDeformerKey(def.ownerKey);
    clearActiveDeformer(def.kind);
  });
  return row;
}

function buildPartRow(n, depth, totalOrderLen, orderIdx, kw) {
  const isTop = orderIdx === totalOrderLen - 1, isBottom = orderIdx === 0;
  const isSolo = store.soloTarget?.type === 'part' && store.soloTarget.id === n.id;
  const effVis = store.isEffectivelyVisible(n.id);

  const row = document.createElement('div');
  row.className = 'layer-item' + (store.selectedIds.has(n.id) ? ' is-selected' : '') + (store.isNodeModified(n) ? ' is-modified' : '') + (!effVis ? ' is-hidden' : '') + (isSolo ? ' is-solo' : '');
  row.style.paddingLeft = `${6 + depth * 14}px`;
  row.draggable = !kw;
  row.dataset.id = n.id;
  row.innerHTML = `
    <span class="layer-name" title="${n.id}">
      <span class="drag-grip">⋮⋮</span>
      <span class="mod-dot"></span>
      <span>${n.label}</span>
    </span>
    <span class="layer-ops">
      <button class="icon-btn btn-solo ${isSolo ? 'is-on' : ''}" title="独显（Alt+眼睛）">独</button>
      <button class="icon-btn btn-ai" title="AI 重绘入口">✦</button>
      <button class="icon-btn btn-up" title="上移一层" ${isTop ? 'disabled' : ''}>↑</button>
      <button class="icon-btn btn-down" title="下移一层" ${isBottom ? 'disabled' : ''}>↓</button>
      <button class="icon-btn btn-eye" title="显隐">${n.visible ? '👁' : '🚫'}</button>
      <button class="icon-btn btn-lock" title="锁定">${n.locked ? '🔒' : '🔓'}</button>
    </span>
  `;

  row.addEventListener('click', (ev) => {
    if (ev.target.closest('.icon-btn')) return;
    if (ev.shiftKey || ev.metaKey || ev.ctrlKey) store.toggleSelection(n.id);
    else store.setSelection([n.id]);
  });
  row.querySelector('.btn-solo').addEventListener('click', (ev) => { ev.stopPropagation(); store.setSolo({ type: 'part', id: n.id }); });
  row.querySelector('.btn-ai').addEventListener('click', (ev) => { ev.stopPropagation(); openAiRedrawModal(n.id); });
  row.querySelector('.btn-up').addEventListener('click', (ev) => { ev.stopPropagation(); moveLayerStep(n.id, +1); });
  row.querySelector('.btn-down').addEventListener('click', (ev) => { ev.stopPropagation(); moveLayerStep(n.id, -1); });
  row.querySelector('.btn-eye').addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (ev.altKey) { store.setSolo({ type: 'part', id: n.id }); return; }
    const prev = n.visible, g = store.gender;
    history.execute({ label: `显隐:${n.id}`, do: () => store.setNodeProp(n.id, 'visible', !prev, g), undo: () => store.setNodeProp(n.id, 'visible', prev, g) });
  });
  row.querySelector('.btn-lock').addEventListener('click', (ev) => {
    ev.stopPropagation();
    const prev = n.locked, g = store.gender;
    history.execute({ label: `锁定:${n.id}`, do: () => store.setNodeProp(n.id, 'locked', !prev, g), undo: () => store.setNodeProp(n.id, 'locked', prev, g) });
  });

  row.addEventListener('dragstart', (ev) => { dragPartId = n.id; row.classList.add('is-dragging'); ev.dataTransfer.effectAllowed = 'move'; });
  row.addEventListener('dragend', () => {
    dragPartId = null;
    row.classList.remove('is-dragging');
    els.layerList.querySelectorAll('.drop-above, .drop-below, .drop-into').forEach((el) => el.classList.remove('drop-above', 'drop-below', 'drop-into'));
  });
  row.addEventListener('dragover', (ev) => {
    if (!dragPartId || dragPartId === n.id) return;
    ev.preventDefault();
    const rect = row.getBoundingClientRect();
    const isUpper = ev.clientY < rect.top + rect.height / 2;
    row.classList.toggle('drop-above', isUpper);
    row.classList.toggle('drop-below', !isUpper);
  });
  row.addEventListener('dragleave', () => row.classList.remove('drop-above', 'drop-below'));
  row.addEventListener('drop', (ev) => {
    ev.preventDefault();
    const isUpper = row.classList.contains('drop-above');
    row.classList.remove('drop-above', 'drop-below');
    if (!dragPartId || dragPartId === n.id) return;
    const g = store.gender;
    const draggedNode = store.getNode(dragPartId, g);
    const prevParent = draggedNode.parentId, nextParent = n.parentId || null;
    const disp = [...store.getOrder(g)].reverse().filter((id) => id !== dragPartId);
    const targetPos = disp.indexOf(n.id);
    if (targetPos < 0) return;
    disp.splice(isUpper ? targetPos : targetPos + 1, 0, dragPartId);
    const nextOrder = disp.reverse(), prevOrder = [...store.getOrder(g)];
    history.execute({
      label: `移动部件:${dragPartId}`,
      do: () => { draggedNode.parentId = nextParent; store.setOrder(nextOrder, g); },
      undo: () => { draggedNode.parentId = prevParent; store.setOrder(prevOrder, g); },
    });
  });

  return row;
}

function buildFolderRow(folder, depth) {
  const isSolo = store.soloTarget?.type === 'folder' && store.soloTarget.id === folder.id;
  const childIds = store.getDescendantPartIds(folder.id);
  const isSelected = store.selectedFolderId === folder.id;

  const row = document.createElement('div');
  row.className = 'folder-item' + (isSelected ? ' is-selected' : '') + (!folder.visible ? ' is-hidden' : '') + (isSolo ? ' is-solo' : '');
  row.style.paddingLeft = `${5 + depth * 14}px`;
  row.dataset.folderId = folder.id;
  row.innerHTML = `
    <span class="layer-name" title="单击选中整组（可对整组生成 TPS/晶格网）· 双击重命名">
      <button class="icon-btn btn-fold">${folder.expanded ? '▾' : '▸'}</button>
      <span>📁 ${folder.label}</span>
      <span class="folder-cnt">${childIds.length}</span>
    </span>
    <span class="layer-ops">
      <button class="icon-btn btn-solo ${isSolo ? 'is-on' : ''}" title="仅独显此文件夹">独</button>
      <button class="icon-btn btn-eye" title="显隐整组">${folder.visible ? '👁' : '🚫'}</button>
      <button class="icon-btn btn-lock" title="锁定整组">${folder.locked ? '🔒' : '🔓'}</button>
    </span>
  `;

  row.querySelector('.btn-fold').addEventListener('click', (ev) => { ev.stopPropagation(); store.setFolderProp(folder.id, 'expanded', !folder.expanded); });
  row.addEventListener('click', (ev) => {
    if (ev.target.closest('.icon-btn')) return;
    const ids = store.getDescendantPartIds(folder.id).filter((id) => !store.isEffectivelyLocked(id));
    store.setSelection(ids, folder.id);
  });
  row.addEventListener('dblclick', (ev) => {
    if (ev.target.closest('.icon-btn')) return;
    const nextName = window.prompt('重命名文件夹：', folder.label);
    if (nextName && nextName.trim()) store.setFolderProp(folder.id, 'label', nextName.trim());
  });
  row.querySelector('.btn-solo').addEventListener('click', (ev) => { ev.stopPropagation(); store.setSolo({ type: 'folder', id: folder.id }); });
  row.querySelector('.btn-eye').addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (ev.altKey) { store.setSolo({ type: 'folder', id: folder.id }); return; }
    const prev = folder.visible, g = store.gender;
    history.execute({ label: `组显隐:${folder.label}`, do: () => store.setFolderProp(folder.id, 'visible', !prev, g), undo: () => store.setFolderProp(folder.id, 'visible', prev, g) });
  });
  row.querySelector('.btn-lock').addEventListener('click', (ev) => {
    ev.stopPropagation();
    const prev = folder.locked, g = store.gender;
    history.execute({ label: `组锁定:${folder.label}`, do: () => store.setFolderProp(folder.id, 'locked', !prev, g), undo: () => store.setFolderProp(folder.id, 'locked', prev, g) });
  });
  row.addEventListener('dragover', (ev) => { if (!dragPartId) return; ev.preventDefault(); row.classList.add('drop-into'); });
  row.addEventListener('dragleave', () => row.classList.remove('drop-into'));
  row.addEventListener('drop', (ev) => {
    ev.preventDefault();
    row.classList.remove('drop-into');
    if (!dragPartId) return;
    const g = store.gender, n = store.getNode(dragPartId, g);
    if (!n || n.parentId === folder.id) return;
    const prevParent = n.parentId;
    history.execute({ label: `归入组:${folder.label}`, do: () => store.moveNodeToFolder(dragPartId, folder.id, g), undo: () => store.moveNodeToFolder(dragPartId, prevParent, g) });
  });

  return row;
}

function renderLayerList() {
  syncSoloBanner();
  const kw = els.layerSearch.value.trim().toLowerCase();
  els.layerList.innerHTML = '';

  const order = store.getOrder();
  const total = order.length;
  const idxMap = new Map(order.map((id, i) => [id, i]));

  if (kw) {
    for (const n of [...store.getAllNodes()].reverse()) {
      if (!n.label.toLowerCase().includes(kw) && !n.id.toLowerCase().includes(kw)) continue;
      els.layerList.appendChild(buildPartRow(n, 0, total, idxMap.get(n.id), kw));
    }
    return;
  }

  const allFolders = store.getAllFolders();
  const allNodesRev = [...store.getAllNodes()].reverse();

  function renderBranch(parentId, depth) {
    for (const f of allFolders.filter((f) => (f.parentId || null) === parentId)) {
      els.layerList.appendChild(buildFolderRow(f, depth));
      // 显式挂载在文件夹下的变形器子节点
      const fDef = store.getDeformer(`folder:${f.id}`);
      if (fDef) els.layerList.appendChild(buildDeformerTreeRow(fDef, depth + 1));
      if (f.expanded) renderBranch(f.id, depth + 1);
    }
    for (const n of allNodesRev.filter((n) => (n.parentId || null) === parentId)) {
      els.layerList.appendChild(buildPartRow(n, depth, total, idxMap.get(n.id), ''));
      const pDef = store.getDeformer(`part:${n.id}`);
      if (pDef) els.layerList.appendChild(buildDeformerTreeRow(pDef, depth + 1));
    }
  }

  renderBranch(null, 0);
}

function syncNumericInspector() {
  const target = store.resolveCurrentTarget();
  const sel = store.getSelectedNodes();
  if (!sel.length) {
    els.selSummary.textContent = '未选中（单击部件/文件夹或空白处框选多选）';
    els.numCard.style.opacity = '0.45';
    els.numCard.style.pointerEvents = 'none';
    return;
  }
  els.numCard.style.opacity = '1';
  els.numCard.style.pointerEvents = 'auto';

  if (sel.length === 1 && !store.selectedFolderId) {
    const n = sel[0];
    els.selSummary.textContent = `${store.getNodePathLabels(n.id).join(' / ')}（${n.id}）`;
    for (const f of NUM_FIELDS) numInputs[f].value = n.transform[f];
  } else {
    els.selSummary.textContent = `${target ? target.label : `已多选 ${sel.length} 项`}（共 ${sel.length} 个部件）`;
    for (const f of NUM_FIELDS) numInputs[f].value = '';
  }
}

function syncHistoryButtons() {
  els.btnUndo.disabled = !history.canUndo;
  els.btnRedo.disabled = !history.canRedo;
}

store.subscribe((reason) => {
  if (reason === 'gender') {
    selectedPinIdx = -1;
    selectedLatCell = null;
    renderRefBody();
    renderSvgNodes();
  } else if (reason === 'order') {
    syncSvgOrderAndTransforms();
    syncActiveOverlay();
  } else {
    syncSvgTransforms();
    syncActiveOverlay();
  }
  renderLayerList();
  syncNumericInspector();
});

history.subscribe(syncHistoryButtons);

// ── 选区一键打组 & 新建文件夹 ──
els.btnExitSolo.addEventListener('click', () => store.setSolo(null));
els.btnNewFolder.addEventListener('click', () => {
  const name = window.prompt('输入新文件夹名称：', '自定义组');
  if (!name || !name.trim()) return;
  const g = store.gender;
  const fid = 'folder_' + Date.now().toString(36);
  history.execute({
    label: `新建文件夹:${name.trim()}`,
    do: () => store.createFolder(name.trim(), null, g, fid),
    undo: () => store.deleteFolder(fid, g),
  });
});

els.btnGroupSel.addEventListener('click', () => {
  const sel = store.getSelectedNodes();
  if (!sel.length) {
    showToast('请先在画布或列表中选中至少 1 个部件再打组。', true);
    return;
  }
  const name = window.prompt('输入新分组名称：', `自定义组(${sel.length})`);
  if (!name || !name.trim()) return;
  const g = store.gender;
  const fid = 'folder_' + Date.now().toString(36);
  const prevParents = Object.fromEntries(sel.map((n) => [n.id, n.parentId]));
  const ids = sel.map((n) => n.id);
  history.execute({
    label: `选区打组:${name.trim()}`,
    do: () => {
      store.createFolder(name.trim(), null, g, fid);
      for (const id of ids) store.moveNodeToFolder(id, fid, g);
      store.setSelection(ids, fid);
    },
    undo: () => {
      for (const [id, pid] of Object.entries(prevParents)) store.moveNodeToFolder(id, pid, g);
      store.deleteFolder(fid, g);
      store.setSelection(ids, null);
    },
  });
});

// ── AI 重绘弹窗 ──
document.getElementById('ai-btn-close').addEventListener('click', () => els.aiModal.classList.remove('is-show'));
document.getElementById('ai-btn-copy').addEventListener('click', async () => {
  if (!aiModalPartId) return;
  const ctx = aiApi.getPartRedrawContext(aiModalPartId, els.aiPromptInput.value.trim());
  try {
    await navigator.clipboard.writeText(JSON.stringify(ctx, null, 2));
    els.aiStatus.textContent = '已复制结构化上下文 JSON 到剪贴板，可直接发给大模型重绘。';
  } catch {
    els.aiStatus.textContent = '已生成上下文（剪贴板受限，可在控制台调用 window.svgStudio.getPartRedrawContext）。';
  }
});
document.getElementById('ai-btn-apply').addEventListener('click', () => {
  if (!aiModalPartId) return;
  const res = aiApi.replacePartSvg(aiModalPartId, els.aiSvgInput.value);
  els.aiStatus.textContent = res.ok ? `已将新 SVG 实时应用到画布（${aiModalPartId}），随时可按 Ctrl+Z 撤销。` : `应用失败：${res.error}`;
});

// ── 对齐工具栏 & 数字微调 ──
document.querySelectorAll('[data-align]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.align;
    const nodes = store.getSelectedNodes().filter((n) => !store.isEffectivelyLocked(n.id));
    if (!nodes.length) return;
    const patches = computeAlignPatches(store, nodes, mode, getNodeBBox);
    if (!patches) return;
    const gender = store.gender;
    for (const [id, tf] of Object.entries(patches.afterMap)) store.applyTransformPatch(id, tf, gender, true);
    if (activePlugin?.applyMirror) {
      activePlugin.applyMirror(store, nodes.map((n) => n.id), patches.beforeMap);
      for (const id of Object.keys(patches.beforeMap)) patches.afterMap[id] = store.snapshotTransform(id, gender);
    }
    history.pushExecuted(createTransformCommand(store, gender, patches.beforeMap, patches.afterMap, `对齐:${mode}`));
    store.emit('transform');
  });
});

for (const f of NUM_FIELDS) {
  numInputs[f].addEventListener('change', (e) => {
    const sel = store.getSelectedNodes();
    if (sel.length !== 1) return;
    const n = sel[0], gender = store.gender;
    const beforeMap = { [n.id]: { ...n.transform } };
    store.applyTransformPatch(n.id, { [f]: Number(e.target.value) }, gender, true);
    if (activePlugin?.applyMirror) activePlugin.applyMirror(store, [n.id], beforeMap);
    const afterMap = {};
    for (const id of Object.keys(beforeMap)) afterMap[id] = store.snapshotTransform(id, gender);
    history.pushExecuted(createTransformCommand(store, gender, beforeMap, afterMap, `微调:${f}`));
    store.emit('transform');
  });
}

document.querySelectorAll('#gender-seg button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#gender-seg button').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    store.setGender(btn.dataset.gender);
  });
});

els.layerSearch.addEventListener('input', renderLayerList);
els.chkSnap.addEventListener('change', () => (gizmo.snapEnabled = els.chkSnap.checked));
els.refOpacity.addEventListener('input', () => {
  const op = Number(els.refOpacity.value) / 100;
  els.refOuterStroke.setAttribute('stroke-opacity', op.toFixed(2));
  els.refLimbStroke.setAttribute('stroke-opacity', (op * 0.45).toFixed(2));
  els.refTorsoStroke.setAttribute('stroke-opacity', (op * 0.45).toFixed(2));
  els.refTopOuterStroke.setAttribute('stroke-opacity', Math.min(1, op + 0.1).toFixed(2));
  els.refTopLimbStroke.setAttribute('stroke-opacity', (op * 0.5).toFixed(2));
  els.refTopTorsoStroke.setAttribute('stroke-opacity', (op * 0.5).toFixed(2));
});

els.btnUndo.addEventListener('click', () => history.undo());
els.btnRedo.addEventListener('click', () => history.redo());
document.getElementById('btn-reset-view').addEventListener('click', () => viewport.reset());
document.getElementById('btn-export-json').addEventListener('click', () => {
  if (activePlugin) downloadJson(activePlugin.exportFilename, activePlugin.serializeParams(store));
});

// ── 全局快捷键 ──
window.addEventListener('keydown', (e) => {
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) history.redo(); else history.undo(); return; }
  if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); history.redo(); return; }
  if (mod && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    store.setSelection(store.getAllNodes().filter((n) => store.isEffectivelyVisible(n.id) && !store.isEffectivelyLocked(n.id)).map((n) => n.id));
    return;
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && editMode === 'tps' && !useGlobalMuscleTps && selectedPinIdx >= 0) {
    const def = getOrResolveActiveDeformer('tps');
    if (def) { e.preventDefault(); deletePinAt(def.ownerKey, selectedPinIdx); return; }
  }
  if (!mod) {
    if (e.key.toLowerCase() === 'v') { setEditMode('transform'); return; }
    if (e.key.toLowerCase() === 't') { setEditMode('tps'); return; }
    if (e.key.toLowerCase() === 'w') { setEditMode('lattice'); return; }
  }
  if (e.key === 'Escape') {
    if (els.aiModal.classList.contains('is-show')) els.aiModal.classList.remove('is-show');
    else if (store.soloTarget) store.setSolo(null);
    else if (tpsSubTool !== 'move') setTpsSubTool('move');
    else store.clearSelection();
    return;
  }
  const sel = store.getSelectedNodes().filter((n) => !store.isEffectivelyLocked(n.id));
  if (!sel.length || editMode !== 'transform') return;
  const step = e.shiftKey ? 5 : 1;
  let dx = 0, dy = 0;
  if (e.key === 'ArrowLeft') dx = -step;
  else if (e.key === 'ArrowRight') dx = step;
  else if (e.key === 'ArrowUp') dy = -step;
  else if (e.key === 'ArrowDown') dy = step;
  else return;
  e.preventDefault();

  const gender = store.gender;
  const beforeMap = {};
  for (const n of sel) {
    beforeMap[n.id] = { ...n.transform };
    store.applyTransformPatch(n.id, { tx: n.transform.tx + dx, ty: n.transform.ty + dy }, gender, true);
  }
  if (activePlugin?.applyMirror) activePlugin.applyMirror(store, sel.map((n) => n.id), beforeMap);
  const afterMap = {};
  for (const id of Object.keys(beforeMap)) afterMap[id] = store.snapshotTransform(id, gender);
  history.pushExecuted(createTransformCommand(store, gender, beforeMap, afterMap, '键盘微调'));
  store.emit('transform');
});

// ── 版本管理与烘焙写回 ──
async function refreshVersions() {
  if (!activePlugin) return;
  try {
    const versions = await listVersions(activePlugin.saveTarget);
    els.verSelect.innerHTML = versions.length
      ? versions.map((v) => `<option value="${v.name}">${v.name}</option>`).join('')
      : '<option value="">-- 暂无历史版本 --</option>';
  } catch {}
}

async function doSave(mode) {
  if (!activePlugin) return;
  try {
    const bakedGeometry = activePlugin.exportBakedGeometry ? activePlugin.exportBakedGeometry(store) : null;
    const res = await saveAlignParams({
      target: activePlugin.saveTarget,
      mode,
      versionName: els.verNameInput.value.trim(),
      applyAsCurrent: els.chkApplyVer.checked,
      data: activePlugin.serializeParams(store),
      bakedGeometry,
    });
    const lines = [];
    if (res.savedVersionPath) lines.push(`已存版本快照：${res.savedVersionPath}`);
    if (res.savedCurrentPath) lines.push(`已更新对齐配置：${res.savedCurrentPath}`);
    if (res.bakedPaths?.length) lines.push(`已烘焙写回源文件（自动备份原版）：\n  ${res.bakedPaths.join('\n  ')}`);
    if (res.build) lines.push(`自动构建与校验通过（${res.build.elapsedMs} ms）`);
    showToast(lines.join('\n'));
    await refreshVersions();
  } catch (err) {
    showToast(`保存失败：${err.message}`, true);
  }
}

document.getElementById('btn-save-overwrite').addEventListener('click', () => doSave('overwrite'));
document.getElementById('btn-save-version').addEventListener('click', () => doSave('version'));
document.getElementById('btn-load-version').addEventListener('click', async () => {
  const name = els.verSelect.value;
  if (!name || !activePlugin) return;
  try {
    const data = await loadVersionFile(name);
    activePlugin.applyExternalParams(store, data);
    history.clear();
    store.clearSelection();
    store.setSolo(null);
    renderSvgNodes();
    renderLayerList();
    syncNumericInspector();
    showToast(`已加载历史版本：${name}\n如需生效请点「覆盖当前并构建」`);
  } catch (err) {
    showToast(`加载失败：${err.message}`, true);
  }
});

function syncPresetTabs() {
  for (const b of document.querySelectorAll('#preset-tabs button')) {
    const on = b.dataset.preset === els.presetSelect.value;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-selected', String(on));
  }
}
document.getElementById('preset-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-preset]');
  if (!b || b.dataset.preset === els.presetSelect.value) return;
  els.presetSelect.value = b.dataset.preset;
  els.presetSelect.dispatchEvent(new Event('change'));
});
async function loadPreset(presetId) {
  const plugin = PLUGINS[presetId] || PLUGINS.skeleton;
  activePlugin = plugin;
  store.presetId = plugin.id;
  els.presetSelect.value = plugin.id;
  syncPresetTabs();
  els.badgeEl.textContent = plugin.badge;
  history.clear();
  store.clearSelection();
  store.soloTarget = null;
  useGlobalMuscleTps = false;
  selectedPinIdx = -1;
  selectedLatCell = null;
  setTpsSubTool('move');
  setEditMode('transform');

  await plugin.load(store);
  plugin.renderPluginPanel(els.pluginPanel, {});
  els.chkSilhouetteClip.checked = plugin.id === 'muscle';
  syncSilhouetteClip();
  renderRefBody();
  renderSvgNodes();
  renderLayerList();
  syncNumericInspector();
  syncHistoryButtons();
  await refreshVersions();
}

els.presetSelect.addEventListener('change', (e) => {
  const next = e.target.value;
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    try {
      const u = new URL(location.href);
      u.searchParams.set('preset', next);
      window.history.replaceState(null, '', u.toString());
    } catch {}
  }
  loadPreset(next);
});

async function init() {
  const [mBody, fBody] = await Promise.all([
    fetch('../../assets-src/body/male.json').then((r) => r.json()),
    fetch('../../assets-src/body/female.json').then((r) => r.json()),
  ]);
  store.bodyProfiles = { male: mBody, female: fBody };
  let initialPreset = 'skeleton';
  try { initialPreset = new URLSearchParams(location.search).get('preset') || 'skeleton'; } catch {}
  await loadPreset(initialPreset);
}

init();
