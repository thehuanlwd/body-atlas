/**
 * @body-atlas/core — 面向 Web 游戏的零依赖分层 SVG 渲染内核
 * 支持 6 维 2D 参数化体型调整（Blendshape 60fps 实时形变 + 内部肌理线条分级密度/粗细联动）
 */
import {
  DEFAULT_MORPH_AXES,
  createZeroMorphParams,
  parsePathTemplate,
  parseTieredLineart,
  prepareMorphPack,
  getActiveWeights,
  blendPath,
  blendTieredLineart,
  blendAnchorTransform,
  computeLineartStyle,
  MUSCLE_FIBER_BUCKETS,
  MUSCLE_PART_BUCKET,
  parseBilateralMuscle,
  blendBilateralMuscle,
} from './morph-engine.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

let _baInstanceSeq = 0;

const BA_CORE_CSS = "/* @body-atlas/core — 零外部依赖、作用域隔离的宣纸水墨 SVG 渲染样式 */\n.ba-root {\n  --ba-paper: #F4EFE1;\n  --ba-ink: #2C2825;\n  --ba-bone-fill: #EFE9DA;\n  --ba-bone-hover: #E5D6B5;\n  --ba-skin-hover: rgba(196, 138, 58, 0.30);\n  --ba-orifice-fill: rgba(184, 108, 92, 0.42);\n  --ba-orifice-hover: rgba(184, 60, 51, 0.72);\n  position: relative;\n  width: 100%;\n  height: 100%;\n  overflow: hidden;\n  user-select: none;\n  touch-action: none;\n  display: flex;\n  align-items: center;\n  justify-content: center;\n}\n\n.ba-stage {\n  width: 100%;\n  height: 100%;\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  transform-origin: center center;\n  transition: transform 0.16s cubic-bezier(0.22, 1, 0.36, 1);\n}\n\n.ba-stage.is-dragging {\n  transition: none;\n}\n\n.ba-svg {\n  width: 100%;\n  height: 100%;\n  max-height: 100%;\n  display: block;\n}\n\n/* 基础人体剪影与墨线 */\n.ba-silhouette-base {\n  fill: #FAF6EB;\n  stroke: none;\n}\n\n.ba-lineart-outer {\n  fill: none;\n  stroke: var(--ba-ink);\n  stroke-width: 1.9;\n  stroke-linecap: round;\n  stroke-linejoin: round;\n  pointer-events: none;\n}\n\n.ba-lineart-inner {\n  fill: none;\n  stroke: var(--ba-ink);\n  stroke-width: 1.1;\n  stroke-opacity: 0.42;\n  stroke-linecap: round;\n  stroke-linejoin: round;\n  pointer-events: none;\n}\n\n/* 1. 皮层（17 分区） */\n.ba-skin-zone {\n  fill: transparent;\n  cursor: pointer;\n  transition: fill 0.18s ease, fill-opacity 0.18s ease;\n}\n.ba-skin-zone:hover,\n.ba-skin-zone.is-elevated {\n  fill: var(--ba-skin-hover);\n}\n.ba-skin-seam {\n  fill: none;\n  stroke: #8A7D6B;\n  stroke-width: 1;\n  stroke-dasharray: 4 3;\n  stroke-opacity: 0.55;\n  pointer-events: none;\n}\n\n/* 2. 血层（波形液面） */\n.ba-blood-wave-back {\n  animation: baWaveDriftBack 5.4s linear infinite;\n}\n.ba-blood-wave-front {\n  animation: baWaveDriftFront 3.8s linear infinite;\n}\n@keyframes baWaveDriftBack {\n  from { transform: translateX(0); }\n  to { transform: translateX(-160px); }\n}\n@keyframes baWaveDriftFront {\n  from { transform: translateX(-160px); }\n  to { transform: translateX(0); }\n}\n\n/* 3. 肉层（23 组宣纸肌群，悬停/置顶切换红白肌纤维纹理） */\n.ba-muscle-part {\n  fill: var(--ba-muscle-fill, #E9DFCC);\n  fill-opacity: 0.88;\n  stroke: var(--ba-ink);\n  stroke-width: 0.9;\n  stroke-opacity: 0.55;\n  cursor: pointer;\n  transition: fill-opacity 0.16s ease, stroke-width 0.16s ease;\n}\n.ba-muscle-group:hover .ba-muscle-part,\n.ba-muscle-group.is-elevated .ba-muscle-part,\n.ba-muscle-part:hover,\n.ba-muscle-part.is-elevated {\n  fill: var(--ba-muscle-selected-fill, url(#muscle-fiber-selected));\n  fill-opacity: 1;\n  stroke: #8F2520;\n  stroke-width: 1.4;\n  stroke-opacity: 0.95;\n}\n\n/* 4. 骨层（18 块骨骼；置顶态在血层上方高亮，底层隐藏防重影） */\n.ba-bone-group {\n  cursor: pointer;\n  transition: opacity 0.15s ease;\n}\n.ba-bone-group.is-ghost-hidden {\n  opacity: 0;\n}\n.ba-bone-fill {\n  fill: var(--ba-bone-fill);\n  stroke: none;\n  transition: fill 0.16s ease;\n}\n.ba-bone-ink {\n  fill: var(--ba-ink);\n  fill-opacity: 0.85;\n  pointer-events: none;\n}\n.ba-bone-group.is-elevated .ba-bone-fill,\n.ba-bone-group:hover .ba-bone-fill {\n  fill: var(--ba-bone-hover);\n}\n\n/* 5. 脏腑层（12 项性别专属独立手绘多路径矢量） */\n.ba-organ-wrap {\n  cursor: pointer;\n  transition: opacity 0.2s ease, filter 0.2s ease;\n}\n.ba-organs-layer.has-focus .ba-organ-wrap {\n  opacity: 0.34;\n}\n.ba-organs-layer.has-focus .ba-organ-wrap.is-elevated,\n.ba-organs-layer.has-focus .ba-organ-wrap:hover {\n  opacity: 1;\n  filter: drop-shadow(0 3px 6px rgba(44, 40, 37, 0.26));\n}\n.ba-organ-wrap.is-elevated .organ-shape {\n  stroke: #B83C33 !important;\n  stroke-width: 3.2 !important;\n}\n\n/* 6. 七窍层（无边框色块） */\n.ba-orifice-part {\n  fill: var(--ba-orifice-fill);\n  stroke: none;\n  cursor: pointer;\n  transition: fill 0.16s ease, opacity 0.16s ease;\n}\n.ba-orifice-part:hover,\n.ba-orifice-part.is-elevated {\n  fill: var(--ba-orifice-hover);\n}\n\n/* 通用游戏态脉冲类（可供游戏通过 setPartStates({ className: 'ba-pulse' }) 复用） */\n.ba-pulse {\n  animation: baPulse 1.4s ease-in-out infinite;\n}\n@keyframes baPulse {\n  0%, 100% { opacity: 0.72; }\n  50% { opacity: 1; }\n}\n";

