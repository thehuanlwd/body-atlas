// 部件视图：每个 Part_Instance 一个 <g data-iid>，按状态与所在区域挂到不同的层。
//   loose  → 世界层（Scene 空间）        held   → 覆盖层（Scene 空间，面板之上）
//   jarred → 冰箱（舞台坐标，缩小）       placed → 病人组（Body_Space），按区域分层：
//     肢体骨骼：肌肉未解开放在 placed-limb（被肌肉盖住），解开后放在 placed-over
//     躯干部件：拉链全开但皮瓣未全开放在 placed-under，Body_Open 后放在 placed-over，拉链未全开时隐藏
import { BODY_TRANSFORM } from '../config.js';
import { isBodyOpen, occupiedParts } from '../logic/session.js';
import { limbOf } from '../logic/limbs.js';
import { angleDiff } from '../logic/snap.js';
import { sceneToBody } from '../logic/transform.js';
import { crackPolygon } from '../logic/spares.js';
import { FRIDGE_SCALE } from './fridge.js';
import { svg } from './dom.js';

export function createPartsView({ table, defs, looseLayer, heldLayer, placed, fridge, view }) {
  const S = BODY_TRANSFORM.s;
  const nodes = new Map(); // iid → { g, last, kind, rank, parent, hidden, clipId }

  // 解剖叠放顺序（越小越靠下）：除胸骨（sternum_ribs）外的骨骼在最下，脏腑其次，胸骨在最上。
  const orderIndex = new Map(table.order.map((id, i) => [id, i]));
  const rankOf = (partId) => {
    if (partId === 'sternum_ribs') return 1000;
    const i = orderIndex.get(partId) ?? 0;
    return table.defs[partId].kind === 'organ' ? 100 + i : i;
  };

  function create(inst) {
    const def = table.defs[inst.partId];
    const g = svg('g', { class: `part attr-${inst.attribute}`, 'data-iid': inst.iid, 'data-rank': rankOf(inst.partId) });
    const local = svg('g', { class: 'part-local' }, g);
    if (def.kind === 'bone') {
      const inner = svg('g', { transform: `translate(${-def.render.cx} ${-def.render.cy})` }, local);
      svg('path', { class: 'bone-fill', d: def.render.fillD }, inner);
      svg('path', { class: 'bone-ink', d: def.render.inkD }, inner);
    } else {
      const { sx, sy, vbW, vbH } = def.render;
      const inner = svg('g', { transform: `scale(${sx} ${sy}) translate(${-vbW / 2} ${-vbH / 2})` }, local);
      inner.innerHTML = def.render.svg;
    }
    if (inst.attribute === 'Cracked') {
      const id = `crack-${inst.iid}`;
      const clip = svg('clipPath', { id }, defs);
      const pts = crackPolygon(def.localBBox, inst.crackSeed);
      svg('path', { d: `M${pts.map((p) => `${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' L')} Z` }, clip);
      local.setAttribute('clip-path', `url(#${id})`);
    }
    return {
      g, last: '', parent: null, kind: def.kind, rank: rankOf(inst.partId), hidden: false,
      clipId: inst.attribute === 'Cracked' ? `crack-${inst.iid}` : null,
    };
  }

  // ---- 虚线轮廓：每个部件 ID 一个，原位被取空时显示 ----
  const slots = new Map(); // partId → { g, shown, state }
  for (const partId of table.order) {
    const def = table.defs[partId];
    const g = svg('g', { class: `slot slot-${def.kind}`, style: 'display:none' }, placed.slots);
    if (def.kind === 'bone') {
      // 骨骼的 fillD 本身就是 Body_Space 的绝对坐标，目标位姿即原位
      svg('path', { d: def.render.fillD }, g);
    } else {
      const { sx, sy, vbW, vbH } = def.render;
      g.setAttribute('transform', `translate(${def.target.x} ${def.target.y}) rotate(${def.target.angle})`);
      const inner = svg('g', { transform: `scale(${sx} ${sy}) translate(${-vbW / 2} ${-vbH / 2})` }, g);
      inner.innerHTML = def.render.svg;
    }
    slots.set(partId, { g, shown: false, state: '' });
  }

  /**
   * 虚线轮廓（原位参考）只在两种情况下显示：
   *   1. 手里拿着一个部件，且它的原位是空的：显示这一种部件的原位，拿到吸附范围内时变亮变粗；
   *   2. 手里拿着发条钥匙，鼠标指着一个已放好的部件：显示它的目标位姿当作对齐参考，拧到完全对齐时变金色。
   * 其他空位一律不显示。返回当前显示的轮廓数量，供提示条使用。
   */
  function syncSlots(s, open) {
    let held = null;
    for (const inst of s.parts.values()) if (inst.state === 'held') held = inst;
    const occupied = held ? occupiedParts(s) : null;
    const heldBody = held?.held ? sceneToBody(BODY_TRANSFORM, held.held) : null;
    const guide = view.carry === 'key' && view.twistIid ? s.parts.get(view.twistIid) : null;
    const guideId = guide?.state === 'placed' ? guide.partId : null;

    let shownCount = 0;
    for (const [partId, slot] of slots) {
      let show = false;
      let state = 'idle';
      if (held && held.partId === partId && s.phase === 'operating' && !occupied.has(partId)) {
        const limb = limbOf(partId);
        show = limb === null ? open : s.limbOpen[limb] === true;
        const t = table.defs[partId].target;
        if (heldBody && Math.hypot(heldBody.x - t.x, heldBody.y - t.y) <= s.cfg.snapRadius) state = 'snap';
      } else if (guideId === partId) {
        show = true;
        state = angleDiff(guide.placed.angle, s.targets[partId].angle) === 0 ? 'perfect' : 'idle';
      }
      if (show !== slot.shown) {
        slot.shown = show;
        slot.g.style.display = show ? '' : 'none';
      }
      if (!show) state = '';
      if (state !== slot.state) {
        slot.state = state;
        slot.g.classList.toggle('is-snap', state === 'snap');
        slot.g.classList.toggle('is-perfect', state === 'perfect');
      }
      if (show) shownCount += 1;
    }
    return shownCount;
  }

  function removeNode(iid, n) {
    n.g.remove();
    if (n.clipId) defs.querySelector(`#${n.clipId}`)?.remove();
    nodes.delete(iid);
  }

  /** parent 为病人组内的层时，按解剖顺序插入；其他层（世界、手上、冰箱）直接追加。 */
  function attach(n, parent, sorted = false) {
    if (n.parent === parent) return;
    if (sorted) {
      let ref = null;
      for (const kid of parent.children) {
        if (Number(kid.dataset.rank) > n.rank) { ref = kid; break; }
      }
      parent.insertBefore(n.g, ref);
    } else {
      parent.appendChild(n.g);
    }
    n.parent = parent;
  }

  function setTransform(n, str) {
    if (n.last !== str) {
      n.g.setAttribute('transform', str);
      n.last = str;
    }
  }

  function setHidden(n, hidden) {
    if (n.hidden !== hidden) {
      n.hidden = hidden;
      n.g.style.display = hidden ? 'none' : '';
    }
  }

  function sync(s) {
    const bodies = new Map();
    for (const b of s.world.bodies) bodies.set(b.iid, b);
    const open = isBodyOpen(s);
    const seen = new Set();

    for (const inst of s.parts.values()) {
      if (inst.state === 'jarred') continue;
      seen.add(inst.iid);
      let n = nodes.get(inst.iid);
      if (!n) { n = create(inst); nodes.set(inst.iid, n); }

      if (inst.state === 'loose') {
        const b = bodies.get(inst.iid);
        if (!b) continue;
        setHidden(n, false);
        attach(n, looseLayer);
        setTransform(n, `translate(${b.x.toFixed(2)} ${b.y.toFixed(2)}) rotate(${b.angle.toFixed(2)}) scale(${S})`);
      } else if (inst.state === 'held' && inst.held) {
        setHidden(n, false);
        attach(n, heldLayer);
        const h = inst.held;
        setTransform(n, `translate(${h.x.toFixed(2)} ${h.y.toFixed(2)}) rotate(${h.angle.toFixed(2)}) scale(${S})`);
      } else if (inst.state === 'placed' && inst.placed) {
        const limb = limbOf(inst.partId);
        if (limb !== null) {
          setHidden(n, false);
          attach(n, s.limbOpen[limb] ? placed.over : placed.limb, true);
        } else if (open) {
          setHidden(n, false);
          attach(n, placed.over, true);
        } else if (s.zipper === 1) {
          setHidden(n, false);
          attach(n, placed.under, true);
        } else {
          setHidden(n, true);
        }
        const p = inst.placed;
        setTransform(n, `translate(${p.x.toFixed(2)} ${p.y.toFixed(2)}) rotate(${p.angle.toFixed(2)})`);
      }
    }

    // 放歪了的部件数（角度离目标超过 1 度），提示条据此提醒玩家去拿发条钥匙
    let crooked = 0;
    for (const inst of s.parts.values()) {
      if (inst.state === 'placed' && Math.abs(angleDiff(inst.placed.angle, s.targets[inst.partId].angle)) > 1) crooked += 1;
    }
    view.crooked = crooked;
    view.slotsShown = syncSlots(s, open);

    // 冰箱里的标本：位姿来自冰箱自己的物理世界（舞台坐标）
    fridge.syncBodies(s);
    for (const inst of s.jars) {
      seen.add(inst.iid);
      let n = nodes.get(inst.iid);
      if (!n) { n = create(inst); nodes.set(inst.iid, n); }
      setHidden(n, false);
      attach(n, fridge.layer);
      const b = fridge.pose(inst.iid);
      if (b) setTransform(n, `translate(${b.x.toFixed(2)} ${b.y.toFixed(2)}) rotate(${b.angle.toFixed(2)}) scale(${(S * FRIDGE_SCALE).toFixed(4)})`);
    }

    for (const [iid, n] of [...nodes]) {
      if (seen.has(iid)) continue;
      if (s.evictFades.has(iid)) {
        n.g.classList.add('is-evicted');
        nodes.delete(iid);
        setTimeout(() => { n.g.remove(); if (n.clipId) defs.querySelector(`#${n.clipId}`)?.remove(); }, 350);
      } else {
        removeNode(iid, n);
      }
    }
  }

  return { sync };
}

