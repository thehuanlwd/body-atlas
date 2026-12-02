/**
 * SVG Studio Plugin — 通用组/单部件高级变形引擎（Warp Engine）
 *
 * 1. 通用 SVG 路径保形变形器（warpSvgPathD / warpSvgFragment）
 * 2. 组级 / 单部件 2D 最远点均匀轮廓采样（sampleContourPinsFromElements）
 * 3. PuppetPinOverlay：显式 移动/加钉/删钉 工具、选中高亮、编号提示、左右对称联动
 * 4. LatticeOverlay：任意 M×N 密度晶格网、交点选中高亮、左右列对称联动
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

export function warpSvgPathD(dStr, mapPt) {
  if (!dStr) return '';
  const tokens = dStr.match(/[A-Za-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return dStr;

  const out = [];
  let i = 0, cmd = '', cx = 0, cy = 0, sx = 0, sy = 0;
  const nextF = () => Number(tokens[i++]);
  const fmt = (x, y) => {
    const [nx, ny] = mapPt(x, y);
    return `${nx.toFixed(1)} ${ny.toFixed(1)}`;
  };

  while (i < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[i])) {
      cmd = tokens[i++];
      if (cmd === 'Z' || cmd === 'z') { out.push('Z'); cx = sx; cy = sy; }
      continue;
    }
    const isRel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    if (C === 'M') {
      const x = nextF() + (isRel ? cx : 0), y = nextF() + (isRel ? cy : 0);
      cx = x; cy = y; sx = x; sy = y;
      out.push(`M ${fmt(x, y)}`);
      cmd = isRel ? 'l' : 'L';
    } else if (C === 'L') {
      const x = nextF() + (isRel ? cx : 0), y = nextF() + (isRel ? cy : 0);
      cx = x; cy = y;
      out.push(`L ${fmt(x, y)}`);
    } else if (C === 'H') {
      cx = nextF() + (isRel ? cx : 0);
      out.push(`L ${fmt(cx, cy)}`);
    } else if (C === 'V') {
      cy = nextF() + (isRel ? cy : 0);
      out.push(`L ${fmt(cx, cy)}`);
    } else if (C === 'C') {
      const x1 = nextF() + (isRel ? cx : 0), y1 = nextF() + (isRel ? cy : 0);
      const x2 = nextF() + (isRel ? cx : 0), y2 = nextF() + (isRel ? cy : 0);
      const x3 = nextF() + (isRel ? cx : 0), y3 = nextF() + (isRel ? cy : 0);
      cx = x3; cy = y3;
      out.push(`C ${fmt(x1, y1)}, ${fmt(x2, y2)}, ${fmt(x3, y3)}`);
    } else if (C === 'S' || C === 'Q') {
      const x1 = nextF() + (isRel ? cx : 0), y1 = nextF() + (isRel ? cy : 0);
      const x2 = nextF() + (isRel ? cx : 0), y2 = nextF() + (isRel ? cy : 0);
      cx = x2; cy = y2;
      out.push(`${C} ${fmt(x1, y1)}, ${fmt(x2, y2)}`);
    } else if (C === 'T') {
      const x = nextF() + (isRel ? cx : 0), y = nextF() + (isRel ? cy : 0);
      cx = x; cy = y;
      out.push(`T ${fmt(x, y)}`);
    } else if (C === 'A') {
      const rx = nextF(), ry = nextF(), rot = nextF(), laf = nextF(), sf = nextF();
      const x = nextF() + (isRel ? cx : 0), y = nextF() + (isRel ? cy : 0);
      cx = x; cy = y;
      out.push(`A ${rx} ${ry} ${rot} ${laf} ${sf} ${fmt(x, y)}`);
    } else {
      i++;
    }
  }
  return out.join(' ');
}

export function warpSvgFragment(svgMarkup, mapPt) {
  return String(svgMarkup || '').replace(/\bd="([^"]+)"/g, (_, dStr) => `d="${warpSvgPathD(dStr, mapPt)}"`);
}

export function makeCenteredAffine(baseCx, baseCy, dx, dy, sx, sy, rDeg) {
  const rad = (rDeg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  return {
    toWorld(x, y) {
      const lx = (x - baseCx) * sx, ly = (y - baseCy) * sy;
      return [baseCx + dx + lx * cos - ly * sin, baseCy + dy + lx * sin + ly * cos];
    },
    toLocal(wx, wy) {
      const rx = wx - baseCx - dx, ry = wy - baseCy - dy;
      return [baseCx + (rx * cos + ry * sin) / (sx || 1), baseCy + (-rx * sin + ry * cos) / (sy || 1)];
    },
  };
}

export function makeOrganAffine(tx, ty, vbW, vbH, sx, sy, rDeg) {
  const halfW = vbW / 2, halfH = vbH / 2;
  const rad = (rDeg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  return {
    toWorld(x, y) {
      const lx = (x - halfW) * sx, ly = (y - halfH) * sy;
      return [tx + lx * cos - ly * sin, ty + lx * sin + ly * cos];
    },
    toLocal(wx, wy) {
      const rx = wx - tx, ry = wy - ty;
      return [halfW + (rx * cos + ry * sin) / (sx || 1), halfH + (-rx * sin + ry * cos) / (sy || 1)];
    },
  };
}

// ── TPS 求解器 ──
function tpsBasis(r2) { return r2 > 1e-12 ? r2 * Math.log(r2) * 0.5 : 0; }

function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let maxRow = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[maxRow][col])) maxRow = r;
    [M[col], M[maxRow]] = [M[maxRow], M[col]];
    const pivot = M[col][col];
    if (Math.abs(pivot) < 1e-12) continue;
    for (let j = col; j <= n; j++) M[col][j] /= pivot;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (f === 0) continue;
      for (let j = col; j <= n; j++) M[r][j] -= f * M[col][j];
    }
  }
  return M.map((row) => row[n]);
}

function solveTpsFromPairs(src, dst, smooth = 0.05) {
  const n = src.length;
  if (n === 0) return (x, y) => [x, y];
  if (n === 1) {
    const dx = dst[0][0] - src[0][0], dy = dst[0][1] - src[0][1];
    return (x, y) => [x + dx, y + dy];
  }
  if (n === 2) {
    const [sx0, sy0] = src[0], [sx1, sy1] = src[1];
    const [dx0, dy0] = dst[0], [dx1, dy1] = dst[1];
    const sdx = sx1 - sx0, sdy = sy1 - sy0, len2 = sdx * sdx + sdy * sdy || 1;
    const ddx = dx1 - dx0, ddy = dy1 - dy0;
    const a = (sdx * ddx + sdy * ddy) / len2, b = (sdx * ddy - sdy * ddx) / len2;
    return (x, y) => {
      const rx = x - sx0, ry = y - sy0;
      return [dx0 + a * rx - b * ry, dy0 + b * rx + a * ry];
    };
  }
  const m = n + 3;
  const A = Array.from({ length: m }, () => new Array(m).fill(0));
  const bx = new Array(m).fill(0), by = new Array(m).fill(0);
  for (let i = 0; i < n; i++) {
    A[i][i] = smooth;
    for (let j = i + 1; j < n; j++) {
      const dx = src[i][0] - src[j][0], dy = src[i][1] - src[j][1];
      const v = tpsBasis(dx * dx + dy * dy);
      A[i][j] = v; A[j][i] = v;
    }
    A[i][n] = 1; A[n][i] = 1;
    A[i][n + 1] = src[i][0]; A[n + 1][i] = src[i][0];
    A[i][n + 2] = src[i][1]; A[n + 2][i] = src[i][1];
    bx[i] = dst[i][0]; by[i] = dst[i][1];
  }
  const wx = solveLinearSystem(A, bx), wy = solveLinearSystem(A, by);
  return (x, y) => {
    let ox = wx[n] + wx[n + 1] * x + wx[n + 2] * y;
    let oy = wy[n] + wy[n + 1] * x + wy[n + 2] * y;
    for (let i = 0; i < n; i++) {
      const dx = x - src[i][0], dy = y - src[i][1];
      const k = tpsBasis(dx * dx + dy * dy);
      ox += wx[i] * k; oy += wy[i] * k;
    }
    return [ox, oy];
  };
}

export function buildTPS(pairs, srcCx, dstCx) {
  const src = [], dst = [];
  pairs.forEach((p) => {
    src.push(p.src); dst.push(p.dst);
    if (!p.center) {
      src.push([2 * srcCx - p.src[0], p.src[1]]);
      dst.push([2 * dstCx - p.dst[0], p.dst[1]]);
    }
  });
  return solveTpsFromPairs(src, dst, 0.1);
}

export function buildFreeTPS(pins) {
  return solveTpsFromPairs(pins.map((p) => p.src), pins.map((p) => p.dst), 0.05);
}

/**
 * 组级 / 单部件 2D 最远点均匀轮廓采样（FPS）
 * 接收一个或多个 SVG 部件节点，合并主轮廓候选池，保证 2D 空间均匀分布
 */