function ensureCoreStyles() {
  if (typeof document === 'undefined') return;
  if (document.getElementById('ba-core-styles')) return;
  const styleEl = document.createElement('style');
  styleEl.id = 'ba-core-styles';
  styleEl.textContent = BA_CORE_CSS;
  document.head.appendChild(styleEl);
}


function el(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  return node;
}

function buildWavePath(amp, yOff, closeBottom) {
  const segs = [];
  for (let x = -160; x <= 720; x += 80) {
    segs.push(`Q ${x + 40} ${(yOff - amp).toFixed(1)}, ${x + 80} ${yOff.toFixed(1)}`);
  }
  let d = `M -160 ${yOff.toFixed(1)} ` + segs.join(' ');
  if (closeBottom) d += ' L 720 960 L -160 960 Z';
  return d;
}

export class BodyAtlas {
  constructor(container, options) {
    if (!container) throw new Error('[BodyAtlas] 必须传入有效的容器元素');
    this.container = container;
    this.assetBaseUrl = (options.assetBaseUrl || '').replace(/\/+$/, '');
    this.gender = options.gender || 'male';
    this.enabledLayers = new Set(options.layers || ['skin', 'blood']);
    this.interactive = options.interactive !== false;
    this.zoomable = Boolean(options.zoomable);
    this._uid = ++_baInstanceSeq;
    this._clipId = `ba-silhouette-clip-${this._uid}`;
    if (options.injectStyles !== false) ensureCoreStyles();

    this.manifest = null;
    this.defsMarkup = '';
    this.cache = new Map();
    this.partStates = new Map();
    this.partNodes = new Map();
    this.listeners = { 'part:hover': new Set(), 'part:leave': new Set(), 'part:click': new Set() };

    this.bloodRatio = 0.85;
    this.bloodTone = 'light';
    this.hoveredBoneId = null;
    this.elevatedOrganId = null;

    this.morphEnabled = false;
    this.morphParams = createZeroMorphParams();
    this.morphPacks = new Map();
    this._morphTemplates = null;
    this._morphDom = null;
    this._morphRafId = null;
    this._lastMorphMs = 0;

    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this._dragging = false;
    this._dragStart = null;

    this._buildShellDom();
    if (this.zoomable) this._bindViewportControls();
    this._readyPromise = this._init();
  }

  ready() {
    return this._readyPromise;
  }

  async _fetchJson(relPath) {
    if (this.cache.has(relPath)) return this.cache.get(relPath);
    const res = await fetch(`${this.assetBaseUrl}/${relPath}`);
    if (!res.ok) throw new Error(`[BodyAtlas] 加载资产失败: ${relPath} (${res.status})`);
    const data = await res.json();
    this.cache.set(relPath, data);
    return data;
  }

  async _fetchText(relPath) {
    if (this.cache.has(relPath)) return this.cache.get(relPath);
    const res = await fetch(`${this.assetBaseUrl}/${relPath}`);
    if (!res.ok) throw new Error(`[BodyAtlas] 加载资源失败: ${relPath} (${res.status})`);
    const text = await res.text();
    this.cache.set(relPath, text);
    return text;
  }

  _buildShellDom() {
    this.rootEl = document.createElement('div');
    this.rootEl.className = 'ba-root';
    this.stageEl = document.createElement('div');
    this.stageEl.className = 'ba-stage';
    this.svgEl = el('svg', { class: 'ba-svg', viewBox: '0 0 560 920', preserveAspectRatio: 'xMidYMid meet' });
    this.stageEl.appendChild(this.svgEl);
    this.rootEl.appendChild(this.stageEl);
    this.container.innerHTML = '';
    this.container.appendChild(this.rootEl);
  }

