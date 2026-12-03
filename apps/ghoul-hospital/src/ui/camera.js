// 镜头：全身（full）与躯干（torso）两级。
// 世界坐标（逻辑层使用的 Scene 坐标）与舞台坐标（面板、提示所在的 1600×900 空间）通过镜头换算：
//   stage = k · (world − c) + (800, 450)
import { SCENE_H, SCENE_W } from '../config.js';

/**
 * 躯干镜头：中心略偏下并取 1.9 倍，使躯干占满画面中部，同时桌下地面带上的散件仍在视野内。
 * 窗口约为世界坐标 x 374–1006、y 413–887。
 */
export const LEVELS = Object.freeze({
  full: Object.freeze({ k: 1, cx: SCENE_W / 2, cy: SCENE_H / 2 }),
  torso: Object.freeze({ k: 1.9, cx: 690, cy: 650 }),
});

const SMOOTH = 10; // 指数平滑系数，越大越快

export function createCamera({ worldGroup, overlayGroup, view, extraLevels = {} }) {
  const levels = { ...LEVELS, ...extraLevels };
  const cur = { ...LEVELS.full };
  let target = LEVELS.full;
  let lastApplied = '';

  function apply() {
    const t = `translate(${SCENE_W / 2} ${SCENE_H / 2}) scale(${cur.k.toFixed(4)}) translate(${(-cur.cx).toFixed(2)} ${(-cur.cy).toFixed(2)})`;
    if (t === lastApplied) return;
    lastApplied = t;
    worldGroup.setAttribute('transform', t);
    overlayGroup.setAttribute('transform', t);
  }

  function setLevel(level) {
    if (!levels[level]) return;
    view.level = level;
    target = levels[level];
  }

  function update(dt) {
    const a = 1 - Math.exp(-SMOOTH * dt);
    for (const key of ['k', 'cx', 'cy']) {
      const d = target[key] - cur[key];
      cur[key] = Math.abs(d) < 0.001 ? target[key] : cur[key] + d * a;
    }
    apply();
  }

  /** 舞台坐标 → 世界坐标（使用当前正在渲染的镜头，动画中也一致）。 */
  function stageToWorld(p) {
    return { x: (p.x - SCENE_W / 2) / cur.k + cur.cx, y: (p.y - SCENE_H / 2) / cur.k + cur.cy };
  }

  /** 世界坐标 → 舞台坐标。 */
  function worldToStage(p) {
    return { x: (p.x - cur.cx) * cur.k + SCENE_W / 2, y: (p.y - cur.cy) * cur.k + SCENE_H / 2 };
  }

  apply();
  return { setLevel, update, stageToWorld, worldToStage, get k() { return cur.k; } };
}
