// 输入：指针事件统一挂在 #stage 上。
//
// 两套坐标：
//   舞台坐标 sp：1600×900 的舞台空间，面板、冰箱、提示框用它。
//   世界坐标 pt：逻辑层使用的 Scene 坐标，经镜头换算得到。传给逻辑层的一律是世界坐标。
//
// 交互模型：
//   空手：点击抓取部件；点击标本冰箱里的部件直接拖出；点击四肢放大到该肢体；
//         躯干镜头下点肌肉翻开 4 片皮瓣；肢体镜头下点肌肉翻开该肢体的肌肉。
//         肌肉翻开后点击不会合上，必须用针线缝回去。
//   器械（手术刀 / 针线）：点击器械盘（全身镜头）或右侧器械栏（放大镜头）里的器械拿起，它跟着鼠标走；
//         按住鼠标使用，松开停止使用；再点一下器械盘 / 器械栏才放下。右键或 Esc 也能放下。
//         刀沿拉链向下划拉开拉链，划过吊尸躯干切开它；
//         针线沿拉链向上划缝回拉链，在翻开的皮瓣或肢体肌肉上划动一段距离把它们缝回去。
import { BODY_TRANSFORM, SPECIMEN_JARS_RECT } from '../config.js';
import {
  canInteract, dragZipper, grab, grabZipper, isBodyOpen, moveHeld, pullLever, release, releaseZipper,
  setLimbOpen, setPlacedAngle, slash, takeFromJar, throwSwitch, toggleFlap,
} from '../logic/session.js';
import { LIMB_IDS, limbOf } from '../logic/limbs.js';
import { pointInPolygon } from '../logic/geometry.js';
import { angleDiff } from '../logic/snap.js';
import { partLabel } from '../logic/text.js';
import { bodyToScene, sceneToBody } from '../logic/transform.js';
import { ZIPPER_A, ZIPPER_B, handlePoint, progressFromPoint } from '../logic/zipper.js';
import { clientToScene } from './stage.js';

const SLASH_SAMPLE = 8;
const WHEEL_ZOOM_MS = 280;
/** 鼠标离部件中心太近时角度不稳定，钥匙忽略（世界单位）。 */
const TWIST_MIN_RADIUS = 10;
/** 器械尖端离拉链的横向容差，世界单位。 */
const ZIPPER_REACH = 42;
/** 每次指针移动，拉链最多前进 / 后退的进度，使切口"跟着刀走"而不是瞬移。 */
const ZIPPER_MAX_STEP = 0.25;
/** 针线在翻开的肌肉上划过多长（世界单位）才算缝好。 */
const SEW_LENGTH = 90;
const FLAP_IDS = ['chestR', 'chestL', 'bellyR', 'bellyL'];

