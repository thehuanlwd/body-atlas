import { createBodyAtlas } from '../../packages/body-atlas-core/index.js';

const mountEl = document.getElementById('atlas-mount');
const evHoverEl = document.getElementById('ev-hover');
const evSelectedEl = document.getElementById('ev-selected');
const evLayerEl = document.getElementById('ev-layer');
const loadedSummaryEl = document.getElementById('loaded-summary');
const bloodSlider = document.getElementById('blood-slider');
const bloodPctEl = document.getElementById('blood-pct');
const bloodToneBtn = document.getElementById('blood-tone-btn');
const bloodDock = document.getElementById('blood-dock');
const morphPerfEl = document.getElementById('morph-perf');

let selectedPartId = null;
let bloodTone = 'light';
const activePartIds = new Set();

const atlas = createBodyAtlas(mountEl, {
  assetBaseUrl: '../../packages/body-atlas-assets',
  gender: 'male',
  layers: ['skin', 'skeleton', 'organs', 'orifices', 'blood'],
  interactive: true,
  zoomable: true,
});

function refreshLoadedSummary() {
  const keys = [...atlas.cache.keys()].sort();
  loadedSummaryEl.textContent = [
    `当前性别: ${atlas.gender}`,
    `启用图层: [${[...atlas.enabledLayers].join(', ')}]`,
    `捏人引擎: ${atlas.morphEnabled ? '已激活 (60fps Blendshape)' : '未加载'}`,
    `已请求文件 (${keys.length}):`,
    ...keys.map((k) => `  - ${k}`),
  ].join('\n');
}

function updateMorphPerf() {
  if (morphPerfEl) {
    morphPerfEl.textContent = `${(atlas._lastMorphMs || 0).toFixed(2)} ms`;
  }
}

atlas.ready().then(async () => {
  atlas.setBloodLevel(0.85, { tone: bloodTone });
  await atlas.loadMorphTargets();
  refreshLoadedSummary();
  updateMorphPerf();
});

atlas.on('part:hover', ({ layer, partId }) => {
  evHoverEl.textContent = `${layer} / ${partId}`;
});

atlas.on('part:leave', () => {
  evHoverEl.textContent = '-';
});

atlas.on('part:click', ({ layer, partId }) => {
  selectedPartId = partId;
  evSelectedEl.textContent = partId;
  evLayerEl.textContent = layer;
});

// 性别切换（自动保留当前体型滑块参数）
document.querySelectorAll('#gender-group button').forEach((btn) => {
  btn.addEventListener('click', async () => {
    document.querySelectorAll('#gender-group button').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    await atlas.setGender(btn.dataset.gender);
    refreshLoadedSummary();
    updateMorphPerf();
  });
});

// 图层复选框自由组合
const checkboxes = [...document.querySelectorAll('#layer-checks input[type="checkbox"]')];
async function syncCheckedLayers() {
  const layers = checkboxes.filter((c) => c.checked).map((c) => c.value);
  await atlas.setLayers(layers);
  bloodDock.style.display = layers.includes('blood') ? 'flex' : 'none';
  refreshLoadedSummary();
  updateMorphPerf();
}
checkboxes.forEach((cb) => cb.addEventListener('change', syncCheckedLayers));

// 图层预设组合
const LAYER_PRESETS = {
  'game-lite': ['skin', 'skeleton', 'orifices', 'blood'],
  organs: ['organs', 'blood'],
  flesh: ['flesh', 'blood'],
  all: ['skin', 'flesh', 'skeleton', 'organs', 'orifices', 'blood'],
};
document.querySelectorAll('[data-preset]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const target = new Set(LAYER_PRESETS[btn.dataset.preset] || []);
    checkboxes.forEach((cb) => (cb.checked = target.has(cb.value)));
    await syncCheckedLayers();
  });
});