function fpsPick(pool, count) {
  if (!pool.length) return [];
  if (pool.length <= count) return [...pool];
  let firstIdx = 0;
  for (let i = 1; i < pool.length; i++) {
    if (pool[i][1] < pool[firstIdx][1] - 0.5 || (Math.abs(pool[i][1] - pool[firstIdx][1]) <= 0.5 && pool[i][0] < pool[firstIdx][0])) {
      firstIdx = i;
    }
  }
  const chosen = [pool[firstIdx]];
  const minDist2 = new Float64Array(pool.length);
  for (let i = 0; i < pool.length; i++) {
    const dx = pool[i][0] - chosen[0][0], dy = pool[i][1] - chosen[0][1];
    minDist2[i] = dx * dx + dy * dy;
  }
  while (chosen.length < count) {
    let bestIdx = 0, bestD2 = -1;
    for (let i = 0; i < pool.length; i++) {
      if (minDist2[i] > bestD2) { bestD2 = minDist2[i]; bestIdx = i; }
    }
    const picked = pool[bestIdx];
    chosen.push(picked);
    for (let i = 0; i < pool.length; i++) {
      const dx = pool[i][0] - picked[0], dy = pool[i][1] - picked[1];
      const d2 = dx * dx + dy * dy;
      if (d2 < minDist2[i]) minDist2[i] = d2;
    }
  }
  return chosen;
}

