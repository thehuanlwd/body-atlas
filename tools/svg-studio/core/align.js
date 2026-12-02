/**
 * SVG Studio Core — 居中对齐、多选对齐与中轴磁吸计算
 */

export const SNAP_THRESHOLD = 4.5;

/**
 * 计算拖拽时的中轴磁吸偏移（靠近人体中轴 x = centerX 自动吸附）
 */
export function computeCenterSnap(rawTx, centerX = 280, enabled = true) {
  if (!enabled) return { tx: rawTx, snappedX: null };
  if (Math.abs(rawTx - centerX) <= SNAP_THRESHOLD) {
    return { tx: centerX, snappedX: centerX };
  }
  return { tx: rawTx, snappedX: null };
}

/**
 * 计算对齐后的目标变换字典（返回 { beforeMap, afterMap } 以便直接封装为 Command）
 * mode:
 * - 'centerX'   : 水平居中到人体中轴 (x = 280)
 * - 'centerY'   : 垂直居中到画布中线 (y = 460)
 * - 'alignLeft' : 多选左对齐（按包围盒左缘）
 * - 'alignRight': 多选右对齐（按包围盒右缘）
 * - 'alignTop'  : 多选顶对齐
 * - 'alignMidX' : 多选互相水平居中对齐（按平均中心 X）
 * - 'alignMidY' : 多选互相垂直居中对齐（按平均中心 Y）
 * - 'reset'     : 重置选中部件回初始变换
 */
export function computeAlignPatches(store, nodes, mode, getBBox) {
  if (!nodes.length) return null;
  const beforeMap = {};
  const afterMap = {};
  const cx = store.viewBox.centerX;
  const cy = store.viewBox.centerY;

  const boxes = nodes.map((n) => ({
    node: n,
    bbox: getBBox(n.id) || { x: n.transform.tx - 20, y: n.transform.ty - 20, width: 40, height: 40 },
  }));

  let targetVal = null;
  if (mode === 'alignLeft') targetVal = Math.min(...boxes.map((b) => b.bbox.x));
  else if (mode === 'alignRight') targetVal = Math.max(...boxes.map((b) => b.bbox.x + b.bbox.width));
  else if (mode === 'alignTop') targetVal = Math.min(...boxes.map((b) => b.bbox.y));
  else if (mode === 'alignMidX') targetVal = boxes.reduce((s, b) => s + b.node.transform.tx, 0) / boxes.length;
  else if (mode === 'alignMidY') targetVal = boxes.reduce((s, b) => s + b.node.transform.ty, 0) / boxes.length;

  // 若多选执行「水平居中到人体中轴」，保持多选相对间距整体居中
  let groupShiftX = 0;
  let groupShiftY = 0;
  if (nodes.length > 1 && mode === 'centerX') {
    const minX = Math.min(...boxes.map((b) => b.bbox.x));
    const maxX = Math.max(...boxes.map((b) => b.bbox.x + b.bbox.width));
    groupShiftX = cx - (minX + maxX) / 2;
  } else if (nodes.length > 1 && mode === 'centerY') {
    const minY = Math.min(...boxes.map((b) => b.bbox.y));
    const maxY = Math.max(...boxes.map((b) => b.bbox.y + b.bbox.height));
    groupShiftY = cy - (minY + maxY) / 2;
  }

  for (const { node, bbox } of boxes) {
    const before = { ...node.transform };
    const after = { ...node.transform };

    if (mode === 'centerX') {
      if (nodes.length === 1) {
        const bboxCx = bbox.x + bbox.width / 2;
        after.tx = Number((before.tx + (cx - bboxCx)).toFixed(2));
      } else {
        after.tx = Number((before.tx + groupShiftX).toFixed(2));
      }
    } else if (mode === 'centerY') {
      if (nodes.length === 1) {
        const bboxCy = bbox.y + bbox.height / 2;
        after.ty = Number((before.ty + (cy - bboxCy)).toFixed(2));
      } else {
        after.ty = Number((before.ty + groupShiftY).toFixed(2));
      }
    } else if (mode === 'alignLeft') {
      after.tx = Number((before.tx + (targetVal - bbox.x)).toFixed(2));
    } else if (mode === 'alignRight') {
      after.tx = Number((before.tx + (targetVal - (bbox.x + bbox.width))).toFixed(2));
    } else if (mode === 'alignTop') {
      after.ty = Number((before.ty + (targetVal - bbox.y)).toFixed(2));
    } else if (mode === 'alignMidX') {
      after.tx = Number(targetVal.toFixed(2));
    } else if (mode === 'alignMidY') {
      after.ty = Number(targetVal.toFixed(2));
    } else if (mode === 'reset' && node.initialTransform) {
      Object.assign(after, node.initialTransform);
    }

    beforeMap[node.id] = before;
    afterMap[node.id] = after;
  }

  return { beforeMap, afterMap };
}
