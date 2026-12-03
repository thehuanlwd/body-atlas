// 候选部件人体预览与对齐：把 AI 任务的候选 path 按图层与 z-order 画到 studio 的人体画布上，
// 位置 / 缩放 / 旋转实时调整（数值、滑块、画布拖拽），并把对齐参数保存到任务的 align.json。
//
// 依赖：
//   - studio.js 渲染的 #studio-svg / #nodes-layer（本模块只在 nodes-layer 中插入一个 <g>，不修改 studio 的任何状态）；
//   - job-panel.js 在 #job-panel 上冒泡的 'job-panel:candidate-ready' / 'job-panel:job-updated' 事件；
//   - job-panel.js 预留的 [data-slot="preview-extra"] 容器，用来放调整控件。
//
// 安全：候选 path 只使用 job-panel 白名单提取后的 d 与 fill-rule，用 createElementNS + setAttribute 创建；
// 所有动态文本用 textContent，不使用 innerHTML。
//
// 对齐参数的坐标系与变换见 align-preview.logic.mjs。它们与 organ_align_params.json 的格式不兼容，
// 只保存到任务目录的 align.json（POST /api/jobs/:id/align），不写入构建源数据。
import {
  ADJUST_KEYS,
  ALIGN_LIMITS,
  DEFAULT_ALIGN,
  VIEW_W,
  VIEW_H,
  alignToTransform,
  alignUrl,
  buildSavePayload,
  clampAlign,
  clampField,
  defaultPlacement,
  dragTranslate,
  fromSavedEntry,
  normalizePlacement,
  pathsSignature,
  placementRefs,
  resolveDomPlacement,
  sameAlign,
} from './align-preview.logic.mjs';
import { errorMessage } from './job-panel.logic.mjs';

const SVG_NS = 'http://www.w3.org/2000/svg';
const META_URL = '../../assets-src/layers/organs/meta.json';

const FIELD_UI = Object.freeze({
  tx: { label: 'X offset', slider: [-560, 560, 1], step: 0.5 },
  ty: { label: 'Y offset', slider: [-920, 920, 1], step: 0.5 },
  scale: { label: 'Scale', slider: [0.1, 4, 0.01], step: 0.01 },
  rotate: { label: 'Rotation (deg)', slider: [-180, 180, 1], step: 0.5 },
});

/** 创建元素：属性用 setAttribute，文本一律走 textContent。 */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

const clone = (v) => JSON.parse(JSON.stringify(v));

