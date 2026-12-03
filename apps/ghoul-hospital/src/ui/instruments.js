// 器械盘：手术刀、针线与发条钥匙。按住鼠标抓起，松手后自动飞回盘子。
// 本模块只管图形与位置，使用规则（切吊尸、拉开 / 缝合拉链）在 input.js。
import { svg } from './dom.js';

const INK = '#2c2825';
const TILT = 22; // 摆放与握持时的倾角，度
const RETURN_S = 0.28;

/** 盘子范围与三件器械尖端的归位点（世界坐标，位于手术台左侧）。 */
const TRAY = { x: 214, y: 470, w: 216, h: 270 };
const HOME = {
  knife: { x: 262, y: 690 },
  needle: { x: 322, y: 690 },
  key: { x: 384, y: 690 },
};
const LABELS = [['knife', 'KNIFE'], ['needle', 'NEEDLE'], ['key', 'TWISTER']];

function easeOut(v) {
  const q = 1 - v;
  return 1 - q * q * q;
}

function buildKnife(parent) {
  const g = svg('g', { class: 'instrument', 'data-instrument': 'knife' }, parent);
  svg('rect', { x: -24, y: -104, width: 48, height: 112, fill: 'transparent' }, g); // 加大抓取范围
  svg('path', { d: 'M0 0 L-10 -30 L-10 -54 L10 -54 L10 -14 Z', fill: '#e3ebef', stroke: INK, 'stroke-width': 2.2, 'stroke-linejoin': 'round' }, g);
  svg('path', { d: 'M-4 -8 L-4 -50', stroke: '#fff', 'stroke-width': 2, opacity: 0.8 }, g);
  svg('rect', { x: -14, y: -59, width: 28, height: 6, rx: 2, fill: '#8d8d8d', stroke: INK, 'stroke-width': 2 }, g);
  svg('rect', { x: -9, y: -102, width: 18, height: 44, rx: 5, fill: '#7a4b2a', stroke: INK, 'stroke-width': 2.2 }, g);
  svg('path', { d: 'M-3 -96 V-66', stroke: '#a8714a', 'stroke-width': 3, 'stroke-linecap': 'round' }, g);
  return g;
}

/**
 * 发条钥匙：用来拧部件的搞笑道具。黄铜蝴蝶形把手上有一对呆萌的大眼睛，拧的时候瞳孔会转晕。
 * 局部原点在钥匙齿的尖端（对准鼠标处），向上依次是钥匙杆、把手。
 */
function buildKey(parent) {
  const BRASS = '#d9a53b';
  const g = svg('g', { class: 'instrument', 'data-instrument': 'key' }, parent);
  svg('rect', { x: -26, y: -108, width: 52, height: 116, fill: 'transparent' }, g);
  // 钥匙杆与齿
  svg('rect', { x: -4, y: -66, width: 8, height: 62, rx: 2, fill: BRASS, stroke: INK, 'stroke-width': 2.2 }, g);
  svg('path', { d: 'M4 -4 h9 v7 h-9 Z M4 -16 h7 v6 h-7 Z', fill: BRASS, stroke: INK, 'stroke-width': 2, 'stroke-linejoin': 'round' }, g);
  svg('path', { d: 'M-4 0 h8 v-2 h-8 Z', fill: BRASS, stroke: INK, 'stroke-width': 1.5 }, g);
  // 蝴蝶形把手：两片翅膀
  svg('path', { d: 'M0 -70 C-34 -104 -40 -62 -6 -66 Z', fill: BRASS, stroke: INK, 'stroke-width': 2.4, 'stroke-linejoin': 'round' }, g);
  svg('path', { d: 'M0 -70 C34 -104 40 -62 6 -66 Z', fill: BRASS, stroke: INK, 'stroke-width': 2.4, 'stroke-linejoin': 'round' }, g);
  svg('circle', { cx: 0, cy: -68, r: 7, fill: '#f0c868', stroke: INK, 'stroke-width': 2.2 }, g);
  // 呆萌大眼睛（放在两片翅膀上）：白眼珠加会转的瞳孔
  for (const ex of [-17, 17]) {
    const eye = svg('g', { transform: `translate(${ex} -80)` }, g);
    svg('circle', { r: 8.5, fill: '#fff', stroke: INK, 'stroke-width': 2 }, eye);
    const pupil = svg('g', { class: 'key-pupil' }, eye);
    svg('circle', { cx: 2.6, cy: 1.8, r: 3.6, fill: INK }, pupil);
  }
  // 笑嘴
  svg('path', { d: 'M-6 -61 Q0 -55 6 -61', fill: 'none', stroke: INK, 'stroke-width': 2, 'stroke-linecap': 'round' }, g);
  return g;
}

function buildNeedle(parent) {
  const g = svg('g', { class: 'instrument', 'data-instrument': 'needle' }, parent);
  svg('rect', { x: -24, y: -104, width: 48, height: 112, fill: 'transparent' }, g);
  svg('line', { x1: 0, y1: 0, x2: 0, y2: -92, stroke: INK, 'stroke-width': 7, 'stroke-linecap': 'round' }, g);
  svg('line', { x1: 0, y1: 0, x2: 0, y2: -92, stroke: '#e8eef0', 'stroke-width': 4, 'stroke-linecap': 'round' }, g);
  svg('ellipse', { cx: 0, cy: -82, rx: 2.4, ry: 7, fill: INK }, g);
  svg('path', { d: 'M0 -82 C30 -90 38 -52 16 -42 C-8 -32 20 -16 8 -4', fill: 'none', stroke: INK, 'stroke-width': 5.5, 'stroke-linecap': 'round' }, g);
  svg('path', { d: 'M0 -82 C30 -90 38 -52 16 -42 C-8 -32 20 -16 8 -4', fill: 'none', stroke: '#d9534f', 'stroke-width': 3, 'stroke-linecap': 'round' }, g);
  return g;
}

