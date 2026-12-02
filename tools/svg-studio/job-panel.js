// AI 部件任务面板：新建任务 → 上传掩膜 → 预览候选 SVG → 发布。
// 原生 JS，无依赖。所有动态文本用 textContent；候选 SVG 只提取白名单属性后用 createElementNS 重建，
// 不把服务端返回的 SVG 以 innerHTML 注入页面。
//
// 供后续任务（5.2 人体叠加预览、5.3 版本列表）接入的挂载点与事件：
//   - 挂载元素 #job-panel；mountJobPanel() 返回控制对象 api。
//   - api.onCandidateReady(cb)：候选 SVG 就绪（ready / needs_review / published 且含可用 path）时回调，
//     detail = { job, candidateSvg, paths: [{d, fillRule}], candidateUrl, viewBox }。
//   - 同一事件也以 CustomEvent 形式在 #job-panel 上冒泡：
//       'job-panel:candidate-ready'  detail 同上
//       'job-panel:job-updated'      detail = { job }
//       'job-panel:published'        detail = { job, published }
//   - api.getState() 返回当前 { jobId, job, candidateSvg, paths } 快照。
//   - 预览区 [data-slot="preview-extra"] 为 5.2/5.3 预留的空容器。
import {
  LAYERS,
  STYLES,
  GENDERS,
  DEFAULT_GENDER,
  DEFAULT_EXPECTED_PARTS,
  DEFAULT_MASK_COLOR,
  DEFAULT_MASK_TOLERANCE,
  MAX_EXPECTED_PARTS,
  MAX_MASK_TOLERANCE,
  VIEWBOX,
  validateCreateForm,
  validateJobId,
  validateMaskFile,
  validateMaskParams,
  hasPngSignature,
  jobUrl,
  candidateUrl,
  maskUrl,
  publishUrl,
  toJobViewModel,
  toCreateResult,
  toPublishResult,
  errorMessage,
  extractSafePaths,
  formatBytes,
} from './job-panel.logic.mjs';

const SVG_NS = 'http://www.w3.org/2000/svg';
const POLL_INTERVAL_MS = 1500;
const POLL_MAX_TRIES = 20;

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

function field(label, control, errorEl) {
  const wrap = h('label', { class: 'jp-field' }, h('span', { class: 'jp-label', text: label }), control);
  if (errorEl) wrap.append(errorEl);
  return wrap;
}

function option(value, text) {
  return h('option', { value, text: text ?? value });
}

function select(id, values, selected) {
  const el = h('select', { id, class: 'ver-input' });
  for (const v of values) el.append(option(v));
  if (selected) el.value = selected;
  return el;
}

async function apiRequest(url, init) {
  let res;
  try {
    res = await fetch(url, init);
  } catch {
    return { status: 0, body: { ok: false, error: 'Network error: could not reach the server' } };
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = { ok: false, error: `Unexpected response from the server (HTTP ${res.status})` };
  }
  return { status: res.status, body };
}

