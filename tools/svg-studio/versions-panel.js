// 部件版本面板：列出当前任务部件（layer + name）的全部版本，支持预览与回滚。
// 原生 JS，无依赖。所有动态文本用 textContent；版本 SVG 只通过 <img src> 指向服务端端点预览，
// 不把服务端内容以 innerHTML 注入页面。
//
// 依赖 job-panel.js 在 #job-panel 上冒泡的事件：
//   'job-panel:job-updated'  detail = { job }       → 部件变化或发布版本变化时刷新
//   'job-panel:published'    detail = { job, ... }  → 发布后刷新
// 本面板挂在 [data-slot="preview-extra"] 的后面（align-preview.js 会整体替换该槽位的子节点，所以不放在槽位内部）。
//
// 回滚只创建一个新版本，不删除历史，也不会改变当前已发布的部件；要让某个版本生效请走发布流程。
import {
  versionsUrl,
  versionSvgUrl,
  rollbackUrl,
  rollbackPayload,
  toVersionsViewModel,
  toRollbackResult,
  rollbackConfirmText,
  partFromJob,
} from './versions-panel.logic.mjs';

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

export function mountVersionsPanel({
  jobPanelRoot = document.getElementById('job-panel'),
  slot = document.querySelector('[data-slot="preview-extra"]'),
  confirmFn = (text) => window.confirm(text),
} = {}) {
  if (!jobPanelRoot || !slot || !slot.parentElement) {
    console.warn('[versions-panel] required elements are missing; the version list is disabled');
    return null;
  }

  const state = { part: null, items: [], busy: false, previewVersion: null, token: 0, jobKey: null };

  const ui = {};
  ui.title = h('div', { class: 'panel-title', text: 'Versions' });
  ui.btnRefresh = h('button', { type: 'button', class: 'btn btn-xs', text: 'Refresh', disabled: true });
  ui.info = h('div', { class: 'ap-info', text: 'Load or create a job to see the versions of its part.' });
  ui.list = h('ul', { class: 'vp-list' });
  ui.msg = h('div', { class: 'jp-msg', role: 'status' });
  ui.previewImg = h('img', { class: 'vp-preview-img', alt: 'Selected version preview', width: 560, height: 920 });
  ui.previewCap = h('div', { class: 'ap-info' });
  ui.preview = h('div', { class: 'vp-preview' }, ui.previewCap, ui.previewImg);
  ui.preview.style.display = 'none';

  const panel = h(
    'section',
    { class: 'jp-section vp-panel', 'data-role': 'versions-panel' },
    h('div', { class: 'panel-head' }, ui.title, ui.btnRefresh),
    ui.info,
    ui.list,
    ui.preview,
    ui.msg,
  );
  slot.insertAdjacentElement('afterend', panel);

  function setMsg(text, kind = '') {
    ui.msg.textContent = text || '';
    ui.msg.classList.toggle('is-err', kind === 'err');
    ui.msg.classList.toggle('is-ok', kind === 'ok');
    ui.msg.classList.toggle('is-warn', kind === 'warn');
    ui.msg.classList.toggle('is-show', !!text);
  }

  function hidePreview() {
    state.previewVersion = null;
    ui.preview.style.display = 'none';
    ui.previewImg.removeAttribute('src');
  }

  function showPreview(version) {
    if (!state.part) return;
    if (state.previewVersion === version) {
      hidePreview();
      renderList();
      return;
    }
    state.previewVersion = version;
    ui.previewCap.textContent = `Preview of version ${version}`;
    ui.previewImg.setAttribute('src', versionSvgUrl(state.part.layer, state.part.partId, version));
    ui.preview.style.display = 'block';
    renderList();
  }

  function renderList() {
    ui.btnRefresh.disabled = state.busy || !state.part;
    ui.list.replaceChildren();
    if (!state.part) {
      ui.info.textContent = 'Load or create a job to see the versions of its part.';
      return;
    }
    const name = `${state.part.partId} (${state.part.layer})`;
    ui.info.textContent = state.items.length
      ? `${state.items.length} version${state.items.length === 1 ? '' : 's'} of ${name}, newest first.`
      : `No versions of ${name} yet. A version is created when a job is published.`;
    for (const it of state.items) {
      const btnPreview = h('button', {
        type: 'button',
        class: 'btn btn-xs',
        text: state.previewVersion === it.version ? 'Hide' : 'Preview',
        title: 'Preview this version',
      });
      const btnRollback = h('button', {
        type: 'button',
        class: 'btn btn-xs',
        text: 'Rollback',
        title: 'Create a new version from this one',
        disabled: state.busy,
      });
      btnPreview.addEventListener('click', () => showPreview(it.version));
      btnRollback.addEventListener('click', () => onRollback(it.version));
      const head = h(
        'div',
        { class: 'vp-head' },
        h('span', { class: 'vp-version', text: it.version }),
        it.isLatest ? h('span', { class: 'ap-badge is-saved', text: 'Latest' }) : null,
      );
      ui.list.append(
        h(
          'li',
          { class: 'vp-item', 'data-version': it.version },
          h('div', { class: 'vp-main' }, head, h('div', { class: 'vp-meta', text: `${it.label} · ${it.sourceText}` })),
          h('div', { class: 'vp-actions' }, btnPreview, btnRollback),
        ),
      );
    }
  }

  /** 拉取当前部件的版本列表；返回是否成功。 */
  async function refresh() {
    const part = state.part;
    if (!part) {
      state.items = [];
      hidePreview();
      renderList();
      return false;
    }
    const token = ++state.token;
    const { status, body } = await apiRequest(versionsUrl(part.layer, part.partId), { headers: { Accept: 'application/json' } });
    if (token !== state.token) return false; // 期间切换了部件或又发起了刷新，丢弃过期响应
    const vm = toVersionsViewModel(status, body);
    if (!vm.ok) {
      state.items = [];
      setMsg(vm.error, 'err');
      renderList();
      return false;
    }
    state.items = vm.items;
    if (state.previewVersion && !vm.items.some((i) => i.version === state.previewVersion)) hidePreview();
    renderList();
    return true;
  }

  async function onRollback(version) {
    if (!state.part || state.busy) return;
    const { layer, partId } = state.part;
    if (!confirmFn(rollbackConfirmText(partId, version))) return;
    state.busy = true;
    setMsg('Creating a new version...');
    renderList();
    try {
      const { status, body } = await apiRequest(rollbackUrl(layer, partId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rollbackPayload(version)),
      });
      const result = toRollbackResult(status, body, version);
      if (state.part && state.part.layer === layer && state.part.partId === partId) {
        setMsg(result.message, result.ok ? 'ok' : 'err');
        if (result.ok) {
          jobPanelRoot.dispatchEvent(
            new CustomEvent('versions-panel:rolled-back', { bubbles: true, detail: { layer, partId, from: version, version: result.version } }),
          );
        }
      }
    } finally {
      state.busy = false;
    }
    await refresh();
  }

  /** 按任务切换部件：部件变化时重置并刷新；发布版本变化时也刷新。 */
  function onJob(job) {
    const part = partFromJob(job);
    const key = part ? `${part.layer}/${part.partId}|${job.publishedVersion || ''}|${job.status}` : null;
    if (key === state.jobKey) return;
    const samePart = !!part && !!state.part && part.layer === state.part.layer && part.partId === state.part.partId;
    state.jobKey = key;
    state.part = part;
    if (!samePart) {
      state.items = [];
      hidePreview();
      setMsg('');
    }
    renderList();
    refresh();
  }

  jobPanelRoot.addEventListener('job-panel:job-updated', (e) => onJob(e.detail && e.detail.job));
  jobPanelRoot.addEventListener('job-panel:published', (e) => {
    const job = e.detail && e.detail.job;
    state.jobKey = null; // 强制刷新：发布一定会产生新版本
    onJob(job);
  });
  ui.btnRefresh.addEventListener('click', () => {
    setMsg('');
    refresh();
  });

  // 面板挂载时任务可能已加载
  const api = window.bodyAtlasJobPanel;
  const st = api && api.getState ? api.getState() : null;
  if (st && st.job) onJob(st.job);
  else renderList();

  return {
    refresh,
    getState: () => ({ part: state.part ? { ...state.part } : null, items: state.items.map((i) => ({ ...i })) }),
    destroy() {
      state.token++;
      panel.remove();
    },
  };
}

if (typeof document !== 'undefined' && document.getElementById('job-panel')) {
  window.bodyAtlasVersionsPanel = mountVersionsPanel();
}