  _ensureDirectionalMusclePatterns(defsEl) {
    const oldG = defsEl.querySelector(`#ba-dir-mf-${this._uid}`);
    if (oldG) oldG.remove();
    const cx = this.gender === 'female' ? 280.6 : 280.0;
    const g = el('g', { id: `ba-dir-mf-${this._uid}` });
    let markup =
      `<clipPath id="ba-half-L-${this._uid}"><rect x="0" y="0" width="${cx}" height="920"/></clipPath>` +
      `<clipPath id="ba-half-R-${this._uid}"><rect x="${cx}" y="0" width="${560 - cx}" height="920"/></clipPath>`;
    for (const [bucket, deg] of Object.entries(MUSCLE_FIBER_BUCKETS)) {
      for (const [side, ang] of [['L', deg], ['R', -deg]]) {
        markup += `<pattern id="ba-mf-${this._uid}-${bucket}-${side}" width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(${ang})"><rect width="14" height="14" fill="#B83B36"/><path d="M 0 2.2 Q 3.5 1.4, 7 2.2 T 14 2.2" fill="none" stroke="#FFFFFF" stroke-width="1.35" stroke-opacity="0.92"/><path d="M 0 5.5 Q 3.5 6.3, 7 5.5 T 14 5.5" fill="none" stroke="#8C2320" stroke-width="1.4" stroke-opacity="0.72"/><path d="M 0 8.8 Q 3.5 8.0, 7 8.8 T 14 8.8" fill="none" stroke="#FFFBF5" stroke-width="1.2" stroke-opacity="0.88"/><path d="M 0 12.2 Q 3.5 13.0, 7 12.2 T 14 12.2" fill="none" stroke="#D9625A" stroke-width="1.1" stroke-opacity="0.78"/></pattern>`;
      }
    }
    g.innerHTML = markup;
    defsEl.appendChild(g);
  }

  async _init() {
    this.manifest = await this._fetchJson('manifest.json');
    this.svgEl.setAttribute('viewBox', this.manifest.viewBox || '0 0 560 920');
    const defsSvg = await this._fetchText(this.manifest.shared.defs.path);
    const defsMatch = defsSvg.match(/<defs>[\s\S]*?<\/defs>/i);
    this.defsMarkup = defsMatch ? defsMatch[0] : '<defs></defs>';
    await this._renderAll();
  }

  async loadMorphTargets() {
    await this._readyPromise;
    this.morphEnabled = true;
    await this._ensureGenderMorphLoaded(this.gender);
    this._applyBodyMorphImmediate();
  }

  async _ensureGenderMorphLoaded(gender) {
    if (this.morphPacks.has(gender)) return this.morphPacks.get(gender);
    const entry = this.manifest?.assets?.[gender]?.morph;
    if (!entry) return null;
    const raw = await this._fetchJson(entry.path);
    const prepared = prepareMorphPack(raw);
    this.morphPacks.set(gender, prepared);
    return prepared;
  }

  setBodyMorph(params = {}) {
    for (const ax of DEFAULT_MORPH_AXES) {
      if (params[ax] !== undefined && Number.isFinite(Number(params[ax]))) {
        this.morphParams[ax] = Math.max(-1, Math.min(1, Number(params[ax])));
      }
    }
    if (!this.morphEnabled || !this.morphPacks.has(this.gender)) return;
    if (this._morphRafId !== null) return;
    this._morphRafId = requestAnimationFrame(() => {
      this._morphRafId = null;
      this._applyBodyMorphImmediate();
    });
  }

  getBodyMorph() {
    return { ...this.morphParams };
  }

  resetBodyMorph() {
    this.morphParams = createZeroMorphParams();
    if (this.morphEnabled && this.morphPacks.has(this.gender)) {
      this._applyBodyMorphImmediate();
    }
  }

  async setGender(gender) {
    if (gender === this.gender) return;
    this.gender = gender;
    this.hoveredBoneId = null;
    this.elevatedOrganId = null;
    await this._renderAll();
  }

  async setLayers(layers) {
    this.enabledLayers = new Set(layers);
    this.hoveredBoneId = null;
    this.elevatedOrganId = null;
    await this._renderAll();
  }

  setBloodLevel(ratio, options = {}) {
    this.bloodRatio = Math.max(0, Math.min(1, Number(ratio) || 0));
    if (options.tone === 'light' || options.tone === 'deep') {
      this.bloodTone = options.tone;
    }
    this._syncBloodVisuals();
  }

  setPartStates(states) {
    for (const [partId, st] of Object.entries(states || {})) {
      if (st === null) this.partStates.delete(partId);
      else this.partStates.set(partId, st);
    }
    this._applyPartStates();
  }

  on(event, handler) {
    if (!this.listeners[event]) return () => {};
    this.listeners[event].add(handler);
    return () => this.listeners[event].delete(handler);
  }

  _emit(event, payload) {
    for (const fn of this.listeners[event] || []) fn(payload);
  }

  resetView() {
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this._applyStageTransform();
  }

  /**
   * 查询当前性别下指定图层（或全部交互图层）的合法部位 ID 列表
   */
  getPartIds(layer) {
    const gAssets = this.manifest?.assets?.[this.gender];
    if (!gAssets) return layer ? [] : {};
    if (layer) return [...(gAssets[layer]?.partIds || [])];
    const out = {};
    for (const key of ['skin', 'flesh', 'skeleton', 'organs', 'orifices']) {
      if (gAssets[key]?.partIds) out[key] = [...gAssets[key].partIds];
    }
    return out;
  }