export function mountJobPanel(root) {
  const listeners = new Set();
  const state = {
    jobId: null,
    job: null,
    candidateSvg: null,
    paths: [],
    busy: false,
    pollTimer: null,
    lastEmittedKey: null,
  };

  // ---- DOM ----
  const ui = {};

  ui.name = h('input', { id: 'jp-name', class: 'ver-input', placeholder: 'e.g. gan, xiaochang', maxlength: 64, autocomplete: 'off' });
  ui.layer = select('jp-layer', LAYERS, 'organs');
  ui.style = select('jp-style', STYLES, 'minimal');
  ui.gender = select('jp-gender', GENDERS, DEFAULT_GENDER);
  ui.expected = h('input', {
    id: 'jp-expected', class: 'ver-input', type: 'number', min: 1, max: MAX_EXPECTED_PARTS, step: 1, value: DEFAULT_EXPECTED_PARTS,
  });
  ui.errName = h('span', { class: 'jp-error' });
  ui.errExpected = h('span', { class: 'jp-error' });
  ui.btnCreate = h('button', { type: 'button', class: 'btn btn-dark', text: 'Create job' });
  ui.createMsg = h('div', { class: 'jp-msg', role: 'status' });

  ui.loadId = h('input', { id: 'jp-load-id', class: 'ver-input', placeholder: 'j_YYYYMMDD_001', autocomplete: 'off' });
  ui.btnLoad = h('button', { type: 'button', class: 'btn', text: 'Load' });

  ui.file = h('input', { id: 'jp-file', type: 'file', accept: 'image/png,.png', class: 'jp-file' });
  ui.color = h('input', { id: 'jp-color', type: 'color', value: DEFAULT_MASK_COLOR, class: 'jp-color' });
  ui.tolerance = h('input', {
    id: 'jp-tol', class: 'ver-input', type: 'number', min: 0, max: MAX_MASK_TOLERANCE, step: 1, value: DEFAULT_MASK_TOLERANCE,
  });
  ui.errFile = h('span', { class: 'jp-error' });
  ui.errTol = h('span', { class: 'jp-error' });
  ui.btnUpload = h('button', { type: 'button', class: 'btn btn-primary', text: 'Upload mask' });
  ui.uploadMsg = h('div', { class: 'jp-msg', role: 'status' });

  ui.statusBadge = h('span', { class: 'jp-badge', text: 'No job' });
  ui.btnRefresh = h('button', { type: 'button', class: 'btn btn-xs', text: 'Refresh' });
  ui.details = h('dl', { class: 'jp-details' });
  ui.review = h('div', { class: 'jp-note is-warn' });
  ui.jobError = h('div', { class: 'jp-note is-err' });

  ui.previewSvg = document.createElementNS(SVG_NS, 'svg');
  ui.previewSvg.setAttribute('viewBox', VIEWBOX);
  ui.previewSvg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  ui.previewSvg.setAttribute('class', 'jp-preview-svg');
  ui.previewSvg.setAttribute('role', 'img');
  ui.previewSvg.setAttribute('aria-label', 'Candidate SVG preview');
  ui.previewEmpty = h('div', { class: 'jp-empty', text: 'No candidate yet. Upload a mask to generate one.' });
  ui.previewExtra = h('div', { 'data-slot': 'preview-extra' });

  ui.btnPublish = h('button', { type: 'button', class: 'btn btn-primary', text: 'Publish', disabled: true });
  ui.publishMsg = h('div', { class: 'jp-msg', role: 'status' });
  ui.publishStage = h('div', { class: 'jp-stage' });
  ui.publishOutput = h('pre', { class: 'jp-output' });

  const createSection = h(
    'section', { class: 'jp-section' },
    h('div', { class: 'panel-title', text: '1. New job' }),
    field('Part name', ui.name, ui.errName),
    h('div', { class: 'jp-row' }, field('Layer', ui.layer), field('Style', ui.style)),
    h('div', { class: 'jp-row' }, field('Gender', ui.gender), field('Expected parts', ui.expected, ui.errExpected)),
    ui.btnCreate,
    ui.createMsg,
    h('div', { class: 'jp-row jp-load' }, field('Or load an existing job', ui.loadId), ui.btnLoad),
  );

  const uploadSection = h(
    'section', { class: 'jp-section' },
    h('div', { class: 'panel-title', text: '2. Upload mask (PNG, up to 5 MB)' }),
    field('Mask file', ui.file, ui.errFile),
    h('div', { class: 'jp-row' }, field('Target color', ui.color), field('Tolerance (0-255)', ui.tolerance, ui.errTol)),
    ui.btnUpload,
    ui.uploadMsg,
  );

  const statusSection = h(
    'section', { class: 'jp-section' },
    h('div', { class: 'panel-head' }, h('div', { class: 'panel-title', text: '3. Status and preview' }), ui.btnRefresh),
    ui.statusBadge,
    ui.details,
    ui.review,
    ui.jobError,
    h('div', { class: 'jp-preview' }, ui.previewSvg, ui.previewEmpty),
    ui.previewExtra,
  );

  const publishSection = h(
    'section', { class: 'jp-section' },
    h('div', { class: 'panel-title', text: '4. Publish' }),
    ui.btnPublish,
    ui.publishMsg,
    ui.publishStage,
    ui.publishOutput,
  );

  root.replaceChildren(createSection, uploadSection, statusSection, publishSection);
  root.classList.add('job-panel');

  // ---- 渲染辅助 ----
  function setMsg(el, text, kind = '') {
    el.textContent = text || '';
    el.classList.toggle('is-err', kind === 'err');
    el.classList.toggle('is-ok', kind === 'ok');
    el.classList.toggle('is-warn', kind === 'warn');
    el.classList.toggle('is-show', !!text);
  }

  function setFieldError(el, text) {
    el.textContent = text || '';
  }

  function renderPreview() {
    ui.previewSvg.replaceChildren();
    const bg = document.createElementNS(SVG_NS, 'rect');
    bg.setAttribute('x', '0'); bg.setAttribute('y', '0');
    bg.setAttribute('width', '560'); bg.setAttribute('height', '920');
    bg.setAttribute('fill', '#FAF6EB');
    bg.setAttribute('stroke', '#D5CBB5');
    bg.setAttribute('stroke-width', '2');
    ui.previewSvg.append(bg);
    // 只复制白名单属性：d 与 fill-rule。填充和描边由面板统一指定。
    for (const p of state.paths) {
      const el = document.createElementNS(SVG_NS, 'path');
      el.setAttribute('d', p.d);
      el.setAttribute('fill-rule', p.fillRule);
      el.setAttribute('fill', '#B83C33');
      el.setAttribute('fill-opacity', '0.78');
      el.setAttribute('stroke', '#2C2825');
      el.setAttribute('stroke-width', '1.5');
      ui.previewSvg.append(el);
    }
    const has = state.paths.length > 0;
    ui.previewSvg.style.display = has ? 'block' : 'none';
    ui.previewEmpty.style.display = has ? 'none' : 'block';
    if (!has && state.candidateSvg !== null) {
      ui.previewEmpty.textContent = 'The candidate SVG contains no shapes. Try a different color or tolerance.';
    } else if (!has) {
      ui.previewEmpty.textContent = 'No candidate yet. Upload a mask to generate one.';
    }
  }

  function render() {
    const vm = toJobViewModel(state.job, { hasCandidate: state.paths.length > 0, busy: state.busy });

    ui.btnCreate.disabled = state.busy;
    ui.btnLoad.disabled = state.busy;
    ui.btnRefresh.disabled = state.busy || !state.jobId;
    ui.btnUpload.disabled = state.busy || !vm || !vm.canUpload;
    ui.file.disabled = !vm || !vm.canUpload;
    ui.btnPublish.disabled = !vm || !vm.canPublish;

    ui.details.replaceChildren();
    if (!vm) {
      ui.statusBadge.textContent = 'No job';
      ui.statusBadge.className = 'jp-badge';
      setMsg(ui.review, '');
      setMsg(ui.jobError, '');
    } else {
      ui.statusBadge.textContent = vm.statusLabel;
      ui.statusBadge.className = `jp-badge is-${vm.tone}`;
      for (const [k, v] of vm.details) {
        ui.details.append(h('dt', { text: k }), h('dd', { text: v }));
      }
      setMsg(ui.review, vm.review ? `Review needed: ${vm.review}` : '', 'warn');
      const jobErr = vm.error || (vm.publishError ? `Last publish failed (${vm.publishError.stage}). Retry is possible.` : '');
      setMsg(ui.jobError, jobErr, 'err');
    }
    renderPreview();
  }

  // ---- 数据流 ----
  function emit(name, detail) {
    root.dispatchEvent(new CustomEvent(`job-panel:${name}`, { bubbles: true, detail }));
  }

  function maybeEmitCandidateReady() {
    const job = state.job;
    if (!job || !state.paths.length) return;
    if (!['ready', 'needs_review', 'published'].includes(job.status)) return;
    const key = `${job.id}|${job.status}|${job.vectorizedAt || ''}`;
    if (key === state.lastEmittedKey) return;
    state.lastEmittedKey = key;
    const detail = {
      job,
      candidateSvg: state.candidateSvg,
      paths: state.paths.map((p) => ({ ...p })),
      candidateUrl: candidateUrl(job.id),
      viewBox: VIEWBOX,
    };
    for (const cb of listeners) {
      try { cb(detail); } catch (err) { console.error('[job-panel] onCandidateReady listener failed:', err); }
    }
    emit('candidate-ready', detail);
  }

  function stopPolling() {
    if (state.pollTimer) clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }

  /** 拉取任务状态与候选 SVG；返回是否成功。 */
  async function refreshJob(jobId = state.jobId) {
    if (!jobId) return false;
    const { status, body } = await apiRequest(jobUrl(jobId), { headers: { Accept: 'application/json' } });
    if (jobId !== state.jobId) return false; // 期间切换了任务，丢弃过期响应
    if (!body || !body.ok || !body.job) {
      setMsg(ui.uploadMsg, errorMessage(status, body, 'Could not load the job'), 'err');
      return false;
    }
    state.job = body.job;
    state.candidateSvg = typeof body.candidateSvg === 'string' ? body.candidateSvg : null;
    if (state.candidateSvg !== null) {
      const ext = extractSafePaths(state.candidateSvg);
      state.paths = ext.paths;
      if (!ext.ok) setMsg(ui.uploadMsg, ext.error, 'err');
    } else {
      state.paths = [];
    }
    render();
    emit('job-updated', { job: state.job });
    maybeEmitCandidateReady();
    return true;
  }

  function startPolling(tries = 0) {
    stopPolling();
    if (!state.job || !toJobViewModel(state.job).transient || tries >= POLL_MAX_TRIES) return;
    state.pollTimer = setTimeout(async () => {
      await refreshJob();
      startPolling(tries + 1);
    }, POLL_INTERVAL_MS);
  }

  async function adoptJob(jobId) {
    stopPolling();
    state.jobId = jobId;
    state.job = null;
    state.candidateSvg = null;
    state.paths = [];
    state.lastEmittedKey = null;
    setMsg(ui.uploadMsg, '');
    setMsg(ui.publishMsg, '');
    ui.publishStage.textContent = '';
    ui.publishOutput.textContent = '';
    ui.publishOutput.classList.remove('is-show');
    render();
    const ok = await refreshJob(jobId);
    if (ok) startPolling();
    return ok;
  }

  async function withBusy(fn) {
    state.busy = true;
    render();
    try {
      return await fn();
    } finally {
      state.busy = false;
      render();
    }
  }

  // ---- 事件：新建任务 ----
  async function onCreate() {
    const form = validateCreateForm({
      name: ui.name.value,
      layer: ui.layer.value,
      style: ui.style.value,
      gender: ui.gender.value,
      expectedParts: ui.expected.value,
    });
    setFieldError(ui.errName, form.errors.name);
    setFieldError(ui.errExpected, form.errors.expectedParts);
    if (!form.ok) {
      setMsg(ui.createMsg, 'Please fix the highlighted fields.', 'err');
      return;
    }
    setMsg(ui.createMsg, 'Creating job...');
    await withBusy(async () => {
      const { status, body } = await apiRequest('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form.payload),
      });
      const result = toCreateResult(status, body);
      if (!result.ok) {
        setMsg(ui.createMsg, result.error, 'err');
        return;
      }
      const text = `Job created: ${result.jobId}.` + (result.notice ? ` ${result.notice}` : '');
      setMsg(ui.createMsg, text, result.existing ? 'warn' : 'ok');
      ui.loadId.value = result.jobId;
      await adoptJob(result.jobId);
    });
  }

  async function onLoad() {
    const v = validateJobId(ui.loadId.value);
    if (!v.ok) {
      setMsg(ui.createMsg, v.error, 'err');
      return;
    }
    setMsg(ui.createMsg, 'Loading job...');
    await withBusy(async () => {
      const ok = await adoptJob(v.value);
      setMsg(ui.createMsg, ok ? `Loaded job ${v.value}.` : 'Could not load that job.', ok ? 'ok' : 'err');
    });
  }

  // ---- 事件：上传掩膜 ----
  async function onUpload() {
    setFieldError(ui.errFile, '');
    setFieldError(ui.errTol, '');
    if (!state.jobId) {
      setMsg(ui.uploadMsg, 'Create or load a job first.', 'err');
      return;
    }
    const file = ui.file.files && ui.file.files[0];
    const fileCheck = validateMaskFile(file ? { name: file.name, type: file.type, size: file.size } : null);
    if (!fileCheck.ok) {
      setFieldError(ui.errFile, fileCheck.error);
      return;
    }
    const params = validateMaskParams({ color: ui.color.value, tolerance: ui.tolerance.value });
    if (!params.ok) {
      setFieldError(ui.errTol, params.errors.tolerance || params.errors.color);
      return;
    }
    let head;
    try {
      head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    } catch {
      setFieldError(ui.errFile, 'Could not read the selected file');
      return;
    }
    if (!hasPngSignature(head)) {
      setFieldError(ui.errFile, 'The file is not a valid PNG image');
      return;
    }

    const jobId = state.jobId;
    await withBusy(async () => {
      setMsg(ui.uploadMsg, `Uploading ${formatBytes(file.size)}...`);
      const { status, body } = await apiRequest(maskUrl(jobId, params), {
        method: 'POST',
        headers: { 'Content-Type': 'image/png' },
        body: file,
      });
      if (!body || !body.ok) {
        setMsg(ui.uploadMsg, errorMessage(status, body, 'Upload failed'), 'err');
        await refreshJob(jobId);
        return;
      }
      setMsg(ui.uploadMsg, 'Mask processed. Loading the result...');
      const ok = await refreshJob(jobId);
      if (!ok) return;
      const vm = toJobViewModel(state.job);
      setMsg(
        ui.uploadMsg,
        vm.status === 'ready' ? 'Candidate SVG is ready.' : vm.status === 'needs_review' ? 'Candidate generated, but it needs review.' : vm.statusLabel,
        vm.status === 'ready' ? 'ok' : 'warn',
      );
      startPolling();
    });
  }

  // ---- 事件：发布 ----
  async function onPublish() {
    if (!state.jobId || !state.job || state.job.status !== 'ready') return;
    const jobId = state.jobId;
    setMsg(ui.publishMsg, 'Publishing and running the build. This can take a few seconds...');
    ui.publishStage.textContent = '';
    ui.publishOutput.textContent = '';
    ui.publishOutput.classList.remove('is-show');
    await withBusy(async () => {
      const { status, body } = await apiRequest(publishUrl(jobId), { method: 'POST' });
      const result = toPublishResult(status, body);
      setMsg(ui.publishMsg, result.message, result.ok ? 'ok' : 'err');
      if (!result.ok && result.stage) ui.publishStage.textContent = `Failed stage: ${result.stage}`;
      if (!result.ok && result.output) {
        ui.publishOutput.textContent = result.output;
        ui.publishOutput.classList.add('is-show');
      }
      await refreshJob(jobId);
      if (result.ok) emit('published', { job: state.job, published: body.published });
    });
  }

  ui.btnCreate.addEventListener('click', onCreate);
  ui.btnLoad.addEventListener('click', onLoad);
  ui.btnUpload.addEventListener('click', onUpload);
  ui.btnPublish.addEventListener('click', onPublish);
  ui.btnRefresh.addEventListener('click', () => withBusy(async () => { if (await refreshJob()) startPolling(); }));
  ui.name.addEventListener('input', () => {
    const t = ui.name.value.trim();
    setFieldError(ui.errName, t ? validateCreateForm({ name: t, layer: 'organs', style: 'minimal' }).errors.name : '');
  });
  ui.file.addEventListener('change', () => {
    const f = ui.file.files && ui.file.files[0];
    const check = validateMaskFile(f ? { name: f.name, type: f.type, size: f.size } : null);
    setFieldError(ui.errFile, f && !check.ok ? check.error : '');
  });

  render();

  return {
    /** 候选 SVG 就绪回调；返回取消订阅函数。 */
    onCandidateReady(cb) {
      if (typeof cb !== 'function') throw new TypeError('onCandidateReady expects a function');
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getState() {
      return { jobId: state.jobId, job: state.job, candidateSvg: state.candidateSvg, paths: state.paths.map((p) => ({ ...p })) };
    },
    refresh: () => refreshJob(),
    loadJob: (id) => adoptJob(id),
    destroy() {
      stopPolling();
      listeners.clear();
      root.replaceChildren();
    },
  };
}

const rootEl = typeof document !== 'undefined' ? document.getElementById('job-panel') : null;
if (rootEl) {
  window.bodyAtlasJobPanel = mountJobPanel(rootEl);
}