export function mountAlignPreview({
  svg = document.getElementById('studio-svg'),
  nodesLayer = document.getElementById('nodes-layer'),
  jobPanelRoot = document.getElementById('job-panel'),
  presetSelect = document.getElementById('preset-select'),
  genderSeg = document.getElementById('gender-seg'),
  slot = document.querySelector('[data-slot="preview-extra"]'),
} = {}) {
  if (!svg || !nodesLayer || !jobPanelRoot || !presetSelect || !genderSeg || !slot) {
    console.warn('[align-preview] required elements are missing; the body preview is disabled');
    return null;
  }

  const state = {
    job: null,
    jobId: null,
    layer: null,
    partId: null,
    sig: '',
    token: 0,
    pivot: { cx: VIEW_W / 2, cy: VIEW_H / 2 },
    meta: null,
    work: { male: null, female: null }, // 每个性别各自的编辑状态 { align, z }
    saved: { male: null, female: null }, // 最近一次保存（或从服务端读到）的快照
    enabled: true,
    busy: false,
    optionsKey: '',
  };

  // ---- 画布上的候选图形 ----
  const group = svgEl('g', { id: 'candidate-layer', class: 'candidate-preview', 'data-candidate': '1' });
  const content = svgEl('g', { class: 'candidate-content' });
  const outline = svgEl('rect', {
    class: 'candidate-outline', fill: 'none', stroke: '#1E4F86', 'stroke-width': 1.2,
    'stroke-dasharray': '5 4', 'vector-effect': 'non-scaling-stroke', 'pointer-events': 'none',
  });
  group.append(content, outline);
  let observer = null;
  let spaceDown = false;

  // ---- 控件 ----
  const ui = { sliders: {}, numbers: {} };
  ui.info = h('div', { class: 'ap-info', text: 'No candidate yet. Upload a mask in the job panel to preview it on the body.' });
  ui.show = h('input', { type: 'checkbox', id: 'ap-show', checked: true });
  ui.show.checked = true;
  ui.badge = h('span', { class: 'ap-badge', text: '' });
  for (const key of ADJUST_KEYS) {
    const f = FIELD_UI[key];
    const lim = ALIGN_LIMITS[key];
    ui.sliders[key] = h('input', { type: 'range', class: 'ap-range', min: f.slider[0], max: f.slider[1], step: f.slider[2], 'aria-label': `${f.label} slider` });
    ui.numbers[key] = h('input', { type: 'number', class: 'ap-num', min: lim.min, max: lim.max, step: f.step, 'aria-label': f.label });
  }
  ui.zMode = h('select', { class: 'ver-input', id: 'ap-z-mode', 'aria-label': 'Layer position' });
  ui.zRef = h('select', { class: 'ver-input', id: 'ap-z-ref', 'aria-label': 'Reference organ' });
  ui.btnReset = h('button', { type: 'button', class: 'btn btn-xs', text: 'Reset', title: 'Go back to the last saved alignment, or to the defaults if nothing is saved' });
  ui.btnSave = h('button', { type: 'button', class: 'btn btn-dark', text: 'Save alignment', disabled: true });
  ui.msg = h('div', { class: 'jp-msg', role: 'status' });

  const rows = ADJUST_KEYS.map((key) =>
    h('div', { class: 'ap-row' }, h('span', { class: 'jp-label', text: FIELD_UI[key].label }), ui.sliders[key], ui.numbers[key]),
  );
  const panel = h(
    'div', { class: 'ap-panel' },
    h('div', { class: 'panel-head' }, h('div', { class: 'panel-title', text: 'Body preview and alignment' }), ui.badge),
    ui.info,
    h('label', { class: 'toggle-row' }, h('span', { text: 'Show on body' }), ui.show),
    ...rows,
    h('div', { class: 'ap-row ap-z' }, h('span', { class: 'jp-label', text: 'Layer position' }), ui.zMode),
    h('div', { class: 'ap-row ap-z', 'data-role': 'z-ref' }, h('span', { class: 'jp-label', text: 'Relative to' }), ui.zRef),
    h('div', { class: 'ap-actions' }, ui.btnReset, ui.btnSave),
    ui.msg,
  );
  panel.style.display = 'none';
  slot.replaceChildren(panel);

  // ---- 工具函数 ----
  const getGender = () => {
    const b = genderSeg.querySelector('.is-active');
    return b && b.dataset.gender === 'female' ? 'female' : 'male';
  };
  const current = () => state.work[getGender()];
  const zOrder = () => (state.meta && Array.isArray(state.meta.zOrder) ? state.meta.zOrder : []);

  function setMsg(text, kind = '') {
    ui.msg.textContent = text || '';
    ui.msg.classList.toggle('is-err', kind === 'err');
    ui.msg.classList.toggle('is-ok', kind === 'ok');
    ui.msg.classList.toggle('is-warn', kind === 'warn');
    ui.msg.classList.toggle('is-show', !!text);
  }

  function clientToSvg(clientX, clientY) {
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const ctm = svg.getScreenCTM();
    return ctm ? pt.matrixTransform(ctm.inverse()) : { x: clientX, y: clientY };
  }

  // ---- 层级位置：在 nodes-layer 中放置候选 <g> ----
  function place() {
    if (!state.layer) return;
    const kids = Array.from(nodesLayer.children).filter((c) => c !== group);
    const order = kids.map((k) => k.dataset && k.dataset.id).filter(Boolean);
    const cur = current();
    const slotPos = resolveDomPlacement({
      layer: state.layer,
      activeLayer: presetSelect.value,
      order,
      z: cur ? cur.z : { mode: 'top' },
    });
    let desiredNext = null;
    if (slotPos.where === 'start') desiredNext = kids[0] || null;
    else if (slotPos.where === 'before' || slotPos.where === 'after') {
      const idx = kids.findIndex((k) => k.dataset && k.dataset.id === slotPos.anchorId);
      if (idx >= 0) desiredNext = slotPos.where === 'before' ? kids[idx] : kids[idx + 1] || null;
    }
    if (group.parentNode === nodesLayer && group.nextElementSibling === desiredNext) return;
    nodesLayer.insertBefore(group, desiredNext);
  }

  function applyTransform() {
    const cur = current();
    if (cur) group.setAttribute('transform', alignToTransform(cur.align));
  }

  function updateBadge() {
    const g = getGender();
    const cur = state.work[g];
    if (!cur) { ui.badge.textContent = ''; return; }
    const saved = state.saved[g];
    ui.badge.textContent = !saved ? 'Not saved' : sameAlign(cur, saved) ? 'Saved' : 'Unsaved changes';
    ui.badge.className = `ap-badge${!saved || !sameAlign(cur, saved) ? ' is-dirty' : ' is-saved'}`;
  }

  function jobAllowsGender(g) {
    return !state.job || !state.job.gender || state.job.gender === 'both' || state.job.gender === g;
  }

  function updateInfo() {
    if (!state.job) return;
    const g = getGender();
    const parts = [`${state.partId} (${state.layer}) on the ${g} body.`];
    const active = presetSelect.value;
    if (state.layer !== active) {
      parts.push(`The studio is showing the ${active} layer, so this part is drawn as a separate overlay.`);
    }
    if (!jobAllowsGender(g)) parts.push(`This job is for the ${state.job.gender} body only, so the alignment cannot be saved here.`);
    ui.info.textContent = parts.join(' ');
  }

  function syncControls() {
    const cur = current();
    const g = getGender();
    panel.style.display = cur ? '' : 'none';
    if (!cur) return;
    for (const key of ADJUST_KEYS) {
      const v = cur.align[key];
      ui.sliders[key].value = String(v);
      if (document.activeElement !== ui.numbers[key]) ui.numbers[key].value = String(v);
    }
    syncPlacementControls();
    ui.btnSave.disabled = state.busy || !jobAllowsGender(g);
    updateBadge();
    updateInfo();
  }

  function syncPlacementControls() {
    const cur = current();
    if (!cur) return;
    const g = getGender();
    const isOrgans = state.layer === 'organs';
    const refs = isOrgans ? placementRefs(state.meta, g) : [];
    // 选项只在图层 / 性别 / 参照列表变化时重建，避免拖动滑块时反复重建下拉框
    const optionsKey = `${state.layer}|${refs.join(',')}`;
    if (optionsKey !== state.optionsKey) {
      state.optionsKey = optionsKey;
      const modes = [['top', 'On top of this layer'], ['bottom', 'Below everything in this layer']];
      if (refs.length) modes.push(['before', 'Just below an organ'], ['after', 'Just above an organ']);
      ui.zMode.replaceChildren(...modes.map(([v, t]) => h('option', { value: v, text: t })));
      ui.zRef.replaceChildren(...refs.map((id) => h('option', { value: id, text: id })));
    }
    ui.zMode.value = cur.z.mode;
    const needsRef = cur.z.mode === 'before' || cur.z.mode === 'after';
    if (needsRef && cur.z.ref && refs.includes(cur.z.ref)) ui.zRef.value = cur.z.ref;
    panel.querySelector('[data-role="z-ref"]').style.display = needsRef ? '' : 'none';
  }

  // ---- 编辑状态 ----
  function defaultsFor() {
    return {
      align: { ...DEFAULT_ALIGN, cx: state.pivot.cx, cy: state.pivot.cy },
      z: defaultPlacement({ layer: state.layer, partId: state.partId, zOrder: zOrder() }),
    };
  }

  function initWork() {
    const align = state.job && state.job.align ? state.job.align : {};
    for (const g of ['male', 'female']) {
      const saved = fromSavedEntry(align[g]);
      if (saved) {
        saved.z = normalizePlacement(saved.z, { layer: state.layer, zOrder: zOrder() });
        state.work[g] = clone(saved);
        state.saved[g] = clone(saved);
      } else {
        state.work[g] = defaultsFor();
        state.saved[g] = null;
      }
    }
  }

  function clearCandidate() {
    state.token++;
    state.job = null;
    state.jobId = null;
    state.layer = null;
    state.partId = null;
    state.sig = '';
    state.work = { male: null, female: null };
    state.saved = { male: null, female: null };
    group.remove();
    content.replaceChildren();
    panel.style.display = 'none';
    ui.info.textContent = 'No candidate yet. Upload a mask in the job panel to preview it on the body.';
    setMsg('');
  }

  function renderShapes(paths) {
    content.replaceChildren();
    for (const p of paths) {
      content.append(svgEl('path', {
        d: p.d,
        'fill-rule': p.fillRule,
        fill: '#2F6FB5',
        'fill-opacity': 0.55,
        stroke: '#1E4F86',
        'stroke-width': 1.4,
        'vector-effect': 'non-scaling-stroke',
      }));
    }
  }

  /** 在未变换的状态下量包围盒，得到枢轴并更新虚线外框。 */
  function measurePivot() {
    group.removeAttribute('transform');
    let box = null;
    try {
      const b = content.getBBox();
      if (Number.isFinite(b.x) && b.width > 0 && b.height > 0) box = b;
    } catch {
      box = null;
    }
    if (box) {
      state.pivot = { cx: clampField('cx', box.x + box.width / 2), cy: clampField('cy', box.y + box.height / 2) };
      outline.setAttribute('x', String(box.x));
      outline.setAttribute('y', String(box.y));
      outline.setAttribute('width', String(box.width));
      outline.setAttribute('height', String(box.height));
      outline.style.display = '';
    } else {
      state.pivot = { cx: VIEW_W / 2, cy: VIEW_H / 2 };
      outline.style.display = 'none';
    }
  }

  async function loadMeta() {
    if (state.meta) return state.meta;
    try {
      const res = await fetch(META_URL);
      if (res.ok) state.meta = await res.json();
    } catch {
      state.meta = null;
    }
    return state.meta;
  }

  async function onCandidate(detail) {
    const job = detail && detail.job;
    if (!job || !Array.isArray(detail.paths) || !detail.paths.length) return;
    const sig = pathsSignature(detail.paths);
    const sameJob = state.jobId === job.id;
    if (sameJob && sig === state.sig) {
      state.job = job; // 状态变化（例如发布后）：保留用户尚未保存的调整
      updateInfo();
      return;
    }
    const token = ++state.token;
    if (job.layer === 'organs') await loadMeta();
    if (token !== state.token) return; // 期间又收到了新的候选

    const prev = sameJob ? clone(state.work) : null; // 拷贝：initWork 会替换 state.work 的各项
    state.job = job;
    state.jobId = job.id;
    state.layer = job.layer;
    state.partId = job.name;
    state.sig = sig;
    renderShapes(detail.paths);
    place(); // 先挂到画布上，getBBox 才有意义
    measurePivot();
    initWork();
    if (prev) {
      // 同一任务重新生成了候选：保留调整量，枢轴按新形状更新
      for (const g of ['male', 'female']) {
        if (prev[g]) state.work[g] = { align: { ...prev[g].align, cx: state.pivot.cx, cy: state.pivot.cy }, z: prev[g].z };
      }
    }
    setMsg('');
    place();
    applyTransform();
    group.style.display = state.enabled ? '' : 'none';
    syncControls();
  }

  // ---- 调整 ----
  function setField(key, raw) {
    const cur = current();
    if (!cur) return;
    cur.align[key] = clampField(key, raw, cur.align[key]);
    applyTransform();
    syncControls();
  }

  for (const key of ADJUST_KEYS) {
    ui.sliders[key].addEventListener('input', () => setField(key, Number(ui.sliders[key].value)));
    ui.numbers[key].addEventListener('input', () => {
      const t = ui.numbers[key].value.trim();
      const n = Number(t);
      if (t === '' || !Number.isFinite(n)) return; // 输入中途（如只有“-”）不更新
      setField(key, n);
    });
    ui.numbers[key].addEventListener('change', () => {
      setField(key, ui.numbers[key].value);
      const cur = current();
      if (cur) ui.numbers[key].value = String(cur.align[key]);
    });
  }

  ui.show.addEventListener('change', () => {
    state.enabled = ui.show.checked;
    group.style.display = state.enabled ? '' : 'none';
  });

  ui.zMode.addEventListener('change', () => {
    const cur = current();
    if (!cur) return;
    const mode = ui.zMode.value;
    if (mode === 'before' || mode === 'after') {
      const refs = placementRefs(state.meta, getGender());
      const ref = cur.z.ref && refs.includes(cur.z.ref) ? cur.z.ref : refs.includes(state.partId) ? state.partId : refs[0];
      cur.z = ref ? { mode, ref } : { mode: 'top' };
    } else {
      cur.z = { mode };
    }
    place();
    syncControls();
  });

  ui.zRef.addEventListener('change', () => {
    const cur = current();
    if (!cur || !(cur.z.mode === 'before' || cur.z.mode === 'after')) return;
    cur.z = { mode: cur.z.mode, ref: ui.zRef.value };
    place();
    syncControls();
  });

  ui.btnReset.addEventListener('click', () => {
    const g = getGender();
    if (!state.work[g]) return;
    state.work[g] = state.saved[g] ? clone(state.saved[g]) : defaultsFor();
    place();
    applyTransform();
    syncControls();
    setMsg('');
  });

  // ---- 画布拖拽 ----
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement && document.activeElement.tagName)) spaceDown = true;
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') spaceDown = false;
  });

  group.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || spaceDown) return; // 中键 / 空格平移交给 studio 视口
    const cur = current();
    if (!cur) return;
    ev.stopPropagation(); // 不触发 studio 的框选与选中
    ev.preventDefault();
    const start = clientToSvg(ev.clientX, ev.clientY);
    const base = { ...cur.align };
    const onMove = (me) => {
      const p = clientToSvg(me.clientX, me.clientY);
      Object.assign(cur.align, dragTranslate(base, p.x - start.x, p.y - start.y));
      applyTransform();
      syncControls();
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  // ---- 保存 ----
  async function save() {
    const g = getGender();
    const cur = state.work[g];
    if (!cur || !state.jobId || state.busy) return null;
    if (!jobAllowsGender(g)) {
      setMsg(`This job is for the ${state.job.gender} body only.`, 'err');
      return null;
    }
    let payload;
    try {
      payload = buildSavePayload({ gender: g, align: cur.align, z: cur.z });
    } catch (err) {
      setMsg(String(err.message || err), 'err');
      return null;
    }
    const jobId = state.jobId;
    state.busy = true;
    syncControls();
    setMsg('Saving alignment...');
    try {
      let res;
      try {
        res = await fetch(alignUrl(jobId), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } catch {
        setMsg('Network error: could not reach the server', 'err');
        return null;
      }
      let body = null;
      try {
        body = await res.json();
      } catch {
        body = { ok: false, error: `Unexpected response from the server (HTTP ${res.status})` };
      }
      if (!body || !body.ok) {
        setMsg(errorMessage(res.status, body, 'Could not save the alignment'), 'err');
        return null;
      }
      if (jobId === state.jobId) {
        state.saved[g] = clone(cur);
        if (state.job) state.job = { ...state.job, align: body.align };
      }
      setMsg(`Saved the ${g} alignment for ${state.partId}.`, 'ok');
      jobPanelRoot.dispatchEvent(new CustomEvent('align-preview:saved', { bubbles: true, detail: { jobId, gender: g, align: body.align } }));
      return body.align;
    } finally {
      state.busy = false;
      syncControls();
    }
  }

  ui.btnSave.addEventListener('click', save);

  // ---- 与 studio / job-panel 联动 ----
  jobPanelRoot.addEventListener('job-panel:candidate-ready', (e) => { onCandidate(e.detail); });
  jobPanelRoot.addEventListener('job-panel:job-updated', () => {
    const api = window.bodyAtlasJobPanel;
    const st = api && api.getState ? api.getState() : null;
    if (state.jobId && (!st || !st.paths.length || st.jobId !== state.jobId)) clearCandidate();
  });

  genderSeg.addEventListener('click', () => {
    if (!state.layer) return;
    place();
    applyTransform();
    syncControls();
  });
  presetSelect.addEventListener('change', () => {
    place();
    updateInfo();
  });
  // studio 在切换性别 / 预设 / 调整层级时会重建或重排 nodes-layer，这里把候选放回正确位置
  observer = new MutationObserver(() => {
    if (state.layer) place();
  });
  observer.observe(nodesLayer, { childList: true });

  const api = {
    getState: () => ({
      jobId: state.jobId,
      layer: state.layer,
      gender: getGender(),
      work: clone(state.work),
      saved: clone(state.saved),
      transform: group.getAttribute('transform'),
    }),
    /** 以代码方式调整当前性别的参数（会被裁剪到合法范围）。 */
    setAlign(patch) {
      const cur = current();
      if (!cur) return null;
      cur.align = clampAlign(patch, cur.align);
      applyTransform();
      syncControls();
      return { ...cur.align };
    },
    save,
    destroy() {
      if (observer) observer.disconnect();
      clearCandidate();
      slot.replaceChildren();
    },
  };
  return api;
}

if (typeof document !== 'undefined' && document.getElementById('studio-svg')) {
  window.bodyAtlasAlignPreview = mountAlignPreview();
}
