// 场景：defs、医院背景、吊尸、手术台、名牌与 Ecto 条。
import {
  BODY_TRANSFORM, ECTO_METER, HANG_X, HOOK_Y, PATIENT_LABEL_POS, TABLE_RECT,
} from '../config.js';
import { hoistTween } from '../logic/spares.js';
import { patientLabel } from '../logic/text.js';
import { svg } from './dom.js';

const SACK = '#cdb27c';
const SACK_DARK = '#b0935c';
const INK = '#2c2825';

/** 创建全部 <defs>（clipPath、滤镜、图案）。base.outerD 用于 body-clip。 */
function buildDefs(world, outerD) {
  const defs = svg('defs', {}, world);

  const shadow = svg('filter', { id: 'organ-shadow', x: '-20%', y: '-20%', width: '140%', height: '140%' }, defs);
  svg('feDropShadow', { dx: 0, dy: 1.5, stdDeviation: 1.6, 'flood-color': '#000', 'flood-opacity': 0.35 }, shadow);

  const bodyClip = svg('clipPath', { id: 'body-clip' }, defs);
  svg('path', { d: outerD }, bodyClip);
  // 半平面：R 为 Body_Space x < 280，L 为 x >= 280。
  const halfR = svg('clipPath', { id: 'half-R' }, defs);
  svg('rect', { x: -2000, y: -2000, width: 2280, height: 4600 }, halfR);
  const halfL = svg('clipPath', { id: 'half-L' }, defs);
  svg('rect', { x: 280, y: -2000, width: 2320, height: 4600 }, halfL);

  const skinClip = svg('clipPath', { id: 'skin-open-clip' }, defs);
  svg('path', { id: 'skin-open-path', 'clip-rule': 'evenodd', d: 'M-2000 -2000 H2600 V2600 H-2000 Z' }, skinClip);

  const tile = svg('pattern', { id: 'wall-tile', width: 80, height: 80, patternUnits: 'userSpaceOnUse' }, defs);
  svg('rect', { width: 80, height: 80, fill: '#1f3335' }, tile);
  svg('path', { d: 'M0 0H80M0 0V80', stroke: '#2b4244', 'stroke-width': 2, fill: 'none' }, tile);

  const cavity = svg('radialGradient', { id: 'cavity-grad', cx: '50%', cy: '50%', r: '60%' }, defs);
  svg('stop', { offset: '0%', 'stop-color': '#7a3a66' }, cavity);
  svg('stop', { offset: '100%', 'stop-color': '#2c1030' }, cavity);

  return defs;
}

function buildBackground(world) {
  const g = svg('g', { id: 'bg' }, world);
  svg('rect', { x: 0, y: 0, width: 1600, height: 900, fill: 'url(#wall-tile)' }, g);
  svg('rect', { x: 0, y: 0, width: 1600, height: 16, fill: '#0e1618' }, g); // 天花板导轨
  svg('rect', { x: 0, y: 880, width: 1600, height: 20, fill: '#0b1214' }, g); // 地面带
  svg('rect', { x: 0, y: 876, width: 1600, height: 4, fill: '#32474a' }, g);

  // 月亮窗
  svg('rect', { x: 1230, y: 70, width: 110, height: 130, rx: 8, fill: '#0b1530', stroke: '#4d6770', 'stroke-width': 6 }, g);
  svg('circle', { cx: 1285, cy: 120, r: 26, fill: '#f4ecc0' }, g);
  svg('circle', { cx: 1296, cy: 112, r: 22, fill: '#0b1530' }, g);
  svg('path', { d: 'M1230 135 H1340 M1285 70 V200', stroke: '#4d6770', 'stroke-width': 4 }, g);

  // 招牌
  svg('rect', { x: 215, y: 34, width: 190, height: 40, rx: 8, fill: '#10201a', stroke: '#7cff6b', 'stroke-width': 3 }, g);
  const t = svg('text', {
    x: 310, y: 62, 'text-anchor': 'middle', fill: '#7cff6b', 'font-size': 20, 'font-weight': 800,
    'font-family': 'Trebuchet MS, sans-serif', 'letter-spacing': 1,
  }, g);
  t.textContent = 'GHOUL HOSPITAL';
  return g;
}

