// Ghoul Hospital 入口：加载 → 校验目录 → 创建会话 → 主循环。
import { BODY_TRANSFORM, FIXED_STEP } from './config.js';
import { buildPartTable } from './logic/parts.js';
import { validateCatalog } from './logic/jobs.js';
import { stepsForFrame } from './logic/physics.js';
import { bodyToScene } from './logic/transform.js';
import { acceptJob, backToBoard, canInteract, createSession, tick } from './logic/session.js';
import { createCamera } from './ui/camera.js';
import { createFridge } from './ui/fridge.js';
import { createFx } from './ui/fx.js';
import { createInput } from './ui/input.js';
import { createInstruments } from './ui/instruments.js';
import { buildLimbGeometry } from './ui/limbs-ui.js';
import { loadAll } from './ui/loader.js';
import { createOverlays, showLoadError } from './ui/overlays.js';
import { createPanels } from './ui/panels.js';
import { createPartsView } from './ui/parts-view.js';
import { createPatientView } from './ui/patient-view.js';
import { createScene } from './ui/scene-svg.js';
import { applyStage } from './ui/stage.js';

const ASSET_BASE = '../../packages/body-atlas-assets/';
const DATA_BASE = 'data/';
/** 性别专属的器官 ID，不属于 Shared_Part_Set。 */
const GENDER_ONLY = new Set(['yinnang', 'yinjing', 'yindao', 'zigong']);
const MIN_BOARD_JOBS = 3;

const stageEl = document.getElementById('stage');
applyStage(stageEl);
window.addEventListener('resize', () => applyStage(stageEl));

function pickSeed() {
  const raw = new URLSearchParams(location.search).get('seed');
  if (raw !== null && /^\d+$/.test(raw)) return Number(raw) >>> 0;
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

async function boot() {
  let data;
  let table;
  let catalog;
  try {
    data = await loadAll({ assetBase: ASSET_BASE, dataBase: DATA_BASE });
    table = buildPartTable(data.skeleton, data.organs);
    const shared = table.order.filter((id) => !GENDER_ONLY.has(id));
    // 逐条校验，剔除坏 Job（目录级的条数错误不算单条错误）。
    catalog = data.jobs.jobs.filter((job) => validateCatalog([job], shared).every((e) => e.startsWith('catalog:')));
    if (catalog.length < MIN_BOARD_JOBS) throw new Error(`Only ${catalog.length} valid jobs`);
  } catch (err) {
    showLoadError(stageEl, err);
    return;
  }

  const s = createSession({
    assets: { maleTable: table, outerD: data.base.outerD },
    catalog,
    reviews: data.reviews,
    names: data.names,
    seed: pickSeed(),
    // 放置吸附：部件放到自己的原位很近处（Body_Space 30 单位内，约一个小器官的大小）才自动对齐，带 5 至 14 度的随机偏转
    config: { snapRadius: 30 },
  });

  /**
   * UI 状态：
   *   level  镜头级别：full 全身、torso 躯干、rArm / lArm / rLeg / lLeg 四肢
   *   carry  手里拿着的器械（knife / needle / null）
   *   lastDrop 最近一次松手的舞台坐标，冰箱用它决定部件从哪里落下
   */
  const view = { level: 'full', carry: null, lastDrop: null };

  const limbGeo = buildLimbGeometry(table);
  const world = document.getElementById('world');
  const scene = createScene(world, data);
  const camera = createCamera({
    worldGroup: scene.camGroup,
    overlayGroup: document.getElementById('cam-overlay'),
    view,
    extraLevels: limbGeo.levels,
  });
  const patient = createPatientView(scene.patientHost, data, view, limbGeo);
  const fridge = createFridge({ svgEl: document.getElementById('fridge-svg'), view });
  const parts = createPartsView({
    table,
    defs: world.querySelector('defs'),
    looseLayer: scene.looseLayer,
    heldLayer: document.getElementById('held-layer'),
    placed: patient.layers,
    fridge,
    view,
  });
  const instruments = createInstruments({ layer: scene.instrumentsLayer, getScale: () => camera.k });

  if (new URLSearchParams(location.search).has('debug')) Object.assign(window, { __ghoul: s, __view: view, __camera: camera, __limbGeo: limbGeo });

  /** 只有手术中才能放大（躯干或四肢）；拉回全身随时可以。 */
  function setZoom(level) {
    if (level !== 'full' && s.phase !== 'operating') return;
    camera.setLevel(level);
  }
  /** 滚轮：向上（dir < 0）从全身放大到躯干，向下（dir > 0）从任何放大级别回到全身。 */
  function zoomStep(dir) {
    if (dir < 0) {
      if (view.level === 'full') setZoom('torso');
    } else if (view.level !== 'full') {
      setZoom('full');
    }
  }

  let overlays;
  function onEffects(effects) {
    for (const e of effects) {
      if (e.type === 'toast') overlays.showToast(e.text);
      else if (e.type === 'perfect') {
        const inst = s.parts.get(e.iid);
        if (inst?.placed) fx.perfect(bodyToScene(BODY_TRANSFORM, inst.placed), camera.k);
      }
    }
  }
  overlays = createOverlays({
    stageEl,
    onAccept: (id) => onEffects(acceptJob(s, id)),
    onBack: () => onEffects(backToBoard(s)),
  });
  const panels = createPanels({ stageEl });
  const fx = createFx({ stageEl, fxLayer: document.getElementById('fx-layer') });
  const input = createInput({
    stageEl, s, view, camera, panels, overlays, fx, instruments, fridge, limbGeo, setZoom, zoomStep, onEffects,
  });

  let last = performance.now();
  let acc = 0;
  function frame(now) {
    const dt = Math.min(0.25, Math.max(0, (now - last) / 1000));
    last = now;
    const r = stepsForFrame(acc, dt);
    acc = r.acc;
    for (let i = 0; i < r.steps; i += 1) {
      onEffects(tick(s, FIXED_STEP));
      fridge.step(FIXED_STEP);
    }

    // 离开手术阶段时自动拉远镜头；器械只在手术 / 缝合阶段可拿着。
    // 缩放镜头不会放下器械，也不会合上翻开的肌肉：肌肉打开后只能用针线缝回去。
    if (view.level !== 'full' && s.phase !== 'operating') camera.setLevel('full');
    const toolUsable = s.phase === 'operating' || s.phase === 'sewn';
    if (view.carry && !toolUsable) input.putDownTool();

    camera.update(dt);
    instruments.update(dt);
    instruments.setState({ visible: view.level === 'full', usable: canInteract(s, 'instrument') && toolUsable });

    scene.sync(s);
    patient.sync(s);
    parts.sync(s);
    panels.sync(s, view);
    overlays.sync(s, view);
    fx.sync(s, now);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

boot();