export function createInput({
  stageEl, s, view, camera, panels, overlays, fx, instruments, fridge, limbGeo, setZoom, zoomStep, onEffects,
}) {
  let carry = null; // 手持的器械：'knife' | 'needle' | 'key'（发条钥匙）
  let mode = null; // 'using'（按住鼠标使用器械）| 'part'（拖着部件）
  let slashPts = [];
  let lastUsePt = null;
  let sewFlapLen = 0;
  let sewLimbLen = {};
  let lastWheel = 0;
  let hoverEl = null;
  let twist = null; // 发条钥匙正在拧的部件 { iid, cx, cy, last, raw }
  let crookedToastShown = false;

  const emit = (effects) => onEffects(effects);
  const toStage = (e) => clientToScene(stageEl, e.clientX, e.clientY);

  function heldInst() {
    for (const inst of s.parts.values()) if (inst.state === 'held') return inst;
    return null;
  }
  const findInst = (iid) => s.parts.get(iid) ?? s.jars.find((j) => j.iid === iid) ?? null;
  const isOriginal = (inst) => inst.origin === `patient:${s.runId}`;

  function inFridge(sp) {
    const r = SPECIMEN_JARS_RECT;
    return sp.x >= r.x0 && sp.x <= r.x1 && sp.y >= r.y0 && sp.y <= r.y1;
  }

  function setHover(el) {
    if (hoverEl === el) return;
    hoverEl?.classList.remove('is-hover');
    hoverEl = el;
    hoverEl?.classList.add('is-hover');
  }

  // ---------- 器械 ----------

  function pickUpTool(kind, pt) {
    carry = kind;
    view.carry = kind;
    instruments.pickup(kind, pt);
    stageEl.classList.add('has-tool');
    setHover(null);
    overlays.showTooltip('');
  }

  function startUsing(pt, pointerId) {
    mode = 'using';
    instruments.setUsing(true);
    emit(grabZipper(s));
    slashPts = [pt];
    lastUsePt = pt;
    sewFlapLen = 0;
    sewLimbLen = {};
    fx.trailStart(pt, carry === 'needle' ? 'thread-trail' : 'slash-trail');
    stageEl.setPointerCapture(pointerId);
  }

  /** 停止使用（松开鼠标）：刀此时才结算划过吊尸的切割。 */
  function endUsing(pt, apply) {
    emit(releaseZipper(s));
    if (carry === 'knife' && apply && slashPts.length > 0) {
      const last = slashPts[slashPts.length - 1];
      if (Math.hypot(pt.x - last.x, pt.y - last.y) > 0.5) slashPts.push(pt);
      emit(slash(s, slashPts));
    }
    fx.trailEnd();
    instruments.setUsing(false);
    slashPts = [];
    lastUsePt = null;
    twist = null;
    mode = null;
  }

  /** 放下手里的器械，它自动飞回盘子。 */
  function putDownTool() {
    if (!carry) return;
    if (mode === 'using') endUsing({ x: 0, y: 0 }, false);
    instruments.drop();
    carry = null;
    view.carry = null;
    view.twistIid = null;
    stageEl.classList.remove('has-tool');
  }

  /** 刀只能把拉链往下拉开，针线只能往上缝回；尖端须靠近拉链。拉链只在全身镜头下可见，也只在那里操作。 */
  function workZipper(pt) {
    if (view.level !== 'full') return;
    const T = BODY_TRANSFORM;
    const b = sceneToBody(T, pt);
    if (Math.abs(b.x - ZIPPER_A.x) * T.s > ZIPPER_REACH) return;
    if (b.y < ZIPPER_A.y - 40 || b.y > ZIPPER_B.y + 40) return;
    const t = progressFromPoint(b);

    let target = null;
    if (carry === 'knife' && t > s.zipper) target = Math.min(t, s.zipper + ZIPPER_MAX_STEP);
    if (carry === 'needle' && t < s.zipper) target = Math.max(t, s.zipper - ZIPPER_MAX_STEP);
    if (target === null) return;

    // 接近两端时直接吸附到端点，避免浮点残差让进度停在 0.9999… 而无法"全开"或"全合"。
    let u = target;
    if (u > 0.97) u = 1.05;
    else if (u < 0.03) u = -0.05;
    const p = u === t ? pt : bodyToScene(T, handlePoint(u));
    emit(dragZipper(s, p));
  }

  /** 针线在翻开的皮瓣或肢体肌肉上划动：累计划过的长度，够长就缝好（合上）。 */
  function sewMuscles(pt) {
    if (carry !== 'needle' || !lastUsePt) return;
    const moved = Math.hypot(pt.x - lastUsePt.x, pt.y - lastUsePt.y);
    lastUsePt = pt;
    const b = sceneToBody(BODY_TRANSFORM, pt);

    // 躯干皮瓣：针尖在胸腹范围内
    const openFlaps = FLAP_IDS.filter((id) => s.flaps[id]);
    if (openFlaps.length > 0 && Math.abs(b.x - ZIPPER_A.x) <= 130 && b.y >= 150 && b.y <= 420) {
      sewFlapLen += moved;
      if (sewFlapLen >= SEW_LENGTH) {
        for (const id of openFlaps) emit(toggleFlap(s, id));
        sewFlapLen = 0;
      }
    }

    // 肢体肌肉：针尖落在已翻开的那条肢体上
    const limb = limbGeo.limbAt(b);
    if (limb && s.limbOpen[limb]) {
      sewLimbLen[limb] = (sewLimbLen[limb] ?? 0) + moved;
      if (sewLimbLen[limb] >= SEW_LENGTH) {
        emit(setLimbOpen(s, limb, false));
        sewLimbLen[limb] = 0;
      }
    }
  }

  // ---------- 皮瓣与肢体：只能翻开，合上要用针线 ----------

  function openAllFlaps() {
    if (FLAP_IDS.some((id) => s.flaps[id])) {
      overlays.showToast('Sew it shut with the needle.');
      return;
    }
    if (s.zipper < 1) {
      overlays.showToast('Cut the zipper open first.');
      return;
    }
    for (const id of FLAP_IDS) emit(toggleFlap(s, id));
  }

  function openLimb(limb) {
    if (s.limbOpen[limb]) {
      overlays.showToast('Sew it shut with the needle.');
      return;
    }
    emit(setLimbOpen(s, limb, true));
  }

  // ---------- 发条钥匙：拧已放好的部件 ----------

  /** 鼠标下能被钥匙拧的部件：已放好、所在区域已打开、手术阶段。否则返回 null。 */
  function twistTarget(el) {
    const iid = el?.closest?.('[data-iid]')?.dataset.iid;
    const inst = iid ? s.parts.get(iid) : null;
    if (!inst || inst.state !== 'placed' || s.phase !== 'operating') return null;
    const limb = limbOf(inst.partId);
    if (limb === null ? !isBodyOpen(s) : !s.limbOpen[limb]) return null;
    return inst;
  }

  const angleOf = (pt, c) => (Math.atan2(pt.y - c.y, pt.x - c.x) * 180) / Math.PI;

  /** 把钥匙插在部件上开始拧：之后鼠标绕部件中心转多少度，部件就跟着转多少度。 */
  function startTwist(inst, pt, pointerId) {
    const c = bodyToScene(BODY_TRANSFORM, inst.placed);
    // 按下点离中心太近时角度不稳定：以第一次有效移动的角度为起点（last 为 null 表示还没定起点）
    const near = Math.hypot(pt.x - c.x, pt.y - c.y) < TWIST_MIN_RADIUS;
    twist = { iid: inst.iid, cx: c.x, cy: c.y, last: near ? null : angleOf(pt, c), raw: inst.placed.angle };
    mode = 'using';
    view.twistIid = inst.iid;
    instruments.setUsing(true);
    stageEl.setPointerCapture(pointerId);
  }

  function moveTwist(pt) {
    const c = { x: twist.cx, y: twist.cy };
    if (Math.hypot(pt.x - c.x, pt.y - c.y) < TWIST_MIN_RADIUS) return;
    const a = angleOf(pt, c);
    if (twist.last === null) { twist.last = a; return; }
    twist.raw += angleDiff(a, twist.last);
    twist.last = a;
    emit(setPlacedAngle(s, twist.iid, twist.raw));
  }

  // ---------- 指针事件 ----------

  stageEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button, .card')) return;
    const sp = toStage(e);
    const pt = camera.stageToWorld(sp);

    // A. 手里有器械：点盘子放下，点别处开始使用
    if (carry) {
      if (view.level === 'full' && instruments.inTray(pt)) putDownTool();
      else if (carry === 'key') {
        const inst = twistTarget(e.target);
        if (inst) startTwist(inst, pt, e.pointerId);
        else overlays.showToast('Press the Twister on a part inside the opened body.');
      } else if (canInteract(s, 'instrument')) startUsing(pt, e.pointerId);
      return;
    }

    // B. 点器械盘里的器械拿起（只在全身镜头下可用）
    const instEl = e.target.closest?.('[data-instrument]');
    if (instEl && instruments.enabled && canInteract(s, 'instrument')) {
      pickUpTool(instEl.dataset.instrument, pt);
      return;
    }

    // C. 部件。冰箱里的部件先取出再抓在手上，之后可以直接放到别处
    const partEl = e.target.closest?.('[data-iid]');
    if (partEl) {
      const iid = partEl.dataset.iid;
      if (s.jars.some((j) => j.iid === iid)) emit(takeFromJar(s, iid));
      emit(grab(s, iid, pt));
      const h = heldInst();
      if (h) {
        mode = 'part';
        stageEl.classList.add('is-grabbing', 'is-dragging-part');
        stageEl.setPointerCapture(e.pointerId);
        setHover(null);
        overlays.showTooltip(partLabel(h, s.names, isOriginal(h)), sp.x, sp.y);
      } else {
        const inst = s.parts.get(iid);
        if (inst?.state === 'placed') overlays.showToast(limbOf(inst.partId) === null ? 'Open the patient first.' : 'Unwrap the muscle first.');
      }
      return;
    }

    // D. 躯干镜头下，点肌肉或空腔：4 片皮瓣翻开
    if (view.level === 'torso' && e.target.closest?.('[data-flap-toggle]')) {
      openAllFlaps();
      return;
    }

    const bodyPt = sceneToBody(BODY_TRANSFORM, pt);
    const hitLimb = limbGeo.limbAt(bodyPt);

    // E. 肢体镜头：点别的肢体切换过去，点本肢体的肌肉翻开
    if (LIMB_IDS.includes(view.level)) {
      if (hitLimb && hitLimb !== view.level) setZoom(hitLimb);
      else if (e.target.closest?.('[data-peel]') || hitLimb === view.level) openLimb(view.level);
      return;
    }

    // F. 全身 / 躯干镜头：点四肢放大到该肢体；全身镜头下点躯干放大到躯干
    if (hitLimb) setZoom(hitLimb);
    else if (view.level === 'full' && pointInPolygon(bodyPt, s.outerPolygon)) setZoom('torso');
  });

  stageEl.addEventListener('pointermove', (e) => {
    const sp = toStage(e);
    const pt = camera.stageToWorld(sp);
    if (carry) {
      instruments.move(pt);
      instruments.setTrayHot(view.level === 'full' && instruments.inTray(pt));
      if (carry === 'key') {
        if (twist) moveTwist(pt);
        else {
          // 钥匙还没按下：悬停在可拧的部件上就高亮它，并把它的目标轮廓当作对齐参考
          const inst = twistTarget(e.target);
          view.twistIid = inst ? inst.iid : null;
          setHover(inst ? e.target.closest('[data-iid]') : null);
        }
      } else if (mode === 'using') {
        const last = slashPts[slashPts.length - 1];
        if (Math.hypot(pt.x - last.x, pt.y - last.y) >= SLASH_SAMPLE) {
          slashPts.push(pt);
          fx.trailAdd(pt);
        }
        workZipper(pt);
        sewMuscles(pt);
      }
    } else if (mode === 'part') {
      emit(moveHeld(s, pt, e.timeStamp));
      fridge.setHot(inFridge(sp));
      const h = heldInst();
      if (h) overlays.showTooltip(partLabel(h, s.names, isOriginal(h)), sp.x, sp.y);
    } else {
      const partEl = e.target.closest?.('[data-iid]');
      const inst = partEl ? findInst(partEl.dataset.iid) : null;
      setHover(partEl && inst ? partEl : null);
      overlays.showTooltip(inst ? partLabel(inst, s.names, isOriginal(inst)) : '', sp.x, sp.y);
    }
  });

  function finish(e) {
    if (!mode) return;
    const sp = toStage(e);
    const pt = camera.stageToWorld(sp);
    if (mode === 'using') {
      endUsing(pt, true);
    } else if (mode === 'part') {
      view.lastDrop = sp; // 冰箱用它决定部件从哪里落下
      const dropped = heldInst();
      emit(release(s, pt, e.timeStamp, inFridge(sp) ? 'jars' : 'world'));
      if (!crookedToastShown && dropped?.state === 'placed' && Math.abs(angleDiff(dropped.placed.angle, s.targets[dropped.partId].angle)) > 1) {
        crookedToastShown = true;
        overlays.showToast('A little crooked! Grab the Twister key and wind it straight.');
      }
      fridge.setHot(false);
      overlays.showTooltip('');
      stageEl.classList.remove('is-grabbing', 'is-dragging-part');
      mode = null;
    }
    if (stageEl.hasPointerCapture?.(e.pointerId)) stageEl.releasePointerCapture(e.pointerId);
  }
  stageEl.addEventListener('pointerup', finish);
  stageEl.addEventListener('pointercancel', finish);

  // 右键放下器械
  stageEl.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    putDownTool();
  });

  // 滚轮缩放镜头。拿着部件或按住鼠标使用器械时不缩放，避免坐标突变。
  stageEl.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (mode !== null) return;
    if (e.timeStamp - lastWheel < WHEEL_ZOOM_MS) return;
    lastWheel = e.timeStamp;
    zoomStep(e.deltaY < 0 ? -1 : 1);
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') putDownTool();
  });

  panels.btnHoist.addEventListener('click', () => emit(pullLever(s)));
  panels.btnSwitch.addEventListener('click', () => emit(throwSwitch(s)));
  panels.btnZoom.addEventListener('click', () => setZoom(view.level === 'full' ? 'torso' : 'full'));

  // 右侧器械栏（放大镜头下用）：点击拿起针线或发条钥匙，拿着时再点一下放下
  for (const [kind, btn] of [['needle', panels.btnNeedle], ['key', panels.btnKey]]) {
    btn.addEventListener('click', (e) => {
      if (carry) { putDownTool(); return; }
      if (!canInteract(s, 'instrument') || (s.phase !== 'operating' && s.phase !== 'sewn')) return;
      pickUpTool(kind, camera.stageToWorld(toStage(e)));
    });
  }

  return { putDownTool };
}