function buildTable(world) {
  const g = svg('g', { id: 'table' }, world);
  const { x0, x1, y0, y1 } = TABLE_RECT;
  svg('rect', { x: x0 + 40, y: y1, width: 44, height: 50, fill: '#4b5c62', stroke: INK, 'stroke-width': 4 }, g);
  svg('rect', { x: x1 - 84, y: y1, width: 44, height: 50, fill: '#4b5c62', stroke: INK, 'stroke-width': 4 }, g);
  svg('rect', { x: x0, y: y0, width: x1 - x0, height: y1 - y0, rx: 28, fill: '#6f858c', stroke: INK, 'stroke-width': 5 }, g);
  svg('rect', { x: x0 + 18, y: y0 + 18, width: x1 - x0 - 36, height: y1 - y0 - 36, rx: 18, fill: '#9db1b8', stroke: '#5d7279', 'stroke-width': 3 }, g);
  return g;
}

/** 一具缝合人偶，局部原点为挂点（x 平移由外层负责）。 */
function buildDoll(index) {
  const g = svg('g', { class: 'hang-body' });
  svg('line', { x1: 0, y1: HOOK_Y, x2: 0, y2: 72, stroke: '#6b5a3a', 'stroke-width': 4 }, g);
  svg('path', { d: 'M-9 4 a9 9 0 1 1 18 0', fill: 'none', stroke: '#9aa7ab', 'stroke-width': 5 }, g);
  // 四肢
  const limb = (d) => svg('path', { d, fill: 'none', stroke: SACK_DARK, 'stroke-width': 17, 'stroke-linecap': 'round' }, g);
  limb('M-46 152 Q-70 205 -62 262');
  limb('M46 152 Q70 205 62 262');
  limb('M-22 282 L-27 362');
  limb('M22 282 L27 362');
  // 躯干与头
  svg('rect', { x: -48, y: 135, width: 96, height: 150, rx: 20, fill: SACK, stroke: INK, 'stroke-width': 3 }, g);
  svg('circle', { cx: 0, cy: 100, r: 28, fill: SACK, stroke: INK, 'stroke-width': 3 }, g);
  svg('path', { d: 'M-12 92 l8 8 m0 -8 l-8 8 M4 92 l8 8 m0 -8 l-8 8', stroke: INK, 'stroke-width': 3, 'stroke-linecap': 'round', fill: 'none' }, g);
  svg('path', { d: 'M-10 113 q10 6 20 0 M-6 109 v8 M0 111 v8 M6 109 v8', stroke: INK, 'stroke-width': 2, fill: 'none' }, g);
  // 躯干缝线
  svg('path', { d: 'M-30 160 l8 8 m0 -8 l-8 8 M22 160 l8 8 m0 -8 l-8 8 M-30 250 l8 8 m0 -8 l-8 8 M22 250 l8 8 m0 -8 l-8 8', stroke: '#6b5a3a', 'stroke-width': 3, 'stroke-linecap': 'round', fill: 'none' }, g);
  // 切开后的缝线空壳
  const slit = svg('g', { class: 'slit' }, g);
  svg('ellipse', { cx: 0, cy: 210, rx: 13, ry: 62, fill: '#1c1016', stroke: INK, 'stroke-width': 3 }, slit);
  svg('path', { d: 'M-20 165 h8 M-20 190 h8 M-20 215 h8 M-20 240 h8 M12 165 h8 M12 190 h8 M12 215 h8 M12 240 h8', stroke: '#6b5a3a', 'stroke-width': 3, 'stroke-linecap': 'round' }, slit);
  // 编号吊牌
  svg('rect', { x: -78, y: 290, width: 24, height: 20, rx: 4, fill: '#efe9da', stroke: INK, 'stroke-width': 2 }, g);
  const tag = svg('text', { x: -66, y: 305, 'text-anchor': 'middle', 'font-size': 14, 'font-weight': 800, fill: INK, 'font-family': 'sans-serif' }, g);
  tag.textContent = String(index + 1);
  return g;
}

