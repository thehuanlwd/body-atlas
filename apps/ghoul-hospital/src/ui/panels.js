// 左右面板：拉杆、金币、视图切换、放大镜头下的器械栏、电闸。标本冰箱见 fridge.js。
import { coinsText } from '../logic/text.js';
import { LEVEL_NAMES } from './limbs-ui.js';

export function createPanels({ stageEl }) {
  const btnHoist = stageEl.querySelector('#btn-hoist');
  const coins = stageEl.querySelector('#coins');
  const btnZoom = stageEl.querySelector('#btn-zoom');
  const btnSwitch = stageEl.querySelector('#btn-switch');
  const dock = stageEl.querySelector('#dock');
  const btnNeedle = stageEl.querySelector('#btn-dock-needle');
  const btnKey = stageEl.querySelector('#btn-dock-key');

  function sync(s, view) {
    btnHoist.textContent = `Hoist (${s.cfg.hoistCost} coins)`;
    btnHoist.disabled = !(s.phase === 'operating' && !s.hoist.active);
    coins.textContent = coinsText(s.coins);
    btnZoom.textContent = view.level === 'full' ? `${LEVEL_NAMES.full} (scroll in)` : `${LEVEL_NAMES[view.level]} (scroll out)`;
    btnSwitch.disabled = s.phase !== 'sewn';

    // 放大后看不到器械盘，针线改从右侧器械栏拿取；全身镜头下器械栏隐藏
    dock.style.display = view.level === 'full' ? 'none' : '';
    btnNeedle.textContent = view.carry === 'needle' ? 'Put the needle back' : 'Needle & Thread';
    btnNeedle.classList.toggle('is-active', view.carry === 'needle');
    btnNeedle.disabled = s.phase !== 'operating' || (view.carry !== null && view.carry !== 'needle');
    btnKey.textContent = view.carry === 'key' ? 'Put the Twister back' : 'Twister (wind-up key)';
    btnKey.classList.toggle('is-active', view.carry === 'key');
    btnKey.disabled = s.phase !== 'operating' || (view.carry !== null && view.carry !== 'key');
  }

  return { sync, btnHoist, btnZoom, btnSwitch, btnNeedle, btnKey };
}
