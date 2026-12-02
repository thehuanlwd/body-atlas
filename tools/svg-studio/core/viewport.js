/**
 * SVG Studio Core — 视口缩放、平移与空白区框选（Marquee）控制器
 *
 * 交互约定：
 * - 鼠标滚轮：缩放画布
 * - 空白处左键拖拽：矩形框选多个部件（按 Shift 追加选择）
 * - 按住 Space + 左键拖拽，或中键拖拽：平移画布
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

export class ViewportController {
  constructor({ viewportEl, stageEl, svgEl, overlayEl, onMarqueeEnd, onBlankClick }) {
    this.viewportEl = viewportEl;
    this.stageEl = stageEl;
    this.svgEl = svgEl;
    this.overlayEl = overlayEl;
    this.onMarqueeEnd = onMarqueeEnd;
    this.onBlankClick = onBlankClick;

    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.spacePressed = false;

    this.marqueeRect = document.createElementNS(SVG_NS, 'rect');
    this.marqueeRect.setAttribute('fill', 'rgba(184, 60, 51, 0.10)');
    this.marqueeRect.setAttribute('stroke', '#B83C33');
    this.marqueeRect.setAttribute('stroke-width', '1.1');
    this.marqueeRect.setAttribute('stroke-dasharray', '4 3');
    this.marqueeRect.setAttribute('visibility', 'hidden');
    this.marqueeRect.setAttribute('pointer-events', 'none');
    this.overlayEl.appendChild(this.marqueeRect);

    this._bindEvents();
  }

  clientToSvg(clientX, clientY) {
    const pt = this.svgEl.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const ctm = this.svgEl.getScreenCTM();
    return ctm ? pt.matrixTransform(ctm.inverse()) : { x: 0, y: 0 };
  }

  apply() {
    this.stageEl.style.transform = `translate(${this.panX.toFixed(1)}px, ${this.panY.toFixed(1)}px) scale(${this.zoom.toFixed(3)})`;
  }

  reset() {
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.apply();
  }

  _bindEvents() {
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
        this.spacePressed = true;
        this.viewportEl.classList.add('is-pan-mode');
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.spacePressed = false;
        this.viewportEl.classList.remove('is-pan-mode');
      }
    });

    this.viewportEl.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.zoom = Math.max(0.55, Math.min(4.5, this.zoom * (e.deltaY < 0 ? 1.12 : 0.89)));
        this.apply();
      },
      { passive: false }
    );

    this.viewportEl.addEventListener('pointerdown', (e) => {
      // 中键或按住 Space：平移画布
      if (e.button === 1 || (e.button === 0 && this.spacePressed)) {
        e.preventDefault();
        const sx = e.clientX - this.panX;
        const sy = e.clientY - this.panY;
        const onMove = (me) => {
          this.panX = me.clientX - sx;
          this.panY = me.clientY - sy;
          this.apply();
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        return;
      }

      // 空白处左键：框选多选
      if (e.button === 0) {
        const start = this.clientToSvg(e.clientX, e.clientY);
        let dragged = false;

        const onMove = (me) => {
          const cur = this.clientToSvg(me.clientX, me.clientY);
          const x = Math.min(start.x, cur.x);
          const y = Math.min(start.y, cur.y);
          const w = Math.abs(cur.x - start.x);
          const h = Math.abs(cur.y - start.y);
          if (w > 4 || h > 4) dragged = true;
          if (!dragged) return;
          this.marqueeRect.setAttribute('x', x);
          this.marqueeRect.setAttribute('y', y);
          this.marqueeRect.setAttribute('width', w);
          this.marqueeRect.setAttribute('height', h);
          this.marqueeRect.setAttribute('visibility', 'visible');
        };

        const onUp = (ue) => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          this.marqueeRect.setAttribute('visibility', 'hidden');
          if (!dragged) {
            if (this.onBlankClick) this.onBlankClick(ue);
            return;
          }
          const cur = this.clientToSvg(ue.clientX, ue.clientY);
          const rect = {
            x: Math.min(start.x, cur.x),
            y: Math.min(start.y, cur.y),
            width: Math.abs(cur.x - start.x),
            height: Math.abs(cur.y - start.y),
          };
          if (this.onMarqueeEnd) this.onMarqueeEnd(rect, ue.shiftKey);
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      }
    });
  }
}