export function sampleContourPinsFromElements(svgEl, nodeEls, count = 8, opts = {}) {
  if (!svgEl || !nodeEls || !nodeEls.length) return [];
  const rootCtm = svgEl.getScreenCTM();
  if (!rootCtm) return [];
  const invRoot = rootCtm.inverse();

  const validPaths = [];
  for (const nodeEl of nodeEls) {
    if (!nodeEl) continue;
    let pathEls = [...nodeEl.querySelectorAll('path.bone-fill, path.muscle-shape, path.organ-shape')];
    if (!pathEls.length) pathEls = [...nodeEl.querySelectorAll('path:not(.bone-ink)')];
    for (const elPath of pathEls) {
      try {
        const len = elPath.getTotalLength();
        if (len > 12) validPaths.push({ el: elPath, len });
      } catch {}
    }
  }
  if (!validPaths.length) return [];

  const totalLen = validPaths.reduce((s, item) => s + item.len, 0);
  const targetPool = Math.min(800, Math.max(420, validPaths.length * 60));
  const candidates = [];

  for (const item of validPaths) {
    const samples = Math.max(16, Math.round((targetPool * item.len) / totalLen));
    const mat = invRoot.multiply(item.el.getScreenCTM());
    for (let k = 0; k < samples; k++) {
      const ptLocal = item.el.getPointAtLength((item.len * k) / samples);
      const sp = svgEl.createSVGPoint();
      sp.x = ptLocal.x; sp.y = ptLocal.y;
      const wp = sp.matrixTransform(mat);
      candidates.push([wp.x, wp.y]);
    }
  }
  if (!candidates.length) return [];

  const targetCount = Math.max(3, Math.min(32, Math.round(count)));

  // 镜像对称采样模式：围绕选中目标的中线生成成对对称的轮廓锚点
  if (opts && opts.symmetric) {
    let minX = Infinity, maxX = -Infinity;
    for (const [x] of candidates) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
    const cx = Number.isFinite(opts.axisX) ? opts.axisX : (minX + maxX) / 2;
    const spanX = Math.max(20, maxX - minX);
    const leftPool = candidates.filter(([x]) => x <= cx + 2);
    if (leftPool.length >= 2) {
      const halfCount = Math.max(2, Math.floor(targetCount / 2));
      const leftPicked = fpsPick(leftPool, halfCount);
      const snapTol2 = Math.pow(Math.max(16, spanX * 0.1), 2);
      const out = [];
      for (const [lx, ly] of leftPicked) {
        if (Math.abs(lx - cx) <= 2.5) {
          const rx = Number(cx.toFixed(1)), ry = Number(ly.toFixed(1));
          out.push({ src: [rx, ry], dst: [rx, ry] });
        } else {
          const rx1 = Number(lx.toFixed(1)), ry1 = Number(ly.toFixed(1));
          out.push({ src: [rx1, ry1], dst: [rx1, ry1] });
          const mx = 2 * cx - lx;
          let bestPt = [mx, ly], bestD2 = snapTol2;
          for (const [qx, qy] of candidates) {
            if (qx < cx - 1) continue;
            const d2 = (qx - mx) * (qx - mx) + (qy - ly) * (qy - ly);
            if (d2 < bestD2) { bestD2 = d2; bestPt = [qx, qy]; }
          }
          const rx2 = Number(bestPt[0].toFixed(1)), ry2 = Number(bestPt[1].toFixed(1));
          out.push({ src: [rx2, ry2], dst: [rx2, ry2] });
        }
      }
      return out;
    }
  }

  const chosen = fpsPick(candidates, targetCount);
  return chosen.map(([x, y]) => {
    const rx = Number(x.toFixed(1)), ry = Number(y.toFixed(1));
    return { src: [rx, ry], dst: [rx, ry] };
  });
}