  /**
   * 获取指定部位当前的屏幕坐标与 SVG 边界框（受当前体型形变实时影响，便于挂载 Tooltip / 飘字）
   */
  getPartBounds(partId) {
    const info = this.partNodes.get(partId);
    if (!info?.node) return null;
    const rect = info.node.getBoundingClientRect();
    let svgBox = null;
    try {
      if (typeof info.node.getBBox === 'function') {
        const b = info.node.getBBox();
        svgBox = { x: b.x, y: b.y, width: b.width, height: b.height };
      }
    } catch (_) {}
    return {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
      cx: rect.left + rect.width * 0.5,
      cy: rect.top + rect.height * 0.5,
      svgBox,
    };
  }

  async _renderAll() {
    if (!this.manifest) return;
    const gAssets = this.manifest.assets[this.gender];
    if (!gAssets) throw new Error(`[BodyAtlas] 不支持的性别配置: ${this.gender}`);

    const toLoad = ['base'];
    for (const layer of ['skin', 'flesh', 'skeleton', 'organs', 'orifices']) {
      if (this.enabledLayers.has(layer) && gAssets[layer]) toLoad.push(layer);
    }
    const [loadedEntries] = await Promise.all([
      Promise.all(toLoad.map(async (key) => [key, await this._fetchJson(gAssets[key].path)])),
      this.morphEnabled ? this._ensureGenderMorphLoaded(this.gender) : Promise.resolve(null),
    ]);
    const data = Object.fromEntries(loadedEntries);
    this._currentData = data;

    this.partNodes.clear();
    this._morphDom = {
      clipPath: null,
      silhouetteBase: null,
      lineartOuter: null,
      lineartLimbTiers: [],
      lineartTorsoTiers: [],
      skinParts: new Map(),
      skinSeams: [],
      fleshParts: new Map(),
      skeletonParts: new Map(),
      organWraps: new Map(),
      orificesLayer: null,
    };

    this._buildMorphTemplates(data);
    this.svgEl.innerHTML = this.defsMarkup;

    let defsEl = this.svgEl.querySelector('defs');
    if (!defsEl) {
      defsEl = el('defs');
      this.svgEl.prepend(defsEl);
    }
    const oldClip = defsEl.querySelector(`#${this._clipId}`);
    if (oldClip) oldClip.remove();
    const clip = el('clipPath', { id: this._clipId });
    const clipPathEl = el('path', { d: data.base.outerD });
    clip.appendChild(clipPathEl);
    defsEl.appendChild(clip);
    this._morphDom.clipPath = clipPathEl;
    this._ensureDirectionalMusclePatterns(defsEl);

    const silBaseEl = el('path', { class: 'ba-silhouette-base', d: data.base.outerD });
    this.svgEl.appendChild(silBaseEl);
    this._morphDom.silhouetteBase = silBaseEl;

    if (data.skeleton) this._mountSkeletonLayer(data.skeleton);
    if (this.enabledLayers.has('blood')) this._mountBloodLayer();
    if (data.skin) this._mountSkinLayer(data.skin);
    if (data.flesh) this._mountFleshLayer(data.flesh);

    // 线稿层：外轮廓 + 4 级解剖密度的内部肌理线稿
    const lineartG = el('g', { class: 'ba-lineart-layer' });
    const outerLineEl = el('path', { class: 'ba-lineart-outer', d: data.base.outerD });
    lineartG.appendChild(outerLineEl);
    this._morphDom.lineartOuter = outerLineEl;

    if (this._morphTemplates.base.limbTiered) {
      for (let t = 0; t < 4; t++) {
        const pEl = el('path', {
          class: `ba-lineart-inner ba-lineart-t${t}`,
          d: this._morphTemplates.base.limbTiered.rawByTier[t],
        });
        lineartG.appendChild(pEl);
        this._morphDom.lineartLimbTiers.push(pEl);
      }
    }
    if (this._morphTemplates.base.torsoTiered) {
      for (let t = 0; t < 4; t++) {
        const pEl = el('path', {
          class: `ba-lineart-inner ba-lineart-t${t}`,
          d: this._morphTemplates.base.torsoTiered.rawByTier[t],
        });
        lineartG.appendChild(pEl);
        this._morphDom.lineartTorsoTiers.push(pEl);
      }
    }
    this.svgEl.appendChild(lineartG);

    if (data.organs) this._mountOrgansLayer(data.organs);

    this.skeletonOverlayEl = el('g', { class: 'ba-skeleton-overlay', 'pointer-events': 'none' });
    this.svgEl.appendChild(this.skeletonOverlayEl);

    if (data.orifices) this._mountOrificesLayer(data.orifices);

    this._syncBloodVisuals();
    this._applyPartStates();

    if (this.morphEnabled && this.morphPacks.has(this.gender)) {
      this._applyBodyMorphImmediate();
    }
  }

  _buildMorphTemplates(data) {
    const tpls = {
      base: {
        outerD: parsePathTemplate(data.base.outerD),
        limbTiered: parseTieredLineart(data.base.limbD, 'limb'),
        torsoTiered: parseTieredLineart(data.base.torsoD, 'torso'),
      },
      skin: {},
      skinSeams: [],
      flesh: {},
      skeleton: {},
    };
    if (data.skin) {
      for (const id of data.skin.partOrder) {
        tpls.skin[id] = parsePathTemplate(data.skin.parts[id].d);
      }
      tpls.skinSeams = (data.skin.seams || []).map((s) => parsePathTemplate(s));
    }
    if (data.flesh) {
      const bodyCx = this.gender === 'female' ? 280.6 : 280.0;
      for (const id of data.flesh.partOrder) {
        tpls.flesh[id] = parseBilateralMuscle(data.flesh.parts[id].d, bodyCx);
      }
    }
    if (data.skeleton) {
      for (const id of data.skeleton.partOrder) {
        const b = data.skeleton.parts[id];
        tpls.skeleton[id] = {
          fillD: parsePathTemplate(b.fillD),
          inkD: parsePathTemplate(b.inkD),
        };
      }
    }
    this._morphTemplates = tpls;
  }

