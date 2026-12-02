/**
 * SVG Studio Core — Transform Gizmo（类 Figma/PS 变换框）
 *
 * 能力：
 * - 单选 / 多选统一绘制世界坐标系外接包围盒
 * - 8 向缩放手柄（角点默认等比缩放，按 Shift 自由缩放；边点单轴缩放）
 * - 顶部旋转手柄（按 Shift 15° 吸附）
 * - 拖动框内平移（靠近中轴 x=280 自动磁吸并显示辅助红线）
 * - 所有手势结束统一封装为 1 条 Command 提交至 CommandHistory
 */

import { computeCenterSnap } from './align.js';
import { createTransformCommand } from './history.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

const HANDLES = [
  { id: 'nw', fx: 0, fy: 0, cursor: 'nwse-resize', corner: true },
  { id: 'n', fx: 0.5, fy: 0, cursor: 'ns-resize', corner: false },
  { id: 'ne', fx: 1, fy: 0, cursor: 'nesw-resize', corner: true },
  { id: 'e', fx: 1, fy: 0.5, cursor: 'ew-resize', corner: false },
  { id: 'se', fx: 1, fy: 1, cursor: 'nwse-resize', corner: true },
  { id: 's', fx: 0.5, fy: 1, cursor: 'ns-resize', corner: false },
  { id: 'sw', fx: 0, fy: 1, cursor: 'nesw-resize', corner: true },
  { id: 'w', fx: 0, fy: 0.5, cursor: 'ew-resize', corner: false },
];

export class TransformGizmo {
  constructor({ svgEl, overlayEl, store, history, getNodeBBox, applyMirrorHook, onLiveUpdate }) {
    this.svgEl = svgEl;
    this.overlayEl = overlayEl;
    this.store = store;
    this.history = history;
    this.getNodeBBox = getNodeBBox;
    this.applyMirrorHook = applyMirrorHook; // (changedIds, beforeMap) => void
    this.onLiveUpdate = onLiveUpdate;
    this.snapEnabled = true;

    this.snapLineX = el('line', {
      x1: 280, y1: 10, x2: 280, y2: 910,
      stroke: '#D9382E', 'stroke-width': 1.2, 'stroke-dasharray': '5 3',
      visibility: 'hidden', 'pointer-events': 'none',
    });
    this.gizmoGroup = el('g', { class: 'gizmo-group' });
    this.overlayEl.appendChild(this.snapLineX);
    this.overlayEl.appendChild(this.gizmoGroup);
  }

  clientToSvg(clientX, clientY) {
    const pt = this.svgEl.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const ctm = this.svgEl.getScreenCTM();
    return ctm ? pt.matrixTransform(ctm.inverse()) : { x: 0, y: 0 };
  }

