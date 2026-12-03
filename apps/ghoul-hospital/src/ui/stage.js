// 舞台等比适配。fitStage 是纯函数，模块顶层不访问 DOM。
import { SCENE_H, SCENE_W } from '../config.js';

/**
 * 在 vw × vh 的视口内等比缩放 1600×900 舞台并居中。
 * @returns {{scale: number, offsetX: number, offsetY: number}}
 */
export function fitStage(vw, vh) {
  const scale = Math.min(vw / SCENE_W, vh / SCENE_H);
  return { scale, offsetX: (vw - SCENE_W * scale) / 2, offsetY: (vh - SCENE_H * scale) / 2 };
}

export function applyStage(stageEl, vw = window.innerWidth, vh = window.innerHeight) {
  const f = fitStage(vw, vh);
  stageEl.style.transform = `translate(${f.offsetX}px, ${f.offsetY}px) scale(${f.scale})`;
  return f;
}

/** 客户端坐标 → Scene 坐标。 */
export function clientToScene(stageEl, clientX, clientY) {
  const r = stageEl.getBoundingClientRect();
  const k = r.width / SCENE_W || 1;
  return { x: (clientX - r.left) / k, y: (clientY - r.top) / k };
}