// ── M×N 晶格网数学 ──
const BINOM_CACHE = {};
function binom(n, k) {
  const key = `${n}_${k}`;
  if (BINOM_CACHE[key]) return BINOM_CACHE[key];
  let res = 1;
  for (let i = 1; i <= k; i++) res = (res * (n - i + 1)) / i;
  BINOM_CACHE[key] = res;
  return res;
}

function bernsteinN(n, t) {
  const mt = 1 - t;
  const arr = new Array(n + 1);
  for (let i = 0; i <= n; i++) arr[i] = binom(n, i) * Math.pow(t, i) * Math.pow(mt, n - i);
  return arr;
}

export function createLatticeGrid(bbox, cols = 3, rows = 3) {
  const c = Math.max(1, Math.min(6, Math.round(cols)));
  const r = Math.max(1, Math.min(6, Math.round(rows)));
  const pad = 6;
  const x0 = bbox.x - pad, y0 = bbox.y - pad;
  const w = Math.max(12, bbox.width + pad * 2), h = Math.max(12, bbox.height + pad * 2);
  const pts = [];
  for (let row = 0; row <= r; row++) {
    const rArr = [];
    for (let col = 0; col <= c; col++) {
      rArr.push([Number((x0 + (w * col) / c).toFixed(1)), Number((y0 + (h * row) / r).toFixed(1))]);
    }
    pts.push(rArr);
  }
  return { cols: c, rows: r, x0, y0, w, h, pts, initPts: JSON.parse(JSON.stringify(pts)) };
}

export function evalLatticePoint(grid, x, y) {
  const u = Math.max(0, Math.min(1, (x - grid.x0) / grid.w));
  const v = Math.max(0, Math.min(1, (y - grid.y0) / grid.h));
  const bu = bernsteinN(grid.cols, u), bv = bernsteinN(grid.rows, v);
  let ox = 0, oy = 0;
  for (let row = 0; row <= grid.rows; row++) {
    for (let col = 0; col <= grid.cols; col++) {
      const weight = bv[row] * bu[col];
      ox += weight * grid.pts[row][col][0];
      oy += weight * grid.pts[row][col][1];
    }
  }
  return [ox, oy];
}

