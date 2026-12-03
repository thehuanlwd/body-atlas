// 屏幕顶部的提示行：按阶段、镜头级别、手持器械与拉链进度给出"下一步该做什么"。1 至 2 行英文。
import { isBodyOpen } from '../logic/session.js';
import { LIMB_IDS } from '../logic/limbs.js';

export function hintLines(s, view) {
  const full = view.level === 'full';
  const limbView = LIMB_IDS.includes(view.level);

  switch (s.phase) {
    case 'board':
      return ['Pick a job from the board.'];
    case 'operating': {
      // 手里拿着器械时，提示怎么用、怎么放下
      if (view.carry === 'knife') return ['Hold the mouse button and drag to cut.', 'Click the tray to put the knife back.'];
      if (view.carry === 'key') return ['Press the Twister on a part and circle the mouse to wind it.', 'Line it up with the dashed outline for a PERFECT!'];
      if (view.carry === 'needle') {
        return full
          ? ['Hold the mouse button and drag to sew.', 'Click the tray to put the needle back.']
          : ['Hold the mouse button and drag over the open muscle to sew it shut.', 'Click "Put the needle back" when you are done.'];
      }

      const flapsOpen = Object.values(s.flaps).some(Boolean);
      const limbsOpen = LIMB_IDS.some((id) => s.limbOpen[id]);
      const lines = [];
      if (limbView) {
        lines.push(s.limbOpen[view.level]
          ? 'Swap the bones, then sew the muscle shut with the needle.'
          : 'Click the muscle to peel it open.');
      } else if (s.zipper === 0) {
        lines.push(full ? 'Click the knife in the tray to pick it up.' : 'Scroll out, then cut the zipper open.');
      } else if (s.zipper < 1) {
        lines.push('Keep cutting, all the way to the end.');
      } else if (!isBodyOpen(s)) {
        lines.push(full ? 'Scroll in to zoom to the torso.' : 'Click the muscle to peel the flaps open.');
      } else {
        lines.push(full
          ? 'Swap the parts, then pick up the needle and sew everything shut.'
          : 'Swap the parts, then sew the flaps shut with the needle.');
      }
      if (limbView) {
        if (view.slotsShown > 0) lines.push('Drop it right on the dashed outline to snap it in.');
        else if (view.crooked > 0) lines.push('Crooked? Grab the Twister key and wind it straight.');
        return lines;
      }
      if (view.slotsShown > 0 && (flapsOpen || limbsOpen)) lines.push('Drop it right on the dashed outline to snap it in.');
      else if (view.crooked > 0 && (flapsOpen || limbsOpen)) lines.push('Crooked? Grab the Twister key and wind it straight for a PERFECT.');
      else if (!full && (flapsOpen || limbsOpen)) lines.push('Take the needle from the Instruments box on the right.');
      else if (full && limbsOpen) lines.push('A limb is still open: sew it shut with the needle.');
      else {
        const anyCut = s.batch.bodies.some((b) => b.cut);
        if (s.batch.bodies.every((b) => b.cut)) lines.push('Pull the lever for fresh spares.');
        else if (full && !anyCut && s.world.bodies.length === 0) lines.push('Slash a hanging body with the knife for spare parts.');
      }
      return lines;
    }
    case 'sewn':
      if (view.carry) return ['Click the tray to put the tool back.'];
      return ['Throw the switch!'];
    default:
      return [];
  }
}