// 体型调整滑块与一键预设
const MORPH_PRESETS = {
  standard: { height: 0, weight: 0, shoulder: 0, hip: 0, legRatio: 0, muscleTone: 0 },
  slender: { height: 0.45, weight: -0.75, shoulder: -0.25, hip: -0.20, legRatio: 0.35, muscleTone: -0.70 },
  petite: { height: -0.85, weight: -0.20, shoulder: -0.35, hip: -0.10, legRatio: -0.15, muscleTone: -0.85 },
  tallLeg: { height: 0.85, weight: -0.25, shoulder: 0.10, hip: 0.10, legRatio: 0.85, muscleTone: -0.35 },
  burly: { height: 0.40, weight: 0.55, shoulder: 0.90, hip: 0.25, legRatio: -0.10, muscleTone: 0.95 },
  curvy: { height: -0.15, weight: 0.75, shoulder: -0.15, hip: 0.85, legRatio: 0.15, muscleTone: -0.65 },
  shredded: { height: 0.30, weight: -0.35, shoulder: 0.55, hip: -0.10, legRatio: 0.20, muscleTone: 1.00 },
};

const morphSliderEls = [...document.querySelectorAll('#morph-sliders input[type="range"]')];
const morphPresetBtns = [...document.querySelectorAll('[data-morph-preset]')];

function syncMorphSliderUI(params) {
  for (const input of morphSliderEls) {
    const ax = input.dataset.axis;
    const val = Number(params[ax] || 0);
    input.value = String(val);
    const badge = document.querySelector(`[data-val="${ax}"]`);
    if (badge) badge.textContent = (val >= 0 ? '+' : '') + val.toFixed(2);
  }
}

morphSliderEls.forEach((input) => {
  input.addEventListener('input', () => {
    const ax = input.dataset.axis;
    const val = Number(input.value);
    const badge = document.querySelector(`[data-val="${ax}"]`);
    if (badge) badge.textContent = (val >= 0 ? '+' : '') + val.toFixed(2);
    morphPresetBtns.forEach((b) => b.classList.remove('is-active'));
    atlas.setBodyMorph({ [ax]: val });
    requestAnimationFrame(updateMorphPerf);
  });
});

morphPresetBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const preset = MORPH_PRESETS[btn.dataset.morphPreset];
    if (!preset) return;
    morphPresetBtns.forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    syncMorphSliderUI(preset);
    atlas.setBodyMorph(preset);
    requestAnimationFrame(updateMorphPerf);
  });
});

document.getElementById('btn-reset-morph').addEventListener('click', () => {
  morphPresetBtns.forEach((b) => b.classList.toggle('is-active', b.dataset.morphPreset === 'standard'));
  syncMorphSliderUI(MORPH_PRESETS.standard);
  atlas.resetBodyMorph();
  updateMorphPerf();
});

// 血条控制
bloodDock.addEventListener('pointerdown', (e) => e.stopPropagation());
bloodDock.addEventListener('wheel', (e) => e.stopPropagation());
bloodSlider.addEventListener('input', () => {
  const v = Number(bloodSlider.value);
  bloodPctEl.textContent = `${v}%`;
  atlas.setBloodLevel(v / 100, { tone: bloodTone });
});
bloodToneBtn.addEventListener('click', () => {
  bloodTone = bloodTone === 'light' ? 'deep' : 'light';
  bloodToneBtn.textContent = bloodTone === 'light' ? '淡红' : '深红';
  atlas.setBloodLevel(Number(bloodSlider.value) / 100, { tone: bloodTone });
});

// 重置视角
document.getElementById('btn-reset-view').addEventListener('click', () => atlas.resetView());

// 游戏外部状态注入测试
const SIM_STYLES = {
  clear: null,
  warn: { fill: 'rgba(217, 134, 34, 0.55)', elevated: true },
  danger: { fill: 'rgba(196, 48, 43, 0.65)', className: 'ba-pulse', elevated: true },
  poison: { fill: 'rgba(61, 139, 91, 0.58)', elevated: true },
};
document.querySelectorAll('[data-sim]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (!selectedPartId) return;
    const style = SIM_STYLES[btn.dataset.sim];
    if (style) activePartIds.add(selectedPartId);
    else activePartIds.delete(selectedPartId);
    atlas.setPartStates({ [selectedPartId]: style });
  });
});

document.getElementById('btn-clear-all').addEventListener('click', () => {
  const patch = {};
  for (const pid of activePartIds) patch[pid] = null;
  activePartIds.clear();
  atlas.setPartStates(patch);
});