// ── 晶格网交互叠层（支持单点选中高亮与左右列对称镜像） ──
export class LatticeOverlay {
  constructor({ svgEl, containerEl, onSelectCell, onGridChange, onCommit }) {
    this.svgEl = svgEl;
    this.containerEl = containerEl;
    this.onSelectCell = onSelectCell;
    this.onGridChange = onGridChange;
    this.onCommit = onCommit;
    this.grid = null;
    this.ownerKey = null;
    this.selectedCell = null; // { r, c }
    this.mirrorEnabled = false;
    this.group = el('g', { class: 'lattice-overlay' });
    this.containerEl.appendChild(this.group);
  }

  clientToSvg(clientX, clientY) {
    const pt = this.svgEl.createSVGPoint();
    pt.x = clientX; pt.y = clientY;
    const ctm = this.svgEl.getScreenCTM();
    return ctm ? pt.matrixTransform(ctm.inverse()) : { x: 0, y: 0 };
  }

  attach(ownerKey, grid, selectedCell = null) {
    this.ownerKey = ownerKey;
    this.grid = grid;
    this.selectedCell = selectedCell;
    this.render();
  }

  clear() {
    this.ownerKey = null;
    this.grid = null;
    this.selectedCell = null;
    this.group.innerHTML = '';
  }

