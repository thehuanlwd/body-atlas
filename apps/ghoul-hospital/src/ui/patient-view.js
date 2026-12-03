// 病人身体视图，Body_Space 内部，外层套 Body_Transform。
//
// 层序（自下而上）：
//   1 body-base      轮廓底色与怪物发光
//   2 placed-limb    肢体骨骼（肌肉未解开时放这里，被肌肉盖住）
//   3 placed-under   躯干部件（拉链全开但皮瓣未全开时，被肌肉与皮瓣盖住）
//   4 flesh-static   除皮瓣外的全部肌肉，不透明。解开的肢体用 peel-mask 挖掉对应一段
//   5 cavity         胸腹腔，任一皮瓣翻开时显示
//   6 flaps          4 片皮瓣
//   7 skin           皮肤，镜头放大时淡出
//   8 lineart        线稿
//   9 zipper         拉链，镜头放大时淡出
//  10 placed-over    已解开区域的部件（躯干打开后的躯干部件、肌肉解开后的肢体骨骼），可抓取
//  11 placed-slots   被取走的部件在原位留下的虚线轮廓，画在最上面，不拦截点击
//  肢体肌肉另有 limb-flap 分组（在 flesh-static 之上、cavity 之下），点击后沿肢体外缘翻过去
import { BODY_TRANSFORM, MONSTERS } from '../config.js';
import { LIMB_IDS } from '../logic/limbs.js';
import { ZIPPER_A, ZIPPER_B, handlePoint, skinClipD } from '../logic/zipper.js';
import { svg } from './dom.js';

const FLAP_MUSCLES = {
  chest: ['upperPectoralis', 'midLowerPectoralis'],
  belly: ['upperAbdominals', 'lowerAbdominals', 'obliques'],
};
const FLAP_SET = new Set([...FLAP_MUSCLES.chest, ...FLAP_MUSCLES.belly]);
const FLAPS = [
  { id: 'chestR', group: 'chest', side: 'R' },
  { id: 'chestL', group: 'chest', side: 'L' },
  { id: 'bellyR', group: 'belly', side: 'R' },
  { id: 'bellyL', group: 'belly', side: 'L' },
];

function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  const c = (v) => Math.max(0, Math.min(255, Math.round(v * f)));
  return `rgb(${c((n >> 16) & 255)}, ${c((n >> 8) & 255)}, ${c(n & 255)})`;
}

/**
 * @param {SVGElement} host
 * @param {object} assets 男性图层 JSON
 * @param {{level: string}} view
 * @param {{limbs: Record<string, {bones: {d: string, width: number}[]}>}} limbGeo buildLimbGeometry 的输出
 */
