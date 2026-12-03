// 标本冰箱：左侧面板里的一台冰箱。丢进去的部件在冰箱内部按缩小后的物理继续掉落、堆叠。
// 逻辑层只知道"标本罐里有哪些部件"（s.jars）；这里的物理仅用于显示，复用 physics.js 的纯函数。
import { GRAVITY, SPECIMEN_JARS_RECT } from '../config.js';
import { addBody, createWorld, removeBody, step } from '../logic/physics.js';
import { svg } from './dom.js';

/** 冰箱里部件相对世界尺寸的缩放。 */
export const FRIDGE_SCALE = 0.5;
/** 重力按缩放折算，使缩小后的下落观感与外面一致。 */
const FRIDGE_GRAVITY = GRAVITY * 0.5;

const INK = '#2c2825';
/** 冰箱内腔（舞台坐标，与左面板同一坐标系）。 */
const INNER = { x: 20, y: 352, w: 160, h: 490 };

export function createFridge({ svgEl, view }) {
  const root = svg('g', { id: 'fridge' }, svgEl);

  // ---- 箱体 ----
  svg('rect', { x: 26, y: 872, width: 28, height: 14, rx: 3, fill: '#5b6b68', stroke: INK, 'stroke-width': 3 }, root);
  svg('rect', { x: 146, y: 872, width: 28, height: 14, rx: 3, fill: '#5b6b68', stroke: INK, 'stroke-width': 3 }, root);
  svg('rect', { x: 6, y: 322, width: 188, height: 556, rx: 18, fill: '#d9e8e4', stroke: INK, 'stroke-width': 4 }, root);
  svg('rect', { x: 12, y: 328, width: 176, height: 20, rx: 8, fill: '#bcd3ce' }, root);
  const label = svg('text', {
    x: 100, y: 343, 'text-anchor': 'middle', fill: INK, 'font-size': 12, 'font-weight': 800,
    'font-family': 'Trebuchet MS, sans-serif', 'letter-spacing': 1.5,
  }, root);
  label.textContent = 'SPECIMENS';

  // ---- 内腔 ----
  const defs = svg('defs', {}, root);
  const grad = svg('linearGradient', { id: 'fridge-inner', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
  svg('stop', { offset: '0%', 'stop-color': '#1d3a40' }, grad);
  svg('stop', { offset: '100%', 'stop-color': '#0f2226' }, grad);
  const glass = svg('linearGradient', { id: 'fridge-glass', x1: 0, y1: 0, x2: 1, y2: 1 }, defs);
  svg('stop', { offset: '0%', 'stop-color': '#ffffff', 'stop-opacity': 0.42 }, glass);
  svg('stop', { offset: '35%', 'stop-color': '#ffffff', 'stop-opacity': 0.06 }, glass);
  svg('stop', { offset: '60%', 'stop-color': '#ffffff', 'stop-opacity': 0.0 }, glass);
  svg('stop', { offset: '100%', 'stop-color': '#bfefff', 'stop-opacity': 0.16 }, glass);

  const inner = svg('rect', { class: 'fridge-inner', x: INNER.x, y: INNER.y, width: INNER.w, height: INNER.h, rx: 8, fill: 'url(#fridge-inner)', stroke: INK, 'stroke-width': 3 }, root);
  const itemsLayer = svg('g', { id: 'fridge-items' }, root);
  // 玻璃门反光（不拦截点击）
  svg('rect', { x: INNER.x, y: INNER.y, width: INNER.w, height: INNER.h, rx: 8, fill: 'url(#fridge-glass)', 'pointer-events': 'none' }, root);
  svg('path', { d: `M${INNER.x + 18} ${INNER.y + 8} L${INNER.x + 54} ${INNER.y + 8} L${INNER.x + 8} ${INNER.y + 130} L${INNER.x + 8} ${INNER.y + 70} Z`, fill: '#fff', opacity: 0.1, 'pointer-events': 'none' }, root);

  // 把手与计数牌
  svg('rect', { x: 184, y: 520, width: 6, height: 96, rx: 3, fill: '#8fa6a1', stroke: INK, 'stroke-width': 2 }, root);
  const counter = svg('text', {
    x: 100, y: 865, 'text-anchor': 'middle', fill: INK, 'font-size': 14, 'font-weight': 800, 'font-family': 'Trebuchet MS, sans-serif',
  }, root);

  // ---- 内部物理（舞台坐标） ----
  const world = createWorld(
    { left: INNER.x + 3, right: INNER.x + INNER.w - 3, top: INNER.y + 3, bottom: INNER.y + INNER.h - 3 },
    { gravity: FRIDGE_GRAVITY },
  );
  let seq = 0;
  let lastCount = -1;
  let hot = false;

  /** 让物理世界里的部件与 s.jars 保持一致：新增的从投放点落下，离开的移除。 */
  function syncBodies(s) {
    const ids = new Set(s.jars.map((j) => j.iid));
    for (const b of [...world.bodies]) if (!ids.has(b.iid)) removeBody(world, b.iid);
    for (const inst of s.jars) {
      if (world.bodies.some((b) => b.iid === inst.iid)) continue;
      const r = Math.max(5, (s.radii[inst.partId] ?? 20) * FRIDGE_SCALE);
      const drop = view.lastDrop ?? { x: INNER.x + INNER.w / 2, y: INNER.y + 20 };
      const b = world.bounds;
      seq += 1;
      addBody(world, {
        iid: inst.iid,
        x: Math.max(b.left + r, Math.min(b.right - r, drop.x + (Math.random() - 0.5) * 20)),
        y: Math.max(b.top + r, Math.min(b.bottom - r, drop.y)),
        vx: (Math.random() - 0.5) * 60,
        vy: 0,
        angle: Math.random() * 360,
        av: (Math.random() - 0.5) * 240,
        r,
        spawnSeq: seq,
      });
    }
    if (s.jars.length !== lastCount) {
      lastCount = s.jars.length;
      counter.textContent = `${s.jars.length} / ${s.cfg.jarCapacity}`;
    }
  }

  function stepPhysics(dt) {
    step(world, dt);
  }

  /** 某个部件在冰箱里的当前位姿（舞台坐标）。 */
  function pose(iid) {
    for (const b of world.bodies) if (b.iid === iid) return b;
    return null;
  }

  /** 拖着部件悬停在冰箱上方时高亮。 */
  function setHot(on) {
    if (on === hot) return;
    hot = on;
    inner.setAttribute('stroke', on ? '#7cff6b' : INK);
    inner.setAttribute('stroke-width', on ? '5' : '3');
  }

  return { layer: itemsLayer, syncBodies, step: stepPhysics, pose, setHot, rect: SPECIMEN_JARS_RECT };
}