  render() {
    this.group.innerHTML = '';
    if (!this.grid) return;
    const { rows, cols, pts, x0, y0, w, h } = this.grid;
    const gridCx = x0 + w / 2;

    if (this.mirrorEnabled) {
      this.group.appendChild(el('line', {
        x1: gridCx.toFixed(1), y1: (y0 - 14).toFixed(1),
        x2: gridCx.toFixed(1), y2: (y0 + h + 14).toFixed(1),
        stroke: '#25798A', 'stroke-width': 1.2, 'stroke-dasharray': '4 3', 'stroke-opacity': 0.85, 'pointer-events': 'none',
      }));
      const axisLbl = el('text', {
        x: (gridCx + 4).toFixed(1), y: (y0 - 6).toFixed(1),
        'font-size': 9.5, 'font-weight': 700, fill: '#25798A', 'pointer-events': 'none',
      });
      axisLbl.textContent = '镜像轴';
      this.group.appendChild(axisLbl);
    }

    for (let r = 0; r <= rows; r++) {
      const d = `M ${pts[r][0][0].toFixed(1)} ${pts[r][0][1].toFixed(1)} ` +
        pts[r].slice(1).map((p) => `L ${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
      this.group.appendChild(el('path', { d, fill: 'none', stroke: '#2F6F7E', 'stroke-width': 1.2, 'stroke-dasharray': '3 2', 'pointer-events': 'none' }));
    }
    for (let c = 0; c <= cols; c++) {
      const d = `M ${pts[0][c][0].toFixed(1)} ${pts[0][c][1].toFixed(1)} ` +
        Array.from({ length: rows }, (_, i) => i + 1).map((r) => `L ${pts[r][c][0].toFixed(1)} ${pts[r][c][1].toFixed(1)}`).join(' ');
      this.group.appendChild(el('path', { d, fill: 'none', stroke: '#2F6F7E', 'stroke-width': 1.2, 'stroke-dasharray': '3 2', 'pointer-events': 'none' }));
    }

    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        const [px, py] = pts[r][c];
        const isSel = this.selectedCell && this.selectedCell.r === r && this.selectedCell.c === c;
        const isCorner = (r === 0 || r === rows) && (c === 0 || c === cols);
        const knob = el('circle', {
          cx: px.toFixed(1),
          cy: py.toFixed(1),
          r: isSel ? 6.2 : isCorner ? 5.0 : 4.2,
          fill: isSel ? '#F5C37F' : isCorner ? '#FAF6EB' : '#D9F0F4',
          stroke: isSel ? '#B83C33' : '#1F5664',
          'stroke-width': isSel ? 2.2 : 1.6,
          style: 'cursor:move',
        });
        knob.addEventListener('pointerdown', (ev) => {
          if (ev.button !== 0) return;
          ev.stopPropagation();
          this.selectedCell = { r, c };
          if (this.onSelectCell) this.onSelectCell({ r, c });
          const start = this.clientToSvg(ev.clientX, ev.clientY);
          const initX = pts[r][c][0], initY = pts[r][c][1];
          const beforePts = JSON.parse(JSON.stringify(this.grid.pts));
          let moved = false;

          const onMove = (mev) => {
            const cur = this.clientToSvg(mev.clientX, mev.clientY);
            const nx = Number((initX + (cur.x - start.x)).toFixed(1));
            const ny = Number((initY + (cur.y - start.y)).toFixed(1));
            pts[r][c][0] = nx;
            pts[r][c][1] = ny;
            if (this.mirrorEnabled) {
              const mc = cols - c;
              if (mc === c) {
                pts[r][c][0] = Number(gridCx.toFixed(1));
              } else {
                pts[r][mc][0] = Number((2 * gridCx - nx).toFixed(1));
                pts[r][mc][1] = ny;
              }
            }
            moved = true;
            this.render();
            if (this.onGridChange) this.onGridChange(this.ownerKey);
          };
          const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            if (moved && this.onCommit) {
              this.onCommit(this.ownerKey, beforePts, JSON.parse(JSON.stringify(this.grid.pts)));
            }
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        });
        this.group.appendChild(knob);
      }
    }
  }
}

// ── 单部件 / 组级 TPS 操控图钉叠层（支持移动/删钉子工具、选中高亮、编号、对称） ──
export class PuppetPinOverlay {
  constructor({ svgEl, containerEl, onSelectPin, onDrag, onCommit, onDeletePin }) {
    this.svgEl = svgEl;
    this.containerEl = containerEl;
    this.onSelectPin = onSelectPin;
    this.onDrag = onDrag;
    this.onCommit = onCommit;
    this.onDeletePin = onDeletePin;
    this.ownerKey = null;
    this.pins = null;
    this.selectedPinIdx = -1;
    this.subTool = 'move'; // 'move' | 'add' | 'delete'
    this.mirrorEnabled = false;
    this.mirrorAxisX = 280;
    this.axisSpanX = 120;
    this.axisY0 = 40;
    this.axisY1 = 880;
    this.group = el('g', { class: 'puppet-pin-overlay' });
    this.containerEl.appendChild(this.group);
  }

  clientToSvg(clientX, clientY) {
    const pt = this.svgEl.createSVGPoint();
    pt.x = clientX; pt.y = clientY;
    const ctm = this.svgEl.getScreenCTM();
    return ctm ? pt.matrixTransform(ctm.inverse()) : { x: 0, y: 0 };
  }

  attach(ownerKey, pins, selectedPinIdx = -1, axisMeta = null) {
    this.ownerKey = ownerKey;
    this.pins = pins;
    this.selectedPinIdx = selectedPinIdx;
    if (axisMeta) {
      if (Number.isFinite(axisMeta.axisX)) this.mirrorAxisX = axisMeta.axisX;
      if (Number.isFinite(axisMeta.axisSpanX)) this.axisSpanX = axisMeta.axisSpanX;
      if (Number.isFinite(axisMeta.axisY0)) this.axisY0 = axisMeta.axisY0;
      if (Number.isFinite(axisMeta.axisY1)) this.axisY1 = axisMeta.axisY1;
    }
    this.render();
  }

  clear() {
    this.ownerKey = null;
    this.pins = null;
    this.selectedPinIdx = -1;
    this.group.innerHTML = '';
  }

  findMirrorPinIdx(idx) {
    if (!this.pins || idx < 0 || idx >= this.pins.length) return -1;
    const [sx, sy] = this.pins[idx].src;
    if (Math.abs(sx - this.mirrorAxisX) <= 2.5) return -1;
    const targetX = 2 * this.mirrorAxisX - sx;
    const tol = Math.max(42, (this.axisSpanX || 120) * 0.28);
    let best = -1, bestD2 = tol * tol;
    for (let i = 0; i < this.pins.length; i++) {
      if (i === idx) continue;
      // 必须位于选中目标中线的另一侧
      if ((this.pins[i].src[0] - this.mirrorAxisX) * (sx - this.mirrorAxisX) >= 0) continue;
      const dx = this.pins[i].src[0] - targetX;
      const dy = this.pins[i].src[1] - sy;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) { bestD2 = d2; best = i; }
    }
    return best;
  }

  render() {
    this.group.innerHTML = '';
    if (!this.pins || !this.pins.length) return;

    const pairedSelIdx = this.mirrorEnabled && this.selectedPinIdx >= 0 ? this.findMirrorPinIdx(this.selectedPinIdx) : -1;

    if (this.mirrorEnabled) {
      this.group.appendChild(el('line', {
        x1: this.mirrorAxisX.toFixed(1), y1: (this.axisY0 - 14).toFixed(1),
        x2: this.mirrorAxisX.toFixed(1), y2: (this.axisY1 + 14).toFixed(1),
        stroke: '#25798A', 'stroke-width': 1.2, 'stroke-dasharray': '4 3', 'stroke-opacity': 0.85, 'pointer-events': 'none',
      }));
      const axisLbl = el('text', {
        x: (this.mirrorAxisX + 4).toFixed(1), y: (this.axisY0 - 6).toFixed(1),
        'font-size': 9.5, 'font-weight': 700, fill: '#25798A', 'pointer-events': 'none',
      });
      axisLbl.textContent = `镜像轴 x=${this.mirrorAxisX.toFixed(0)}`;
      this.group.appendChild(axisLbl);
    }

    this.pins.forEach((pin, idx) => {
      const [sx, sy] = pin.src;
      const [dx, dy] = pin.dst;
      const isSel = idx === this.selectedPinIdx;
      const isDelMode = this.subTool === 'delete';

      if (Math.hypot(dx - sx, dy - sy) > 1) {
        this.group.appendChild(
          el('line', {
            x1: sx.toFixed(1), y1: sy.toFixed(1),
            x2: dx.toFixed(1), y2: dy.toFixed(1),
            stroke: '#B83C33', 'stroke-width': 1.2, 'stroke-dasharray': '2 2', 'pointer-events': 'none',
          })
        );
      }

      const knob = el('circle', {
        cx: dx.toFixed(1),
        cy: dy.toFixed(1),
        r: isSel ? 6.6 : 5.2,
        fill: isDelMode ? '#8F2520' : isSel ? '#F5C37F' : '#B83C33',
        stroke: isSel ? '#2C2825' : '#FAF6EB',
        'stroke-width': isSel ? 2.2 : 1.7,
        style: isDelMode ? 'cursor:not-allowed' : 'cursor:move',
      });
      const title = el('title');
      title.textContent = `锚点 #${idx + 1} (${dx}, ${dy}) · ${isDelMode ? '点击删除' : '拖动形变 / 右键删除'}`;
      knob.appendChild(title);

      knob.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (this.onDeletePin) this.onDeletePin(this.ownerKey, idx);
      });

      knob.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        ev.stopPropagation();
        if (this.subTool === 'delete') {
          if (this.onDeletePin) this.onDeletePin(this.ownerKey, idx);
          return;
        }
        this.selectedPinIdx = idx;
        if (this.onSelectPin) this.onSelectPin(idx);
        const start = this.clientToSvg(ev.clientX, ev.clientY);
        const beforePins = JSON.parse(JSON.stringify(this.pins));
        const initX = pin.dst[0], initY = pin.dst[1];
        const isCenterPin = this.mirrorEnabled && Math.abs(pin.src[0] - this.mirrorAxisX) <= 2.5;
        const mirrorIdx = this.mirrorEnabled && !isCenterPin ? this.findMirrorPinIdx(idx) : -1;
        const mirrorInit = mirrorIdx >= 0 ? [...this.pins[mirrorIdx].dst] : null;
        let moved = false;

        const onMove = (mev) => {
          const cur = this.clientToSvg(mev.clientX, mev.clientY);
          const deltaX = isCenterPin ? 0 : (cur.x - start.x);
          const deltaY = cur.y - start.y;
          pin.dst[0] = isCenterPin ? Number(this.mirrorAxisX.toFixed(1)) : Number((initX + deltaX).toFixed(1));
          pin.dst[1] = Number((initY + deltaY).toFixed(1));
          if (mirrorIdx >= 0 && mirrorInit) {
            this.pins[mirrorIdx].dst[0] = Number((mirrorInit[0] - deltaX).toFixed(1));
            this.pins[mirrorIdx].dst[1] = Number((mirrorInit[1] + deltaY).toFixed(1));
          }
          moved = true;
          this.render();
          if (this.onDrag) this.onDrag(this.ownerKey);
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          if (moved && this.onCommit) {
            this.onCommit(this.ownerKey, beforePins, JSON.parse(JSON.stringify(this.pins)));
          }
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });

