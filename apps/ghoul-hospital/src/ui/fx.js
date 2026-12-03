// 视觉特效：刀痕、到达光环、通电闪电。全部画在 #overlay 的 #fx-layer 中。
import { svg } from './dom.js';

const reduceMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

export function createFx({ stageEl, fxLayer }) {
  const flash = stageEl.querySelector('#flash');
  let trailEl = null;
  let trailPts = [];

  // ---------- 刀痕 ----------
  /** cls：slash-trail（刀痕）或 thread-trail（缝线）。 */
  function trailStart(pt, cls = 'slash-trail') {
    trailEnd(true);
    trailPts = [pt];
    trailEl = svg('polyline', { class: cls, points: `${pt.x},${pt.y}` }, fxLayer);
  }
  function trailAdd(pt) {
    if (!trailEl) return;
    trailPts.push(pt);
    trailEl.setAttribute('points', trailPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '));
  }
  function trailEnd(immediate = false) {
    if (!trailEl) return;
    const el = trailEl;
    trailEl = null;
    trailPts = [];
    if (immediate) { el.remove(); return; }
    requestAnimationFrame(() => el.classList.add('is-fading'));
    setTimeout(() => el.remove(), 320);
  }

  // ---------- 到达光环 ----------
  const ring = svg('ellipse', { cx: 800, cy: 610, rx: 0, ry: 0, fill: 'none', stroke: '#bfffd0', 'stroke-width': 10, opacity: 0, style: 'display:none' }, fxLayer);
  const smoke = svg('ellipse', { cx: 800, cy: 610, rx: 0, ry: 0, fill: '#cfe9d8', opacity: 0, style: 'display:none' }, fxLayer);

  // ---------- 通电 ----------
  let boltGroup = null;
  let boltAt = 0;
  let activating = false;

  function bolt(x0, y0, x1, y1) {
    const pts = [[x0, y0]];
    const n = 9;
    for (let i = 1; i < n; i++) {
      const t = i / n;
      pts.push([x0 + (x1 - x0) * t + (Math.random() - 0.5) * 90, y0 + (y1 - y0) * t + (Math.random() - 0.5) * 30]);
    }
    pts.push([x1, y1]);
    return pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  }

  function sync(s, now) {
    // 到达
    if (s.phase === 'arriving' && s.phaseTimer && !reduceMotion()) {
      const k = 1 - s.phaseTimer.t / s.cfg.arrivalS;
      ring.style.display = '';
      smoke.style.display = '';
      ring.setAttribute('rx', String(140 + 360 * k));
      ring.setAttribute('ry', String(70 + 180 * k));
      ring.setAttribute('opacity', String(Math.max(0, 0.9 * (1 - k))));
      smoke.setAttribute('rx', String(120 + 260 * k));
      smoke.setAttribute('ry', String(60 + 140 * k));
      smoke.setAttribute('opacity', String(Math.max(0, 0.45 * (1 - k))));
    } else {
      ring.style.display = 'none';
      smoke.style.display = 'none';
    }

    // 通电
    if (s.phase === 'activating') {
      if (!activating) {
        activating = true;
        flash.classList.remove('is-flash');
        void flash.offsetWidth;
        if (!reduceMotion()) flash.classList.add('is-flash');
        boltGroup = svg('g', {}, fxLayer);
        boltAt = 0;
      }
      if (reduceMotion()) {
        if (!boltGroup.firstChild) svg('ellipse', { cx: 800, cy: 610, rx: 380, ry: 190, fill: '#6ff', opacity: 0.35 }, boltGroup);
      } else if (now - boltAt > 120) {
        boltAt = now;
        while (boltGroup.firstChild) boltGroup.removeChild(boltGroup.firstChild);
        const tx = 520 + Math.random() * 560;
        svg('polyline', { class: 'bolt', points: bolt(500 + Math.random() * 200, 20, tx, 560) }, boltGroup);
        svg('polyline', { class: 'bolt', points: bolt(900 + Math.random() * 200, 20, 1100 - Math.random() * 500, 640) }, boltGroup);
      }
    } else if (activating) {
      activating = false;
      boltGroup?.remove();
      boltGroup = null;
      flash.classList.remove('is-flash');
    }
  }

  // ---------- PERFECT! ----------
  const QUIPS = ["Chef's kiss!", 'Bone-afide perfect!', 'Spine-tingling!', 'Dead on!', 'Frankly flawless!', 'Nailed it!', 'Organ-ised!'];
  let lastPerfect = 0;

  /** 部件被拧到完全对齐时，在它上面弹出 PERFECT! 和一句俏皮话，外加一圈飞散的星星。k 为镜头倍数，用来保持屏幕上的大小。 */
  function perfect(pt, k) {
    const now = performance.now();
    if (now - lastPerfect < 900) return;
    lastPerfect = now;
    const g = svg('g', { transform: `translate(${pt.x} ${pt.y - 24}) scale(${(1 / k).toFixed(3)})` }, fxLayer);
    const pop = svg('g', { class: 'perfect-pop' }, g);
    svg('text', { class: 'perfect-title', 'text-anchor': 'middle', y: 0 }, pop).textContent = 'PERFECT!';
    svg('text', { class: 'perfect-quip', 'text-anchor': 'middle', y: 28 }, pop).textContent = QUIPS[Math.floor(Math.random() * QUIPS.length)];
    for (let i = 0; i < 10; i += 1) {
      const a = (i / 10) * Math.PI * 2;
      const r = 70 + Math.random() * 45;
      const star = svg('text', { class: 'perfect-star', 'text-anchor': 'middle', style: `--dx:${(Math.cos(a) * r).toFixed(0)}px; --dy:${(Math.sin(a) * r - 10).toFixed(0)}px` }, g);
      star.textContent = '\u2605';
    }
    setTimeout(() => g.remove(), 1500);
  }

  return { trailStart, trailAdd, trailEnd, perfect, sync };
}