  _applyBodyMorphImmediate() {
    const pack = this.morphPacks.get(this.gender);
    const tpls = this._morphTemplates;
    const dom = this._morphDom;
    const data = this._currentData;
    if (!pack || !tpls || !dom || !data) return;

    const t0 = performance.now();
    const active = getActiveWeights(this.morphParams, pack.axes);

    // 1. base（外轮廓 + 血槽裁切 + 4 级内部肌理线稿）
    const newOuterD = blendPath(tpls.base.outerD, active, (k) => pack.targets[k]?.base?.outerD);
    if (dom.clipPath) dom.clipPath.setAttribute('d', newOuterD);
    if (dom.silhouetteBase) dom.silhouetteBase.setAttribute('d', newOuterD);
    if (dom.lineartOuter) dom.lineartOuter.setAttribute('d', newOuterD);

    if (tpls.base.limbTiered && dom.lineartLimbTiers.length === 4) {
      const limbStrs = blendTieredLineart(tpls.base.limbTiered, active, (k) => pack.targets[k]?.base?.limbD);
      for (let t = 0; t < 4; t++) dom.lineartLimbTiers[t].setAttribute('d', limbStrs[t]);
    }
    if (tpls.base.torsoTiered && dom.lineartTorsoTiers.length === 4) {
      const torsoStrs = blendTieredLineart(tpls.base.torsoTiered, active, (k) => pack.targets[k]?.base?.torsoD);
      for (let t = 0; t < 4; t++) dom.lineartTorsoTiers[t].setAttribute('d', torsoStrs[t]);
    }

    // 应用肌量 & 体脂联动线条粗细与分级密度
    const lStyle = computeLineartStyle(this.morphParams.muscleTone, this.morphParams.weight);
    if (dom.lineartOuter) {
      dom.lineartOuter.style.strokeWidth = String(lStyle.outerStrokeWidth);
    }
    for (let t = 0; t < 4; t++) {
      const ts = lStyle.tiers[t];
      const limbEl = dom.lineartLimbTiers[t];
      const torsoEl = dom.lineartTorsoTiers[t];
      if (limbEl) {
        limbEl.style.strokeOpacity = String(ts.opacity);
        limbEl.style.strokeWidth = String(ts.width);
      }
      if (torsoEl) {
        torsoEl.style.strokeOpacity = String(ts.opacity);
        torsoEl.style.strokeWidth = String(ts.width);
      }
    }

    // 2. skin（17 分区 + 分界线）
    if (data.skin) {
      for (const [id, node] of dom.skinParts.entries()) {
        node.setAttribute('d', blendPath(tpls.skin[id], active, (k) => pack.targets[k]?.skin?.[id]));
      }
      for (let i = 0; i < dom.skinSeams.length; i++) {
        dom.skinSeams[i].setAttribute('d', blendPath(tpls.skinSeams[i], active, (k) => pack.targets[k]?.skinSeams?.[i]));
      }
    }

    // 3. flesh（23 肌群左右镜像子路径 + 中线翻转腹肌 + 肌群描边力度联动）
    if (data.flesh) {
      for (const [id, sideNodes] of dom.fleshParts.entries()) {
        const blended = blendBilateralMuscle(tpls.flesh[id], active, (k) => pack.targets[k]?.flesh?.[id]);
        for (const [side, elList] of Object.entries(sideNodes)) {
          for (const pEl of elList) {
            if (blended[side] !== undefined) pEl.setAttribute('d', blended[side]);
            pEl.style.strokeWidth = String(lStyle.fleshStrokeWidth);
            pEl.style.strokeOpacity = String(lStyle.fleshStrokeOpacity);
          }
        }
      }
    }

    // 4. skeleton（18 块骨骼；严禁跟随 weight 体脂与 muscleTone 肌量）
    if (data.skeleton) {
      for (const [id, refs] of dom.skeletonParts.entries()) {
        const bTpl = tpls.skeleton[id];
        refs.fillEl.setAttribute('d', blendPath(bTpl.fillD, active, (k) => pack.targets[k]?.skeleton?.[id]?.fillD));
        refs.inkEl.setAttribute('d', blendPath(bTpl.inkD, active, (k) => pack.targets[k]?.skeleton?.[id]?.inkD));
      }
      this._syncSkeletonOverlay();
    }

    // 5. organs（腔体锚点平移 + 三档胖瘦独立 sx/sy 缩放）
    if (data.organs) {
      for (const [id, wrap] of dom.organWraps.entries()) {
        const o = data.organs.parts[id];
        const tr = blendAnchorTransform(active, (k) => pack.targets[k]?.organAnchors?.[id]);
        if (Math.abs(tr.dx) < 0.05 && Math.abs(tr.dy) < 0.05 && Math.abs(tr.sx - 1) < 0.001 && Math.abs(tr.sy - 1) < 0.001) {
          wrap.setAttribute('transform', o.transform);
        } else {
          const cx = o.cx.toFixed(1);
          const cy = o.cy.toFixed(1);
          const morphPrefix = `translate(${tr.dx.toFixed(2)}, ${tr.dy.toFixed(2)}) translate(${cx}, ${cy}) scale(${tr.sx.toFixed(4)}, ${tr.sy.toFixed(4)}) translate(${(-o.cx).toFixed(1)}, ${(-o.cy).toFixed(1)})`;
          wrap.setAttribute('transform', `${morphPrefix} ${o.transform}`);
        }
      }
    }

    // 6. orifices（头部刚体跟随）
    if (dom.orificesLayer) {
      const orifTr = blendAnchorTransform(active, (k) => pack.targets[k]?.orificeOffset);
      if (Math.abs(orifTr.dx) < 0.05 && Math.abs(orifTr.dy) < 0.05 && Math.abs(orifTr.sx - 1) < 0.001 && Math.abs(orifTr.sy - 1) < 0.001) {
        dom.orificesLayer.removeAttribute('transform');
      } else {
        const [hx, hy] = pack.headCenter;
        dom.orificesLayer.setAttribute(
          'transform',
          `translate(${orifTr.dx.toFixed(2)}, ${orifTr.dy.toFixed(2)}) translate(${hx.toFixed(1)}, ${hy.toFixed(1)}) scale(${orifTr.sx.toFixed(4)}, ${orifTr.sy.toFixed(4)}) translate(${(-hx).toFixed(1)}, ${(-hy).toFixed(1)})`
        );
      }
    }

    this._syncBloodVisuals();
    this._lastMorphMs = performance.now() - t0;
  }

