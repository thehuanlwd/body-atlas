/**
 * SVG Studio Plugin — 大模型指令与重绘接口（AI Bridge）
 *
 * 挂载至 window.svgStudio：
 * - getSceneSummary()                   ：导出完整场景树（含文件夹父子关系、BBox、中轴偏移）
 * - getPartRedrawContext(partId, prompt)：打包单部件重绘上下文（路径、transform、当前 SVG 源码）
 * - replacePartSvg(partId, svgMarkup)   ：将大模型重绘后的 SVG 注入画布并纳入 Undo/Redo 栈
 * - dispatch(commands)                  ：批量执行变换/对齐/显隐/层级/独显指令（打包为 1 步可撤销）
 */

import { computeAlignPatches } from '../core/align.js';
import { createCompositeCommand, createTransformCommand } from '../core/history.js';

export function mountAiBridge({ store, history, getNodeBBox, getPlugin, onGeometryReplaced }) {
  const api = {
    getSceneSummary() {
      return store.getSceneSummary(getNodeBBox);
    },

    getPartRedrawContext(partId, userPrompt = '') {
      const n = store.getNode(partId);
      const plugin = getPlugin();
      if (!n || !plugin) return null;
      const bbox = getNodeBBox(partId);
      return {
        preset: store.presetId,
        gender: store.gender,
        partId: n.id,
        label: n.label,
        hierarchyPath: store.getNodePathLabels(partId).join(' / '),
        viewBox: store.viewBox,
        transform: { ...n.transform },
        bbox: bbox
          ? { x: Number(bbox.x.toFixed(1)), y: Number(bbox.y.toFixed(1)), w: Number(bbox.width.toFixed(1)), h: Number(bbox.height.toFixed(1)) }
          : null,
        currentSvg: plugin.getPartSvgMarkup ? plugin.getPartSvgMarkup(n) : '',
        instruction: userPrompt,
      };
    },

    replacePartSvg(partId, svgMarkup) {
      const gender = store.gender;
      const n = store.getNode(partId, gender);
      if (!n) return { ok: false, error: `找不到部件: ${partId}` };
      // 若大模型返回了完整 <svg>...</svg>，自动剥离外层标签取内部矢量
      const innerMatch = String(svgMarkup || '').match(/<svg\b[^>]*>([\s\S]*?)<\/svg>/i);
      const cleaned = (innerMatch ? innerMatch[1] : String(svgMarkup || '')).trim();
      if (!cleaned) return { ok: false, error: 'SVG 内容为空' };

      const prevSvg = n.meta.customSvg;
      history.execute({
        label: `AI重绘:${partId}`,
        do: () => {
          n.meta.customSvg = cleaned;
          if (onGeometryReplaced) onGeometryReplaced(partId);
          store.emit('geometry');
        },
        undo: () => {
          n.meta.customSvg = prevSvg;
          if (onGeometryReplaced) onGeometryReplaced(partId);
          store.emit('geometry');
        },
      });
      return { ok: true, partId };
    },

    dispatch(commands, label = 'AI 批量调整') {
      if (!Array.isArray(commands) || !commands.length) return { ok: true, applied: 0 };
      const gender = store.gender;
      const atomic = [];

      for (const cmd of commands) {
        if (cmd.op === 'select') {
          store.setSelection(cmd.ids || []);
          continue;
        }
        if (cmd.op === 'solo') {
          store.setSolo(cmd.target || null);
          continue;
        }
        if (cmd.op === 'transform' && cmd.id) {
          const n = store.getNode(cmd.id, gender);
          if (!n) continue;
          const before = { [cmd.id]: { ...n.transform } };
          const after = {
            [cmd.id]: {
              tx: cmd.tx !== undefined ? cmd.tx : n.transform.tx + (cmd.dx || 0),
              ty: cmd.ty !== undefined ? cmd.ty : n.transform.ty + (cmd.dy || 0),
              sx: cmd.sx !== undefined ? cmd.sx : n.transform.sx,
              sy: cmd.sy !== undefined ? cmd.sy : n.transform.sy,
              r: cmd.r !== undefined ? cmd.r : n.transform.r + (cmd.dr || 0),
            },
          };
          atomic.push(createTransformCommand(store, gender, before, after, `transform:${cmd.id}`));
        } else if (cmd.op === 'align' && cmd.mode) {
          const ids = cmd.ids?.length ? cmd.ids : [...store.selectedIds];
          const nodes = ids.map((id) => store.getNode(id, gender)).filter(Boolean);
          const patches = computeAlignPatches(store, nodes, cmd.mode, getNodeBBox);
          if (patches) {
            atomic.push(createTransformCommand(store, gender, patches.beforeMap, patches.afterMap, `align:${cmd.mode}`));
          }
        } else if (cmd.op === 'setVisible' && cmd.id) {
          const n = store.getNode(cmd.id, gender);
          if (!n) continue;
          const prev = n.visible;
          const next = Boolean(cmd.visible);
          atomic.push({
            label: `visible:${cmd.id}`,
            do: () => store.setNodeProp(cmd.id, 'visible', next, gender),
            undo: () => store.setNodeProp(cmd.id, 'visible', prev, gender),
          });
        } else if (cmd.op === 'setZOrder' && Array.isArray(cmd.order)) {
          const prev = [...store.getOrder(gender)];
          const next = [...cmd.order];
          atomic.push({
            label: 'setZOrder',
            do: () => store.setOrder(next, gender),
            undo: () => store.setOrder(prev, gender),
          });
        }
      }

      if (atomic.length) history.execute(createCompositeCommand(atomic, label));
      return { ok: true, applied: atomic.length, summary: api.getSceneSummary() };
    },
  };

  window.svgStudio = api;
  return api;
}