export function createScene(world, assets) {
  buildDefs(world, assets.base.outerD);
  // 镜头组：随缩放平移。Ecto 条是 HUD，留在镜头组之外。
  const camGroup = svg('g', { id: 'cam-world' }, world);
  buildBackground(camGroup);
  const hangLayer = svg('g', { id: 'hang-layer' }, camGroup);
  buildTable(camGroup);
  const patientHost = svg('g', { id: 'patient-host' }, camGroup);
  const labelEl = svg('text', {
    x: PATIENT_LABEL_POS.x, y: PATIENT_LABEL_POS.y, 'text-anchor': 'middle', fill: '#f4efe1', 'font-size': 24, 'font-weight': 800,
    'font-family': 'Trebuchet MS, sans-serif', stroke: '#000', 'stroke-width': 4, 'paint-order': 'stroke',
  }, camGroup);
  const looseLayer = svg('g', { id: 'loose-layer' }, camGroup);
  const instrumentsLayer = svg('g', { id: 'instruments-layer' }, camGroup);

  // Ecto 条
  const ecto = svg('g', { id: 'ecto' }, world);
  const barW = 28;
  const barH = ECTO_METER.y1 - ECTO_METER.y0;
  svg('rect', { x: ECTO_METER.x - 4, y: ECTO_METER.y0 - 4, width: barW + 8, height: barH + 8, rx: 10, fill: '#0b1214', stroke: '#4d6770', 'stroke-width': 3 }, ecto);
  const ectoFill = svg('rect', { x: ECTO_METER.x, y: ECTO_METER.y0, width: barW, height: barH, rx: 6, fill: '#7cff6b' }, ecto);
  const ectoTitle = svg('text', { x: ECTO_METER.x + barW / 2, y: ECTO_METER.y0 - 16, 'text-anchor': 'middle', fill: '#7cff6b', 'font-size': 16, 'font-weight': 800 }, ecto);
  ectoTitle.textContent = 'ECTO';
  const ectoText = svg('text', { x: ECTO_METER.x + barW / 2, y: ECTO_METER.y1 + 28, 'text-anchor': 'middle', fill: '#f4efe1', 'font-size': 20, 'font-weight': 800 }, ecto);

  // 吊尸分组缓存：batch.index → { g, dolls[] }
  const hangGroups = new Map();

  function ensureGroup(batch) {
    let entry = hangGroups.get(batch.index);
    if (entry) return entry;
    const g = svg('g', {}, hangLayer);
    const dolls = batch.bodies.map((body, i) => {
      const d = buildDoll(i);
      d.setAttribute('transform', `translate(${HANG_X[i]} 0)`);
      g.appendChild(d);
      return d;
    });
    entry = { g, dolls, batch };
    hangGroups.set(batch.index, entry);
    return entry;
  }

  function sync(s) {
    // 吊尸
    const wanted = new Map();
    wanted.set(s.batch.index, s.batch);
    if (s.hoist.active && s.hoist.newBatch) wanted.set(s.hoist.newBatch.index, s.hoist.newBatch);
    for (const [idx, entry] of hangGroups) {
      if (!wanted.has(idx)) { entry.g.remove(); hangGroups.delete(idx); }
    }
    let oldY = 0;
    let newY = 0;
    if (s.hoist.active) {
      const t = hoistTween(s.hoist.t, { up: s.cfg.hoistUpS, down: s.cfg.hoistDownS, lift: s.cfg.hoistLift });
      oldY = t.oldY;
      newY = t.newY;
    }
    for (const [idx, batch] of wanted) {
      const entry = ensureGroup(batch);
      const isNew = s.hoist.active && s.hoist.newBatch && idx === s.hoist.newBatch.index;
      entry.g.setAttribute('transform', `translate(0 ${isNew ? newY : s.hoist.active ? oldY : 0})`);
      batch.bodies.forEach((body, i) => entry.dolls[i].classList.toggle('is-cut', body.cut));
    }

    // 名牌
    const showLabel = s.currentJob && s.phase !== 'board' && s.phase !== 'loading';
    labelEl.style.display = showLabel ? '' : 'none';
    if (showLabel) labelEl.textContent = patientLabel(s.currentJob);

    // Ecto
    const inRun = s.phase === 'arriving' || s.phase === 'operating' || s.phase === 'sewn' || s.phase === 'activating';
    ecto.style.display = inRun ? '' : 'none';
    if (inRun) {
      const ratio = Math.max(0, Math.min(1, s.ecto / s.cfg.ectoMax));
      const h = barH * ratio;
      ectoFill.setAttribute('y', String(ECTO_METER.y1 - h));
      ectoFill.setAttribute('height', String(h));
      const low = ratio < 0.25;
      ectoFill.setAttribute('fill', low ? '#ff5a4a' : '#7cff6b');
      ectoText.textContent = String(Math.ceil(s.ecto));
      ecto.classList.toggle('ecto-low', low && s.phase === 'operating' && s.zipper > 0);
    }
  }

  return { camGroup, hangLayer, patientHost, looseLayer, instrumentsLayer, sync, BODY_TRANSFORM };
}