export function createInstruments({ layer, getScale = () => 1 }) {
  const root = svg('g', { id: 'instruments' }, layer);

  // 盘子
  const tray = svg('g', { id: 'tray' }, root);
  const trayFrame = svg('rect', { x: TRAY.x, y: TRAY.y, width: TRAY.w, height: TRAY.h, rx: 16, fill: '#4b5c62', stroke: INK, 'stroke-width': 5 }, tray);
  svg('rect', { x: TRAY.x + 12, y: TRAY.y + 12, width: TRAY.w - 24, height: TRAY.h - 24, rx: 10, fill: '#9db1b8', stroke: '#5d7279', 'stroke-width': 3 }, tray);
  const title = svg('text', { x: TRAY.x + TRAY.w / 2, y: TRAY.y + 38, 'text-anchor': 'middle', fill: INK, 'font-size': 15, 'font-weight': 800, 'font-family': 'Trebuchet MS, sans-serif', 'letter-spacing': 1 }, tray);
  title.textContent = 'INSTRUMENTS';
  for (const [kind, label] of LABELS) {
    const t = svg('text', { x: HOME[kind].x + 6, y: HOME[kind].y + 26, 'text-anchor': 'middle', fill: INK, 'font-size': 13, 'font-weight': 800, 'font-family': 'Trebuchet MS, sans-serif' }, tray);
    t.textContent = label;
  }

  const nodes = { knife: buildKnife(root), needle: buildNeedle(root), key: buildKey(root) };
  const pos = { knife: { ...HOME.knife }, needle: { ...HOME.needle }, key: { ...HOME.key } };
  const returning = {}; // kind → { from, t }
  let held = null;
  let enabled = true;

  function place(kind) {
    // 手持时按镜头倍数反向缩放，放大镜头下器械仍保持屏幕上的正常大小
    const sc = held === kind ? 1 / getScale() : 1;
    nodes[kind].setAttribute('transform', `translate(${pos[kind].x.toFixed(2)} ${pos[kind].y.toFixed(2)}) rotate(${TILT}) scale(${sc.toFixed(4)})`);
  }
  for (const kind of Object.keys(nodes)) place(kind);

  /** 抓起：尖端对准指针。 */
  function pickup(kind, pt) {
    held = kind;
    delete returning[kind];
    pos[kind] = { x: pt.x, y: pt.y };
    nodes[kind].classList.add('is-held');
    place(kind);
  }

  function move(pt) {
    if (!held) return;
    pos[held] = { x: pt.x, y: pt.y };
    place(held);
  }

  /** 放下：自动飞回盘子。 */
  function drop() {
    if (!held) return;
    returning[held] = { from: { ...pos[held] }, t: 0 };
    nodes[held].classList.remove('is-held', 'is-using');
    held = null;
    setTrayHot(false);
  }

  /** 按住鼠标使用中：器械高亮。 */
  function setUsing(on) {
    if (held) nodes[held].classList.toggle('is-using', on);
  }

  /** 世界坐标点是否在盘子范围内（点盘子才能放下器械）。 */
  function inTray(pt) {
    return pt.x >= TRAY.x && pt.x <= TRAY.x + TRAY.w && pt.y >= TRAY.y && pt.y <= TRAY.y + TRAY.h;
  }

  /** 手持器械移到盘子上方时高亮盘子，提示"点这里放下"。 */
  function setTrayHot(on) {
    trayFrame.setAttribute('stroke', on ? '#7cff6b' : INK);
    trayFrame.setAttribute('stroke-width', on ? '7' : '5');
  }

  function update(dt) {
    for (const kind of Object.keys(returning)) {
      const r = returning[kind];
      r.t += dt;
      const k = Math.min(1, r.t / RETURN_S);
      const e = easeOut(k);
      pos[kind] = { x: r.from.x + (HOME[kind].x - r.from.x) * e, y: r.from.y + (HOME[kind].y - r.from.y) * e };
      place(kind);
      if (k >= 1) delete returning[kind];
    }
    if (held) place(held); // 镜头缩放动画中保持屏幕大小
  }

  /**
   * visible：镜头在全身级别时器械盘与盘里的器械才显示；usable：当前阶段可操作。
   * 手里拿着的器械在任何镜头级别都保持显示。
   */
  function setState({ visible, usable }) {
    tray.style.opacity = visible ? (usable ? '1' : '0.55') : '0';
    for (const kind of Object.keys(nodes)) {
      const inHand = held === kind;
      nodes[kind].style.opacity = inHand || visible ? (usable || inHand ? '1' : '0.55') : '0';
      nodes[kind].style.pointerEvents = visible && usable && !inHand ? '' : 'none';
    }
    enabled = visible && usable;
  }
  return {
    pickup, move, drop, update, setState, setUsing, inTray, setTrayHot,
    get held() { return held; },
    get enabled() { return enabled; },
  };
}

