// 四肢的界面几何：点击落在哪条肢体上、肌肉解开的镜头目标与遮罩路径。
// 肢体范围由该肢体骨骼的轮廓加宽得到（骨骼被肌肉包裹，加宽后近似肌肉外形）。
import { LIMB_IDS, LIMB_PARTS } from '../logic/limbs.js';
import { flattenPath, polylineBBox } from '../logic/geometry.js';
import { bodyToScene } from '../logic/transform.js';
import { BODY_TRANSFORM } from '../config.js';

export const LEVEL_NAMES = Object.freeze({
  full: 'Full Body',
  torso: 'Torso',
  rArm: 'Right Arm',
  lArm: 'Left Arm',
  rLeg: 'Right Leg',
  lLeg: 'Left Leg',
});

/** 各骨骼周围的肌肉宽度（Body_Space 单位）：既用于点击判定，也用作"解开肌肉"遮罩的描边宽度。 */
const WIDTH_BY_SUFFIX = [
  ['upper_arm_bone', 72],
  ['forearm_bone', 62],
  ['hand_bone', 74],
  ['thigh_bone', 122],
  ['lower_leg_bone', 92],
  ['foot_bone', 86],
];
const widthOf = (id) => WIDTH_BY_SUFFIX.find(([suffix]) => id.endsWith(suffix))?.[1] ?? 70;

/** 点到折线的最短距离。 */
function distToPolyline(p, poly) {
  let best = Infinity;
  for (let i = 0; i + 1 < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
    best = Math.min(best, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
  }
  return best;
}

/**
 * @param {{defs: Record<string, {kind: string, render: {fillD: string}}>}} table buildPartTable 的输出
 * @param {{k: number, margin?: number}} [opts]
 */
export function buildLimbGeometry(table, { maxK = 2.4, minK = 1.4, window: win = { w: 1200, h: 900 } } = {}) {
  const limbs = {};
  for (const id of LIMB_IDS) {
    const bones = LIMB_PARTS[id].map((partId) => {
      const def = table.defs[partId];
      return { partId, d: def.render.fillD, poly: flattenPath(def.render.fillD), width: widthOf(partId) };
    });

    // 镜头目标：把该肢体骨骼（含肌肉宽度）整体装进两侧面板之间的视窗
    const pts = bones.flatMap((b) => b.poly.map((p) => bodyToScene(BODY_TRANSFORM, p)));
    const bb = polylineBBox(pts);
    const pad = 70 + (Math.max(...bones.map((b) => b.width)) * BODY_TRANSFORM.s) / 2;
    const w = bb.maxX - bb.minX + pad * 2;
    const h = bb.maxY - bb.minY + pad * 2;
    const k = Math.max(minK, Math.min(maxK, win.w / w, win.h / h));
    // 肌肉翻转：沿骨骼垂直方向 n，以肢体外缘为折线翻过去（和皮瓣的翻折同一种效果）。
    // n 朝身体外侧：右侧肢体朝 x 变小，左侧肢体朝 x 变大。
    const cents = bones.map((b) => ({
      x: b.poly.reduce((a, p) => a + p.x, 0) / b.poly.length,
      y: b.poly.reduce((a, p) => a + p.y, 0) / b.poly.length,
    }));
    const first = cents[0];
    const lastC = cents[cents.length - 1];
    const ulen = Math.hypot(lastC.x - first.x, lastC.y - first.y) || 1;
    const u = { x: (lastC.x - first.x) / ulen, y: (lastC.y - first.y) / ulen };
    let n = { x: -u.y, y: u.x };
    const side = id.startsWith('r') ? -1 : 1;
    if (n.x * side < 0) n = { x: -n.x, y: -n.y };
    const mean = {
      x: cents.reduce((a, p) => a + p.x, 0) / cents.length,
      y: cents.reduce((a, p) => a + p.y, 0) / cents.length,
    };
    const halfW = Math.max(...bones.map((b) => b.width)) / 2;
    const fold = {
      x: mean.x + n.x * halfW,
      y: mean.y + n.y * halfW,
      phi: (Math.atan2(n.y, n.x) * 180) / Math.PI,
    };

    limbs[id] = {
      bones,
      fold,
      level: { k, cx: (bb.minX + bb.maxX) / 2, cy: (bb.minY + bb.maxY) / 2 },
    };
  }

  /** Body_Space 点落在哪条肢体上，没有则返回 null。取"相对宽度"最小者，躯干与肢体交界处更稳定。 */
  function limbAt(bodyPt) {
    let best = null;
    let bestScore = Infinity;
    for (const id of LIMB_IDS) {
      for (const b of limbs[id].bones) {
        const score = distToPolyline(bodyPt, b.poly) / (b.width / 2);
        if (score <= 1 && score < bestScore) {
          best = id;
          bestScore = score;
        }
      }
    }
    return best;
  }

  const levels = Object.fromEntries(LIMB_IDS.map((id) => [id, limbs[id].level]));
  return { limbs, levels, limbAt };
}