  getSelectionBBox() {
    const nodes = this.store.getSelectedNodes().filter((n) => n.visible && !n.locked);
    if (!nodes.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of nodes) {
      const b = this.getNodeBBox(n.id);
      if (!b) continue;
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.width);
      maxY = Math.max(maxY, b.y + b.height);
    }
    if (!Number.isFinite(minX)) return null;
    return { x: minX, y: minY, width: Math.max(8, maxX - minX), height: Math.max(8, maxY - minY), nodes };
  }

  showSnapX(xVal) {
    if (xVal === null || xVal === undefined) {
      this.snapLineX.setAttribute('visibility', 'hidden');
    } else {
      this.snapLineX.setAttribute('x1', xVal);
      this.snapLineX.setAttribute('x2', xVal);
      this.snapLineX.setAttribute('visibility', 'visible');
    }
  }

  render() {
    this.gizmoGroup.innerHTML = '';
    const sel = this.getSelectionBBox();
    if (!sel) return;

    const pad = 4;
    const x = sel.x - pad;
    const y = sel.y - pad;
    const w = sel.width + pad * 2;
    const h = sel.height + pad * 2;
    const cx = x + w / 2;
    const cy = y + h / 2;

    // 变换框（内部可直接拖动平移）
    const boxRect = el('rect', {
      x, y, width: w, height: h,
      fill: 'rgba(184, 60, 51, 0.04)',
      stroke: '#B83C33',
      'stroke-width': 1.3,
      'stroke-dasharray': sel.nodes.length > 1 ? '4 3' : 'none',
      class: 'gizmo-box',
    });
    boxRect.addEventListener('pointerdown', (ev) => this._startMove(ev, sel));
    this.gizmoGroup.appendChild(boxRect);

    // 中心十字标
    this.gizmoGroup.appendChild(el('circle', { cx, cy, r: 2.6, fill: '#B83C33', 'pointer-events': 'none' }));

    // 顶部旋转柄
    const rotY = y - 22;
    this.gizmoGroup.appendChild(el('line', { x1: cx, y1: y, x2: cx, y2: rotY, stroke: '#B83C33', 'stroke-width': 1.2, 'pointer-events': 'none' }));
    const rotKnob = el('circle', {
      cx, cy: rotY, r: 5.5,
      fill: '#FAF6EB', stroke: '#B83C33', 'stroke-width': 1.8,
      class: 'gizmo-rotate',
    });
    rotKnob.addEventListener('pointerdown', (ev) => this._startRotate(ev, sel, { cx, cy }));
    this.gizmoGroup.appendChild(rotKnob);

    // 8 向缩放手柄
    const hs = 7.5;
    for (const hd of HANDLES) {
      const hx = x + w * hd.fx;
      const hy = y + h * hd.fy;
      const rect = el('rect', {
        x: hx - hs / 2,
        y: hy - hs / 2,
        width: hs,
        height: hs,
        rx: 1.5,
        fill: '#FAF6EB',
        stroke: '#B83C33',
        'stroke-width': 1.6,
        style: `cursor:${hd.cursor}`,
      });
      rect.addEventListener('pointerdown', (ev) => this._startScale(ev, sel, hd, { x, y, w, h }));
      this.gizmoGroup.appendChild(rect);
    }
  }

  /**
   * 外部点击任意未锁定部件时也可直接触发平移手势
   */
  startMoveGesture(ev) {
    const sel = this.getSelectionBBox();
    if (sel) this._startMove(ev, sel);
  }

  _collectBefore(nodes) {
    const map = {};
    for (const n of nodes) map[n.id] = { ...n.transform };
    return map;
  }

  _startMove(ev, sel) {
    if (ev.button !== 0) return;
    ev.stopPropagation();
    const gender = this.store.gender;
    const startPt = this.clientToSvg(ev.clientX, ev.clientY);
    const beforeMap = this._collectBefore(sel.nodes);
    const initBBoxCx = sel.x + sel.width / 2;
    let moved = false;

    const onMove = (mev) => {
      const curPt = this.clientToSvg(mev.clientX, mev.clientY);
      let dx = curPt.x - startPt.x;
      let dy = curPt.y - startPt.y;
      if (Math.abs(dx) > 0.3 || Math.abs(dy) > 0.3) moved = true;

      // 中轴磁吸（按 Alt 临时关闭磁吸）
      const snap = computeCenterSnap(initBBoxCx + dx, this.store.viewBox.centerX, this.snapEnabled && !mev.altKey);
      dx = snap.tx - initBBoxCx;
      this.showSnapX(snap.snappedX);

      for (const n of sel.nodes) {
        const b = beforeMap[n.id];
        this.store.applyTransformPatch(n.id, { tx: b.tx + dx, ty: b.ty + dy }, gender, true);
      }
      if (this.applyMirrorHook) this.applyMirrorHook(sel.nodes.map((n) => n.id), beforeMap);
      this.onLiveUpdate();
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      this.showSnapX(null);
      if (!moved) return;
      const afterMap = {};
      for (const id of Object.keys(beforeMap)) {
        afterMap[id] = this.store.snapshotTransform(id, gender);
      }
      this.history.pushExecuted(createTransformCommand(this.store, gender, beforeMap, afterMap, '平移'));
      this.store.emit('transform');
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  _startScale(ev, sel, handle, box) {
    if (ev.button !== 0) return;
    ev.stopPropagation();
    const gender = this.store.gender;
    const beforeMap = this._collectBefore(sel.nodes);

    // 锚点取对侧边/角
    const anchorX = box.x + box.w * (1 - handle.fx);
    const anchorY = box.y + box.h * (1 - handle.fy);
    const startPt = this.clientToSvg(ev.clientX, ev.clientY);
    const initDx = startPt.x - anchorX;
    const initDy = startPt.y - anchorY;
    let changed = false;

    const onMove = (mev) => {
      const curPt = this.clientToSvg(mev.clientX, mev.clientY);
      let fsx = 1;
      let fsy = 1;
      if (handle.fx !== 0.5 && Math.abs(initDx) > 4) {
        fsx = (curPt.x - anchorX) / initDx;
      }
      if (handle.fy !== 0.5 && Math.abs(initDy) > 4) {
        fsy = (curPt.y - anchorY) / initDy;
      }
      // 角点默认等比缩放，按 Shift 自由缩放
      if (handle.corner && !mev.shiftKey) {
        const uniform = Math.abs(fsx - 1) > Math.abs(fsy - 1) ? fsx : fsy;
        fsx = uniform;
        fsy = uniform;
      }
      fsx = Math.max(0.15, Math.min(4, fsx));
      fsy = Math.max(0.15, Math.min(4, fsy));
      changed = true;

      for (const n of sel.nodes) {
        const b = beforeMap[n.id];
        const nextTx = sel.nodes.length === 1 ? b.tx : anchorX + (b.tx - anchorX) * fsx;
        const nextTy = sel.nodes.length === 1 ? b.ty : anchorY + (b.ty - anchorY) * fsy;
        this.store.applyTransformPatch(
          n.id,
          { tx: nextTx, ty: nextTy, sx: b.sx * fsx, sy: b.sy * fsy },
          gender,
          true
        );
      }
      if (this.applyMirrorHook) this.applyMirrorHook(sel.nodes.map((n) => n.id), beforeMap);
      this.onLiveUpdate();
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (!changed) return;
      const afterMap = {};
      for (const id of Object.keys(beforeMap)) afterMap[id] = this.store.snapshotTransform(id, gender);
      this.history.pushExecuted(createTransformCommand(this.store, gender, beforeMap, afterMap, '缩放'));
      this.store.emit('transform');
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  _startRotate(ev, sel, center) {
    if (ev.button !== 0) return;
    ev.stopPropagation();
    const gender = this.store.gender;
    const beforeMap = this._collectBefore(sel.nodes);
    const startPt = this.clientToSvg(ev.clientX, ev.clientY);
    const startAngle = Math.atan2(startPt.y - center.cy, startPt.x - center.cx);
    let changed = false;

    const onMove = (mev) => {
      const curPt = this.clientToSvg(mev.clientX, mev.clientY);
      let deg = ((Math.atan2(curPt.y - center.cy, curPt.x - center.cx) - startAngle) * 180) / Math.PI;
      if (mev.shiftKey) deg = Math.round(deg / 15) * 15;
      const rad = (deg * Math.PI) / 180;
      const cosA = Math.cos(rad);
      const sinA = Math.sin(rad);
      changed = true;

      for (const n of sel.nodes) {
        const b = beforeMap[n.id];
        let nextTx = b.tx;
        let nextTy = b.ty;
        if (sel.nodes.length > 1) {
          const rx = b.tx - center.cx;
          const ry = b.ty - center.cy;
          nextTx = center.cx + rx * cosA - ry * sinA;
          nextTy = center.cy + rx * sinA + ry * cosA;
        }
        this.store.applyTransformPatch(n.id, { tx: nextTx, ty: nextTy, r: b.r + deg }, gender, true);
      }
      if (this.applyMirrorHook) this.applyMirrorHook(sel.nodes.map((n) => n.id), beforeMap);
      this.onLiveUpdate();
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (!changed) return;
      const afterMap = {};
      for (const id of Object.keys(beforeMap)) afterMap[id] = this.store.snapshotTransform(id, gender);
      this.history.pushExecuted(createTransformCommand(this.store, gender, beforeMap, afterMap, '旋转'));
      this.store.emit('transform');
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }
}