  _bindPartEvents(node, layer, partId) {
    if (!this.interactive) return;
    node.addEventListener('pointerenter', (ev) => {
      if (layer === 'skeleton') {
        this.hoveredBoneId = partId;
        this._syncSkeletonOverlay();
      }
      this._emit('part:hover', { layer, partId, gender: this.gender, clientX: ev.clientX, clientY: ev.clientY, nativeEvent: ev });
    });
    node.addEventListener('pointerleave', (ev) => {
      if (layer === 'skeleton' && this.hoveredBoneId === partId) {
        this.hoveredBoneId = null;
        this._syncSkeletonOverlay();
      }
      this._emit('part:leave', { layer, partId, gender: this.gender, clientX: ev.clientX, clientY: ev.clientY, nativeEvent: ev });
    });
    node.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (layer === 'organs') {
        this.elevatedOrganId = this.elevatedOrganId === partId ? null : partId;
        this._syncOrganZOrder();
      }
      this._emit('part:click', { layer, partId, gender: this.gender, clientX: ev.clientX, clientY: ev.clientY, nativeEvent: ev });
    });
  }

  _mountSkinLayer(skinData) {
    const g = el('g', { class: 'ba-skin-layer', 'clip-path': `url(#${this._clipId})` });
    for (const id of skinData.partOrder) {
      const p = skinData.parts[id];
      const pathEl = el('path', { class: 'ba-skin-zone', d: p.d, 'data-part-id': id, 'data-layer': 'skin' });
      this._bindPartEvents(pathEl, 'skin', id);
      this.partNodes.set(id, { layer: 'skin', node: pathEl });
      this._morphDom.skinParts.set(id, pathEl);
      g.appendChild(pathEl);
    }
    for (const seamD of skinData.seams || []) {
      const seamEl = el('path', { class: 'ba-skin-seam', d: seamD });
      this._morphDom.skinSeams.push(seamEl);
      g.appendChild(seamEl);
    }
    this.svgEl.appendChild(g);
  }

  _mountFleshLayer(fleshData) {
    const g = el('g', { class: 'ba-flesh-layer', 'clip-path': `url(#${this._clipId})` });
    for (const id of fleshData.partOrder) {
      const p = fleshData.parts[id];
      const bucket = MUSCLE_PART_BUCKET[id] || 'vert';
      const bilat = this._morphTemplates?.flesh?.[id];
      const mg = el('g', {
        class: 'ba-muscle-group',
        'data-part-id': id,
        'data-layer': 'flesh',
        'data-bucket': bucket,
      });
      const sideNodes = { L: [], R: [], C: [] };
      const entries = bilat ? Object.entries(bilat.rawBySide) : [['C', p.d]];
      for (const [side, dStr] of entries) {
        if (side === 'C') {
          // 横跨中线的肌群（如上下腹肌、颈、腹股沟）：拆为左右半平面裁切并严格镜像翻转纹理
          for (const half of ['L', 'R']) {
            const pathEl = el('path', {
              class: 'ba-muscle-part',
              d: dStr,
              'clip-path': `url(#ba-half-${half}-${this._uid})`,
              'data-part-id': id,
              'data-layer': 'flesh',
              'data-side': half,
              'data-bucket': bucket,
              style: `--ba-muscle-fill: ${p.defaultFill || '#E9DFCC'}; --ba-muscle-selected-fill: url(#ba-mf-${this._uid}-${bucket}-${half})`,
            });
            sideNodes.C.push(pathEl);
            mg.appendChild(pathEl);
          }
        } else {
          const pathEl = el('path', {
            class: 'ba-muscle-part',
            d: dStr,
            'data-part-id': id,
            'data-layer': 'flesh',
            'data-side': side,
            'data-bucket': bucket,
            style: `--ba-muscle-fill: ${p.defaultFill || '#E9DFCC'}; --ba-muscle-selected-fill: url(#ba-mf-${this._uid}-${bucket}-${side})`,
          });
          sideNodes[side].push(pathEl);
          mg.appendChild(pathEl);
        }
      }
      this._bindPartEvents(mg, 'flesh', id);
      this.partNodes.set(id, { layer: 'flesh', node: mg });
      this._morphDom.fleshParts.set(id, sideNodes);
      g.appendChild(mg);
    }
    this.svgEl.appendChild(g);
  }

  _mountSkeletonLayer(skelData) {
    const g = el('g', { class: 'ba-skeleton-layer' });
    for (const id of skelData.partOrder) {
      const b = skelData.parts[id];
      const bg = el('g', {
        class: 'ba-bone-group',
        'data-part-id': id,
        'data-layer': 'skeleton',
        ...(b.transform ? { transform: b.transform } : {}),
      });
      const fillEl = el('path', { class: 'ba-bone-fill', d: b.fillD });
      const inkEl = el('path', { class: 'ba-bone-ink', d: b.inkD });
      bg.appendChild(fillEl);
      bg.appendChild(inkEl);
      this._bindPartEvents(bg, 'skeleton', id);
      this.partNodes.set(id, { layer: 'skeleton', node: bg });
      this._morphDom.skeletonParts.set(id, { groupEl: bg, fillEl, inkEl });
      g.appendChild(bg);
    }
    this.svgEl.appendChild(g);
  }

  _mountOrgansLayer(organsData) {
    this.organsLayerEl = el('g', { class: 'ba-organs-layer' });
    this._organZOrder = [...organsData.zOrder];
    for (const id of organsData.zOrder) {
      const o = organsData.parts[id];
      const wrap = el('g', {
        class: 'ba-organ-wrap',
        'data-part-id': id,
        'data-layer': 'organs',
        transform: o.transform,
      });
      wrap.innerHTML = o.svg;
      this._bindPartEvents(wrap, 'organs', id);
      this.partNodes.set(id, { layer: 'organs', node: wrap });
      this._morphDom.organWraps.set(id, wrap);
      this.organsLayerEl.appendChild(wrap);
    }
    this.svgEl.appendChild(this.organsLayerEl);
  }

  _mountOrificesLayer(orifData) {
    const g = el('g', { class: 'ba-orifices-layer' });
    for (const id of orifData.partOrder) {
      const o = orifData.parts[id];
      const pathEl = el('path', { class: 'ba-orifice-part', d: o.hitD, 'data-part-id': id, 'data-layer': 'orifices' });
      this._bindPartEvents(pathEl, 'orifices', id);
      this.partNodes.set(id, { layer: 'orifices', node: pathEl });
      g.appendChild(pathEl);
    }
    this._morphDom.orificesLayer = g;
    this.svgEl.appendChild(g);
  }

  _mountBloodLayer() {
    const g = el('g', { class: 'ba-blood-layer', 'clip-path': `url(#${this._clipId})`, 'pointer-events': 'none' });
    this.bloodGroupEl = el('g', { class: 'ba-blood-surface' });
    this.bloodBackWave = el('path', { class: 'ba-blood-wave-back', d: buildWavePath(7, 0, true) });
    this.bloodFrontWave = el('path', { class: 'ba-blood-wave-front', d: buildWavePath(5, 2, true) });
    this.bloodGroupEl.appendChild(this.bloodBackWave);
    this.bloodGroupEl.appendChild(this.bloodFrontWave);
    g.appendChild(this.bloodGroupEl);
    this.svgEl.appendChild(g);
  }

  _syncBloodVisuals() {
    if (!this.bloodGroupEl) return;
    const h = this.morphParams?.height || 0;
    const yTop = 22 + (h >= 0 ? h * -16 : -h * 74);
    const yBottom = 898;
    const surfaceY = yBottom - (yBottom - yTop) * this.bloodRatio;
    this.bloodGroupEl.setAttribute('transform', `translate(0, ${surfaceY.toFixed(1)})`);
    this.bloodGroupEl.style.opacity = this.bloodRatio <= 0.001 ? '0' : '1';
    if (this.bloodTone === 'deep') {
      this.bloodBackWave.setAttribute('fill', 'rgba(138, 28, 32, 0.56)');
      this.bloodFrontWave.setAttribute('fill', 'rgba(168, 34, 38, 0.70)');
    } else {
      this.bloodBackWave.setAttribute('fill', 'rgba(205, 82, 78, 0.24)');
      this.bloodFrontWave.setAttribute('fill', 'rgba(196, 64, 60, 0.34)');
    }
  }

  _syncSkeletonOverlay() {
    if (!this.skeletonOverlayEl || !this._currentData?.skeleton) return;
    this.skeletonOverlayEl.innerHTML = '';
    const elevatedIds = new Set();
    if (this.hoveredBoneId) elevatedIds.add(this.hoveredBoneId);
    for (const [pid, st] of this.partStates.entries()) {
      if (st?.elevated && this._currentData.skeleton.parts[pid]) elevatedIds.add(pid);
    }

    for (const [pid, info] of this.partNodes.entries()) {
      if (info.layer !== 'skeleton') continue;
      if (elevatedIds.has(pid)) {
        info.node.classList.add('is-ghost-hidden');
        const clone = info.node.cloneNode(true);
        clone.classList.remove('is-ghost-hidden');
        clone.classList.add('is-elevated');
        this.skeletonOverlayEl.appendChild(clone);
      } else {
        info.node.classList.remove('is-ghost-hidden');
      }
    }
  }

  _syncOrganZOrder() {
    if (!this.organsLayerEl || !this._organZOrder) return;
    let activeId = this.elevatedOrganId;
    if (!activeId) {
      for (const [pid, st] of this.partStates.entries()) {
        if (st?.elevated && this.partNodes.get(pid)?.layer === 'organs') {
          activeId = pid;
          break;
        }
      }
    }
    this.organsLayerEl.classList.toggle('has-focus', Boolean(activeId));
    for (const oid of this._organZOrder) {
      const node = this.partNodes.get(oid)?.node;
      if (!node) continue;
      node.classList.toggle('is-elevated', oid === activeId);
      if (oid !== activeId) this.organsLayerEl.appendChild(node);
    }
    if (activeId) {
      const topNode = this.partNodes.get(activeId)?.node;
      if (topNode) this.organsLayerEl.appendChild(topNode);
    }
  }

  _applyPartStates() {
    for (const [pid, { layer, node }] of this.partNodes.entries()) {
      const st = this.partStates.get(pid);
      node.style.opacity = '';
      if (layer === 'flesh') {
        node.querySelectorAll('.ba-muscle-part').forEach((p) => { p.style.fill = ''; p.style.stroke = ''; });
      } else if (layer !== 'organs' && layer !== 'skeleton') {
        node.style.fill = '';
        node.style.stroke = '';
      } else if (layer === 'skeleton') {
        const fillEl = node.querySelector('.ba-bone-fill');
        if (fillEl) fillEl.style.fill = '';
      } else if (layer === 'organs') {
        node.querySelectorAll('.organ-shape').forEach((p) => { p.style.fill = ''; p.style.stroke = ''; });
      }
      if (node.dataset.baCustomClass) {
        node.classList.remove(...node.dataset.baCustomClass.split(/\s+/).filter(Boolean));
        delete node.dataset.baCustomClass;
      }
      node.classList.remove('is-elevated');

      if (!st) continue;
      if (st.opacity !== undefined) node.style.opacity = String(st.opacity);
      if (st.fill) {
        if (layer === 'skeleton') {
          const fillEl = node.querySelector('.ba-bone-fill');
          if (fillEl) fillEl.style.fill = st.fill;
        } else if (layer === 'organs') {
          node.querySelectorAll('.organ-shape').forEach((p) => (p.style.fill = st.fill));
        } else if (layer === 'flesh') {
          const urlMatch = typeof st.fill === 'string' && st.fill.match(/^url\(#([^)]+)\)$/);
          node.querySelectorAll('.ba-muscle-part').forEach((p) => {
            if (urlMatch) {
              const dirId = `${urlMatch[1]}-${p.dataset.bucket || 'vert'}-${p.dataset.side || 'C'}`;
              p.style.fill = this.svgEl.querySelector(`#${dirId}`) ? `url(#${dirId})` : st.fill;
            } else {
              p.style.fill = st.fill;
            }
          });
        } else {
          node.style.fill = st.fill;
        }
      }
      if (st.stroke) {
        if (layer === 'organs') node.querySelectorAll('.organ-shape').forEach((p) => (p.style.stroke = st.stroke));
        else if (layer === 'flesh') node.querySelectorAll('.ba-muscle-part').forEach((p) => (p.style.stroke = st.stroke));
        else node.style.stroke = st.stroke;
      }
      if (st.className) {
        node.classList.add(...st.className.split(/\s+/).filter(Boolean));
        node.dataset.baCustomClass = st.className;
      }
      if (st.elevated) node.classList.add('is-elevated');
    }
    this._syncSkeletonOverlay();
    this._syncOrganZOrder();
  }

  _applyStageTransform() {
    this.stageEl.style.transform = `translate(${this.panX.toFixed(1)}px, ${this.panY.toFixed(1)}px) scale(${this.zoom.toFixed(3)})`;
  }

  _bindViewportControls() {
    this.rootEl.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        const factor = ev.deltaY < 0 ? 1.12 : 0.89;
        this.zoom = Math.max(0.6, Math.min(3.5, this.zoom * factor));
        this._applyStageTransform();
      },
      { passive: false }
    );
    this.rootEl.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      this._dragging = true;
      this._dragStart = { x: ev.clientX - this.panX, y: ev.clientY - this.panY };
      this.stageEl.classList.add('is-dragging');
    });
    this._onWindowPointerMove = (ev) => {
      if (!this._dragging || !this._dragStart) return;
      this.panX = ev.clientX - this._dragStart.x;
      this.panY = ev.clientY - this._dragStart.y;
      this._applyStageTransform();
    };
    this._onWindowPointerUp = () => {
      this._dragging = false;
      this.stageEl.classList.remove('is-dragging');
    };
    window.addEventListener('pointermove', this._onWindowPointerMove);
    window.addEventListener('pointerup', this._onWindowPointerUp);
  }

  destroy() {
    if (this._morphRafId !== null) cancelAnimationFrame(this._morphRafId);
    if (this._onWindowPointerMove) window.removeEventListener('pointermove', this._onWindowPointerMove);
    if (this._onWindowPointerUp) window.removeEventListener('pointerup', this._onWindowPointerUp);
    this._onWindowPointerMove = null;
    this._onWindowPointerUp = null;
    this.container.innerHTML = '';
    this.partNodes.clear();
    this.partStates.clear();
    for (const set of Object.values(this.listeners)) set.clear();
  }
}

export function createBodyAtlas(container, options) {
  return new BodyAtlas(container, options);
}