export function createPatientView(host, assets, view, limbGeo) {
  const T = BODY_TRANSFORM;
  const defs = host.ownerSVGElement.querySelector('defs');
  const fade = svg('g', { id: 'patient-fade' }, host);
  const root = svg('g', { id: 'patient', transform: `translate(${T.tx} ${T.ty}) rotate(${T.rot}) scale(${T.s})` }, fade);
  const outerD = assets.base.outerD;

  // 解开肢体肌肉的遮罩：白底，解开的肢体沿骨骼挖出一条黑色通道
  const mask = svg('mask', { id: 'peel-mask', maskUnits: 'userSpaceOnUse', x: -300, y: -300, width: 1200, height: 1700 }, defs);
  svg('rect', { x: -300, y: -300, width: 1200, height: 1700, fill: '#fff' }, mask);
  const holes = {};
  for (const id of LIMB_IDS) {
    const g = svg('g', { class: 'peel-hole', style: 'opacity:0' }, mask);
    for (const b of limbGeo.limbs[id].bones) {
      svg('path', { d: b.d, fill: '#000', stroke: '#000', 'stroke-width': b.width, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, g);
    }
    holes[id] = g;
  }

  // 躯干肌肉遮罩：四条肢体的范围永久挖掉（肢体肌肉由各自的可翻转分组负责）
  const staticMask = svg('mask', { id: 'static-mask', maskUnits: 'userSpaceOnUse', x: -300, y: -300, width: 1200, height: 1700 }, defs);
  svg('rect', { x: -300, y: -300, width: 1200, height: 1700, fill: '#fff' }, staticMask);
  // 每条肢体自己的范围遮罩：只露出该肢体
  for (const id of LIMB_IDS) {
    const region = svg('mask', { id: `limb-region-${id}`, maskUnits: 'userSpaceOnUse', x: -300, y: -300, width: 1200, height: 1700 }, defs);
    for (const b of limbGeo.limbs[id].bones) {
      const attrs = { d: b.d, 'stroke-width': b.width, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' };
      svg('path', { ...attrs, fill: '#000', stroke: '#000' }, staticMask);
      svg('path', { ...attrs, fill: '#fff', stroke: '#fff' }, region);
    }
  }

  // 工单板阶段的盖布
  const cloth = svg('g', { id: 'cloth' }, root);
  svg('path', { d: outerD, fill: '#e4e1d6', stroke: '#cfcbbf', 'stroke-width': 18, 'stroke-linejoin': 'round' }, cloth);
  svg('path', { d: outerD, fill: '#e4e1d6' }, cloth);
  svg('path', { d: 'M150 300 q60 20 120 0 M290 520 q80 14 140 -6 M180 700 q50 12 100 0 M300 160 q30 40 10 90', stroke: '#c7c3b5', 'stroke-width': 4, fill: 'none', 'stroke-linecap': 'round' }, cloth);

  const body = svg('g', { id: 'patient-body' }, root);

  // 1. body-base
  const base = svg('path', { d: outerD, fill: '#556', stroke: 'none', 'pointer-events': 'none' }, body);

  // 2. placed-limb、3. placed-under
  const placedLimb = svg('g', { id: 'placed-limb' }, body);
  const placedUnder = svg('g', { id: 'placed-under' }, body);

  // 4. flesh-static：躯干的不透明肌肉，遮挡其下的骨骼；四肢范围由 limb-flap 分组负责
  const flesh = svg('g', { 'clip-path': 'url(#body-clip)', mask: 'url(#static-mask)' }, body);
  const muscleIds = assets.flesh.partOrder.filter((id) => !FLAP_SET.has(id));
  for (const id of muscleIds) {
    const p = assets.flesh.parts[id];
    svg('path', { d: p.d, fill: p.defaultFill, stroke: '#2c2825', 'stroke-width': 0.8 }, flesh);
  }

  // 4b. limb-flap：四条肢体各自的肌肉，点击后像皮瓣一样翻过去，露出骨骼
  const limbEls = {};
  const foldTransform = (id, k) => {
    const f = limbGeo.limbs[id].fold;
    return `translate(${f.x.toFixed(1)}px, ${f.y.toFixed(1)}px) rotate(${f.phi.toFixed(2)}deg) scaleX(${k}) rotate(${(-f.phi).toFixed(2)}deg) translate(${(-f.x).toFixed(1)}px, ${(-f.y).toFixed(1)}px)`;
  };
  for (const id of LIMB_IDS) {
    // 不套 body-clip：翻出去的那一条要能显示在身体轮廓之外
    const g = svg('g', { class: 'limb-flap', 'data-limb': id, mask: `url(#limb-region-${id})` }, body);
    g.style.transform = foldTransform(id, 1);
    for (const mid of muscleIds) {
      const p = assets.flesh.parts[mid];
      svg('path', { d: p.d, fill: p.defaultFill, stroke: '#2c2825', 'stroke-width': 0.8, 'data-peel': '' }, g);
    }
    limbEls[id] = g;
  }

  // 5. cavity
  const cavity = svg('g', { id: 'cavity', style: 'display:none' }, body);
  for (const id of ['chest', 'abdomen', 'pelvis_zone']) {
    const p = assets.skin.parts[id];
    if (p) svg('path', { d: p.d, fill: 'url(#cavity-grad)', stroke: '#1c0b22', 'stroke-width': 2, 'data-flap-toggle': '' }, cavity);
  }

  // 6. flaps：外层固定裁剪，内层负责翻转动画
  const flapEls = {};
  for (const f of FLAPS) {
    const clipHolder = svg('g', { 'clip-path': `url(#half-${f.side})` }, body);
    const g = svg('g', { class: 'flap', 'data-flap': f.id, 'data-side': f.side }, clipHolder);
    for (const id of FLAP_MUSCLES[f.group]) {
      const p = assets.flesh.parts[id];
      svg('path', { d: p.d, fill: p.defaultFill, stroke: '#2c2825', 'stroke-width': 0.8, 'data-flap-toggle': '' }, g);
    }
    flapEls[f.id] = g;
  }

  // 7. skin：躯干与肢体镜头下整体淡出
  // 解开的肢体在皮肤上也开一个窗口，这样全身镜头下也看得到露出的骨骼
  const skinOuter = svg('g', { class: 'fade-toggle', mask: 'url(#peel-mask)' }, body);
  const skinHolder = svg('g', { 'clip-path': 'url(#skin-open-clip)' }, skinOuter);
  const skin = svg('path', { d: outerD, fill: '#9DBF8A' }, skinHolder);
  const seams = svg('g', { stroke: '#2c2825', 'stroke-width': 1.2, 'stroke-dasharray': '5 4', fill: 'none', opacity: 0.45 }, skinHolder);
  for (const d of assets.skin.seams ?? []) svg('path', { d }, seams);

  // 8. lineart：肢体 / 躯干的细线跟随肌肉一起被挖掉，外轮廓保持
  const lineart = svg('g', { fill: 'none', stroke: '#2c2825', 'stroke-linejoin': 'round', 'pointer-events': 'none' }, body);
  svg('path', { d: outerD, 'stroke-width': 2.6 }, lineart);
  const inkLines = svg('g', { mask: 'url(#peel-mask)' }, lineart);
  if (assets.base.limbD) svg('path', { d: assets.base.limbD, 'stroke-width': 1.3, opacity: 0.6 }, inkLines);
  if (assets.base.torsoD) svg('path', { d: assets.base.torsoD, 'stroke-width': 1.3, opacity: 0.6 }, inkLines);

  // 9. zipper：只是"切口前沿"的标记，由手术刀拉开、针线缝回
  const zip = svg('g', { id: 'zipper', class: 'fade-toggle', 'pointer-events': 'none' }, body);
  svg('line', { x1: ZIPPER_A.x, y1: ZIPPER_A.y, x2: ZIPPER_B.x, y2: ZIPPER_B.y, stroke: '#2c2825', 'stroke-width': 3, 'stroke-dasharray': '2 5', opacity: 0.45 }, zip);
  const teeth = svg('line', { x1: ZIPPER_A.x, y1: ZIPPER_A.y, x2: ZIPPER_A.x, y2: ZIPPER_A.y, stroke: '#d8d8d8', 'stroke-width': 6, 'stroke-dasharray': '3 3' }, zip);
  const stitches = svg('path', { stroke: '#3a2a1a', 'stroke-width': 3, 'stroke-linecap': 'round', fill: 'none', style: 'display:none' }, zip);
  {
    let d = '';
    for (let y = ZIPPER_A.y + 10; y < ZIPPER_B.y; y += 20) d += `M${ZIPPER_A.x - 9} ${y - 7} l18 14 M${ZIPPER_A.x + 9} ${y - 7} l-18 14 `;
    d += `M${ZIPPER_A.x} ${ZIPPER_A.y} V${ZIPPER_B.y}`;
    stitches.setAttribute('d', d);
  }
  const handle = svg('g', { class: 'zip-handle' }, zip);
  svg('rect', { x: -11, y: -17, width: 22, height: 34, rx: 7, fill: '#e8c15a', stroke: '#2c2825', 'stroke-width': 3 }, handle);
  svg('circle', { cx: 0, cy: 7, r: 4, fill: '#2c2825' }, handle);

  // 10. placed-over
  const placedOver = svg('g', { id: 'placed-over' }, body);

  // 11. placed-slots：被取走的部件在原位留下的虚线轮廓。画在部件之上，原位被别的部件盖住时仍然看得见；不拦截点击
  const placedSlots = svg('g', { id: 'placed-slots', 'pointer-events': 'none' }, body);

  const state = { runId: null, zipper: null, flaps: '', limbs: '' };

  function styleForJob(job) {
    const m = MONSTERS[job.monsterType];
    base.setAttribute('fill', shade(m.skin, 0.45));
    base.style.filter = `drop-shadow(0 0 9px ${m.glow})`;
    skin.setAttribute('fill', m.skin);
    skin.setAttribute('opacity', String(m.skinOpacity));
  }

  function sync(s) {
    const board = s.phase === 'board' || s.phase === 'loading';
    cloth.style.display = board ? '' : 'none';
    body.style.display = board ? 'none' : '';
    if (board || !s.currentJob) {
      fade.style.opacity = '1';
      fade.setAttribute('transform', '');
      return;
    }

    if (state.runId !== s.runId) { state.runId = s.runId; styleForJob(s.currentJob); state.zipper = null; }

    // 淡入 / 消散
    let op = 1;
    let dy = 0;
    if (s.phase === 'arriving' && s.phaseTimer) op = Math.max(0, Math.min(1, 1 - s.phaseTimer.t / s.cfg.arrivalS));
    if (s.phase === 'fading') {
      op = s.fadeDone || !s.phaseTimer ? 0 : Math.max(0, s.phaseTimer.t / s.cfg.fadeS);
      dy = 20 * (1 - op);
    }
    fade.style.opacity = String(op);
    fade.setAttribute('transform', `translate(0 ${-dy})`);

    // 拉链
    if (state.zipper !== s.zipper) {
      state.zipper = s.zipper;
      document.getElementById('skin-open-path').setAttribute('d', skinClipD(s.zipper));
      const h = handlePoint(s.zipper);
      handle.setAttribute('transform', `translate(${h.x} ${h.y})`);
      teeth.setAttribute('x2', String(h.x));
      teeth.setAttribute('y2', String(h.y));
    }
    const stitched = s.phase === 'sewn' || s.phase === 'activating' || s.phase === 'evaluation';
    stitches.style.display = stitched ? '' : 'none';
    teeth.style.display = stitched ? 'none' : '';
    handle.style.display = s.phase === 'activating' || s.phase === 'evaluation' || s.phase === 'fading' ? 'none' : '';

    // 皮瓣
    const flapKey = `${+s.flaps.chestR}${+s.flaps.chestL}${+s.flaps.bellyR}${+s.flaps.bellyL}`;
    if (state.flaps !== flapKey) {
      state.flaps = flapKey;
      for (const f of FLAPS) flapEls[f.id].classList.toggle('is-open', s.flaps[f.id]);
      cavity.style.display = flapKey.includes('1') ? '' : 'none';
    }

    // 肢体肌肉解开
    const limbKey = LIMB_IDS.map((id) => +s.limbOpen[id]).join('');
    if (state.limbs !== limbKey) {
      state.limbs = limbKey;
      for (const id of LIMB_IDS) {
        holes[id].style.opacity = s.limbOpen[id] ? '1' : '0';
        limbEls[id].style.transform = foldTransform(id, s.limbOpen[id] ? -0.28 : 1);
        limbEls[id].classList.toggle('is-open', s.limbOpen[id]);
      }
    }

    // 放大后（躯干或肢体镜头）隐藏皮肤与拉链，露出肌肉
    const zoomed = view.level !== 'full';
    skinOuter.style.opacity = zoomed ? '0' : '1';
    zip.style.opacity = zoomed ? '0' : '1';
    // 透明的皮肤仍会拦截点击；放大后必须让点击穿过去，落到下面的肌肉上
    skinOuter.style.pointerEvents = zoomed ? 'none' : '';
    body.classList.toggle('torso-view', view.level === 'torso');
    body.classList.toggle('limb-view', LIMB_IDS.includes(view.level));
  }

  return { root, layers: { limb: placedLimb, under: placedUnder, slots: placedSlots, over: placedOver }, sync };
}