      if (idx === pairedSelIdx) {
        this.group.appendChild(el('circle', {
          cx: dx.toFixed(1), cy: dy.toFixed(1), r: 9.2,
          fill: 'none', stroke: '#25798A', 'stroke-width': 1.6, 'stroke-dasharray': '2.5 2', 'pointer-events': 'none',
        }));
      }
      this.group.appendChild(knob);

      // 显示紧凑编号，方便与右侧数据列表一一对应
      const lbl = el('text', {
        x: (dx + 7).toFixed(1),
        y: (dy - 5).toFixed(1),
        'font-size': 9.5,
        'font-weight': 700,
        fill: isSel ? '#B83C33' : '#2C2825',
        'pointer-events': 'none',
      });
      lbl.textContent = String(idx + 1);
      this.group.appendChild(lbl);
    });
  }
}

// 肌肉专属全身对称 TPS 预设叠层
const REGION_COLORS = { torso: '#C4302B', arms: '#25798A', legs: '#6E4A9E' };

export class TpsOverlay {
  constructor({ svgEl, containerEl, onDrag, onCommit }) {
    this.svgEl = svgEl;
    this.containerEl = containerEl;
    this.onDrag = onDrag;
    this.onCommit = onCommit;
    this.group = el('g', { class: 'tps-overlay' });
    this.containerEl.appendChild(this.group);
  }

  clientToSvg(clientX, clientY) {
    const pt = this.svgEl.createSVGPoint();
    pt.x = clientX; pt.y = clientY;
    const ctm = this.svgEl.getScreenCTM();
    return ctm ? pt.matrixTransform(ctm.inverse()) : { x: 0, y: 0 };
  }

  clear() { this.group.innerHTML = ''; }

  render(regions, dstCx = 280) {
    this.group.innerHTML = '';
    if (!regions) return;
    for (const [regKey, pairs] of Object.entries(regions)) {
      const color = REGION_COLORS[regKey] || '#B83C33';
      pairs.forEach((p, idx) => {
        const [x, y] = p.dst;
        if (!p.center) {
          this.group.appendChild(el('circle', { cx: (2 * dstCx - x).toFixed(1), cy: y.toFixed(1), r: 4, fill: 'none', stroke: color, 'stroke-width': 1.2, 'stroke-dasharray': '2 2', 'pointer-events': 'none' }));
        }
        const handle = el('circle', { cx: x.toFixed(1), cy: y.toFixed(1), r: 5.5, fill: color, stroke: '#FAF6EB', 'stroke-width': 1.8, style: 'cursor:move' });
        handle.addEventListener('pointerdown', (ev) => {
          if (ev.button !== 0) return;
          ev.stopPropagation();
          const start = this.clientToSvg(ev.clientX, ev.clientY);
          const beforeDst = [p.dst[0], p.dst[1]];
          let moved = false;
          const onMove = (mev) => {
            const cur = this.clientToSvg(mev.clientX, mev.clientY);
            p.dst[0] = p.center ? dstCx : Number((beforeDst[0] + (cur.x - start.x)).toFixed(1));
            p.dst[1] = Number((beforeDst[1] + (cur.y - start.y)).toFixed(1));
            moved = true;
            if (this.onDrag) this.onDrag();
          };
          const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            if (moved && this.onCommit) this.onCommit(regKey, idx, beforeDst, [p.dst[0], p.dst[1]]);
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        });
        this.group.appendChild(handle);
      });
    }
  }
}
